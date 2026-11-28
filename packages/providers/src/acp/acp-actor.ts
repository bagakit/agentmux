import { randomUUID } from 'node:crypto'
import { createActorWire, type ActorIdentity } from './actor-wire.js'
import { isAbsolute } from 'node:path'
import { JSONRPCErrorException, type JSONRPCResponse } from 'json-rpc-2.0'
import { acpRecord, initializeAcp, launchAcp, type AcpWireServices } from './acp-process.js'
import { readAcpHandshake, type AcpV1VersionTwo } from './acp-probe.js'
import { parseAcpConfiguration, readAcpContextWindow, readAcpInteraction, readAcpUpdate } from './acp-events.js'
import { readAcpQuestionDecision, type AcpNativeQuestion, type AcpQuestionDecision } from './acp-questions.js'

export const ACP_ACTOR_TOKEN = 'AGENTMUX_ACP_ACTOR_TOKEN'
export const ACP_ACTOR_ID = 'AGENTMUX_ACP_ACTOR_ID'
export const ACP_ACTOR_LIFECYCLE = 'AGENTMUX_ACP_ACTOR_LIFECYCLE'

type ConfigurationCommand = { configId: string; value: string | boolean; expectedRevision: string; requestId: string }
type AgentConfigurationSnapshot = {
  revision: string
  options: NonNullable<ReturnType<typeof parseAcpConfiguration>>
}

type PromptImage = { dataBase64: string; mimeType: string }

type ActorRequest = { method: 'session.inspect' } |
  { method: 'configuration.inspect'; sessionId: string } |
  ({ method: 'configuration.set'; sessionId: string } & ConfigurationCommand) |
  { method: 'session.watch'; sessionId: string } |
  { method: 'permission.respond'; sessionId: string; requestId: string; decision: PermissionOutcome } |
  { method: 'question.respond'; sessionId: string; requestId: string; decision: AcpQuestionDecision } |
  { method: 'prompt.start'; sessionId: string; requestId: string; clientCorrelation?: string; prompt: string; images?: readonly PromptImage[] } |
  { method: 'prompt.steer'; sessionId: string; requestId: string; expectedTurnId: string; prompt: string; images?: readonly PromptImage[] } |
  { method: 'prompt.cancel'; sessionId: string; requestId: string }

