import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { antigravityTranscriptPath, antigravityTranscriptSource, sameAntigravityTranscriptPair } from './transcript-source.js'
type DiscoveryContext = { processId: number; signal: AbortSignal
  nativeHandle?: { kind: string; providerId?: string; sessionId: string; transcriptPath?: string } | undefined }
type NativeProcessFile = {
  processId: number
  processGroup: number
  access?: string
  path: string
  device: bigint
  inode: bigint
}
type HistoryTarget = { transcriptPath?: string; source: { providerId: string; nativeSessionId: string } }
type HistoryObservation =
  | { kind: 'invalidated'; source: HistoryTarget['source'] }
  | { kind: 'unavailable'; source?: HistoryTarget['source']; code: string; message: string }
type ObserverHandle = { dispose(): void }

const conversationId = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const presenceName = new RegExp('^(' + conversationId + ')\\.lock$', 'iu')
const nativeId = new RegExp('^' + conversationId + '$', 'iu')

/** The original ACP startup selects its native profile before returning the conversation ID. */
export function antigravityAcpTranscriptPath(home: string, args: readonly string[], id: string): string | undefined {
  if (!isAbsolute(home) || !nativeId.test(id)) return undefined
  let geminiDirectory = '', appDirectory = ''
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!
    if (argument === '--') break
    const match = /^--(gemini-dir|gemini_dir|app-data-dir|app_data_dir|cli_dir_name)(?:=([\s\S]*))?$/u.exec(argument)
    if (!match) continue
    const value = match[2] ?? args[++index]
    if (value === undefined) return undefined
    if (match[1] === 'gemini-dir' || match[1] === 'gemini_dir') geminiDirectory = value
    if (match[1] === 'app-data-dir' || match[1] === 'app_data_dir') appDirectory = value
    // cli_dir_name selects the settings and log subdirectory, not the native conversation store.
  }
  if (isAbsolute(appDirectory)) return undefined
  const geminiRoot = isAbsolute(geminiDirectory) ? geminiDirectory : join(home, geminiDirectory || '.gemini')
  return antigravityTranscriptPath(join(geminiRoot, appDirectory || 'antigravity-cli'), id)
}

