import type { FileDirectoryListing, FileNameListing } from '@agentmux/core/files'
import { currentCoreSpatialGraph, useAppStore, watchFileNavigation, type AppState } from '../store'
import { mintObjectId } from '@agentmux/core/object-id'
import { spaceSessionExecutionRuntime } from '@agentmux/core/space-sessions'
import { fileExplorerContains } from './file-explorer-scope'
import { api } from './api'
import { sourceFilesQuery, sourceFilesMappingMatches } from '../../../shared/source-files'
import { sourceFilesWorkspaceMatches } from './source-files-workbench'
import type { SourceFilesInput, SourceFilesInputs } from './source-files-workbench'
import { isOriginalSourceFileWorkspace, isOriginalSourceWorkspaceProjection, originalSourceEntryByKey, originalSourceEntryForSelection, originalSourceWorkspaceId, originalSpaceResource, originalSpaceWorkspace } from './original-space-navigation'
import { spaceMountKey, type SpaceMountMemberTarget, type SpaceMountRecord } from '../../../shared/space-mount'
import { acceptsMountedSnapshot, mountedSpaceRegions } from './space-mount-view'
import type { WorkspaceRecord } from '../../../shared/contracts'
import type { SourceFilesResolution } from '../../../shared/source-files'

type State = Pick<AppState, 'config' | 'sourceFilesInputs' | 'documents' | 'mountedSpaceInputs' | 'mountedSpaceObservations' | 'activeWorkspaceId' | 'workbenchSpaceSelection'>
/** Error/status updates invalidate an in-flight reader but do not change its cached namespace. */
export function sourceFilesDiscoveryNamespace(workspaceId: string | null, workspace: WorkspaceRecord | undefined,
  source: SourceFilesInput | undefined, pointers: SourceFilesInputs['readSources']): string {
  return JSON.stringify([workspaceId, workspace?.hostId, workspace?.path, source?.target, source?.locator,
    Object.entries(pointers ?? {}).filter(([, pointer]) => pointer.workspaceId === workspaceId).sort(([a], [b]) => a.localeCompare(b))])
}
const sourceUnavailable = () => new Error('The original Source directory is unconfirmed. Its files, editors and requests are kept; check that Source folder before discovering candidates.')

export function memberComposerProject(state: Pick<State, 'mountedSpaceInputs' | 'mountedSpaceObservations'>,
  member: SpaceMountMemberTarget, mount?: SpaceMountRecord) {
  const { reference, regionId, agentSessionId, expectedAdmission, runtimeId } = member.target
  if (!mount || member.hostId !== mount.hostId || reference.runtimeId !== mount.reference.runtimeId ||
      reference.spaceId !== mount.reference.spaceId) return
  const key = spaceMountKey(reference)
  const snapshot = state.mountedSpaceObservations[key]?.snapshot
  if (snapshot) {
    if (!acceptsMountedSnapshot(mount, snapshot)) return
    const region = snapshot.scope.regions.find(item => item.regionId === regionId)
    if (region?.kind !== 'agent' || region.agentSessionId !== agentSessionId ||
        spaceSessionExecutionRuntime(reference.runtimeId, region.execution) !== runtimeId ||
        expectedAdmission?.kind === 'creation' && region.creationOperationId !== expectedAdmission.operationId ||
        expectedAdmission?.kind === 'association' && region.association?.operationId !== expectedAdmission.operationId ||
        !snapshot.scope.tabs.some(tab => tab.tabId === region.tabId && tab.regionIds.includes(regionId) &&
          tab.zoneId === mount.zoneId && tab.workspaceId === mount.workspaceId)) return
  }
  const entry = originalSourceEntryByKey(state, key)
  const saved = entry?.target.hostId === mount.hostId && entry.target.workspaceId === mount.workspaceId &&
    entry.target.zoneId === mount.zoneId ? state.mountedSpaceInputs : undefined
  const resource = originalSpaceResource({ config: null, mountedSpaceInputs: snapshot ? undefined : saved, mountedSpaceObservations: state.mountedSpaceObservations },
    mount, mount.workspaceId, snapshot ? undefined : currentCoreSpatialGraph())
  if (!resource) return
  const workspace: WorkspaceRecord = { ...resource, id: originalSourceWorkspaceId(mount), hostId: mount.hostId,
    kind: resource.kind === 'worktree' ? 'worktree' : 'folder' }
  return { mount, workspace, resource, member }
}
/** Called only for an explicit directory/name observation, never on document input. */
function hasOriginalSource(state: State, workspaceId: string): boolean {
  const workspace = state.config?.workspaces.find(value => value.id === workspaceId)
  return Boolean(state.sourceFilesInputs.selections[workspaceId] ||
    Object.values(state.sourceFilesInputs.pending).some(request => sourceFilesWorkspaceMatches(request.workspace, workspace)) ||
    Object.values(state.sourceFilesInputs.creations).some(request => sourceFilesWorkspaceMatches(request.workspace, workspace)) ||
    Object.values(state.sourceFilesInputs.folderRequests).some(request => sourceFilesWorkspaceMatches(request.workspace, workspace)) ||
    Object.values(state.sourceFilesInputs.readSources ?? {}).some(pointer => pointer.workspaceId === workspaceId) ||
    Object.entries(state.documents).some(([key, document]) => key.startsWith(workspaceId + '\0') && document.readSource))
}

