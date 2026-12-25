import { fileUploadRevision } from '@agentmux/core/files'
import { sameHostConnectionConfiguration } from '@agentmux/host/host-configuration'
import type { ProjectBackupItem, ProjectBackupPreview } from '../../../shared/project-backup'
import type { SshHostConfig } from '../../../shared/contracts'
import { useAppStore } from '../store'
import { fileDocumentKey } from './workbench-tabs'

type State = ReturnType<typeof useAppStore.getState>
type Destination = Pick<State, 'config' | 'sessions' | 'tabs' | 'layouts'>

function safePath(path: string) {
  return path.split('/').every((p) => p && p !== '.' && p !== '..' && !p.includes('\0'))
}

/** A backup can reveal an original view or supply an explicitly chosen copy.
 * A path on another machine never supplies a Session identity or authority. */
export function recoveryAction(
  state: Destination,
  target: SshHostConfig,
  source: ProjectBackupPreview['source'],
  item: ProjectBackupItem
) {
  const config = state.config
  if (
    !config ||
    !sameHostConnectionConfiguration(
      config.hosts.find((h) => h.id === target.id),
      target
    )
  )
    return
  const original = config.hosts.find((h) => h.id === source.id && h.kind === 'ssh' && h.runtimeId === source.runtimeId)
  const owned =
    original &&
    config.workspaces.find((w) => w.hostId === source.id && w.id === item.workspaceId && w.path === item.workspacePath)
  const tab = owned && item.tabId && state.tabs[item.tabId]
  const region = tab && item.regionId && tab.regions[item.regionId]
  if (
    tab &&
    region &&
    !tab.source &&
    tab.workspaceId === item.workspaceId &&
    region.kind === item.kind &&
    (region.kind !== 'file' || region.path === item.path) &&
    ((region.kind !== 'agent' && region.kind !== 'terminal') || (!!item.sessionId && region.sessionId === item.sessionId)) &&
    state.layouts[item.workspaceId]?.groups.some((g) => g.tabOrder.includes(tab.id))
  ) {
    return { kind: 'focus' as const, label: 'Show original', workspaceId: item.workspaceId }
  }
  if (item.kind === 'agent' || item.kind === 'terminal') {
    if (
      owned &&
      item.sessionId &&
      state.sessions.some(
        (s) =>
          s.id === item.sessionId && s.kind === item.kind && s.hostId === source.id && s.workspacePath === item.workspacePath
      )
    ) {
      return { kind: 'session' as const, label: 'Open session', workspaceId: item.workspaceId }
    }
    return
  }
  const paths = config.workspaces.filter((w) => w.hostId === target.id && w.path === item.workspacePath && !w.closeout)
  const destination = target.id === source.id && original ? owned : paths.length === 1 ? paths[0] : undefined
  if (!destination || destination.closeout) return
  const workspaceId = destination.id
  if (item.path && safePath(item.path) && (item.kind === 'file' || item.kind === 'draft')) {
    return { kind: 'file' as const, label: item.kind === 'draft' ? 'Keep beside file' : 'Open file', workspaceId }
  }
  if (!item.path && (item.kind === 'launcher' || item.kind === 'draft')) {
    return { kind: 'launcher' as const, label: item.kind === 'draft' ? 'Open as draft' : 'Open launcher', workspaceId }
  }
}

export async function recoverBackupItem(
  target: SshHostConfig,
  source: ProjectBackupPreview['source'],
  item: ProjectBackupItem,
  isCurrent: () => boolean
) {
  const get = useAppStore.getState
  const pick = () => (isCurrent() ? recoveryAction(get(), target, source, item) : undefined)
  const action = pick()
  const changed = () => new Error('The original view or destination changed. Review the backup again.')
  if (!action) throw changed()
  const { workspaceId } = action
  if (action.kind === 'focus') {
    if (!get().focusRegion(workspaceId, item.tabId!, item.regionId!, 'navigation')) throw changed()
    return
  }
  if (action.kind === 'session') {
    if (!get().selectSession(item.sessionId!)) throw changed()
    return
  }
  const verify = () => {
    const current = pick()
    if (current?.kind !== action.kind || current.workspaceId !== workspaceId || get().activeWorkspaceId !== workspaceId)
      throw changed()
  }
  await get().selectWorkspace(workspaceId)
  verify()
  if (action.kind === 'launcher') {
    const tab = get().openLauncher({
      workspaceId,
      reveal: true,
      ...(item.content === undefined ? {} : { initialTask: { prompt: item.content } })
    })
    if (!tab) throw new Error('The launcher could not open. Your draft is still in the backup.')
    return
  }
  if (!(await get().openFile(item.path!, undefined, undefined, workspaceId)))
    throw new Error('The file could not open. The backup is unchanged.')
  if (item.content === undefined) return
  verify()
  const state = get(),
    layout = state.layouts[workspaceId]
  const tabId = layout?.groups.find((g) => g.id === layout.activeGroupId)?.activeTabId
  const tab = tabId && state.tabs[tabId]
  const surface = tab && tab.regions[tab.layout.activeRegionId]
  if (!surface || surface.kind !== 'file' || surface.workspaceId !== workspaceId || surface.path !== item.path)
    throw changed()
  const key = fileDocumentKey(surface)
  // A backup is never a write baseline. Preserve it as a separate, read-only earlier draft.
  const draft = {
    path: surface.path,
    content: item.content,
    revision: item.revision ?? fileUploadRevision(new TextEncoder().encode(item.content))
  }
  useAppStore.setState((current) => {
    const previous = current.retainedDocumentDrafts[key] ?? []
    if (previous.some((d) => d.content === draft.content) || current.documents[key]?.content === draft.content)
      return current
    return { retainedDocumentDrafts: { ...current.retainedDocumentDrafts, [key]: [...previous, draft] } }
  })
}