export function antigravityNativeSession<Context extends HistoryTarget & {
  signal: AbortSignal
  onChange(event: HistoryObservation): void
}>(services: {
  AgentMuxError: new (message: string, code: string) => Error & { code: string }
  nativeProcessBirth(processId: number, signal: AbortSignal): Promise<string>
  nativeProcessFiles(processId: number, signal: AbortSignal): Promise<NativeProcessFile[]>
  observeNativeJsonlHistory(context: Context): Promise<ObserverHandle>
}) {
  const { AgentMuxError, nativeProcessBirth, nativeProcessFiles, observeNativeJsonlHistory } = services

  function unavailable(message: string) {
    return new AgentMuxError(message, 'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE')
  }

  type Presence = { file: NativeProcessFile; id: string; birth: string; transcriptPath: string }

  /** agy's first-party presence.Acquire holds presence/<conversation UUID>.lock on its main CLI process.
   * Transcript writers are short-lived: absence of a transcript FD is not absence of the conversation.
   * The Run's exact entrance PID is the only confirmed main owner. Group children cannot substitute it. */
  async function locate(context: DiscoveryContext): Promise<Presence | null> {
    const birth = await nativeProcessBirth(context.processId, context.signal)
    const candidates: Array<{ file: NativeProcessFile; id: string }> = []
    for (const file of await nativeProcessFiles(context.processId, context.signal)) {
      if (file.processId !== context.processId || file.access !== 'u' || basename(dirname(file.path)) !== 'presence') continue
      const match = presenceName.exec(basename(file.path))
      if (match) candidates.push({ file, id: match[1]! })
    }
    // A process may report the same native file through several descriptors.
    const unique = new Map(candidates.map(value => [JSON.stringify([value.id, value.file.path, String(value.file.device), String(value.file.inode)]), value]))
    if (unique.size > 1) throw unavailable('Several main native conversations are open; refresh after the native target is unambiguous. The Run is kept.')
    const original = unique.values().next().value
    if (!original) return null
    context.signal.throwIfAborted()
    let file: Awaited<ReturnType<typeof open>>
    try { file = await open(original.file.path, constants.O_RDONLY | constants.O_NOFOLLOW) }
    catch (error) {
      context.signal.throwIfAborted()
      throw unavailable('The exact native presence record could not be opened. Refresh can retry; the Run is kept.')
    }
    try {
      const current = await file.stat({ bigint: true })
      if (!current.isFile() || current.dev !== original.file.device || current.ino !== original.file.inode) {
        throw unavailable('The exact native presence record was replaced during discovery. Refresh can retry; the Run is kept.')
      }
    } finally { await file.close() }
    if (await nativeProcessBirth(context.processId, context.signal) !== birth) {
      throw unavailable('The native process changed during discovery. Refresh can retry; the Run is kept.')
    }
    context.signal.throwIfAborted()
    return { ...original, birth, transcriptPath: antigravityTranscriptPath(dirname(dirname(original.file.path)), original.id) }
  }

  async function discoverAntigravityNativeSession(context: DiscoveryContext) {
    const original = await locate(context)
    if (!original) return null
    const retained = context.nativeHandle
    const transcriptPath = retained?.kind === 'provider' && retained.providerId === 'antigravity' &&
      retained.sessionId === original.id && retained.transcriptPath &&
      sameAntigravityTranscriptPair(retained.transcriptPath, original.transcriptPath, original.id)
      ? retained.transcriptPath : original.transcriptPath
    return { handle: { kind: 'provider' as const, providerId: 'antigravity', sessionId: original.id, transcriptPath },
      async assertCurrent() {
        // A descriptor is a replaceable handle; the original owner and file object must remain.
        const current = await locate(context)
        if (!current || current.birth !== original.birth || current.id !== original.id || current.transcriptPath !== original.transcriptPath ||
          current.file.processId !== original.file.processId || current.file.processGroup !== original.file.processGroup ||
          current.file.device !== original.file.device || current.file.inode !== original.file.inode) {
          throw unavailable('The original native process presence changed. Refresh its exact source; the Run is kept.')
        }
      } }
  }

  /** Observe the bound file and any companion that can enrich its truncated records. */
  async function observeAntigravitySessionHistory(context: Context) {
    context.signal.throwIfAborted()
    const { path, companion } = antigravityTranscriptSource(context, AgentMuxError)
    const paths = companion ? [path, companion] : [path]
    const handles: ObserverHandle[] = []
    let disposed = false
    const dispose = (): void => {
      if (disposed) return
      disposed = true
      for (const handle of handles) handle.dispose()
      context.signal.removeEventListener('abort', dispose)
    }
    const companionUnavailable = (reason: string) => {
      context.onChange({ kind: 'unavailable', source: context.source, code: 'AGENT_SESSION_HISTORY_OBSERVATION_UNAVAILABLE',
        message: `Antigravity full transcript observation failed. The bound compact transcript remains live. ${reason}` })
    }
    context.signal.addEventListener('abort', dispose, { once: true })
    try {
      for (const transcriptPath of paths) {
        const primary = transcriptPath === path
        let handle: ObserverHandle
        try {
          handle = await observeNativeJsonlHistory({ ...context, transcriptPath, onChange(event) {
            if (disposed) return
            if (!primary && event.kind === 'unavailable') return companionUnavailable(event.message)
            if (event.kind === 'unavailable') dispose()
            context.onChange(event)
          } })
        } catch (error) {
          context.signal.throwIfAborted()
          if (primary) throw error
          if (!disposed) companionUnavailable(error instanceof Error ? error.message : String(error))
          continue
        }
        if (disposed) handle.dispose()
        else handles.push(handle)
        context.signal.throwIfAborted()
        if (disposed) throw new AgentMuxError('Native history observation became unavailable during acquisition. Existing records are kept; refresh can retry.', 'AGENT_SESSION_HISTORY_OBSERVATION_UNAVAILABLE')
      }
      return { source: context.source, dispose }
    } catch (error) { dispose(); throw error }
  }

  return { discoverAntigravityNativeSession, observeAntigravitySessionHistory }
}
