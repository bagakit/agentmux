import { closeSync, fsyncSync, openSync, watch } from 'node:fs'
import { link, lstat, mkdir, rm } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join, relative } from 'node:path'
import { captureRecoveryFile, recoverySourceCapture, restoreMissingRecoveryFile, snapshotRecoveryFile } from '@agentmux/core/storage-recovery'
import type { RecoveryGap, RecoveryRestoreMember, RecoverySource } from '@agentmux/core'

const databaseName = 'user-context.sqlite'
const identityName = databaseName + '.sqlite-identity'
const threadsName = 'mote-schedule-threads.sqlite'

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

async function restoreMissingContextDatabase(member: RecoveryRestoreMember): Promise<'restored' | 'same' | 'conflict'> {
  try {
    if ((await lstat(member.target)).isFile()) return restoreMissingRecoveryFile(member.file, member.target, member.sha256)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  await mkdir(dirname(member.target), { recursive: true, mode: 0o700 })
  const candidate = member.target + '.' + randomUUID() + '.recovery-candidate'
  try {
    await snapshotRecoveryFile(member.file, candidate)
    const db = new DatabaseSync(candidate)
    try { disableRecoveredContextAuthority(db) }
    finally { db.close() }
    const handle = openSync(candidate, 'r')
    try { fsyncSync(handle) } finally { closeSync(handle) }
    try { await link(candidate, member.target) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'conflict'
      throw error
    }
    const directory = openSync(dirname(member.target), 'r')
    try { fsyncSync(directory) } finally { closeSync(directory) }
    return 'restored'
  } finally {
    await rm(candidate, { force: true })
  }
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
            reuseFile,
            automatic
          )
          members.push(member)
          observed.add(target.id)
        } catch (error) {
          gaps.push({ sourceId, memberId: target.id, code: (error as { code?: string }).code ?? 'RECOVERY_SOURCE_UNAVAILABLE' })
        }
      }
      return { revision: createHash('sha256').update(JSON.stringify(members.map(member => [member.id, member.revision]))).digest('hex'), members, gaps }
    }),
    async restoreMissing(member: RecoveryRestoreMember) {
      const target = targets.find(item => item.id === member.id)
      if (!target || relative(directory, target.target).startsWith('..')) throw new Error('The recovery target is outside the Host Context owner.')
      if (target.id === databaseName) return restoreMissingContextDatabase(member)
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