/** An ordinary SSH directory already has a reader. Source discovery must not delay its retry. */
export function independentDirectoryReader(state: State, workspace: WorkspaceRecord): boolean {
  const configured = state.config?.workspaces.find(item => item.id === workspace.id)
  return sourceFilesWorkspaceMatches(workspace, configured) &&
    state.config?.hosts.some(host => host.id === workspace.hostId && host.kind === 'ssh') === true &&
    !(state.workbenchSpaceSelection?.workspaceId === workspace.id && state.workbenchSpaceSelection.sourceRuntimeId) &&
    !isOriginalSourceWorkspaceProjection(workspace.id) && !isOriginalSourceFileWorkspace(workspace.id) &&
    !originalSourceEntryForSelection(state, workspace.id) &&
    !hasOriginalSource(state, workspace.id)
}

export async function retryWorkspaceDirectory(state: State & Pick<AppState, 'resolveFilesSource'>,
  workspaceId: string, workspace: WorkspaceRecord | undefined, refresh: () => Promise<void>, onSource?: (result: SourceFilesResolution) => void) {
  const independent = workspace?.id === workspaceId && independentDirectoryReader(state, workspace)
  const check = state.resolveFilesSource(workspaceId).then(onSource)
  if (independent) {
    const [source, directory] = await Promise.allSettled([check, refresh()])
    if (source.status === 'rejected') throw source.reason
    if (directory.status === 'rejected') throw directory.reason
  } else {
    await check
    await refresh()
  }
}

async function sourceListing(workspaceId: string, path: string, mode: 'directory' | undefined, get: () => State) {
  const before = get(), input = before.sourceFilesInputs.selections[workspaceId]
  if (!input) { if (hasOriginalSource(before, workspaceId)) throw sourceUnavailable(); return null }
  if (!input.locator || !sourceFilesWorkspaceMatches(input.workspace, originalSpaceWorkspace(before, workspaceId, currentCoreSpatialGraph()))) throw sourceUnavailable()
  const reply = await api.sourceFiles.call(input.target, 'file.list', { ...sourceFilesQuery(input.locator, path), ...(mode ? { mode } : {}) })
  const after = get()
  if (after.sourceFilesInputs.selections[workspaceId] !== input ||
      !sourceFilesWorkspaceMatches(input.workspace, originalSpaceWorkspace(after, workspaceId, currentCoreSpatialGraph())) ||
      !reply.carrierCurrent || !reply.result.resource || !sourceFilesMappingMatches(input.locator, reply.result.resource, path)) throw sourceUnavailable()
  if (reply.result.result.status === 'unknown') throw new Error(reply.result.result.message)
  return reply.result.result
}
export async function listWorkspaceFileNames(workspaceId: string, get: () => State): Promise<FileNameListing> {
  const result = await sourceListing(workspaceId, '', undefined, get)
  if (result) { if (result.status !== 'listed') throw sourceUnavailable(); return result }
  const legacy = await api.files.list(workspaceId)
  if (hasOriginalSource(get(), workspaceId)) throw sourceUnavailable()
  return legacy
}
function directoryChildren(result: FileDirectoryListing, path: string) {
  return result.entries.map(entry => ({ ...entry, path: path ? path + '/' + entry.name : entry.name }))
}

