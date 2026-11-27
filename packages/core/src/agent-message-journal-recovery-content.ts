import { setImmediate as yieldToHost } from 'node:timers/promises'
import type { DatabaseSync } from 'node:sqlite'
import { readOriginalJournalPayload } from './agent-message-journal-payload.js'
import { parseAuthorProfile, type AgentAuthorProfile } from './author-profile.js'
import { hasOriginalWaitingStacks } from './agent-message-journal-wait-stacks.js'
import { AgentMuxError } from './errors.js'

function invalid(): never {
  throw new AgentMuxError('The saved input journal is missing original referenced content. Retain this cut and the last complete recovery point.', 'RECOVERY_MESSAGE_PAYLOAD_UNAVAILABLE')
}

/** Check an isolated snapshot. A readable SQLite file may still have dangling journal references. */
export async function verifyJournalRecoveryContent(db: DatabaseSync): Promise<void> {
  // Page by original sequence. Do not pull inline messages or avatar bytes across the SQLite boundary.
  const page = db.prepare(`SELECT sequence, CASE WHEN json_type(json,'$.authorAvatar') IS NOT NULL
    OR json_type(json,'$.waitingStackRevisions') IS NOT NULL OR json_type(json,'$.waitingStackSources') IS NOT NULL
    THEN json END AS referenced FROM records WHERE sequence>? ORDER BY sequence LIMIT 256`)
  let sequence = 0
  const verifiedSizes = new Map<string, number>()
  function payloadSize(table: 'input_author_avatars' | 'input_wait_failure_stacks', revision: string): number {
    const key = table + '/' + revision
    const cached = verifiedSizes.get(key)
    if (cached !== undefined) return cached
    const data = readOriginalJournalPayload(db, table, revision)
    if (!data) return invalid()
    if (table === 'input_wait_failure_stacks' && typeof JSON.parse(Buffer.from(data).toString('utf8')) !== 'string') return invalid()
    if (verifiedSizes.size >= 1024) verifiedSizes.clear()
    verifiedSizes.set(key, data.byteLength)
    return data.byteLength
  }
  for (;;) {
    const rows = page.all(sequence)
    for (const row of rows) {
      sequence = Number(row.sequence)
      if (row.referenced === null) continue
      const record = JSON.parse(String(row.referenced))
      if (record.sequence !== sequence || !hasOriginalWaitingStacks(db, record)) invalid()
      if (Object.hasOwn(record, 'authorAvatar')) {
        const profile = record.intent?.source?.authorProfile
        if (record.kind !== 'input-intent' || record.intent?.source?.kind !== 'prompt' ||
            !profile || typeof profile !== 'object' || Object.hasOwn(profile, 'avatar')) invalid()
        let avatar: AgentAuthorProfile['avatar']
        try { avatar = parseAuthorProfile({ avatar: record.authorAvatar }).avatar }
        catch { invalid() }
        if (!avatar || payloadSize('input_author_avatars', avatar.revision) !== avatar.byteLength) invalid()
      }
      if (Object.hasOwn(record, 'waitingStackRevisions')) {
        const refs = record.waitingStackRevisions
        if (record.kind !== 'input-control' || !Array.isArray(refs) || !refs.length || refs.length > 3 ||
            !refs.some(ref => typeof ref === 'string') || Object.hasOwn(record, 'waitingStackSources')) invalid()
        const waiting = record.control?.waiting
        let failure = waiting?.phase === 'native-environment' ? waiting.observation?.failure : waiting?.failure
        for (const revision of refs) {
          if (revision !== null) {
            if (typeof revision !== 'string' || !failure || Object.hasOwn(failure, 'stack')) invalid()
            payloadSize('input_wait_failure_stacks', revision)
          }
          failure = failure?.cause
        }
      }
    }
    if (rows.length < 256) return
    await yieldToHost()
  }
}
