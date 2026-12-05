import type { WorkspaceRecord } from '../../../shared/contracts'
import type { SourceFilesLocator } from '../../../shared/source-files'
import { checkpointMountedSpaceInputs, useAppStore } from '../store'
import { api } from './api'
import type { SourceFolderRequest } from './source-files-workbench'

/** A child project belongs to the Files device. Its registration must never replace
 * the parent tree's selection, even while its own reply is missing. */
export async function openSourceDirectoryProject(workspace: WorkspaceRecord, parent: SourceFilesLocator,
  path: string, name: string, current: () => boolean) {
  const { hostId, reference: { runtimeId } } = parent.mount
  const target = { hostId, expectedRuntimeId: runtimeId }
  const key = JSON.stringify(['project', runtimeId, path])
  const held = () => useAppStore.getState().sourceFilesInputs.folderRequests[key]
  const prior = held()
  let result = await api.sourceFiles.resolve(target, { kind: 'directory', path,
    ...(prior ? { expectedResource: prior.packet.directory } : {}) })
  if (result.status === 'registration-required') {
    if (prior || held()) throw Error('The original folder registration is unconfirmed. Check the saved registration in Files before opening this project.')
    const packet = result.registration
    if (packet.runtimeId !== runtimeId || packet.directory.hostId !== 'local' || packet.directory.workspacePath !== path)
      throw Error('This directory changed. Refresh the original device folder before opening it.')
    if (!current()) return
    const pending: SourceFolderRequest = { workspace: { id: workspace.id, hostId: workspace.hostId, path: workspace.path }, target, packet }
    useAppStore.setState(({ sourceFilesInputs: inputs }) => ({ sourceFilesInputs: {
      ...inputs, folderRequests: { ...inputs.folderRequests, [key]: pending }
    } }))
    const release = () => useAppStore.setState(state => {
      if (state.sourceFilesInputs.folderRequests[key]?.packet !== packet) return state
      const { [key]: _done, ...folderRequests } = state.sourceFilesInputs.folderRequests
      return { sourceFilesInputs: { ...state.sourceFilesInputs, folderRequests } }
    })
    let dispatched = false
    try {
      await checkpointMountedSpaceInputs()
      if (!current() || held()?.packet !== packet) return
      dispatched = true
      const receipt = await api.spaceMounts.call('register', { hostId, registration: packet })
      if (receipt.reference.runtimeId !== runtimeId || receipt.resource.hostId !== 'local' ||
          receipt.resource.workspacePath !== path || receipt.diskDurability !== 'confirmed')
        throw Error('The original project registration is unconfirmed. Check its saved directory in Files.')
      release()
      const registration = { hostId, reference: receipt.reference, zoneId: receipt.zoneId, workspaceId: receipt.workspaceId }
      result = await api.sourceFiles.resolve(target, { kind: 'directory', path, expectedResource: packet.directory, registration })
    } finally {
      if (!dispatched) release()
    }
  }
  if (result.status !== 'located') throw Error(result.status === 'unconfirmed' ? result.issue.message :
    'No unique project location is confirmed. Check the original folder in the device’s Space.')
  const { mount, resource } = result.locator
  if (mount.hostId !== hostId || mount.reference.runtimeId !== runtimeId || mount.workspaceId !== resource.workspaceId ||
      mount.zoneId !== resource.zoneId || resource.hostId !== 'local' || resource.workspacePath !== path || resource.zonePath !== path)
    throw Error('The project address does not match this directory. Refresh the original folder and try again.')
  if (current()) useAppStore.getState().openOriginalSpaceLocation({ target: mount,
    resource: { id: mount.workspaceId, hostId: resource.hostId, path, name, kind: 'folder' } })
}
