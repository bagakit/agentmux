import { outputFact, type OutputProvider, type OutputRecord } from '../output-source.js'
import { codexTranscriptRoots, isCodexRollout } from './native-catalog.js'
import { usageOrigin, usageScope } from './usage-origin.js'

export const codexOutput: OutputProvider = {
  id: 'codex', roots: codexTranscriptRoots, accepts: isCodexRollout,
  markers: ['token_count', 'token_usage_record'],
  async open(_path, first) {
    const header = await first(), meta = header?.payload as OutputRecord | undefined
    if (header?.type !== 'session_meta' || typeof meta?.id !== 'string' || !meta.id.trim()) return
    const rollout = { nativeSessionId: meta.id, usage: usageScope(meta) }
    if (!rollout.usage) return
    return { id: meta.id, project(record) {
      const payload = record.payload as OutputRecord | undefined
      const response = record.type === 'token_usage_record'
      if (!response && !(record.type === 'event_msg' && payload?.type === 'token_count')) return
      if (!payload) return null
      const origin = usageOrigin(record, payload, rollout)
      if (origin === 'inherited') return
      if (origin !== 'own') return null
      if (response) return outputFact(record, (payload.usage as OutputRecord | undefined)?.output_tokens, payload.response_id ?? null)
      // Legacy reports mirror the last response. Only the session counter can establish a delta.
      const info = payload.info as OutputRecord | undefined
      if (!info) return
      return outputFact(record, (info.total_token_usage as OutputRecord | undefined)?.output_tokens)
    } }
  }
}
