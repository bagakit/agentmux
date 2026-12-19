import { lstatSync, watch } from 'node:fs'
import { lstat, rm } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join, relative } from 'node:path'
import { captureRecoveryFile, hashRecoveryFile, recoverySourceCapture, restoreMissingRecoveryFile, snapshotRecoveryFile } from '@agentmux/core/storage-recovery'
import type { RecoveryGap, RecoveryRestoreMember, RecoverySource } from '@agentmux/core'
import { contextIdentity, identityPath, readIdentity } from './storage-identity.js'

const databaseName = 'user-context.sqlite'
const identityName = identityPath(databaseName)
const threadsName = 'mote-schedule-threads.sqlite'

// Legacy cuts predate the identity file. Empty and in-progress cuts cannot
// represent a recoverable Context namespace, even with a matching sidecar.
function snapshotIdentity(file: string) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const state = contextIdentity(db)
    if (state.kind === 'ready') return state.incarnation
    if (state.kind === 'legacy') return null
  } finally { db.close() }
}

function recoveredContextTables(db: DatabaseSync) {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => String((row as { name: string }).name)))
}

function disableRecoveredContextAuthority(db: DatabaseSync) {
  const tables = recoveredContextTables(db)
  db.exec('BEGIN IMMEDIATE')
  try {
    if (tables.has('subscriptions')) db.exec('UPDATE subscriptions SET active=0')
    if (tables.has('context_delivery')) db.exec('UPDATE context_delivery SET receiving=0')
    if (tables.has('context_hooks')) db.exec('DELETE FROM context_hooks')
    if (tables.has('hook_watches')) db.exec('DELETE FROM hook_watches')
    if (tables.has('hook_delegates')) db.exec('DELETE FROM hook_delegates')
    if (tables.has('hook_observation')) db.exec('DELETE FROM hook_observation')
    if (tables.has('hook_mention_periods')) db.exec('DELETE FROM hook_mention_periods')
    if (tables.has('hook_batches')) db.exec("UPDATE hook_batches SET status='cancelled',issue='Recovered Context grants require explicit reauthorization.' WHERE status='pending' OR (status='unknown' AND due<0)")
    if (tables.has('personal_sources')) {
      if (!db.prepare("SELECT 1 FROM pragma_table_info('personal_sources') WHERE name='requires_confirmation'").get())
        db.exec('ALTER TABLE personal_sources ADD COLUMN requires_confirmation INTEGER NOT NULL DEFAULT 0')
      db.exec(`UPDATE personal_sources SET enabled=0,retention='metadata',requires_confirmation=1,issue=NULL,generation=generation+1`)
      if (tables.has('personal_checks')) db.exec('DELETE FROM personal_checks')
    }
    if (tables.has('hook_rules')) {
      const rows = db.prepare('SELECT id,body FROM hook_rules').all() as Array<{ id: string; body: string }>
      const update = db.prepare('UPDATE hook_rules SET body=? WHERE id=?')
      for (const row of rows) {
        let body: Record<string, unknown>
        try { body = JSON.parse(row.body) as Record<string, unknown> }
        catch { body = {} }
        if (Object.hasOwn(body, 'conversationEnabled')) body.conversationEnabled = false
        else body.enabled = false
        update.run(JSON.stringify(body), row.id)
      }
    }
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

// The Core restore receipt must identify the exact inert bytes to publish.
// Reusing the original digest would strand a retry after a lost database ACK.
async function prepareDatabase(member: RecoveryRestoreMember, file: string): Promise<RecoveryRestoreMember> {
  await snapshotRecoveryFile(member.file, file)
  const db = new DatabaseSync(file)
  try { disableRecoveredContextAuthority(db) }
  finally { db.close() }
  return { ...member, file, sha256: (await hashRecoveryFile(file)).sha256 }
}

async function restoreMissingContextDatabase(member: RecoveryRestoreMember): Promise<'restored' | 'same' | 'conflict'> {
  const identity = snapshotIdentity(member.file)
  const existing = readIdentity(identityPath(member.target))
  if (identity === undefined || existing !== null && existing !== identity) return 'conflict'
  if (member.originalSHA256 && member.originalSHA256 !== member.sha256)
    return restoreMissingRecoveryFile(member.file, member.target, member.sha256)
  // Direct owner restores and operations admitted before preparation was
  // introduced still carry the raw cut. Never publish it, even on a retry.
  const candidate = member.target + '.' + randomUUID() + '.recovery-candidate'
  try {
    const prepared = await prepareDatabase(member, candidate)
    return await restoreMissingRecoveryFile(prepared.file, prepared.target, prepared.sha256)
  } finally { await rm(candidate, { force: true }) }
}

export function createHostContextStorageRecoverySource(directory: string): RecoverySource {
  const targets = [databaseName, identityName, threadsName].map(name => ({ id: name, target: join(directory, name) }))
  const observed = new Set<string>()
  const sourceId = 'host.context'
  return {
    id: sourceId,
    ownedPaths: [directory],
    ...recoverySourceCapture(async (output, reuseFile, automatic) => {
      const members: Awaited<ReturnType<typeof captureRecoveryFile>>[] = []
      const gaps: RecoveryGap[] = []
      // For a reused member, sample inside the revision checks performed by
      // captureRecoveryFile. The live path may change before the next member.
      let reusedDatabase: string | null | undefined
      let reusedIdentity: string | null | undefined
      const reuse: typeof reuseFile = reuseFile && (async (member, revision) => {
        const retained = await reuseFile(member, revision)
        if (retained && member.id === databaseName) reusedDatabase = snapshotIdentity(member.target)
        if (retained && member.id === identityName) reusedIdentity = readIdentity(member.target)
        return retained
      })
      for (const target of targets) {
        let present = false
        try {
          const entry = await lstat(target.target)
          if (!entry.isFile()) {
            gaps.push({ sourceId, memberId: target.id, code: 'RECOVERY_NON_FILE_UNSUPPORTED' })
            observed.add(target.id)
            continue
          }
          present = true
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') gaps.push({ sourceId, memberId: target.id, code: 'RECOVERY_SOURCE_UNAVAILABLE' })
          else if (observed.has(target.id)) gaps.push({ sourceId, memberId: target.id, code: 'RECOVERY_SOURCE_MEMBER_MISSING' })
        }
        if (!present) continue
        try {
          const member = await captureRecoveryFile(
            { id: target.id, target: target.target, kind: 'file' },
            join(output, target.id.replaceAll('/', '_')),
            target.id === identityName ? 'file' : 'detect',
            reuse,
            automatic
          )
          members.push(member)
          observed.add(target.id)
        } catch (error) {
          gaps.push({ sourceId, memberId: target.id, code: (error as { code?: string }).code ?? 'RECOVERY_SOURCE_UNAVAILABLE' })
        }
      }
      const database = members.find(member => member.id === databaseName)
      const identity = members.find(member => member.id === identityName)
      const missing = (memberId: string) => {
        if (!gaps.some(gap => gap.memberId === memberId)) gaps.push({ sourceId, memberId, code: 'RECOVERY_SOURCE_MEMBER_MISSING' })
      }
      if (database) {
        let memberId = databaseName
        try {
          const expected = 'file' in database ? snapshotIdentity(database.file) : reusedDatabase
          if (expected === undefined) gaps.push({ sourceId, memberId: databaseName, code: 'RECOVERY_SOURCE_UNAVAILABLE' })
          else if (identity) {
            memberId = identityName
            if (('file' in identity ? readIdentity(identity.file) : reusedIdentity) !== expected)
              gaps.push({ sourceId, memberId, code: 'RECOVERY_SOURCE_CHANGED' })
          } else if (expected !== null) missing(identityName)
        } catch {
          gaps.push({ sourceId, memberId, code: 'RECOVERY_SOURCE_UNAVAILABLE' })
        }
      } else if (identity) missing(databaseName)
      return { revision: createHash('sha256').update(JSON.stringify(members.map(member => [member.id, member.revision]))).digest('hex'), members, gaps }
    }),
    async prepareRestore(members, output) {
      const database = members.find(member => member.id === databaseName)
      const identity = members.find(member => member.id === identityName)
      if (database || identity) {
        const path = join(directory, databaseName)
        const original = database?.file ?? path
        const expected = lstatSync(original, { throwIfNoEntry: false })?.isFile() ? snapshotIdentity(original) : undefined
        if (expected === undefined || readIdentity(identity?.file ?? identityPath(path)) !== expected)
          return { state: 'unavailable', selectors: [{ memberId: (database ?? identity)!.id, reason: 'RECOVERY_SOURCE_CHANGED' }] }
      }
      const prepared: RecoveryRestoreMember[] = []
      // Put the database before its paired identity, also for older manifests.
      for (const target of targets) {
        const member = members.find(item => item.id === target.id)
        if (!member) continue
        const file = join(output, target.id)
        if (member.id === databaseName) prepared.push(await prepareDatabase(member, file))
        else {
          await snapshotRecoveryFile(member.file, file)
          prepared.push({ ...member, file })
        }
      }
      return { state: 'prepared', members: prepared }
    },
    async restoreMissing(member: RecoveryRestoreMember) {
      const target = targets.find(item => item.id === member.id)
      if (!target || member.target !== target.target || relative(directory, target.target).startsWith('..')) throw new Error('The recovery target is outside the Host Context owner.')
      if (target.id === databaseName) return restoreMissingContextDatabase(member)
      if (target.id === identityName) {
        const database = join(directory, databaseName)
        // Captures put the database first. Never leave an orphan sidecar if
        // restoring it was skipped, rejected or not selected.
        if (!lstatSync(database, { throwIfNoEntry: false })?.isFile() || snapshotIdentity(database) !== readIdentity(member.file)) return 'conflict'
      }
      return restoreMissingRecoveryFile(member.file, target.target, member.sha256)
    },
    subscribe(changed, unavailable) {
      const targetPaths = new Set(targets.map(item => item.target))
      const watcher = watch(directory, (_event, name) => {
        if (name && targetPaths.has(join(directory, String(name)))) changed()
      })
      watcher.on('error', error => {
        watcher.close()
        if (unavailable) unavailable({ sourceId, code: (error as NodeJS.ErrnoException).code ?? 'RECOVERY_WATCH_UNAVAILABLE' })
        else changed()
      })
      return () => watcher.close()
    }
  }
}

export function hostContextStorageDirectory(path: string) {
  return dirname(path)
}
