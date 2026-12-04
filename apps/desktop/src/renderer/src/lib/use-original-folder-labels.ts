import { useEffect, useState } from 'react'
import type { OriginalFolderIndexEntry, OriginalFolderSpace } from '../../../shared/space-mount'
import { api } from './api'

type Entry = OriginalFolderSpace | OriginalFolderIndexEntry
const isFolder = (entry: Entry): entry is OriginalFolderSpace => 'zoneId' in entry.target
type Label = { text: string; detail: string }

/** Qualify indistinguishable paths for display. Opening always uses the original binding. */
export function useOriginalFolderLabels(entries: readonly Entry[] | undefined, visible = true) {
  const paths = new Map<string, OriginalFolderSpace[]>()
  for (const entry of entries ?? []) {
    if (!isFolder(entry)) continue
    const group = paths.get(entry.resource.path) ?? []
    group.push(entry)
    paths.set(entry.resource.path, group)
  }
  const duplicates = [...paths.values()].filter(group => group.length > 1)
  const first = duplicates[0]?.[0]?.target
  const hostId = visible && first?.hostId, runtimeId = first?.reference.runtimeId
  const [list, setList] = useState<{ hostId: string; runtimeId: string; ids?: Set<string>; issue?: string }>()
  useEffect(() => {
    if (!hostId || !runtimeId) return
    const controller = new AbortController()
    void api.spaceMounts.call('resources', { hostId }, controller.signal).then(source => {
      if (controller.signal.aborted) return
      if (source.hostId !== hostId || source.runtimeId !== runtimeId) {
        setList({ hostId, runtimeId, issue: 'Could not confirm the original device.' })
        return
      }
      setList({ hostId, runtimeId, ids: new Set(source.workspaces.map(w => JSON.stringify([w.hostId, w.workspaceId, w.path]))) })
    }, cause => {
      if (!controller.signal.aborted) setList({ hostId, runtimeId, issue: String(cause) })
    })
    return () => controller.abort()
  }, [hostId, runtimeId])
  const source = list && list.hostId === hostId && list.runtimeId === runtimeId ? list : undefined
  const labels = new Map<string, Label>()
  for (const group of duplicates) {
    const kinds = group.map(({ resource }) => !source?.ids ? 'Workspace' :
      source.ids.has(JSON.stringify([resource.hostId, resource.id, resource.path])) ? 'Listed' : 'Saved')
    const counts = new Map<string, number>()
    for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1)
    group.forEach((entry, index) => {
      const kind = kinds[index]!
      const text = counts.get(kind) === 1 ? kind : kind + ' ' + (index + 1)
      const detail = kind === 'Listed' ? 'Listed by the original device' : kind === 'Saved'
        ? 'Saved binding. This workspace was not listed by the original device.' : source?.issue ?? 'Checking the original workspace list…'
      labels.set(entry.target.zoneId, { text, detail: detail + '\n' + entry.resource.path + '\nWorkspace ' + entry.resource.id + '\nZone ' + entry.target.zoneId })
    })
  }
  return labels
}
