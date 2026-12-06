import { execFile } from 'node:child_process'
import { isAbsolute, resolve } from 'node:path'
import { promisify } from 'node:util'
import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'
import { isFolderWorkspace, isScratchWorkspaceId, type LocalFolderIdentity, type WorkspaceFolderCheck, type WorkspaceRecord } from '../shared/contracts.js'
import { configValuesEqual } from '../shared/config-edit.js'
import type { ConfigOwner } from './config-owner.js'
import { findWorkspaceByLocation } from './workspace-location.js'

type FolderLocation = { path: string; folderIdentity: LocalFolderIdentity }
const nativeHelper = resolve(import.meta.dirname, '../../resources/bin/agentmux-workspace-move')
const run = promisify(execFile)

/** One name or volume/file-ID lookup, without reading any directory entries. */
export async function observeLocalFolder(address: string | LocalFolderIdentity): Promise<FolderLocation | undefined> {
  if (process.platform !== 'darwin' || typeof address === 'string' && !isAbsolute(address)) return
  const args = typeof address === 'string' ? [address] : [...address.volume.map(String), address.inode]
  try {
    const { stdout } = await run(nativeHelper, ['--directory-location', ...args], { maxBuffer: 16_384 })
    const separator = stdout.indexOf('\n')
    const fields = /^(-?\d+) (-?\d+) (\d+) (-?\d+\.\d{9}) (-|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/u.exec(stdout.slice(0, separator))
    const path = stdout.slice(separator + 1)
    if (separator < 0 || !fields || !isAbsolute(path) || fields[4] === '0.000000000') return
    return { path, folderIdentity: {
      volume: [Number(fields[1]), Number(fields[2])], inode: fields[3]!, birthTime: fields[4]!,
      ...(fields[5] !== '-' ? { volumeUuid: fields[5]! } : {})
    } }
  } catch {
    return undefined
  }
}

/** A mount locator can change. A different known volume never inherits a Workspace. */
export function sameLocalFolder(saved: LocalFolderIdentity, observed: LocalFolderIdentity | undefined,
    fixedSurveyAddress = false): boolean {
  if (!observed || saved.inode !== observed.inode || saved.birthTime !== observed.birthTime) return false
  if (saved.volumeUuid) return saved.volumeUuid === observed.volumeUuid
  // A dedicated Survey directory is selected by the original Host and exact canonical
  // address. Without a saved UUID, this permits refreshing only its mount device.
  return saved.volume[1] === observed.volume[1] && (saved.volume[0] === observed.volume[0] ||
    fixedSurveyAddress && observed.volumeUuid !== undefined)
}

export function localFolderLocation(workspace: WorkspaceRecord, path: string, observation: FolderLocation | undefined): WorkspaceRecord {
  const { folderIdentity: _previous, ...original } = workspace
  const actual = observation?.path ?? path
  return { ...original, path: actual, ...(original.repoPath === original.path ? { repoPath: actual } : {}),
    ...(observation ? { folderIdentity: observation.folderIdentity } : {}) }
}

export async function checkLocalFolder(workspaceId: string, owner: ConfigOwner): Promise<WorkspaceFolderCheck> {
  const original = owner.current.workspaces.find(item => item.id === workspaceId)
  if (!original || original.hostId !== 'local' || !isFolderWorkspace(original) || original.closeout ||
      isScratchWorkspaceId(original.id) || original.id === NOTES_WORKSPACE_ID) return { status: 'current' }
  const saved = original.folderIdentity
  const current = (): WorkspaceFolderCheck => {
    const workspace = owner.current.workspaces.find(item => item.id === workspaceId && item.hostId === 'local')
    return workspace ? { status: 'current', workspace } : { status: 'current' }
  }
  const observed = await observeLocalFolder(original.path)
  const location = !saved || sameLocalFolder(saved, observed?.folderIdentity) ? observed : await observeLocalFolder(saved)
  if (!configValuesEqual(owner.current.workspaces.find(item => item.id === workspaceId), original)) return current()
  if (!location || saved && !sameLocalFolder(saved, location.folderIdentity)) {
    return saved && observed ? { status: 'unconfirmed', message: 'The registered path now points to a different folder. Choose a new folder for the original Workspace.' }
      : current()
  }
  if (location.path !== original.path && location.path.split('/').some(segment => segment === '.Trash' || segment === '.Trashes')) {
    return { status: 'unconfirmed', message: 'The original folder is in the Trash. Restore it or choose a new folder for the original Workspace.' }
  }
  const updated = localFolderLocation(original, location.path, location)
  if (configValuesEqual(original, updated)) return current()
  let occupied = false
  const config = await owner.update(current => {
    if (!configValuesEqual(current.workspaces.find(item => item.id === workspaceId), original)) return current
    const other = findWorkspaceByLocation(current.workspaces, original.hostId, updated.path)
    if (other && other.id !== workspaceId) {
      occupied = true
      return current
    }
    return { ...current, workspaces: current.workspaces.map(item => item.id === workspaceId ? updated : item) }
  })
  if (occupied) return { status: 'unconfirmed', message: 'The original folder moved to a path already registered by another Workspace.' }
  const committed = config.workspaces.find(item => item.id === workspaceId)
  return committed && configValuesEqual(committed, updated) ? { status: 'updated', workspace: committed } : current()
}
