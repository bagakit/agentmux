import { createHash, randomUUID } from 'node:crypto'
import type { ActorIdentity, createActorWire } from '../acp/actor-wire.js'
import { launchPiRpc, matchesPiSessionFile, parsePiDialog, parsePiSession, piConfiguration, piConfigurationCommand, piDialogResponse, piRecord,
  type PiDialog, type PiDialogAnswer, type PiRpcLocatorServices, type PiRpcSession, type PiRpcWireServices } from './rpc.js'

export type PiRpcActorPlan = {
  command: string; args: string[]; cwd: string; resume?: { sessionId: string; sessionFile: string }
}
type ActorActivity = {
  type: 'activity'; operation: 'append'; activityId: string; kind: 'assistant_message' | 'tool_call'
  status: 'streaming' | 'complete' | 'failed'; title: string; content?: string; toolName?: string
}
type ActorEvent = {
  event: ActorActivity | ReturnType<typeof question> |
    { type: 'native-session'; sessionId: string; transcriptPath: string } |
    { type: 'question-settled'; requestId: string } | { type: 'observation-gap' } |
    { type: 'status'; state: 'working' | 'done' | 'waiting' | 'error'; detail?: string }
  observedAt: number
}
type Activity = ActorEvent & { bytes: number }
type PendingDialog = { native: PiDialog; record: ActorEvent; expiresAt?: number; timer?: ReturnType<typeof setTimeout>; writing?: true }
type Turn = { requestId: string; digest: string; admission: Promise<Record<string, unknown>>;
  submitted?: true; settled?: { aborted: boolean }; failed?: boolean; released?: boolean; abort?: Promise<Record<string, unknown>> }

const transcriptOf = (state: PiRpcSession) => state.sessionFile ? { sessionId: state.sessionId, sessionFile: state.sessionFile } : undefined

/** Native extension UI writes have no command response. Qualify the decision before writing the original id. */
function readAnswer(value: unknown, questionId: string): PiDialogAnswer | undefined {
  const decision = piRecord(value)
  if (decision?.outcome === 'cancelled') return { outcome: 'cancelled' }
  if (decision?.outcome !== 'answered' || !Array.isArray(decision.answers) || decision.answers.length !== 1) return
  const answer = piRecord(decision.answers[0])
  if (answer?.questionId !== questionId) return
  if (typeof answer.optionId === 'string' && answer.text === undefined) return { outcome: 'selected', optionId: answer.optionId }
  if (typeof answer.text === 'string' && answer.optionId === undefined) return { outcome: 'text', text: answer.text }
}

function question(dialog: PiDialog, requestId: string) {
  const title = dialog.title || 'Pi extension question'
  return { type: 'question' as const, requestId, questions: [{ id: requestId, title,
    prompt: dialog.method === 'confirm' ? dialog.message || title : title,
    options: dialog.method === 'select' ? dialog.options.map((label, index) => ({ id: String(index), label }))
      : dialog.method === 'confirm' ? [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] : [],
    ...(dialog.method === 'input' || dialog.method === 'editor' ? { acceptsText: true as const } : {}),
    ...(dialog.method === 'input' && dialog.placeholder !== undefined ? { textPlaceholder: dialog.placeholder } : {}),
    ...(dialog.method === 'editor' && dialog.prefill !== undefined ? { textInitialValue: dialog.prefill } : {}) }] }
}

