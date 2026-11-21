import { basename, dirname, join } from 'node:path'
import type { NativeProviderError } from '../provider-error.js'

const compactFilename = 'transcript.jsonl'
const fullFilename = 'transcript_full.jsonl'

export function antigravityTranscriptPath(profile: string, sessionId: string): string {
  return join(profile, 'brain', sessionId, '.system_generated', 'logs', compactFilename)
}

function locateTranscript(path: string) {
  const name = basename(path), logs = dirname(path), generated = dirname(logs)
  if ((name !== compactFilename && name !== fullFilename) ||
      basename(logs) !== 'logs' || basename(generated) !== '.system_generated') return
  return { path, sessionId: basename(dirname(generated)),
    companion: name === compactFilename ? join(logs, fullFilename) : undefined }
}

/** AGY writes these two representations in the same exact conversation directory. */
export function sameAntigravityTranscriptPair(retained: string, observed: string, sessionId: string): boolean {
  const a = locateTranscript(retained), b = locateTranscript(observed)
  return a?.sessionId === sessionId && b?.sessionId === sessionId &&
    (a.companion === b.path || b.companion === a.path)
}

export function antigravityTranscriptSource(
  { source, transcriptPath }: { source: { nativeSessionId: string }; transcriptPath?: string },
  AgentMuxError: NativeProviderError
) {
  if (!transcriptPath) throw new AgentMuxError('Native transcript path has not been established.', 'AGENT_SESSION_HISTORY_LOCATOR_UNAVAILABLE')
  const locator = locateTranscript(transcriptPath)
  if (!locator || locator.sessionId !== source.nativeSessionId)
    throw new AgentMuxError('Antigravity transcript does not establish this exact native Session.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
  return locator
}
