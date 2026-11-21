import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import type { createActorWire } from '../acp/actor-wire.js'
import { matchesPiWorkspace } from './native-history.js'

export type PiRpcWireServices = Parameters<typeof createActorWire>[0] & {
  AgentMuxError: new (message: string, code: string) => Error
}

export type PiRpcLocatorServices = {
  normalizeNativeSessionId(value: unknown): string | undefined
  normalizeNativeTranscriptPath(value: unknown): string | undefined
}

type PiRecord = Record<string, unknown>
type PiResponse = { success: boolean; data: PiRecord | undefined }
type PiModel = { provider: string; id: string; name: string }
export type PiRpcSession = { sessionId: string; sessionFile?: string; busy: boolean; promptImages: boolean;
  model?: PiModel; thinkingLevel?: string }
type PiDialogBase = { id: string; title: string; timeout?: number }
export type PiDialog = PiDialogBase & (
  | { method: 'select'; options: readonly string[] }
  | { method: 'confirm'; message: string }
  | { method: 'input'; placeholder?: string }
  | { method: 'editor'; prefill?: string }
)

export type PiDialogAnswer = { outcome: 'cancelled' } | { outcome: 'selected'; optionId: string } | { outcome: 'text'; text: string }

export const piRecord = (value: unknown): PiRecord | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as PiRecord : undefined

const choiceText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 &&
  Buffer.byteLength(value) <= 512 && !/[\0\r\n]/u.test(value)
const piModel = (value: unknown): PiModel | undefined => {
  const candidate = piRecord(value)
  return choiceText(candidate?.provider) && choiceText(candidate.id) ? { provider: candidate.provider, id: candidate.id,
    name: choiceText(candidate.name) ? candidate.name : candidate.id } : undefined
}
const modelKey = (model: PiModel) => JSON.stringify([model.provider, model.id])

export function parsePiSession(data: PiRecord | undefined,
  { normalizeNativeSessionId, normalizeNativeTranscriptPath }: PiRpcLocatorServices): PiRpcSession | undefined {
  const sessionId = normalizeNativeSessionId(data?.sessionId)
  const sessionFile = normalizeNativeTranscriptPath(data?.sessionFile)
  if (!data || !sessionId || sessionId !== data.sessionId || data.sessionFile !== undefined && sessionFile !== data.sessionFile ||
      typeof data.isStreaming !== 'boolean' || typeof data.isCompacting !== 'boolean') return
  const modelInput = piRecord(data.model)?.input
  const model = piModel(data.model)
  return { sessionId, ...(sessionFile ? { sessionFile } : {}), busy: data.isStreaming || data.isCompacting,
    promptImages: Array.isArray(modelInput) && modelInput.includes('image'), ...(model ? { model } : {}),
    ...(choiceText(data.thinkingLevel) ? { thinkingLevel: data.thinkingLevel } : {}) }
}

type PiConfigurationOption = {
  id: 'model' | 'thinking'; name: string; category: 'model' | 'thought_level'; type: 'select'; currentValue: string
  choices: { value: string; name: string; group?: { id: string; name: string } }[]
}

/** Project only choices supplied by the original running Pi, preserving its effective defaults. */
export function piConfiguration(state: PiRpcSession, models: unknown, levels: unknown): { revision: string; options: PiConfigurationOption[] } | null {
  const options: PiConfigurationOption[] = []
  if (state.model) {
    const choices = new Map<string, { value: string; name: string; group: { id: string; name: string } }>()
    for (const raw of Array.isArray(models) ? models : []) {
      const model = piModel(raw)
      if (!model) continue
      const value = modelKey(model)
      choices.set(value, { value, name: model.name, group: { id: model.provider, name: model.provider } })
    }
    options.push({ id: 'model', name: 'Model', category: 'model', type: 'select',
      currentValue: modelKey(state.model), choices: choices.size <= 256 ? [...choices.values()] : [] })
  }
  if (state.thinkingLevel) {
    options.push({ id: 'thinking', name: 'Thinking level', category: 'thought_level', type: 'select',
      currentValue: state.thinkingLevel, choices: Array.isArray(levels) && levels.length <= 256
        ? [...new Set(levels.filter(choiceText))].map(value => ({ value, name: value })) : [] })
  }
  return options.length ? { revision: createHash('sha256').update(JSON.stringify(options)).digest('hex'), options } : null
}

export function piConfigurationCommand(configId: string, value: string): { command: string; fields: PiRecord } | undefined {
  if (configId === 'thinking') return { command: 'set_thinking_level', fields: { level: value } }
  if (configId === 'model') {
    const [provider, modelId] = JSON.parse(value) as [string, string]
    return { command: 'set_model', fields: { provider, modelId } }
  }
}

