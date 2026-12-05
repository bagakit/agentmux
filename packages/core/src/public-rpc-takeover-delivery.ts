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
  takeoverTransportConfirmed,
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
  journal: Pick<DurableAgentMuxMessageQueue, 'takeoverDeliveryRoute' | 'pendingTakeoverPrompt' | 'releaseTakeoverPrompt'>
  schedules: AgentMuxRpcSchedulesOwner | undefined
  endpoint(hostId: string): Promise<AgentMuxRpcCoreClient>
  readContext(source: AgentTakeoverSource, scope: AgentMuxRpcCoreClient & { runtimeId: string }): Promise<unknown>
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
  if (!sameCore && prior) return { sourceRuntimeId: origin.runtimeId, prompt: null }
  let contextPage: unknown,
    diagnostic = 'Read the original complete context through its exact owner.'
  if (!sameCore) {
    try {
      contextPage = await ports.readContext(source, origin)
    } catch (cause) {
      if (cause instanceof AgentMuxError && cause.code === 'AGENT_TAKEOVER_SOURCE_CHANGED') throw cause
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

async function assertRecipientForHandoff(target: AgentMuxRpcCoreClient, recipient: AgentTakeoverDelivery['recipient'], terminalOnly: boolean) {
  const { session } = await recipientStatus(target, recipient)
  if (!terminalOnly) return
  if (!takeoverTransportConfirmed({
    requiresNativeAdmission: !!session.structuredPromptInput,
    durableNativeIdentity: !!session.nativeHandle && session.nativeHandlePersistence === 'confirmed',
    resumeStrategy: () => target.client.catalog().find(p => p.id === session.providerId)?.resumeStrategy.kind
  })) throw new AgentMuxError(
    'Terminal input was delivered. Native admission or a durable conversation identity is still unconfirmed. Check the original handoff.',
    'AGENT_TAKEOVER_HANDOFF_UNCONFIRMED'
  )
}

function durableInput(
  receipt: AgentInputSubmissionReceipt | null | undefined,
  key: DeliveryKey,
  route: AgentTakeoverRoute,
  submitted: boolean
): receipt is AgentInputSubmissionReceipt {
  if (!receipt || receipt.persistence !== 'confirmed' || !isDeepStrictEqual(receipt.key, key) ||
    !isDeepStrictEqual(receipt.ref.key, key) || !isDeepStrictEqual(receipt.control.ref, receipt.ref)) return false
  const record = receipt.admission,
    claim = record?.admission
  // Only the original submit ACK identifies the exact content before a linked admission is visible.
  if (!claim) return submitted && !record
  const intent = claim.intent
  if (
    record.agentSessionId !== key.agentSessionId ||
    record.run.runId !== key.expectedRun.runId ||
    claim.submissionId !== key.submissionId ||
    intent?.admissionIntent?.kind !== 'session-conversation' ||
    !intent.message?.userContent ||
    digest(intent.message.userContent) !== route.promptDigest
  )
    throw mismatch()
  return true
}

async function confirmed(
  receipt: AgentInputSubmissionReceipt,
  target: AgentMuxRpcCoreClient,
  recipient: AgentTakeoverDelivery['recipient']
) {
  const status = agentInputSubmissionStatus(receipt.control, receipt.admission)
  if (receipt.status !== status) return false
  if (status === 'admitted') return true
  if (status !== 'terminal-confirmed') return false
  await assertRecipientForHandoff(target, recipient, true)
  return true
}

async function sourceActions(report: AgentTakeoverDeliveryResult, ports: DeliveryPorts, route: AgentTakeoverRoute, advance: boolean) {
  const { source, recipient } = report
  if (!source.agentSessionId || (!source.automationOperationId && !source.closeOperationId)) return
  const agentSessionId = source.agentSessionId
  const origin = await endpoint(ports, source, route.sourceRuntimeId)
  async function assertCurrent() {
    await ports.assertCurrent()
    const target = await endpoint(ports, recipient, route.recipientRuntimeId)
    await assertRecipientForHandoff(target, recipient, report.inputStatus === 'terminal-confirmed')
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

/** Previously completed source actions remain inspectable even if the recipient's original Run is gone. */
async function withSourceReceipts(report: AgentTakeoverDeliveryResult, ports: DeliveryPorts, route: AgentTakeoverRoute, advance: boolean) {
  try {
    await sourceActions(report, ports, route, advance)
  } catch (cause) {
    report.issues.push('Check the original source actions. ' + describe(cause))
  }
  return report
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
  const report: AgentTakeoverDeliveryResult = { ...original, inputKey: key, handoff: 'unconfirmed', issues: [] }
  let target, prior
  try {
    target = await endpoint(ports, recipient, retained?.route.recipientRuntimeId)
    prior = await ports.inspect(target, key)
  } catch (cause) {
    if (!retained) throw cause
    await ports.assertCurrent()
    report.issues.push('Check the original receiving Agent. ' + describe(cause))
    return withSourceReceipts(report, ports, retained.route, false)
  }
  let observation = prior.input, submitAcknowledged = false
  if (!inspectOnly && !prior.input && !prior.record && !retained?.restored) {
    const prepared = await prepare(original, ports, target.runtimeId, retained?.route)
    const binding = {
      operationId,
      requestDigest,
      sourceRuntimeId: prepared.sourceRuntimeId,
      recipientRuntimeId: target.runtimeId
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
    const crossRuntime = binding.sourceRuntimeId !== binding.recipientRuntimeId
    const promptDigest = prepared.prompt === null ? null : digest(prepared.prompt)
    if (!retained && promptDigest && prepared.prompt) {
      retained = await ports.journal.takeoverDeliveryRoute(operationId, { ...binding, promptDigest }, crossRuntime ? prepared.prompt : undefined)
    }
    if (!retained || !isDeepStrictEqual(retained.route, { ...binding, promptDigest: retained.route.promptDigest })) throw mismatch()
    // A concurrent caller may have committed this same operation with an earlier context page.
    let prompt = prepared.prompt
    if (!retained.restored && retained.route.promptDigest !== promptDigest) {
      if (!crossRuntime) throw mismatch()
      prompt = await ports.journal.pendingTakeoverPrompt(retained.route)
    }
    if (!retained.restored && prompt === null) {
      // A concurrent owner may have released the content after durable intake. Never reconstruct it.
      observation = (await ports.inspect(target, key)).input
      if (!observation) report.issues.push('The original outgoing content is unavailable. Check the original receiving Agent before continuing.')
    } else if (!retained.restored && prompt !== null) {
      await ports.assertCurrent()
      try {
        const submitted = await ports.submit(target, {
          agentSessionId: recipient.agentSessionId,
          operationId,
          prompt,
          expectedRun: recipient.expectedRun,
          execution: 'immediate',
          admissionIntent: { kind: 'session-conversation' },
          ...(recipient.inputEpoch === undefined ? {} : { inputEpoch: recipient.inputEpoch })
        })
        if (!isDeepStrictEqual(submitted.key, key)) throw mismatch()
        observation = submitted.input
        submitAcknowledged = true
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
    if (durableInput(observation, key, retained.route, submitAcknowledged)) {
      if (!inspectOnly && !retained.restored && retained.route.sourceRuntimeId !== retained.route.recipientRuntimeId) {
        try {
          await ports.assertCurrent()
          await ports.journal.releaseTakeoverPrompt(retained.route)
        } catch (cause) {
          report.issues.push('The receiving Agent saved the input. Releasing the staged copy is unconfirmed. Continue the original request to retry. ' + describe(cause))
        }
      }
      if (await confirmed(observation, target, recipient)) report.handoff = 'confirmed'
    }
    if (report.handoff !== 'confirmed' && !report.issues.length) report.issues.push('The original conversation input is unconfirmed. Inspect this delivery before continuing.')
  } catch (cause) {
    report.issues.push('Check the original delivery. ' + describe(cause))
  }
  return withSourceReceipts(report, ports, retained.route, !inspectOnly && !retained.restored && report.handoff === 'confirmed')
}
