import { AgentMuxError } from '@agentmux/core'
import { sameMotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { moteChatDiagnosisCode, moteChatDiagnosisKey, moteChatDiagnosisGenerationKey, moteChatDiagnosisWindowLimit, moteChatInputFailureCode, moteChatInputWaitObservation, moteChatPreparationReason,
  moteChatGroupsEnabled, type MoteChatDiagnosis, type MoteChatDiagnosisInput, type MoteChatDiagnosisPublication, type MoteChatDiagnosisReply, type MoteChatTarget } from '@agentmux/core/mote-chat'
import { connectionDiagnosisSourceCode, parseConnectionDeliveryResult, sameConnectionApplication } from '@agentmux/core/connections'
import { isDeepStrictEqual } from 'node:util'
import type { ConnectionHost } from './connection-host.js'
import type { DurableIngressHost } from './durable-ingress.js'
import type { MoteChatGenerationRow, MoteChatStore } from './mote-chat-store.js'

export type MoteChatDiagnosisOwner = {
  store: MoteChatStore
  connections: ConnectionHost
  assertTarget(target: MoteChatTarget): Promise<void>
  inputNoticeCode?(ingressId: string): 'MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE' | 'MOTE_CHAT_MAIN_UNCONFIRMED' | 'MOTE_CHAT_REPLY_ROUTE_UNCONFIRMED' | undefined
  assertReady?(target: MoteChatTarget): Promise<void>
  management?: { replyStatus(target: MoteChatTarget, ingressId: string): MoteChatDiagnosisReply }
  ingress?(): Pick<DurableIngressHost, 'listMoteChatIntake' | 'inspect' | 'inspectInputRuntime' | 'countUnroutedGroupMessages'> | undefined
}
const safeCode = (error: unknown) => moteChatDiagnosisCode(error instanceof AgentMuxError ? error.code : undefined)

async function publication(target: MoteChatTarget, generation: MoteChatGenerationRow, intakeKeys: string[], connections: ConnectionHost): Promise<MoteChatDiagnosisPublication> {
  const result: MoteChatDiagnosisPublication = { generationKey: moteChatDiagnosisGenerationKey(target, generation.generation.generationId),
    preparedProviderId: generation.prepared?.input.providerId ?? null, intakeKeys,
    reading: generation.binding ? 'unavailable' : 'not-started', observation: null, sourceObservation: null, effectObservation: null, coverage: null, effects: null, more: false }
  if (!generation.binding || !connections.delivery) return result
  const binding = generation.binding, input = { connectionId: binding.connectionId, bindingId: binding.bindingId, bindingRevision: binding.revision, order: 'newest' as const, limit: moteChatDiagnosisWindowLimit }
  try {
    const page = parseConnectionDeliveryResult('connection.delivery.ls', await connections.delivery.list(input), input)
    return { ...result, reading: 'observed', observation: page.observation ?? null, sourceObservation: page.sourceObservation ?? null, effectObservation: page.effectObservation ?? null,
      coverage: page.coverage ? { state: page.coverage.state, more: page.coverage.nextContent !== null || page.coverage.gaps.length > moteChatDiagnosisWindowLimit, originCount: page.coverage.origins.length,
        gaps: page.coverage.gaps.slice(0, moteChatDiagnosisWindowLimit).map(gap => ({ reason: gap.reason, code: connectionDiagnosisSourceCode(gap.code), codeRecorded: gap.code !== undefined })) } : null,
      effects: page.deliveries.map(effect => ({ kind: effect.queryFeedback ? 'query-feedback' : effect.reference.source.kind === 'interaction' ? 'interaction'
      : effect.reference.source.kind === 'binding-operation' ? 'binding-notice' : effect.reference.source.kind === 'mote-chat-reply' ? 'mote-chat-reply' : 'conversation', effect: effect.effect, state: effect.state,
      receipt: effect.receipt ? { state: effect.receipt.state, reason: effect.receipt.state === 'confirmed' ? null : effect.receipt.reason } : null,
      resourceUpload: effect.resourceUpload?.state ?? null })), more: page.next !== null }
  } catch { /* Preserve original input/runtime facts when its publication owner cannot be read. */ }
  return result
}

/** Read original local owners and project only the diagnostic fields admitted for this reader. */
export async function readMoteChatDiagnosis(input: MoteChatDiagnosisInput, owner: MoteChatDiagnosisOwner): Promise<MoteChatDiagnosis> {
  const { target, conversationKind } = input
  const report: MoteChatDiagnosis = {
    targetKey: moteChatDiagnosisKey(target), limit: moteChatDiagnosisWindowLimit,
    configuration: null, readiness: { state: 'unavailable', code: null },
    service: null, adapterService: null, connection: null, incoming: null, publications: [], issues: []
  }
  let configuration: ReturnType<MoteChatStore['configuration']> = null
  try {
    configuration = owner.store.configuration(target.spaceId)
    if (configuration && !sameMotePreferencesTarget(configuration.target, target)) {
      report.issues.push('target-changed'); configuration = null
    } else if (configuration) {
      report.configuration = { revision: configuration.revision, enabled: conversationKind === 'group' ? moteChatGroupsEnabled(configuration.values) : configuration.values.enabled, connection: configuration.values.connection }
    }
  } catch { report.issues.push('configuration-unavailable') }
  let targetConfirmed = false
  try {
    await owner.assertTarget(target)
    targetConfirmed = true
    if (!configuration) {
      if (!report.issues.length) report.readiness = { state: 'not-configured', code: null }
    } else if (owner.assertReady) {
      await owner.assertReady(target)
      report.readiness = { state: 'ready', code: null }
    }
  } catch (error) { report.readiness = { state: 'unavailable', code: safeCode(error) } }
  try {
    const value = await owner.connections.service.get()
    report.service = { enabled: value.enabled, revision: value.revision }
  } catch { report.issues.push('service-unavailable') }
  const ref = configuration?.values.connection
  if (!ref) return report
  try {
    const value = (await owner.connections.inspect({ connectionId: ref.connectionId })).connection
    if (!value || !isDeepStrictEqual(value.config.application, ref.application)) report.issues.push('connection-unavailable')
    else {
      const receiver = value.receiver
      report.connection = { enabled: value.config.enabled, revision: value.revision,
        authentication: value.observation.authentication, transport: value.observation.transport,
        intake: value.observation.intake, delivery: value.observation.delivery,
        ...(value.observation.recovery ? { recovery: value.observation.recovery } : {}),
        ...(receiver ? { receiver: { state: receiver.state,
          ...(receiver.reason === undefined ? {} : { reason: receiver.reason }),
          ...(receiver.nextAttemptAt === undefined ? {} : { nextAttemptAt: receiver.nextAttemptAt }) } } : {}) }
      if (value.observation.transport.state === 'unavailable' || receiver?.state === 'ended') report.issues.push('receiver-unavailable')
      try {
        const policy = await owner.connections.service.get({ adapterId: value.config.adapterId })
        report.adapterService = { enabled: policy.enabled, revision: policy.revision }
      } catch { if (!report.issues.includes('service-unavailable')) report.issues.push('service-unavailable') }
    }
  } catch { report.issues.push('connection-unavailable') }
  const ingress = owner.ingress?.()
  if (!ingress) { report.issues.push('intake-unavailable'); return report }
  if (conversationKind === 'group' && owner.management) {
    try { report.unroutedGroupMessages = ingress.countUnroutedGroupMessages(ref, report.limit) }
    catch { report.issues.push('group-intake-unavailable') }
  }
  try {
    const page = ingress.listMoteChatIntake(ref.application, moteChatDiagnosisWindowLimit, conversationKind === 'group' ? target.spaceId : undefined)
    const rows: NonNullable<MoteChatDiagnosis['incoming']>['rows'] = []
    const runtimes = new Map<string, ReturnType<DurableIngressHost['inspectInputRuntime']>>()
    const generations = new Map<string, { row: MoteChatGenerationRow; intakeKeys: string[] }>()
    const readSources = targetConfirmed && conversationKind === 'group' && input.includeSource === true && !!owner.management
    for (const record of page.ingresses) {
      let preparation: NonNullable<MoteChatDiagnosis['incoming']>['rows'][number]['preparation'] = 'not-admitted'
      const admission = owner.store.admissionByIngress(record.ingressId)
      if (admission?.kind === 'main') preparation = sameMotePreferencesTarget(admission.target, target) ? 'ready' : 'other-route'
      else if (admission) {
        const retained = generations.get(admission.generationId), generation = retained?.row ?? owner.store.generation(admission.generationId)
        if (!generation) throw new AgentMuxError('The original private-chat preparation cannot be observed.', 'MOTE_CHAT_STORAGE_UNCONFIRMED')
        if (!sameMotePreferencesTarget(generation.generation.target, target)) preparation = 'other-route'
        else {
          preparation = generation.binding ? 'ready' : generation.dispatched ? 'creation-dispatched' : generation.prepared ? 'prepared' : 'reserved'
          const known = retained ?? { row: generation, intakeKeys: [] }
          known.intakeKeys.push(moteChatDiagnosisKey(target, record.ingressId)); generations.set(admission.generationId, known)
        }
      }
      let input: NonNullable<MoteChatDiagnosis['incoming']>['rows'][number]['input'] = {
        status: null, observation: record.input ? 'unavailable' : 'not-started',
        controlState: null, receiptObservation: null, waiting: null, waitObservation: null, preparationReason: null, failureCode: null, runtime: null
      }
      if (record.input && preparation !== 'other-route') {
        try {
          const observed = await ingress.inspect({ ingressId: record.ingressId })
          if (observed.ingress?.ingressId === record.ingressId && isDeepStrictEqual(observed.ingress.input, record.input)) {
            const receipt = observed.inputReceipt, waiting = receipt?.control.waiting
            input = { status: receipt?.status ?? null, observation: observed.observation,
              controlState: receipt?.control.state ?? null, receiptObservation: receipt?.observation ?? null,
              waiting: waiting ? { phase: waiting.phase, reason: waiting.reason, wake: waiting.wake } : null,
              waitObservation: receipt ? moteChatInputWaitObservation(receipt) : null,
              preparationReason: receipt ? moteChatPreparationReason(receipt) : null,
              failureCode: receipt ? moteChatInputFailureCode(receipt) : null, runtime: null }
            const claim = receipt?.admission?.admission
            const carrier = receipt?.status === 'launch-carried' && claim?.transport === 'launch' && claim.launch.outcome === 'launch-carried'
              ? claim.launch.receipt.run.runId : undefined
            if (carrier || receipt?.status === 'waiting' || receipt?.status === 'terminal-confirmed' || receipt?.status === 'admitted') {
              const key = JSON.stringify([record.input.hostId, record.input.author.authoritySource?.executionRuntimeId ?? null,
                record.input.agentSessionId, carrier ?? record.input.expectedRun.runId])
              let pending = runtimes.get(key)
              if (!pending) { pending = ingress.inspectInputRuntime(record.ingressId, carrier); runtimes.set(key, pending) }
              input.runtime = await pending
            }
          }
        } catch { /* The original saved input remains visible without claiming its Core outcome. */ }
      }
      const routeCode = preparation === 'other-route' ? undefined : owner.inputNoticeCode?.(record.ingressId)
      let reply: MoteChatDiagnosisReply | undefined
      if (conversationKind !== 'group' && admission?.kind === 'main' && preparation === 'ready' && record.state === 'claimed' && owner.management) {
        try { reply = owner.management.replyStatus(target, record.ingressId) }
        catch { reply = { state: 'unavailable' } }
      }
      const source = readSources && record.state === 'refused' && record.code === 'INGRESS_ACTOR_NOT_AUTHORIZED' &&
        preparation === 'not-admitted' && record.conversationKind === 'group' && record.group?.mote?.spaceId === target.spaceId &&
        sameConnectionApplication(record.actor.application, ref.application)
        ? { ingressId: record.ingressId, actor: record.actor, externalConversationId: record.externalConversationId,
          externalMessageId: record.externalMessageId, receivedAt: record.receivedAt ?? null } : undefined
      rows.push({ key: moteChatDiagnosisKey(target, record.ingressId), state: record.state,
        code: moteChatDiagnosisCode(record.code), codeRecorded: record.code !== undefined, ...(routeCode ? { noticeCode: routeCode } : {}),
        preparation, input, ...(reply === undefined ? {} : { reply }), ...(source === undefined ? {} : { source }) })
    }
    report.incoming = { rows, more: page.more }
    report.publications = await Promise.all([...generations.values()].map(generation => publication(target, generation.row, generation.intakeKeys, owner.connections)))
  } catch { report.issues.push('intake-unavailable') }
  return report
}
