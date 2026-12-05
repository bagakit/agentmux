import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { AgentMuxError } from './errors.js'
import { agentTakeoverInput } from './agent-takeover-context.js'
import { composeAgentPrompt } from './agent-outbound-message.js'
import { assertAgentInputEpoch } from './agent-prompt-condition.js'
import { agentInputSubmissionStatus, type AgentInputSubmissionReceipt } from './agent-input-wait.js'
import { parseAgentStopInspection, parseAgentStopReceipt } from './agent-stop-receipt.js'
import {
  parseTakeoverAutomationReceipt,
  type AgentTakeoverDelivery,
  type AgentTakeoverDeliveryResult,
  type AgentTakeoverSource
} from './agent-takeover.js'
import type { AgentTakeoverRoute } from './agent-takeover-route.js'
import type { AgentMuxRpcCoreClient, AgentMuxRpcCorePort } from './public-rpc-service.js'
import type { AgentMuxRpcSchedulesOwner } from './public-rpc-schedules.js'
import type { DurableAgentMuxMessageQueue } from './agent-global-message-queue.js'
import type { AgentInputSubmit, AgentInputSubmitResult } from './agent-input-submit.js'

type DeliveryKey = AgentInputSubmitResult['key']
type DeliveryPorts = {
  assertCurrent(): Promise<void>
  journal: Pick<DurableAgentMuxMessageQueue, 'takeoverDeliveryRoute'>
  schedules: AgentMuxRpcSchedulesOwner | undefined
  endpoint(hostId: string): Promise<AgentMuxRpcCoreClient>
  readContext(source: AgentTakeoverSource): Promise<unknown>
  inspect(scope: AgentMuxRpcCoreClient, key: DeliveryKey): Promise<Pick<AgentInputSubmitResult, 'input' | 'record'>>
  rejoin(scope: AgentMuxRpcCoreClient, ref: AgentInputSubmissionReceipt['ref']): Promise<AgentInputSubmissionReceipt>
  submit(scope: AgentMuxRpcCoreClient, input: AgentInputSubmit): Promise<AgentInputSubmitResult>
}

export async function readOriginalTakeoverSource(client: AgentMuxRpcCorePort, origin: AgentTakeoverSource) {
  const session = origin.agentSessionId ? await client.readAgentSession(origin.agentSessionId) : null
  const history =
    session || !origin.agentSessionId
      ? null
      : (await client.sessionHistorySources({ agentSessionId: origin.agentSessionId })).find(
          value => value.agentSessionId === origin.agentSessionId
        )
  const metadata =
    session ??
    history?.history ??
    (origin.nativeSource ? { workspacePath: origin.nativeSource.workspacePath, executorId: origin.executorId } : null)
  if (origin.agentSessionId && !session && !history?.history && history?.state !== 'deleted')
    throw new AgentMuxError('The selected original Agent is not retained on that exact source owner.', 'AGENT_TAKEOVER_SOURCE_CHANGED')
  if (
    (session && session.agentSessionId !== origin.agentSessionId) ||
    !metadata ||
    (origin.expectedRun && (!session || session.run.runId !== origin.expectedRun.runId))
  )
    throw new AgentMuxError('The original Takeover source or Run is unconfirmed or changed.', 'AGENT_TAKEOVER_SOURCE_CHANGED')
  return { session, metadata }
}

const digest = (data: string) => createHash('sha256').update(data).digest('hex')
const describe = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))
const mismatch = () =>
  new AgentMuxError(
    'This operation already identifies a different original handoff. Inspect the unchanged request.',
    'AGENT_PROMPT_OPERATION_CONFLICT'
  )

async function endpoint(ports: DeliveryPorts, target: { hostId: string; expectedRuntimeId?: string }, pinned?: string) {
  const scope = await ports.endpoint(target.hostId)
  const { runtimeId } = await scope.client.agentCreationAuthority()
  if ((pinned !== undefined && runtimeId !== pinned) || (target.expectedRuntimeId !== undefined && target.expectedRuntimeId !== runtimeId))
    throw new AgentMuxError('The original Takeover Runtime changed. No replacement Agent was selected.', 'RUNTIME_OWNER_MISMATCH')
  return { ...scope, runtimeId }
}

async function prepare(request: AgentTakeoverDelivery, ports: DeliveryPorts, recipientRuntimeId: string, prior?: AgentTakeoverRoute) {
  const { source, recipient } = request
  const origin = await endpoint(ports, source, prior?.sourceRuntimeId)
  const sameCore = origin.runtimeId === recipientRuntimeId
  if (sameCore && source.agentSessionId === recipient.agentSessionId)
    throw new AgentMuxError('Choose another Agent to take over the work.', 'AGENT_TAKEOVER_SOURCE_CHANGED')
  const { metadata } = await readOriginalTakeoverSource(origin.client, source)
  let contextPage: unknown,
    diagnostic = 'Read the original complete context through its exact owner.'
  if (!sameCore) {
    try {
      contextPage = await ports.readContext(source)
    } catch (cause) {
      diagnostic = 'Original context observation is unavailable: ' + describe(cause)
    }
  }
  const input = agentTakeoverInput({ ...source, executorId: metadata.executorId, diagnostic }, sameCore ? 'local' : null, contextPage)
  return { sourceRuntimeId: origin.runtimeId, prompt: composeAgentPrompt(input.prompt, input.agentMuxNote).text }
}