/** For a resume, the exact prior native file must still identify this execution directory. */
export async function matchesPiSessionFile(session: { sessionId: string; sessionFile: string }, cwd: string): Promise<boolean> {
  try {
    const file = await open(session.sessionFile, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      if (!(await file.stat()).isFile()) return false
      // Only the small first JSONL record carries this identity. Never scan conversation content here.
      const header = Buffer.alloc(16 * 1024)
      const { bytesRead } = await file.read(header, 0, header.length, 0)
      const end = header.subarray(0, bytesRead).indexOf(0x0a)
      if (end < 0) return false
      const record = piRecord(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(header.subarray(0, end))))
      return record?.type === 'session' && record.id === session.sessionId && await matchesPiWorkspace(record.cwd, cwd)
    } finally { await file.close() }
  } catch { return false }
}

/** The method, rather than the displayed title, determines the shape of a native answer. */
export function parsePiDialog(record: PiRecord): PiDialog | undefined {
  if (record.type !== 'extension_ui_request' || typeof record.id !== 'string' || !record.id || typeof record.title !== 'string') return
  const { id, title, timeout } = record
  const dialog = { id, title, ...(typeof timeout === 'number' && Number.isSafeInteger(timeout) && timeout > 0 ? { timeout } : {}) }
  if (record.method === 'select' && Array.isArray(record.options) && record.options.every(option => typeof option === 'string')) {
    return { ...dialog, method: 'select', options: record.options }
  }
  if (record.method === 'confirm' && typeof record.message === 'string') return { ...dialog, method: 'confirm', message: record.message }
  if (record.method === 'input' && (record.placeholder === undefined || typeof record.placeholder === 'string')) {
    return { ...dialog, method: 'input', ...(record.placeholder === undefined ? {} : { placeholder: record.placeholder }) }
  }
  if (record.method === 'editor' && (record.prefill === undefined || typeof record.prefill === 'string')) {
    return { ...dialog, method: 'editor', ...(record.prefill === undefined ? {} : { prefill: record.prefill }) }
  }
}

export function piDialogResponse(dialog: PiDialog, answer: PiDialogAnswer): PiRecord | undefined {
  const target = { type: 'extension_ui_response', id: dialog.id }
  if (answer.outcome === 'cancelled') return { ...target, cancelled: true }
  if (dialog.method === 'input' || dialog.method === 'editor') return answer.outcome === 'text' ? { ...target, value: answer.text } : undefined
  if (answer.outcome !== 'selected') return
  if (dialog.method === 'confirm') {
    if (answer.optionId === 'yes' || answer.optionId === 'no') return { ...target, confirmed: answer.optionId === 'yes' }
    return
  }
  const index = Number(answer.optionId)
  const option = dialog.options[index]
  if (String(index) === answer.optionId && typeof option === 'string') return { ...target, value: option }
}

export function launchPiRpc({ AgentMuxError, AgentMuxRpcLines, rpcEncode, observeRead }: PiRpcWireServices, options: {
  command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv
  onRecord(record: PiRecord): void
  onGap(): void
}) {
  const { command, args, cwd, env, onRecord, onGap } = options
  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
  let lines = new AgentMuxRpcLines()
  const requests = new Map<string, { command: string; resolve(response: PiResponse): void; reject(error: Error): void }>()
  const unavailable = () => new AgentMuxError('Pi RPC could not confirm its original command or response.', 'AGENT_PI_RPC_UNCONFIRMED')
  let error: Error | undefined
  const closed = new Promise<number>(resolveClosed => {
    child.on('error', cause => { error ??= cause })
    child.once('close', code => {
      error ??= unavailable()
      for (const pending of requests.values()) pending.reject(error)
      requests.clear()
      resolveClosed(code ?? 1)
    })
  })
  child.stdin.on('error', cause => { error ??= cause })
  child.stdout.on('data', (chunk: Buffer) => {
    try {
      lines.accept(chunk, value => {
        const record = piRecord(value)
        if (!record) { onGap(); return }
        if (record.type !== 'response') { onRecord(record); return }
        const pending = typeof record.id === 'string' ? requests.get(record.id) : undefined
        if (pending && pending.command === record.command && typeof record.success === 'boolean') {
          pending.resolve({ success: record.success, data: piRecord(record.data) })
        } else if (pending || record.command === 'parse') { onGap() }
      })
    } catch {
      lines = new AgentMuxRpcLines()
      onGap()
    }
  })
  const write = async (record: PiRecord): Promise<void> => {
    if (error || !child.stdin.writable) throw error ?? unavailable()
    const frame = rpcEncode(record)
    await new Promise<void>((resolveWrite, reject) => child.stdin.write(frame, err => err ? reject(err) : resolveWrite()))
  }

  return {
    closed,
    close() { child.stdin.end() },
    write,
    async request(type: string, fields: PiRecord, signal: AbortSignal, id: string = randomUUID()): Promise<PiResponse> {
      signal.throwIfAborted()
      if (requests.has(id)) throw unavailable()
      const response = new Promise<PiResponse>((resolve, reject) => requests.set(id, { command: type, resolve, reject }))
      const sent = write({ ...fields, id, type })
      try {
        const [, result] = await observeRead(Promise.all([sent, response]), signal)
        return result
      } finally { requests.delete(id) }
    }
  }
}
