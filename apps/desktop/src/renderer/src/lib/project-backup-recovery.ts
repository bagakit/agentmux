import { fileUploadRevision } from '@agentmux/core/files'
import { sameHostConnectionConfiguration } from '@agentmux/host/host-configuration'
import type { ProjectBackupItem, ProjectBackupPreview } from '../../../shared/project-backup'
import type { SshHostConfig } from '../../../shared/contracts'
import { setAuthoredWorkbench, useAppStore } from '../store'
import { mainRegionReference } from './desktop-focus-navigation'
import { fileSurface } from './file-document-bookkeeping'
import { mainFileReaderMatches } from './file-source-workspace'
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

export type RecoveryAction = NonNullable<ReturnType<typeof recoveryAction>>

export async function recoverBackupItem(
  target: SshHostConfig,
  source: ProjectBackupPreview['source'],
  item: ProjectBackupItem,
  action: RecoveryAction,
  isCurrent: () => boolean
) {
  const get = useAppStore.getState
  const changed = () => new Error('The original view or destination changed. Review the backup again.')
  const matches = () => {
    const current = recoveryAction(get(), target, source, item)
    return isCurrent() && current?.kind === action.kind && current.workspaceId === action.workspaceId
  }
  if (!matches()) throw changed()
  const { workspaceId } = action
  if (action.kind === 'focus') {
    if (!get().focusRegion(workspaceId, item.tabId!, item.regionId!, 'navigation')) throw changed()
    useAppStore.setState({ mainSurface: 'workbench' })
    return
  }
  if (action.kind === 'session') {
    if (!get().selectSession(item.sessionId!)) throw changed()
    return
  }
  const verify = () => {
    if (!matches() || get().activeWorkspaceId !== workspaceId) throw changed()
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
  if (!(await get().openFileAndReveal(item.path!, undefined, undefined, workspaceId)))
    throw new Error('The file could not open. The backup is unchanged.')
  if (item.content === undefined) return
  verify()
  const state = get()
  const selected = mainRegionReference(state.workbenchSpaceSelection)
  const surface = selected && fileSurface(state.tabs[selected.tabId], selected.regionId)
  if (!surface || surface.workspaceId !== workspaceId || surface.path !== item.path) throw changed()
  const key = fileDocumentKey(surface)
  const document = state.documents[key]
  if (!document) throw new Error('Open a text file to compare this draft. The backup is unchanged.')
  const workspace = state.config?.workspaces.find((w) => w.id === workspaceId)
  if (!mainFileReaderMatches(workspaceId, workspace, surface.path, document.readSource, surface.documentScope))
    throw changed()
  const previous = state.retainedDocumentDrafts[key] ?? []
  if (document.content === item.content || previous.some((d) => d.content === item.content)) return
  // A backup is never a write baseline. Preserve it as a separate, read-only earlier draft.
  const draft = {
    path: surface.path,
    content: item.content,
    revision: item.revision ?? fileUploadRevision(new TextEncoder().encode(item.content))
  }
  setAuthoredWorkbench({
    retainedDocumentDrafts: {
      ...state.retainedDocumentDrafts,
      [key]: [...previous, draft]
    }
  })
}