/** Re-read the original recipient before each authorized source action. An input receipt never grants authority over a later Run. */
async function recipientStatus(scope: AgentMuxRpcCoreClient, recipient: AgentTakeoverDelivery['recipient']) {
  const { agentSessionId, expectedRun } = recipient
  const { session, run } = await scope.client.statusAgent(agentSessionId)
  if (
    session.agentSessionId !== agentSessionId ||
    run.agentSessionId !== agentSessionId ||
    session.run.runId !== expectedRun.runId ||
    run.runId !== expectedRun.runId ||
    run.state !== 'running'
  )
    throw new AgentMuxError('The selected recipient Run has changed or ended. Inspect the original handoff.', 'AGENT_TAKEOVER_RECIPIENT_CHANGED')
  assertAgentInputEpoch(session, recipient)
  return { session, run }
}

async function confirmed(
  receipt: AgentInputSubmissionReceipt | null | undefined,
  key: DeliveryKey,
  route: AgentTakeoverRoute,
  target: AgentMuxRpcCoreClient,
  recipient: AgentTakeoverDelivery['recipient']
) {
  if (!receipt || receipt.persistence !== 'confirmed' || !isDeepStrictEqual(receipt.key, key)) return false
  const record = receipt.admission,
    claim = record?.admission
  if (!claim) return false
  const intent = claim.intent
  if (
    record.agentSessionId !== recipient.agentSessionId ||
    record.run.runId !== recipient.expectedRun.runId ||
    claim.submissionId !== key.submissionId ||
    intent?.admissionIntent?.kind !== 'session-conversation' ||
    !intent.message?.userContent ||
    digest(intent.message.userContent) !== route.promptDigest
  )
    throw mismatch()
  const status = agentInputSubmissionStatus(receipt.control, record)
  if (receipt.status !== status) return false
  if (status === 'admitted') return true
  if (status !== 'terminal-confirmed') return false
  // Match creation handoff: PTY transport alone cannot confirm a managed actor's native acceptance.
  const { session, run } = await recipientStatus(target, recipient)
  return (
    !session.structuredPromptInput &&
    run.nativeService === null &&
    (!!session.nativeHandle || target.client.catalog().some(p => p.id === session.providerId && p.resumeStrategy.kind === 'none'))
  )
}

async function sourceActions(report: AgentTakeoverDeliveryResult, ports: DeliveryPorts, route: AgentTakeoverRoute, advance: boolean) {
  const { source, recipient } = report
  if (!source.agentSessionId || (!source.automationOperationId && !source.closeOperationId)) return
  const agentSessionId = source.agentSessionId
  const origin = await endpoint(ports, source, route.sourceRuntimeId)
  async function assertCurrent() {
    await ports.assertCurrent()
    const target = await endpoint(ports, recipient, route.recipientRuntimeId)
    await recipientStatus(target, recipient)
    if (source.expectedRun) await readOriginalTakeoverSource(origin.client, source)
    await ports.assertCurrent()
  }
  if (source.automationOperationId) {
    try {
      if (
        !ports.schedules?.takeoverAutomation ||
        source.hostId !== 'local' ||
        recipient.hostId !== 'local' ||
        route.sourceRuntimeId !== route.recipientRuntimeId
      )
        throw new AgentMuxError('Transferring Automation requires both Agents on the original local Host.', 'CONTROL_UNAVAILABLE')
      const input = { operationId: source.automationOperationId, sourceSessionId: agentSessionId, recipientSessionId: recipient.agentSessionId }
      const transfer = await ports.schedules.takeoverAutomation(input, advance ? { assertCurrent } : undefined)
      if (transfer) {
        const receipt = parseTakeoverAutomationReceipt(transfer)
        if (
          receipt.operationId !== input.operationId ||
          receipt.sourceSessionId !== agentSessionId ||
          receipt.recipientSessionId !== recipient.agentSessionId
        )
          throw mismatch()
        report.automationTransfer = receipt
      } else if (advance) report.issues.push('Automation transfer is still unconfirmed. Inspect the original request.')
    } catch (cause) {
      report.issues.push('Automation transfer is unconfirmed. ' + describe(cause))
    }
  }
  if (!source.closeOperationId || !source.expectedRun) return
  const expectedRun = source.expectedRun,
    operationId = source.closeOperationId
  const target = { agentSessionId, expectedRun, operationId }
  const observed = parseAgentStopInspection(await origin.client.inspectAgentStop(target), target)
  if (observed.phase === 'retired' && observed.operationIdMatched) {
    report.sourceStop = parseAgentStopReceipt(
      {
        ...target,
        admission: 'retained',
        lifecycleOperationId: observed.lifecycleOperationId,
        stages: observed.stages,
        runtime: observed.runtime,
        retiredAt: observed.retiredAt,
        ...(observed.supersededResume ? { supersededResume: observed.supersededResume } : {})
      },
      target
    )
  } else if (advance && (!source.automationOperationId || report.automationTransfer)) {
    if (!origin.client.stopAgent) throw new AgentMuxError('The original Stop owner is unavailable.', 'CONTROL_UNAVAILABLE')
    await assertCurrent()
    report.sourceStop = parseAgentStopReceipt(await origin.client.stopAgent(agentSessionId, expectedRun, { operationId }), target)
  }
}

