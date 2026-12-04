import { useEffect, useState } from 'react'
import type { OriginalFolderSpace } from '../../../shared/space-mount'
import { api } from './api'

export function folderKey({ target, resource }: OriginalFolderSpace) {
  return JSON.stringify([target.hostId, target.reference.runtimeId, target.reference.spaceId, resource.hostId, resource.path])
}

/** Group navigation only. No address, file input or Tab is rewritten. */
export function folderGroups(folders: readonly OriginalFolderSpace[]) {
  const groups = new Map<string, OriginalFolderSpace[]>()
  for (const folder of folders) {
    const key = folderKey(folder)
    const group = groups.get(key)
    if (group) group.push(folder)
    else groups.set(key, [folder])
  }
  return [...groups.values()]
}

type Directory = { ids?: Set<string>; issue?: string }
export async function readFolderDirectory({ hostId, reference }: OriginalFolderSpace['target'], signal: AbortSignal): Promise<Directory> {
  try {
    const source = await api.spaceMounts.call('resources', { hostId }, signal)
    if (source.hostId !== hostId || source.runtimeId !== reference.runtimeId) return { issue: 'Could not confirm the original device.' }
    if (source.workspaceIssue) return { issue: source.workspaceIssue }
    return { ids: new Set(source.workspaces.map(w => JSON.stringify([w.hostId, w.workspaceId, w.path]))) }
  } catch (cause) {
    return { issue: cause instanceof Error ? cause.message : String(cause) }
  }
}

export function listedFolder({ resource }: OriginalFolderSpace, directory?: Directory) {
  return directory?.ids?.has(JSON.stringify([resource.hostId, resource.id, resource.path]))
}
export function currentFolder(group: OriginalFolderSpace[], directory?: Directory) {
  if (group.length === 1) return group[0]
  const listed = group.filter(folder => listedFolder(folder, directory))
  return listed.length === 1 ? listed[0] : undefined
}

/** Recheck only when the device or set of conflicting addresses changes, never on Tab/Run events. */
export function useOriginalFolderLabels(groups: OriginalFolderSpace[][], visible: boolean) {
  const duplicates = groups.filter(group => group.length > 1).flat()
  const first = duplicates[0]?.target
  const key = first && JSON.stringify(duplicates.map(f => [folderKey(f), f.target.zoneId, f.target.workspaceId]))
  const [attempt, setAttempt] = useState(0)
  const [read, setRead] = useState<{ key: string; directory: Directory }>()
  useEffect(() => {
    if (!visible || !key || !first) return
    const controller = new AbortController()
    void readFolderDirectory(first, controller.signal).then(directory => {
      if (!controller.signal.aborted) setRead({ key, directory })
    })
    return () => controller.abort()
  }, [visible, key, attempt])
  return { directory: read && read.key === key ? read.directory : undefined, retry: () => setAttempt(n => n + 1) }
}