export async function readWorkspaceDirectory(workspaceId: string, path: string, get: () => State): Promise<Pick<FileDirectoryListing, 'entries' | 'complete'>> {
  const result = await sourceListing(workspaceId, path, 'directory', get)
  if (result) {
    if (result.status !== 'directory-listed') throw sourceUnavailable()
    // Public children are Source Workspace-relative; this projection uses the exact
    // original queried display directory, never a guessed Host/Zone/root mapping.
    return { ...result, entries: directoryChildren(result, path) }
  }
  const entries = await api.files.readDirectory(workspaceId, path)
  if (hasOriginalSource(get(), workspaceId)) throw sourceUnavailable()
  return { entries, complete: true }
}

/** Both file picker and completion resolve the project, independently of the Agent's device. */
export async function readComposerDirectory(workspace: WorkspaceRecord, path: string,
  mount?: SpaceMountRecord | null, signal?: AbortSignal) {
  return (await listComposerDirectory(workspace, path, mount, signal)).entries
}

export async function listComposerDirectory(workspace: WorkspaceRecord, path: string,
  mount?: SpaceMountRecord | null, signal?: AbortSignal): Promise<Pick<FileDirectoryListing, 'entries' | 'complete' | 'partialReason'>> {
  if (mount === undefined) return { entries: await api.files.readDirectory(workspace.id, path), complete: true, partialReason: null }
  const result = await mountedComposerListing(workspace, path, mount, 'directory', signal)
  if (result.status !== 'directory-listed') throw sourceUnavailable()
  return { ...result, entries: directoryChildren(result, path) }
}

/** One bounded name search per open query, using the same project owner as the folder list. */
export async function listComposerFileNames(workspace: WorkspaceRecord, mount?: SpaceMountRecord | null,
  signal?: AbortSignal, directory?: string): Promise<FileNameListing> {
  if (mount === undefined) {
    if (!directory) return api.files.list(workspace.id)
    const result = await api.files.list(workspace.id, directory)
    return { ...result, files: result.files.map(path => directory + '/' + path) }
  }
  const result = await mountedComposerListing(workspace, '', mount, undefined, signal)
  if (result.status !== 'listed') throw sourceUnavailable()
  return result
}

async function mountedComposerLocator(workspace: WorkspaceRecord, mount: SpaceMountRecord | null, signal?: AbortSignal) {
  if (!mount || mount.hostId !== workspace.hostId ||
      isOriginalSourceWorkspaceProjection(workspace.id) && workspace.id !== originalSourceWorkspaceId(mount)) throw sourceUnavailable()
  const target = { hostId: mount.hostId, reference: mount.reference }
  const resolved = await api.sourceFiles.resolve(target, { kind: 'mount', mount }, signal)
  if (resolved.status === 'unconfirmed') throw new Error(resolved.issue.message)
  if (resolved.status !== 'located') throw sourceUnavailable()
  const { locator } = resolved, { resource } = locator
  if (locator.mount.hostId !== mount.hostId || locator.mount.reference.runtimeId !== mount.reference.runtimeId ||
      locator.mount.reference.spaceId !== mount.reference.spaceId || locator.mount.zoneId !== mount.zoneId ||
      locator.mount.workspaceId !== mount.workspaceId || resource.workspaceId !== mount.workspaceId ||
      resource.zoneId !== mount.zoneId || resource.workspacePath !== workspace.path ||
      isOriginalSourceWorkspaceProjection(workspace.id) && resource.zonePath !== workspace.path) throw sourceUnavailable()
  signal?.throwIfAborted()
  return { target, locator }
}

