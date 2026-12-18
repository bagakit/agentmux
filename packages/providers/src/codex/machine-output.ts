import { lstat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { outputFact, type OutputProvider, type OutputRecord } from '../output-source.js'
import { codexStateFile, codexTranscriptRoots, isCodexRollout } from './native-catalog.js'
import { usageOrigin, usageScope } from './usage-origin.js'
import { codexResponseUsage } from './usage.js'
import { codexTimingKey } from './decode-timing.js'

export const codexOutput: OutputProvider = {
  id: 'codex', roots: codexTranscriptRoots, accepts: isCodexRollout,
  async recentPaths(root, since, limit) {
    if (basename(root) !== 'sessions') return []
    const path = join(dirname(root), codexStateFile)
    if (!(await lstat(path)).isFile()) return []
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      // Refuse a full history scan if the native index is unavailable.
      const rows = db.prepare(`
        SELECT rollout_path FROM threads INDEXED BY idx_threads_updated_at_ms
        WHERE updated_at_ms >= ? ORDER BY updated_at_ms DESC LIMIT ?
      `).all(since, limit)
      return rows.flatMap(row => typeof row.rollout_path === 'string' ? [row.rollout_path] : [])
    } finally { db.close() }
  },
  markers: ['token_count', 'token_usage_record'],
  async open(_path, first, nativeSessionId) {
    const header = await first(), meta = header?.payload as OutputRecord | undefined
    if (header?.type !== 'session_meta' || typeof meta?.id !== 'string' || !meta.id.trim()) return
    if (nativeSessionId !== undefined && meta.id !== nativeSessionId) return
    const rollout = { nativeSessionId: meta.id, usage: usageScope(meta) }
    if (!rollout.usage) return
    // A fork can replay the parent's anonymous snapshots with fresh timestamps.
    // Sharing a Session alone does not imply that any history was copied.
    const unboundedFork = meta.forked_from_id != null && rollout.usage.firstOrdinal === undefined
    return { id: meta.id, project(record) {
      const payload = record.payload as OutputRecord | undefined
      const response = record.type === 'token_usage_record'
      if (!response && !(record.type === 'event_msg' && payload?.type === 'token_count')) return
      if (!payload) return null
      const origin = usageOrigin(record, payload, rollout)
      if (origin === 'inherited') return
      if (origin !== 'own') return null
      if (response) {
        const counts = codexResponseUsage(payload.usage as OutputRecord | undefined)
        return outputFact(record, counts, { id: payload.response_id, model: payload.model,
          timingKey: counts && counts.outputTokens > 1 ? codexTimingKey(payload.thread_id, payload.turn_id, payload.response_id) : undefined })
      }
      if (unboundedFork && (payload.thread_id === undefined || payload.session_id === undefined)) return
      // A last-response echo contributes neither a session delta nor a gap.
      const info = payload.info as OutputRecord | undefined
      if (info?.total_token_usage === undefined) return
      return outputFact(record, codexResponseUsage(info.total_token_usage as OutputRecord | undefined))
    } }
  }
}
