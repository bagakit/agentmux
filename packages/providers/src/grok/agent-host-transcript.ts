import { join } from 'node:path'
import type { NativeHistoryItem, NativeHistoryPart, NativeJsonlHistoryServices } from '../jsonl-history-services.js'
import type { NativeProviderError } from '../provider-error.js'

/** The project slug locates bytes, never proves ownership. The reader also checks
 * the original Session metadata against the complete, unmodified workspace path. */
export function agentHostTranscript(home: string, workspace: string, id: string) {
  const host = join(home, 'agent-host'), directory = join(host, 'sessions', id)
  const project = workspace.replace(/[^a-zA-Z0-9]+/gu, '-').replace(/^-|-$/gu, '')
  return { directory, path: join(host, 'projects', project, 'agent-transcripts', id, id + '.jsonl') }
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** A JSONL row is a recorded message, not a turn completion or a delivery receipt. */
export function agentHostRecord<Text, Context, Item>(entry: { start: number; value: Record<string, unknown> },
  values: Pick<NativeJsonlHistoryServices<Text, Context, Item>, 'isNativeText' | 'nativeJsonStringify'>,
  AgentMuxError: NativeProviderError): NativeHistoryItem<Text> {
  const { role, message } = entry.value
  if (!object(message) || !Array.isArray(message.content)) {
    throw new AgentMuxError('Invalid Grok Agent Host message.', 'AGENT_SESSION_HISTORY_INVALID_TRANSCRIPT')
  }
  const parts: NativeHistoryPart<Text>[] = []
  let speech = false
  for (const part of message.content) {
    if (object(part) && part.type === 'text' && values.isNativeText(part.text)) {
      parts.push({ kind: 'text', text: part.text, contentEligibility: 'unconfirmed' })
      speech = true
    } else if (object(part) && part.type === 'tool_use' && role === 'assistant' && typeof part.name === 'string') {
      parts.push({ kind: 'tool-call', name: part.name, input: values.nativeJsonStringify(part.input ?? {}),
        ...(typeof part.id === 'string' ? { callId: part.id } : {}), contentEligibility: 'unconfirmed' })
    } else {
      parts.push({ kind: 'text', text: values.nativeJsonStringify(part), contentRole: 'tool', contentEligibility: 'unconfirmed' })
    }
  }
  return { id: `grok-transcript:${entry.start}`, contentParts: parts,
    kind: speech && role === 'user' ? 'user-message' : speech && role === 'assistant' ? 'assistant-message' : 'activity' }
}