type PermissionOutcome = { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' }
type ActorActivity = {
  type: 'activity'; operation: 'append'; activityId: string; kind: 'assistant_message' | 'tool_call'
  status: 'streaming' | 'complete' | 'failed'; title: string; content?: string
}
type NativeQuestionEvent = { type: 'question'; requestId: string; nativeToolCallId?: string; canDecline?: true; questions: AcpNativeQuestion['questions'] }
type ActorEvent = ActorActivity | NonNullable<ReturnType<typeof readAcpInteraction>> | NativeQuestionEvent |
  { type: 'configuration'; snapshot: AgentConfigurationSnapshot } |
  { type: 'context-window'; context: NonNullable<ReturnType<typeof readAcpContextWindow>> } |
  { type: 'prompt-ended'; requestId: string; clientCorrelation: string; endReason: 'failed' | 'interrupted' } |
  { type: 'permission-settled' | 'question-settled'; requestId: string } | { type: 'observation-gap' } |
  { type: 'status'; state: 'working' | 'done' | 'waiting' | 'error'; detail?: string }
type EventEnvelope = { event: ActorEvent; observedAt: number }
type PendingInteraction = {
  nativeId: string | number
  turnId?: string
  dispatch?: Promise<void>
  question?: AcpNativeQuestion
  record: EventEnvelope & { event: Extract<ActorEvent, { type: 'permission' | 'question' }> }
}

export type AcpActorPlan = { command: string; args: string[]; cwd: string; resumeSessionId?: string; expectedAgentName?: string }
type AcpActorOptions = {
  locateTranscript?: (sessionId: string) => string | undefined
  acceptsV1VersionTwo?: AcpV1VersionTwo
  isQuestionToolCall?: (id: string) => boolean
  readQuestion?: (method: string, params: unknown, originalSessionId: string) => AcpNativeQuestion | undefined
  clientCapabilities?: Record<string, unknown>
  steer?: (sessionId: string, text: string, images: readonly { type: 'image'; data: string; mimeType: string }[]) => {
    method: string; params: Record<string, unknown>
    receive(result: unknown): 'admitted' | 'not-applied' | 'unconfirmed'
  }
  observePostTurnActivity?: true
  observePromptEnds?: true
}
type AcpActorSnapshot = { state: 'initializing' } |
  { state: 'ready'; sessionId: string; promptImages: boolean; transcriptPath?: string; activePromptId?: string } |
  { state: 'authentication-required' | 'initialization-unconfirmed'; stage: 'launch' | 'initialize' | 'session/new' | 'session/load' | 'session/resume' }

type StopReason = 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled'
type TurnResult = { state: 'stopped'; stopReason: StopReason } | { state: 'refused'; rpcCode: number } | { state: 'unconfirmed' }
const stopReasons = new Set<unknown>(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled'])
const observationItems = 200
type ActorTurn = {
  requestId: string
  written: Promise<void>
  completion: Promise<TurnResult>
  result?: TurnResult
  cancel?: Promise<void>
  assistantItems: Set<string>
  incompleteItems: Set<string>
}

export function createAcpActor(services: AcpWireServices & {
  AgentMuxError: new (message: string, code: string, detail?: string,
    controlFailure?: { disposition: 'not_applied'; confirmedInputBytes: 0 }) => Error
}) {
  const { AgentMuxError } = services
  const unavailable = () => new AgentMuxError('The original ACP actor could not be observed.', 'AGENT_ACP_ACTOR_UNCONFIRMED')

  const wire = createActorWire(services, unavailable)

  function observeAcpActor(identity: ActorIdentity, token: string, sessionId: string,
    receive: (event: ActorEvent, observedAt: number) => void, lost: (error: Error) => void): () => void {
    return wire.connect(identity, token, { method: 'session.watch', sessionId }, true, result => {
      const record = acpRecord(result.record)
      if (result.state !== 'observation' || !acpRecord(record?.event) || typeof record?.observedAt !== 'number') throw unavailable()
      receive(record.event as ActorEvent, record.observedAt)
    }, lost)
  }

  async function respondAcpPermission(identity: ActorIdentity, token: string, sessionId: string,
    requestId: string, decision: PermissionOutcome, signal: AbortSignal): Promise<void> {
    const result = await wire.call(identity, token, { method: 'permission.respond', sessionId, requestId, decision }, signal)
    if (result.state !== 'permission-settled' || result.requestId !== requestId) throw new AgentMuxError(
      'The original ACP permission and its offered decision could not be confirmed.', 'UNKNOWN_AGENT_INTERACTION')
  }

  async function respondAcpQuestion(identity: ActorIdentity, token: string, sessionId: string,
    requestId: string, decision: AcpQuestionDecision, signal: AbortSignal): Promise<void> {
    const result = await wire.call(identity, token, { method: 'question.respond', sessionId, requestId, decision }, signal)
    if (result.state !== 'question-settled' || result.requestId !== requestId) throw new AgentMuxError(
      'The original ACP question and its offered response could not be confirmed.', 'UNKNOWN_AGENT_INTERACTION')
  }

  async function readAcpConfiguration(identity: ActorIdentity, token: string, sessionId: string, signal: AbortSignal) {
    const result = await wire.call(identity, token, { method: 'configuration.inspect', sessionId }, signal)
    if (result.state !== 'configuration') throw unavailable()
    return result.snapshot as AgentConfigurationSnapshot | null
  }

  async function setAcpConfiguration(identity: ActorIdentity, token: string, sessionId: string, request: ConfigurationCommand, signal: AbortSignal) {
    const result = await wire.call(identity, token, { method: 'configuration.set', sessionId, ...request }, signal)
    if (result.state === 'not-applied') throw new AgentMuxError('The original ACP choice or configuration revision changed.',
      'AGENT_CONFIGURATION_CHANGED', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
    if (result.state !== 'configuration' || result.requestId !== request.requestId || !result.snapshot) throw unavailable()
    return result.snapshot as AgentConfigurationSnapshot
  }

  async function inspectAcpActor(identity: ActorIdentity, token: string, signal: AbortSignal): Promise<AcpActorSnapshot> {
    const result = await wire.call(identity, token, { method: 'session.inspect' }, signal)
    if (result.state === 'initializing') return { state: 'initializing' }
    if (result.state === 'ready' && typeof result.sessionId === 'string' && result.sessionId.trim()) {
      if (result.activePromptId !== undefined && typeof result.activePromptId !== 'string') throw unavailable()
      const transcriptPath = typeof result.transcriptPath === 'string' && isAbsolute(result.transcriptPath) ? result.transcriptPath : undefined
      return { state: 'ready', sessionId: result.sessionId, promptImages: result.promptImages === true,
        ...(transcriptPath === undefined ? {} : { transcriptPath }),
        ...(result.activePromptId === undefined ? {} : { activePromptId: result.activePromptId }) }
    }
    if ((result.state === 'initialization-unconfirmed' || result.state === 'authentication-required') &&
      (result.stage === 'launch' || result.stage === 'initialize' || result.stage === 'session/new' ||
        result.stage === 'session/load' || result.stage === 'session/resume')) return { state: result.state, stage: result.stage }
    throw unavailable()
  }

  async function submitAcpPrompt(identity: ActorIdentity, token: string, command: Omit<Extract<ActorRequest, { method: 'prompt.start' }>, 'method'>, signal: AbortSignal) {
    const result = await wire.call(identity, token, { method: 'prompt.start', ...command }, signal)
    if (result.state === 'accepted' && result.requestId === command.requestId) return { outcome: 'admitted' as const, requestId: command.requestId }
    if (result.state === 'busy' || result.state === 'not-applied') return { outcome: 'not-applied' as const, errorCode: result.state === 'busy' ? -32003 : -32602 }
    throw unavailable()
  }

  async function steerAcpPrompt(identity: ActorIdentity, token: string, command: Omit<Extract<ActorRequest, { method: 'prompt.steer' }>, 'method'>, signal: AbortSignal) {
    const result = await wire.call(identity, token, { method: 'prompt.steer', ...command }, signal)
    if (result.state === 'admitted' && result.requestId === command.requestId && result.turnId === command.expectedTurnId)
      return { outcome: 'admitted' as const, turnId: command.expectedTurnId }
    if (result.state === 'not-applied') return { outcome: 'not-applied' as const, errorCode: -32602 }
    throw unavailable()
  }

  async function cancelAcpPrompt(identity: ActorIdentity, token: string, command: Omit<Extract<ActorRequest, { method: 'prompt.cancel' }>, 'method'>, signal: AbortSignal) {
    const result = await wire.call(identity, token, { method: 'prompt.cancel', ...command }, signal)
    if (result.state !== 'stopped' || result.stopReason !== 'cancelled' || result.requestId !== command.requestId) {
      throw new AgentMuxError('The original ACP turn did not confirm cancellation. Its Session and Run are retained.', 'AGENT_ACP_CANCEL_UNCONFIRMED')
    }
    return { kind: 'acp-prompt-cancelled' as const, requestId: command.requestId, observedAt: Date.now() }
  }

  async function runAcpActor(plan: AcpActorPlan, options: AcpActorOptions = {}): Promise<number> {
    const token = process.env[ACP_ACTOR_TOKEN], actorId = process.env[ACP_ACTOR_ID], lifecycleOperationId = process.env[ACP_ACTOR_LIFECYCLE]
    if (!token || !/^[a-f0-9]{64}$/u.test(token) || !actorId || !lifecycleOperationId) throw unavailable()
    const identity = { actorId, lifecycleOperationId, processId: process.pid }
    let snapshot: AcpActorSnapshot = { state: 'initializing' }
    let native: ReturnType<typeof launchAcp> | undefined
    let turn: ActorTurn | undefined
    const watches = new Set<(record: EventEnvelope) => void>()
    const observations = new Map<string, EventEnvelope & { bytes: number }>()
    const toolActivityIds = options.observePostTurnActivity ? new Map<string, string>() : undefined
    const pending = new Map<string, PendingInteraction>()
    const nativeRequests = new Set<string | number>()
    const settledInteractions = new Map<string, EventEnvelope>()
    const promptEnds = options.observePromptEnds ? new Map<string, EventEnvelope>() : undefined
    let observationBytes = 0
    let observationGap: EventEnvelope | undefined
    const recordGap = (): void => {
      if (observationGap) return
      observationGap = { event: { type: 'observation-gap' }, observedAt: Date.now() }
      for (const watch of watches) watch(observationGap)
    }
    const stream = (key: string, event: Extract<ActorEvent, { type: 'activity' }>): void => {
      const record = { event, observedAt: Date.now(), bytes: Buffer.byteLength(JSON.stringify(event)) }
      if (record.bytes > 120 * 1024) { recordGap(); return }
      observationBytes += record.bytes - (observations.get(key)?.bytes ?? 0)
      observations.set(key, record)
      while (observations.size > observationItems || observationBytes > 2 * 1024 * 1024) {
        const [first, removed] = observations.entries().next().value!
        observations.delete(first)
        observationBytes -= removed.bytes
        turn?.assistantItems.delete(first)
        recordGap()
      }
      for (const watch of watches) watch(record)
    }
    let status: EventEnvelope | undefined
    const observeStatus = (state: 'working' | 'done' | 'waiting' | 'error', detail?: string) => {
      if (status?.event.type === 'status' && status.event.state === state && status.event.detail === detail) return
      status = { event: { type: 'status', state, ...(detail === undefined ? {} : { detail }) }, observedAt: Date.now() }
      for (const watch of watches) watch(status)
    }
    const answer = async (item: PendingInteraction, result: unknown): Promise<void> => {
      if (!item.dispatch) {
        item.dispatch = native!.respond(item.nativeId, result).then(() => {
          const requestId = item.record.event.requestId
          pending.delete(requestId)
          nativeRequests.delete(item.nativeId)
          const type = item.question ? 'question-settled' : 'permission-settled'
          const record: EventEnvelope = { event: { type, requestId }, observedAt: Date.now() }
          settledInteractions.set(requestId, record)
          if (settledInteractions.size > 200) settledInteractions.delete(settledInteractions.keys().next().value!)
          for (const watch of watches) watch(record)
        })
      }
      return await item.dispatch
    }
    const answerPermission = (item: PendingInteraction, outcome: PermissionOutcome) => answer(item, { outcome })
    const cancelInteraction = (item: PendingInteraction) => item.question
      ? answer(item, item.question.encode({ outcome: 'cancelled' }))
      : answerPermission(item, { outcome: 'cancelled' })
    const publishInteraction = (item: PendingInteraction) => {
      pending.set(item.record.event.requestId, item)
      nativeRequests.add(item.nativeId)
      if (item.turnId !== undefined && turn?.cancel) void cancelInteraction(item).catch(() => {})
      else for (const watch of watches) watch(item.record)
    }
    let configuration: AgentConfigurationSnapshot | null = null
    let configurationEvent: EventEnvelope | undefined
    let contextWindowEvent: (EventEnvelope & { event: Extract<ActorEvent, { type: 'context-window' }> }) | undefined
    let settingConfiguration = false
    const observeConfiguration = (next: AgentConfigurationSnapshot): void => {
      configuration = next
      configurationEvent = { event: { type: 'configuration', snapshot: next }, observedAt: Date.now() }
      for (const watch of watches) watch(configurationEvent)
    }
    const onNativeFrame = ({ method, params, id }: { method: string; params: unknown; id?: string | number | null }): boolean => {
      if (snapshot.state !== 'ready') return false
      if (method === 'session/update' && id === undefined) {
        const session = acpRecord(params), update = acpRecord(session?.update)
        if (session?.sessionId === snapshot.sessionId && update?.sessionUpdate === 'usage_update') {
          const context = readAcpContextWindow(update)
          const previous = contextWindowEvent?.event.context
          if (context && (previous?.usedTokens !== context.usedTokens || previous.capacityTokens !== context.capacityTokens)) {
            contextWindowEvent = { event: { type: 'context-window', context }, observedAt: Date.now() }
            for (const watch of watches) watch(contextWindowEvent)
          }
          return true
        }
        if (session?.sessionId === snapshot.sessionId && update?.sessionUpdate === 'config_option_update') {
          const options = parseAcpConfiguration(update.configOptions)
          if (options) observeConfiguration({ revision: randomUUID(), options })
          return true
        }
      }
      if (id !== undefined && id !== null && options.readQuestion) {
        if (nativeRequests.has(id)) return true
        const question = options.readQuestion(method, params, snapshot.sessionId)
        if (question) {
          const { questions, nativeToolCallId, canDecline } = question
          const event: NativeQuestionEvent = { type: 'question', requestId: randomUUID(), questions,
            ...(nativeToolCallId === undefined ? {} : { nativeToolCallId }), ...(canDecline ? { canDecline } : {}) }
          if (Buffer.byteLength(JSON.stringify(event)) > 120 * 1024) return false
          publishInteraction({ nativeId: id, question, ...(turn && !turn.result ? { turnId: turn.requestId } : {}),
            record: { event, observedAt: Date.now() } })
          return true
        }
      }
      if (!turn || turn.result && !options.observePostTurnActivity) return false
      const postTurn = turn.result !== undefined
      if (method === 'session/request_permission' && id !== undefined && id !== null) {
        if (nativeRequests.has(id)) return true
        const event = readAcpInteraction(params, snapshot.sessionId, randomUUID(), options.isQuestionToolCall)
        if (!event) return false
        if (Buffer.byteLength(JSON.stringify(event)) > 120 * 1024) return false
        publishInteraction({ nativeId: id, ...(postTurn ? {} : { turnId: turn.requestId }), record: { event, observedAt: Date.now() } })
        return true
      }
      if (method !== 'session/update' || id !== undefined) return false
      const update = readAcpUpdate(params, snapshot.sessionId)
      if (!update) return true
      if (update.kind === 'tool-activity') {
        const event = update.event
        const scopedId = JSON.stringify([turn.requestId, event.activityId])
        if (event.operation === 'append') {
          stream(scopedId, { ...event, activityId: scopedId })
          if (toolActivityIds && observations.has(scopedId)) {
            toolActivityIds.delete(event.activityId)
            toolActivityIds.set(event.activityId, scopedId)
            if (toolActivityIds.size > observationItems) toolActivityIds.delete(toolActivityIds.keys().next().value!)
          }
        } else {
          const activityId = toolActivityIds?.get(event.activityId) ?? scopedId
          const previous = observations.get(activityId)?.event
          if (previous?.type === 'activity' && previous.operation === 'append') stream(activityId,
            { ...previous, ...event, operation: 'append', activityId })
        }
        if (!postTurn) observeStatus('working')
      } else {
        if (!postTurn) observeStatus('working')
        const activityId = JSON.stringify([turn.requestId, postTurn ? 'background-assistant' : 'assistant', update.messageId ?? null])
        const previous = observations.get(activityId)?.event
        const content = (previous?.type === 'activity' && previous.operation === 'append' ? previous.content ?? '' : '') + update.text
        if (!turn.incompleteItems.has(activityId)) {
          if (Buffer.byteLength(content) > 96 * 1024) { turn.incompleteItems.add(activityId); recordGap() }
          else {
            if (!postTurn) turn.assistantItems.add(activityId)
            stream(activityId, { type: 'activity', operation: 'append', activityId, kind: 'assistant_message', title: 'Assistant', status: 'streaming', content })
          }
        }
      }
      return true
    }
    const apply = async (command: Record<string, unknown>): Promise<unknown> => {
      if (command.method === 'session.inspect') return snapshot.state === 'ready' && turn && !turn.result
        ? { ...snapshot, activePromptId: turn.requestId } : snapshot
      if (snapshot.state !== 'ready' || !native || command.sessionId !== snapshot.sessionId) return { state: 'not-applied' }
      if (command.method === 'configuration.inspect') return { state: 'configuration', snapshot: configuration }
      if (typeof command.requestId !== 'string') return { state: 'not-applied' }
      const { requestId, sessionId } = { requestId: command.requestId, sessionId: snapshot.sessionId }
      if (command.method === 'configuration.set') {
        const original = configuration
        const option = original?.options.find(option => option.id === command.configId)
        if (settingConfiguration || !original || original.revision !== command.expectedRevision || !option ||
            !(option.type === 'select' ? option.choices.some(choice => choice.value === command.value) : typeof command.value === 'boolean')) return { state: 'not-applied' }
        settingConfiguration = true
        try {
          const response = await native.requestWithId(requestId, 'session/set_config_option', { sessionId, configId: option.id, value: command.value,
            ...(option.type === 'boolean' ? { type: 'boolean' } : {}) })
          const result = acpRecord(response.result)
          const options = result && parseAcpConfiguration(result.configOptions)
          if (!options || options.find(current => current.id === option.id)?.currentValue !== command.value ||
              result.sessionId !== undefined && result.sessionId !== sessionId) return { state: 'unconfirmed' }
          const confirmed = { revision: randomUUID(), options }
          // Another original complete notification may arrive while this response is pending.
          if (configuration === original) observeConfiguration(confirmed)
          return { state: 'configuration', snapshot: confirmed, requestId }
        } finally { settingConfiguration = false }
      }
      if (command.method === 'permission.respond' || command.method === 'question.respond') {
        const item = pending.get(requestId)
        if (!item || item.dispatch || (item.turnId !== undefined && turn?.requestId !== item.turnId)) return { state: 'not-applied' }
        if (command.method === 'question.respond') {
          if (!item.question) return { state: 'not-applied' }
          const decision = readAcpQuestionDecision(command.decision, item.question)
          const result = decision && item.question.encode(decision)
          if (result === undefined) return { state: 'not-applied' }
          await answer(item, result)
          return { state: 'question-settled', requestId }
        }
        const event = item.record.event
        if ('questions' in event) return { state: 'not-applied' }
        const decision = acpRecord(command.decision)
        if (decision?.outcome === 'cancelled') await answerPermission(item, { outcome: 'cancelled' })
        else {
          const optionId = decision?.optionId
          if (decision?.outcome !== 'selected' || typeof optionId !== 'string' ||
              !event.options.some(option => option.id === optionId)) return { state: 'not-applied' }
          await answerPermission(item, { outcome: 'selected', optionId })
        }
        return { state: 'permission-settled', requestId }
      }
      if (!/^acp-prompt-[a-f0-9]{64}$/u.test(requestId)) return { state: 'not-applied' }
      if (command.method === 'prompt.cancel') {
        if (!turn || turn.requestId !== requestId) return { state: 'not-applied' }
        const original = turn
        if (!original.result) {
          // The notification alone is no completion. Wait only for the matching prompt response.
          original.cancel ??= (async () => {
            await native!.cancel(sessionId)
            for (const item of pending.values()) if (item.turnId === original.requestId) await cancelInteraction(item)
          })()
          await original.cancel
        }
        return { ...await original.completion, requestId }
      }
      if (command.method !== 'prompt.start' && command.method !== 'prompt.steer' ||
          typeof command.prompt !== 'string' || !command.prompt.trim()) return { state: 'not-applied' }
      const images = command.images ?? []
      if (!Array.isArray(images) || images.length && !snapshot.promptImages || images.some(image =>
        typeof image?.dataBase64 !== 'string' || image.dataBase64.length === 0 || typeof image.mimeType !== 'string' || !image.mimeType.startsWith('image/'))) return { state: 'not-applied' }
      const imageBlocks = images.map(image => ({ type: 'image' as const, data: image.dataBase64, mimeType: image.mimeType }))
      if (command.method === 'prompt.steer') {
        if (!options.steer || !turn || turn.result || turn.cancel || pending.size || turn.requestId !== command.expectedTurnId ||
            requestId === turn.requestId) return { state: 'not-applied' }
        const target = turn.requestId
        const invoke = options.steer(sessionId, command.prompt, imageBlocks)
        const response = await native.requestWithId(requestId, invoke.method, invoke.params)
        const state = response.error
          ? [-32601, -32602].includes(response.error.code) ? 'not-applied' : 'unconfirmed'
          : invoke.receive(response.result)
        return { state, requestId, turnId: target }
      }
      if (turn?.requestId === requestId) {
        await turn.written
        return { state: 'accepted', requestId }
      }
      if (turn && (!turn.result || turn.result.state === 'unconfirmed') || pending.size) return { state: 'busy' }
      const prompt = [{ type: 'text', text: command.prompt }, ...imageBlocks]
      const { clientCorrelation } = command
      const settle = (response?: JSONRPCResponse): TurnResult => {
        if (next.result) return next.result
        const reason = acpRecord(response?.result)?.stopReason
        const result: TurnResult = response?.error ? { state: 'refused', rpcCode: response.error.code }
          : stopReasons.has(reason) ? { state: 'stopped', stopReason: reason as StopReason } : { state: 'unconfirmed' }
        next.result = result
        const stopReason = result.state === 'stopped' ? result.stopReason : undefined
        const endReason = result.state === 'refused' || stopReason === 'refusal' ? 'failed'
          : stopReason === 'cancelled' ? 'interrupted' : undefined
        if (promptEnds && endReason && typeof clientCorrelation === 'string' && clientCorrelation.length <= 8192) {
          const record: EventEnvelope = { event: { type: 'prompt-ended', requestId, clientCorrelation, endReason }, observedAt: Date.now() }
          promptEnds.set(requestId, record)
          if (promptEnds.size > observationItems) {
            promptEnds.delete(promptEnds.keys().next().value!)
            recordGap()
          }
          for (const watch of watches) watch(record)
        }
        if (result.state !== 'unconfirmed') {
          const finished = endReason === 'failed' ? 'failed' : 'complete'
          for (const key of next.assistantItems) {
            const event = observations.get(key)?.event
            if (event?.type === 'activity' && event.operation === 'append' && !next.incompleteItems.has(key)) {
              stream(key, { ...event, status: finished })
            }
          }
        }
        if (result.state === 'stopped') {
          observeStatus(result.stopReason === 'end_turn' ? 'done' : result.stopReason === 'refusal' ? 'error' : 'waiting', result.stopReason)
        } else observeStatus('error', result.state === 'refused'
          ? `The original ACP prompt returned JSON-RPC error ${result.rpcCode}.`
          : 'ACP prompt completion is unconfirmed.')
        return result
      }
      const dispatch = native.dispatchWithId(requestId, 'session/prompt', { sessionId, prompt }, settle)
      const completion = dispatch.response.then(() => settle(), () => settle())
      const next: ActorTurn = { requestId, written: dispatch.written, completion, assistantItems: new Set(), incompleteItems: new Set() }
      turn = next
      await next.written
      return { state: 'accepted', requestId }
    }
    const closeWire = await wire.listen(identity, token, {
      apply,
      watch(command, publish) {
        if (command.method !== 'session.watch' || snapshot.state !== 'ready' || command.sessionId !== snapshot.sessionId) return
        const send = (record: EventEnvelope) => publish({ state: 'observation', record })
        watches.add(send)
        for (const record of observations.values()) send(record)
        for (const record of settledInteractions.values()) send(record)
        if (promptEnds) for (const record of promptEnds.values()) send(record)
        for (const item of pending.values()) send(item.record)
        if (observationGap) send(observationGap)
        if (status) send(status)
        if (configurationEvent) send(configurationEvent)
        if (contextWindowEvent) send(contextWindowEvent)
        return () => { watches.delete(send) }
      }
    })
    try {
      const { [ACP_ACTOR_TOKEN]: _token, [ACP_ACTOR_ID]: _actor, [ACP_ACTOR_LIFECYCLE]: _operation,
        AGENTMUX_HOOK_TOKEN: _hookToken, AGENTMUX_HOOK_URL: _hookUrl, ...env } = process.env
      const child = native = launchAcp(services, { command: plan.command, args: plan.args, cwd: plan.cwd, env, onNativeFrame })
      const stop = () => { void child.close().catch(() => {}) }
      process.on('SIGTERM', stop)
      process.on('SIGINT', stop)
      let stage: Extract<AcpActorSnapshot, { stage: string }>['stage'] = 'launch'
      const initialize = async () => {
        try {
          await child.ready
          stage = 'initialize'
          const handshake = readAcpHandshake(await initializeAcp(child, undefined,
            { session: { configOptions: { boolean: {} } }, ...options.clientCapabilities }),
            options.acceptsV1VersionTwo, plan.expectedAgentName)
          const params = { cwd: plan.cwd, mcpServers: [] }
          const ready = (sessionId: string): AcpActorSnapshot => {
            const transcriptPath = options.locateTranscript?.(sessionId)
            return { state: 'ready', sessionId, promptImages: handshake.prompt.image, ...(transcriptPath === undefined ? {} : { transcriptPath }) }
          }
          if (plan.resumeSessionId !== undefined) {
            stage = handshake.sessions.resume ? 'session/resume' : 'session/load'
            if (!handshake.sessions.resume && !handshake.sessions.load) throw unavailable()
            const result = acpRecord(await child.request(stage, { ...params, sessionId: plan.resumeSessionId }))
            if (!result || result.sessionId !== undefined && result.sessionId !== plan.resumeSessionId) throw unavailable()
            snapshot = ready(plan.resumeSessionId)
            const options = parseAcpConfiguration(result.configOptions)
            if (options) observeConfiguration({ revision: randomUUID(), options })
          } else {
            stage = 'session/new'
            const result = acpRecord(await child.request(stage, params))
            if (typeof result?.sessionId !== 'string' || result.sessionId.trim().length === 0) throw unavailable()
            snapshot = ready(result.sessionId)
            const options = parseAcpConfiguration(result.configOptions)
            if (options) observeConfiguration({ revision: randomUUID(), options })
          }
        } catch (error) {
          snapshot = { state: error instanceof JSONRPCErrorException && error.code === -32000 ? 'authentication-required' : 'initialization-unconfirmed', stage }
        }
      }
      try {
        void initialize()
        const end = await child.closed
        return end.code ?? 1
      } finally {
        process.off('SIGTERM', stop)
        process.off('SIGINT', stop)
      }
    } finally {
      await closeWire()
    }
  }
  return { inspect: inspectAcpActor, submitPrompt: submitAcpPrompt, steerPrompt: steerAcpPrompt, cancelPrompt: cancelAcpPrompt, observe: observeAcpActor,
    respondPermission: respondAcpPermission, respondQuestion: respondAcpQuestion, readConfiguration: readAcpConfiguration,
    setConfiguration: setAcpConfiguration, run: runAcpActor }
}