export async function deliverAgentTakeover(
  original: AgentTakeoverDelivery,
  inspectOnly: boolean,
  ports: DeliveryPorts
): Promise<AgentTakeoverDeliveryResult> {
  const { recipient, operationId } = original
  const requestDigest = digest(JSON.stringify(original))
  const key = { kind: 'prompt' as const, agentSessionId: recipient.agentSessionId, expectedRun: recipient.expectedRun, submissionId: operationId }
  let retained = await ports.journal.takeoverDeliveryRoute(operationId)
  if (retained && retained.route.requestDigest !== requestDigest) throw mismatch()
  if (inspectOnly && !retained) return { ...original, handoff: 'not-found', issues: [] }
  const target = await endpoint(ports, recipient, retained?.route.recipientRuntimeId)
  const prior = await ports.inspect(target, key)
  let observation = prior.input
  const report: AgentTakeoverDeliveryResult = { ...original, inputKey: key, handoff: 'unconfirmed', issues: [] }
  if (!inspectOnly && !prior.input && !prior.record && !retained?.restored) {
    const prepared = await prepare(original, ports, target.runtimeId, retained?.route)
    const candidate = {
      operationId,
      requestDigest,
      sourceRuntimeId: prepared.sourceRuntimeId,
      recipientRuntimeId: target.runtimeId,
      promptDigest: digest(prepared.prompt)
    }
    const { session } = await recipientStatus(target, recipient)
    const native = original.source.nativeSource?.nativeHandle
    if (
      prepared.sourceRuntimeId === target.runtimeId &&
      native &&
      session.nativeHandle?.kind === 'provider' &&
      session.nativeHandle.providerId === native.providerId &&
      session.nativeHandle.sessionId === native.sessionId
    )
      throw new AgentMuxError('Choose an Agent outside the original conversation.', 'AGENT_TAKEOVER_SOURCE_CHANGED')
    await ports.assertCurrent()
    retained ??= await ports.journal.takeoverDeliveryRoute(operationId, candidate)
    if (!retained || !isDeepStrictEqual(retained.route, candidate)) throw mismatch()
    if (!retained.restored) {
      await ports.assertCurrent()
      try {
        const submitted = await ports.submit(target, {
          agentSessionId: recipient.agentSessionId,
          operationId,
          prompt: prepared.prompt,
          expectedRun: recipient.expectedRun,
          execution: 'immediate',
          admissionIntent: { kind: 'session-conversation' },
          ...(recipient.inputEpoch === undefined ? {} : { inputEpoch: recipient.inputEpoch })
        })
        if (!isDeepStrictEqual(submitted.key, key)) throw mismatch()
        observation = submitted.input
      } catch (cause) {
        report.issues.push('Check the original delivery before continuing. ' + describe(cause))
      }
    }
  }
  if (!retained) {
    // A concurrent admission can become visible between the route read and the original input read.
    retained = await ports.journal.takeoverDeliveryRoute(operationId)
    if (!retained || retained.route.requestDigest !== requestDigest || retained.route.recipientRuntimeId !== target.runtimeId) throw mismatch()
  }
  if (retained.restored) report.issues.push('The original delivery is held after a restore. No source action was advanced.')
  try {
    if (
      !inspectOnly &&
      !retained.restored &&
      prior.input?.observation === 'rejoin-needed' &&
      prior.input.continuation &&
      isDeepStrictEqual(prior.input.ref.key, key)
    ) {
      await recipientStatus(target, recipient)
      await ports.assertCurrent()
      observation = await ports.rejoin(target, prior.input.ref)
    }
    if (observation) report.inputStatus = observation.status
    if (await confirmed(observation, key, retained.route, target, recipient)) report.handoff = 'confirmed'
    else if (!report.issues.length) report.issues.push('The original conversation input is unconfirmed. Inspect this delivery before continuing.')
    await sourceActions(report, ports, retained.route, !inspectOnly && !retained.restored && report.handoff === 'confirmed')
  } catch (cause) {
    report.issues.push('Check the original delivery and source actions. ' + describe(cause))
  }
  return report
}
