import { watch, type FSWatcher } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join, relative } from 'node:path'
import { captureRecoveryFile, recoverySourceCapture, restoreMissingRecoveryFile } from '@agentmux/core/storage-recovery'
import type { RecoveryGap, RecoveryRestoreMember, RecoverySource } from '@agentmux/core'

const databaseName = 'user-context.sqlite'
const identityName = databaseName + '.sqlite-identity'
const threadsName = 'mote-schedule-threads.sqlite'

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
      return restoreMissingRecoveryFile(member.file, target.target, member.sha256)
    },
    subscribe(changed) {
      const watchers: FSWatcher[] = []
      const targetPaths = new Set(targets.map(item => item.target))
      const watcher = watch(directory, (_event, name) => {
        if (name && targetPaths.has(join(directory, String(name)))) changed()
      })
      watchers.push(watcher)
      return () => { for (const item of watchers) item.close() }
    }
  }
}

export function hostContextStorageDirectory(path: string) {
  return dirname(path)
}