async function mountedComposerListing(workspace: WorkspaceRecord, path: string,
  mount: SpaceMountRecord | null, mode: 'directory' | undefined, signal?: AbortSignal) {
  const { target, locator } = await mountedComposerLocator(workspace, mount, signal)
  const listing = await api.sourceFiles.call(target, 'file.list', {
    ...sourceFilesQuery(locator, path), spaceId: target.reference.spaceId, ...(mode ? { mode } : {})
  }, signal)
  if (!listing.carrierCurrent || !listing.result.resource ||
      !sourceFilesMappingMatches(locator, listing.result.resource, path)) throw sourceUnavailable()
  const result = listing.result.result
  if (result.status === 'unknown') throw new Error(result.message)
  return result
}

export async function openMemberComposerFile(project: NonNullable<ReturnType<typeof memberComposerProject>>,
  path: string, current: () => boolean): Promise<void> {
  const { mount, workspace, resource, member } = project
  if (!path || !fileExplorerContains('', path, workspace.path)) throw sourceUnavailable()
  const navigation = watchFileNavigation()
  const active = () => navigation.current() && current()
  try {
    const { target, locator } = await mountedComposerLocator(workspace, mount)
    if (locator.resource.hostId !== resource.hostId) throw sourceUnavailable()
    const checked = await api.sourceFiles.call(target, 'file.stat', { ...sourceFilesQuery(locator, path), spaceId: mount.reference.spaceId })
    if (!checked.carrierCurrent || !checked.result.resource || !sourceFilesMappingMatches(locator, checked.result.resource, path) ||
        checked.result.result.status !== 'observed' || checked.result.result.observation.entry.kind !== 'file') throw sourceUnavailable()
    const snapshot = await api.spaceMounts.call('snapshot', target)
    if (!active()) return
    const store = useAppStore.getState()
    const verifyProject = (value: typeof snapshot) => {
      const selected = memberComposerProject({ mountedSpaceInputs: undefined, mountedSpaceObservations: {
        [spaceMountKey(mount.reference)]: { snapshot: value, reading: false }
      } }, member, mount)
      if (selected?.resource.hostId !== resource.hostId || selected.resource.path !== resource.path) throw sourceUnavailable()
    }
    verifyProject(snapshot)
    const matches = (value: typeof snapshot) => mountedSpaceRegions(value).filter(({ region, tab }) =>
      tab.workspaceId === mount.workspaceId && tab.zoneId === mount.zoneId && region.kind === 'file' &&
      region.file?.workspaceId === mount.workspaceId && region.file.path === path && tab.regionIds.includes(region.regionId))
    const found = matches(snapshot)
    if (found.length > 1) throw new Error('This file is open in multiple original tabs. Select its original tab in the project.')
    const tabId = found[0]?.tab.tabId ?? mintObjectId()
    const regionId = found[0]?.region.regionId ?? mintObjectId()
    if (!found.length) {
      await api.spaceMounts.call('apply', { ...target, edit: { reference: mount.reference, expectedRevision: snapshot.revision, changes: {
        tabs: [{ tabId, zoneId: mount.zoneId, workspaceId: mount.workspaceId, name: null, regionIds: [regionId] }],
        regions: [{ regionId, tabId, kind: 'file', agentSessionId: null, runId: null, execution: null,
          file: { workspaceId: mount.workspaceId, path, zoneRelativePath: path } }]
      } } })
    }
    const confirmed = found.length ? snapshot : await api.spaceMounts.call('snapshot', target)
    if (!active()) return
    if (!found.length) verifyProject(confirmed)
    if (!matches(confirmed).some(({ region }) => region.tabId === tabId && region.regionId === regionId))
      throw new Error('The original file tab is unconfirmed. Refresh the original project and check its tabs.')
    store.observeSpaceMount(mount, { snapshot: confirmed, reading: false })
    store.openOriginalSpaceLocation({ target: mount, resource, occurrence: { tabId, regionId } })
  } finally { navigation.release() }
}