export async function runPiRpcActor(plan: PiRpcActorPlan, execution: {
  identity: ActorIdentity; token: string; env: NodeJS.ProcessEnv
}, services: PiRpcLocatorServices & PiRpcWireServices & {
  wire: Pick<ReturnType<typeof createActorWire>, 'listen'>
  piRpcUnavailable(): Error
}): Promise<number> {
  const { identity, token, env } = execution
  const { wire, piRpcUnavailable } = services

  let native: ReturnType<typeof launchPiRpc> | undefined
  let binding: PiRpcSession | undefined
  let stateRead: Promise<PiRpcSession | undefined> | undefined
  let transcriptPath: string | undefined
  let turn: Turn | undefined
  let settingConfiguration = false
  let serial = 0
  const lifetime = new AbortController()
  const watches = new Set<(event: ActorEvent) => void>()
  const pending = new Map<string, PendingDialog>()
  const nativeDialogs = new Map<string, string>()
  const settlements = new Map<string, ActorEvent>()
  const activity = new Map<string, Activity>()
  let activityBytes = 0
  let status: ActorEvent | undefined, gap: ActorEvent | undefined

  const publish = (record: ActorEvent) => {
    for (const watch of watches) watch(record)
  }
  const recordGap = () => {
    if (gap) return
    gap = { event: { type: 'observation-gap' }, observedAt: Date.now() }
    publish(gap)
  }
  const observeStatus = (state: 'working' | 'done' | 'waiting' | 'error', detail?: string) => {
    if (status?.event.type === 'status' && status.event.state === state && status.event.detail === detail) return
    status = { event: { type: 'status', state, ...(detail === undefined ? {} : { detail }) }, observedAt: Date.now() }
    publish(status)
  }
  const recordActivity = (event: ActorActivity) => {
    const bytes = Buffer.byteLength(JSON.stringify(event))
    if (bytes > 120 * 1024) { recordGap(); return }
    const record = { event, bytes, observedAt: Date.now() }
    activityBytes += bytes - (activity.get(event.activityId)?.bytes ?? 0)
    activity.set(event.activityId, record)
    while (activity.size > 200 || activityBytes > 2 * 1024 * 1024) {
      const [key, old] = activity.entries().next().value!
      activity.delete(key)
      activityBytes -= old.bytes
      recordGap()
    }
    publish(record)
  }
  const settleDialog = (dialog: PendingDialog, requestId: string) => {
    clearTimeout(dialog.timer)
    pending.delete(requestId)
    const settlement = { event: { type: 'question-settled' as const, requestId }, observedAt: Date.now() }
    settlements.set(requestId, settlement)
    if (settlements.size > 200) {
      const oldest = settlements.keys().next().value!
      settlements.delete(oldest)
      for (const [id, previous] of nativeDialogs) if (previous === oldest) { nativeDialogs.delete(id); break }
    }
    publish(settlement)
  }
  const readState = async (): Promise<PiRpcSession | undefined> => {
    if (!native) return
    if (stateRead) return await stateRead
    const source = native
    stateRead = (async () => {
      try {
        const result = await source.request('get_state', {}, AbortSignal.any([lifetime.signal, AbortSignal.timeout(4_000)]))
        const state = result.success ? parsePiSession(result.data, services) : undefined
        if (!state) return
        const original = plan.resume ?? binding
        if (original && (state.sessionId !== original.sessionId || state.sessionFile !== original.sessionFile)) return
        binding = state
        const file = transcriptOf(state)
        if (!transcriptPath && file && await matchesPiSessionFile(file, plan.cwd)) {
          transcriptPath = file.sessionFile
          publish({ event: { type: 'native-session', sessionId: state.sessionId, transcriptPath }, observedAt: Date.now() })
        }
        if (plan.resume && !transcriptPath) return
        return state
      } catch { return }
    })().finally(() => { stateRead = undefined })
    return await stateRead
  }

  const onRecord = (value: Readonly<Record<string, unknown>>) => {
    const dialog = parsePiDialog(value)
    if (dialog && !nativeDialogs.has(dialog.id)) {
      const requestId = randomUUID()
      const record = { event: question(dialog, requestId), observedAt: Date.now() }
      if (Buffer.byteLength(JSON.stringify(record)) > 120 * 1024) { recordGap(); return }
      const item: PendingDialog = { native: dialog, record }
      if (dialog.timeout) {
        item.expiresAt = record.observedAt + dialog.timeout
        // Pi may time out first. No response is inferred from the timeout itself.
        item.timer = setTimeout(() => { if (!item.writing) settleDialog(item, requestId) }, Math.min(dialog.timeout, 2 ** 31 - 1))
        item.timer.unref()
      }
      pending.set(requestId, item)
      nativeDialogs.set(dialog.id, requestId)
      if (binding) publish(record)
      return
    }
    switch (value.type) {
      case 'agent_start':
        if (turn?.submitted) turn.failed = false
        observeStatus('working')
        return
      case 'message_end': {
        const message = piRecord(value.message)
        if (message?.role !== 'assistant') return
        const failed = message.stopReason === 'error'
        if (turn?.submitted) turn.failed = failed
        const content = Array.isArray(message.content) ? message.content.map(piRecord)
          .flatMap(block => block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('') : ''
        if (content) recordActivity({ type: 'activity', operation: 'append', activityId: `message-${++serial}`,
          kind: 'assistant_message', title: 'Assistant', status: failed ? 'failed' : 'complete', content })
        return
      }
      case 'tool_execution_start':
      case 'tool_execution_end': {
        if (typeof value.toolCallId !== 'string' || typeof value.toolName !== 'string' || !value.toolName) return
        const activityId = `tool-${value.toolCallId}`
        recordActivity({ type: 'activity', operation: 'append', activityId, kind: 'tool_call', title: value.toolName,
          toolName: value.toolName, status: value.type === 'tool_execution_start' ? 'streaming' : value.isError === true ? 'failed' : 'complete' })
        return
      }
      case 'agent_settled': {
        if (typeof value.aborted !== 'boolean') { recordGap(); return }
        if (turn?.submitted && !turn.settled && !turn.released) turn.settled = { aborted: value.aborted }
        observeStatus(value.aborted ? 'waiting' : turn?.submitted && turn.failed ? 'error' : 'done')
        void readState()
        return
      }
    }
  }

  const watchState = async () => {
    const state = await readState()
    if (!state) return { state: native ? 'unconfirmed' : 'initializing' }
    return { state: 'ready', sessionId: state.sessionId, transcriptPath, promptImages: state.promptImages,
      busy: state.busy || Boolean(turn && !turn.settled && !turn.released), activePromptId: turn?.submitted && !turn.settled && !turn.released ? turn.requestId : undefined }
  }
  const readConfiguration = async (sessionId: string) => {
    const source = native
    const state = await readState()
    if (!state || state.sessionId !== sessionId || !source) throw piRpcUnavailable()
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(4_000)])
    const [models, levels] = await Promise.allSettled([
      state.model ? source.request('get_available_models', {}, signal) : undefined,
      state.thinkingLevel ? source.request('get_available_thinking_levels', {}, signal) : undefined
    ])
    const latest = await readState()
    if (latest?.sessionId !== sessionId || latest.model?.id !== state.model?.id || latest.model?.provider !== state.model?.provider ||
        latest.thinkingLevel !== state.thinkingLevel) throw piRpcUnavailable()
    return piConfiguration(latest, models.status === 'fulfilled' && models.value?.success ? models.value.data?.models : undefined,
      levels.status === 'fulfilled' && levels.value?.success ? levels.value.data?.levels : undefined)
  }
  const apply = async (command: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (command.method === 'session.inspect') return await watchState()
    if (!native || !binding || command.sessionId !== binding.sessionId) return { state: 'not-applied' }
    const { sessionId } = binding
    if (command.method === 'configuration.inspect') return { state: 'configuration', snapshot: await readConfiguration(sessionId) }
    const { requestId } = command
    if (typeof requestId !== 'string') return { state: 'not-applied' }
    if (command.method === 'configuration.set') {
      if (settingConfiguration || typeof command.configId !== 'string' || typeof command.value !== 'string') return { state: 'not-applied' }
      settingConfiguration = true
      try {
        const before = await readConfiguration(sessionId)
        const option = before?.options.find(item => item.id === command.configId)
        if (before?.revision !== command.expectedRevision || option?.type !== 'select' || !option.choices.some(choice => choice.value === command.value)) {
          return { state: 'not-applied' }
        }
        const update = piConfigurationCommand(command.configId, command.value)
        if (!update) return { state: 'not-applied' }
        const response = await native.request(update.command, update.fields, lifetime.signal, requestId)
        if (!response.success) return { state: 'not-applied' }
        const snapshot = await readConfiguration(sessionId)
        if (snapshot?.options.find(item => item.id === command.configId)?.currentValue !== command.value) return { state: 'unconfirmed' }
        return { state: 'configuration', requestId, snapshot }
      } finally { settingConfiguration = false }
    }
    if (command.method === 'question.respond') {
      const dialog = pending.get(requestId)
      const answer = readAnswer(command.decision, requestId)
      const payload = dialog && answer && piDialogResponse(dialog.native, answer)
      if (!dialog || !payload || dialog.writing || dialog.expiresAt !== undefined && dialog.expiresAt <= Date.now()) return { state: 'not-applied' }
      dialog.writing = true
      const current = await readState()
      if (current?.sessionId !== command.sessionId || dialog.expiresAt !== undefined && dialog.expiresAt <= Date.now()) {
        delete dialog.writing
        if (dialog.expiresAt !== undefined && dialog.expiresAt <= Date.now()) settleDialog(dialog, requestId)
        return { state: 'not-applied' }
      }
      await native.write(payload)
      settleDialog(dialog, requestId)
      return { state: 'question-written', requestId }
    }
    if (command.method === 'prompt.cancel') {
      if (!turn?.submitted || turn.requestId !== requestId || turn.released) return { state: 'not-applied' }
      const original = turn
      original.abort ??= (async () => {
        if (!original.settled) {
          const state = await readState()
          if (state?.sessionId !== command.sessionId || turn !== original) return { state: 'not-applied' }
          const result = await native!.request('abort', {}, lifetime.signal)
          if (!result.success) return { state: 'unconfirmed' }
        }
        return { state: original.settled?.aborted ? 'cancelled' : 'unconfirmed', requestId }
      })()
      return await original.abort
    }
    if (command.method !== 'prompt.start' || typeof command.prompt !== 'string' || !command.prompt.trim()) return { state: 'not-applied' }
    const images = command.images ?? []
    if (!Array.isArray(images) || images.some(image => !image || typeof image.dataBase64 !== 'string' || !image.dataBase64 ||
      typeof image.mimeType !== 'string' || !image.mimeType.startsWith('image/'))) return { state: 'not-applied' }
    const digest = createHash('sha256').update(JSON.stringify([command.prompt, images])).digest('hex')
    if (turn?.requestId === requestId) return turn.digest === digest ? await turn.admission : { state: 'not-applied' }
    if (pending.size || turn && !turn.settled && !turn.released) return { state: 'busy' }
    const source = native
    const admit = async (): Promise<Record<string, unknown>> => {
      const state = await readState()
      if (!state || state.sessionId !== command.sessionId) { original.released = true; return { state: 'unconfirmed' } }
      if (state.busy || pending.size) { original.released = true; return { state: 'busy' } }
      if (images.length && !state.promptImages) { original.released = true; return { state: 'not-applied' } }
      original.submitted = true
      const result = await source.request('prompt', { message: command.prompt, ...(images.length ? { images: images.map(image => ({
        type: 'image', data: image.dataBase64, mimeType: image.mimeType
      })) } : {}) }, lifetime.signal, requestId)
      if (!result.success) { original.released = true; return { state: 'not-applied' } }
      const disposition = result.data?.disposition
      if (disposition === 'handled') original.released = true
      if (disposition !== 'handled' && disposition !== 'started' && disposition !== 'queued') return { state: 'unconfirmed' }
      return { state: 'accepted', requestId, disposition }
    }
    const original: Turn = { requestId, digest, admission: admit() }
    turn = original
    return await original.admission
  }

  const closeWire = await wire.listen(identity, token, {
    apply,
    watch(command, send) {
      if (command.method !== 'session.watch' || !binding || command.sessionId !== binding.sessionId) return
      const publishRecord = (record: ActorEvent) => send({ state: 'observation', record })
      watches.add(publishRecord)
      if (transcriptPath) publishRecord({ event: { type: 'native-session', sessionId: binding.sessionId, transcriptPath }, observedAt: Date.now() })
      for (const item of activity.values()) publishRecord(item)
      for (const item of settlements.values()) publishRecord(item)
      for (const item of pending.values()) publishRecord(item.record)
      if (status) publishRecord(status)
      if (gap) publishRecord(gap)
      return () => { watches.delete(publishRecord) }
    }
  })
  const stop = () => native?.close()
  try {
    native = launchPiRpc(services, { ...plan, env, onRecord, onGap: recordGap })
    process.on('SIGTERM', stop)
    process.on('SIGINT', stop)
    void readState()
    return await native.closed
  } finally {
    lifetime.abort(piRpcUnavailable())
    process.off('SIGTERM', stop)
    process.off('SIGINT', stop)
    for (const item of pending.values()) clearTimeout(item.timer)
    await closeWire()
  }
}
