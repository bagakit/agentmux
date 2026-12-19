import type { WorkspaceRecord } from '../../../shared/contracts'
import type { SourceFilesLocator } from '../../../shared/source-files'
import { checkpointMountedSpaceInputs, useAppStore } from '../store'
import { api } from './api'
import { sourceFilesWorkspaceMatches, type SourceFolderRequest } from './source-files-workbench'

export const sourceProjectKey = (runtimeId: string, path: string) => JSON.stringify(['project', runtimeId, path])
const registering = new WeakSet<SourceFolderRequest>()
export const registeringSourceProject = (request: SourceFolderRequest) => registering.has(request)

/** A menu click recovers an unknown admission read-only. Only a separate, explicit
 * registration action can submit the same directory after a fresh witness check. */
export async function openSourceDirectoryProject(workspace: WorkspaceRecord | undefined, target: SourceFolderRequest['target'],
  path: string, name: string, current: (reference?: SourceFilesLocator['mount']['reference']) => boolean,
  recovery?: { request: SourceFolderRequest; register: boolean }) {
  const { hostId } = target
  const runtimeId = 'reference' in target ? target.reference.runtimeId : target.expectedRuntimeId
  const key = sourceProjectKey(runtimeId, path)
  const held = () => useAppStore.getState().sourceFilesInputs.folderRequests[key]
  const prior = held()
  if ((recovery && recovery.request !== prior) || (prior && (workspace && !sourceFilesWorkspaceMatches(prior.workspace, workspace) ||
      prior.packet.runtimeId !== runtimeId || prior.target.hostId !== hostId || prior.packet.directory.workspacePath !== path)))
    throw Error('The saved project belongs to another folder or device. Return to the original folder to check it.')
  if (prior && registering.has(prior)) throw Error('This project is still being registered. Its folder will stay open.')
  const result = await api.sourceFiles.resolve(target, { kind: 'directory', path,
    ...(prior ? { expectedResource: prior.packet.directory } : {}) })
  if (!current(result.status === 'located' ? result.locator.mount.reference : undefined) || held() !== prior) return
  const replace = (request: SourceFolderRequest, next?: SourceFolderRequest) => useAppStore.setState(state => {
    if (state.sourceFilesInputs.folderRequests[key] !== request) return state
    const folderRequests = { ...state.sourceFilesInputs.folderRequests }
    if (next) folderRequests[key] = next
    else delete folderRequests[key]
    return { sourceFilesInputs: { ...state.sourceFilesInputs, folderRequests } }
  })
  function open(mount: SourceFilesLocator['mount'], root?: string) {
    useAppStore.getState().openOriginalSpaceLocation({ target: mount,
      resource: { id: mount.workspaceId, hostId: 'local', path, name, kind: 'folder',
        ...(root && root !== path ? { repoPath: root } : {}) } })
  }
  if (result.status === 'located') {
    const { mount, resource } = result.locator
    if (mount.hostId !== hostId || mount.reference.runtimeId !== runtimeId || mount.workspaceId !== resource.workspaceId ||
        mount.zoneId !== resource.zoneId || resource.hostId !== 'local' || resource.workspacePath !== path || resource.zonePath !== path)
      throw Error('The project address does not match this directory. Refresh the original folder and try again.')
    if (result.folder && result.folder.id === mount.workspaceId && result.folder.hostId === resource.hostId && result.folder.path === path) {
      useAppStore.getState().openOriginalSpaceLocation({ target: mount, resource: result.folder })
    } else open(mount, prior?.packet.directory.projectRootPath)
    if (prior) replace(prior)
    return
  }
  if (result.status !== 'registration-required') throw Error(result.status === 'unconfirmed' ? result.issue.message :
    'No unique project location is confirmed. Check the original folder in the device’s Space.')
  if (prior && !recovery?.register) return 'registration-required'
  // The Source verified expectedResource (including device and inode). Never substitute
  // another directory, even if the name in the tree still looks the same.
  const packet = prior?.packet ?? result.registration
  if (packet.runtimeId !== runtimeId || packet.directory.hostId !== 'local' || packet.directory.workspacePath !== path)
    throw Error('This directory changed. Refresh the original device folder before opening it.')
  // A device entry has no enclosing Files workspace. Scope its pending
  // presentation to this exact request, never invent a registered Workspace.
  const origin = prior?.workspace ?? workspace ?? { id: key, hostId, path }
  const pending: SourceFolderRequest = { workspace: { id: origin.id, hostId: origin.hostId, path: origin.path }, target, packet }
  registering.add(pending)
  useAppStore.setState(({ sourceFilesInputs: inputs }) => ({ sourceFilesInputs: {
    ...inputs, folderRequests: { ...inputs.folderRequests, [key]: pending }
  } }))
  let sent = false
  try {
    await checkpointMountedSpaceInputs()
    if (!current() || held() !== pending) return
    sent = true
    const receipt = await api.spaceMounts.call('register', { hostId, registration: packet })
    if (receipt.reference.runtimeId !== runtimeId || receipt.resource.hostId !== 'local' ||
        receipt.resource.workspacePath !== path || receipt.resource.projectRootPath !== packet.directory.projectRootPath ||
        receipt.diskDurability !== 'confirmed')
      throw Error('The original project registration is unconfirmed. Check its saved directory in Files.')
    // The original registration receipt already names the exact Space and Zone.
    // No second catalog or Files read is required for navigation.
    if (current(receipt.reference) && held() === pending) open({ hostId, reference: receipt.reference, zoneId: receipt.zoneId, workspaceId: receipt.workspaceId },
      receipt.resource.projectRootPath)
    replace(pending)
  } catch (cause) {
    if (sent) replace(pending, { ...pending, issue: cause instanceof Error ? cause.message : String(cause) })
    throw cause
  } finally {
    registering.delete(pending)
    if (!sent) replace(pending, prior)
  }
}
