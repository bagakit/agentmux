import { mkdir, mkdtemp, realpath, rename, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ConfigOwner } from '../src/main/config-owner.js'
import { ConfigStore, DEFAULT_CONFIG } from '../src/main/config-store.js'
import { registerWorkspace } from '../src/main/settings-workspace-add-control.js'
import { checkLocalFolder, sameLocalFolder } from '../src/main/workspace-folder-location.js'
import { rebindLocalFolder } from '../src/main/workspace-rebind.js'

vi.mock('electron', () => ({ app: { getPath: () => process.cwd() } }))

const directories: string[] = []
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-folder-location-')))
  directories.push(root)
  const config = new ConfigStore(join(root, 'config.json'))
  let current = await config.save(structuredClone(DEFAULT_CONFIG))
  const save = vi.fn(async (next: typeof current) => await config.save(next))
  function owner() {
    return new ConfigOwner({ read: () => current, save, publish: saved => { current = saved } })
  }
  const original = join(root, 'original'), moved = join(root, 'moved')
  await mkdir(original)
  const { workspace } = await registerWorkspace({ hostId: 'local', name: 'Original', path: original }, owner(), () => true)
  save.mockClear()
  return { owner, config, save, workspace, original, moved, reload: async () => { current = await config.readSaved() } }
}

it.skipIf(process.platform !== 'darwin')('checks a moved original after reopening configuration, even if its old name was reused', async () => {
  const f = await fixture()
  expect(f.workspace.folderIdentity).toBeDefined()
  expect(await checkLocalFolder(f.workspace.id, f.owner())).toEqual({ status: 'current', workspace: f.workspace })
  expect(f.save).not.toHaveBeenCalled()
  await rename(f.original, f.moved)
  await mkdir(f.original)
  await f.reload()
  expect(await checkLocalFolder(f.workspace.id, f.owner())).toEqual({ status: 'updated', workspace: { ...f.workspace, path: f.moved } })
  expect(f.save).toHaveBeenCalledTimes(1)
  expect((await f.config.readSaved()).workspaces.find(item => item.id === f.workspace.id)?.path).toBe(f.moved)
})

it.skipIf(process.platform !== 'darwin')('registering the same folder at its new location updates the original record', async () => {
  const f = await fixture()
  await rename(f.original, f.moved)
  const receipt = await registerWorkspace({ hostId: 'local', path: f.moved }, f.owner(), () => true)
  expect(receipt).toEqual({ changed: true, workspace: { ...f.workspace, path: f.moved } })
  expect((await f.config.readSaved()).workspaces.filter(item => item.path === f.original || item.path === f.moved)).toEqual([receipt.workspace])
})

it.skipIf(process.platform !== 'darwin')('preserves two registered identities when a move reaches an occupied Workspace address', async () => {
  const f = await fixture()
  await mkdir(f.moved)
  const other = await registerWorkspace({ hostId: 'local', path: f.moved }, f.owner(), () => true)
  await rename(f.moved, f.moved + '-other')
  await rename(f.original, f.moved)
  f.save.mockClear()
  const owner = f.owner()
  expect(await checkLocalFolder(f.workspace.id, owner)).toMatchObject({ status: 'unconfirmed' })
  expect(f.save).not.toHaveBeenCalled()
  expect(owner.current.workspaces).toEqual(expect.arrayContaining([other.workspace, f.workspace]))
})

it.skipIf(process.platform !== 'darwin')('an explicit folder choice establishes the new original identity', async () => {
  const f = await fixture()
  await mkdir(f.moved)
  const owner = f.owner()
  const { workspace } = await rebindLocalFolder(f.workspace.id, owner.current, {
    chooseDirectory: async () => ({ canceled: false, filePaths: [f.moved] }),
    save: (next, previous) => owner.edit(previous, next)
  })
  expect(workspace).toMatchObject({ id: f.workspace.id, path: f.moved })
  expect(workspace?.folderIdentity).toBeDefined()
  expect(workspace?.folderIdentity).not.toEqual(f.workspace.folderIdentity)
  expect(await checkLocalFolder(f.workspace.id, owner)).toEqual({ status: 'current', workspace })
})

it.skipIf(process.platform !== 'darwin')('refreshes a remounted volume once and refuses a different UUID at the same address', async () => {
  const f = await fixture()
  const owner = f.owner()
  const original = f.workspace.folderIdentity!
  expect(original.volumeUuid).toBeTruthy()
  const replace = async (folderIdentity: typeof original) => {
    await owner.update(current => ({ ...current, workspaces: current.workspaces.map(item =>
      item.id === f.workspace.id ? { ...item, folderIdentity } : item) }))
    await f.reload()
    f.save.mockClear()
  }
  await replace({ ...original, volume: [original.volume[0] ^ 1, original.volume[1]] })
  expect(await checkLocalFolder(f.workspace.id, owner)).toEqual({ status: 'updated', workspace: f.workspace })
  expect(await checkLocalFolder(f.workspace.id, owner)).toEqual({ status: 'current', workspace: f.workspace })
  expect(f.save).toHaveBeenCalledOnce()

  await replace({ ...original, volumeUuid: '11111111-1111-4111-8111-111111111111' })
  expect(await checkLocalFolder(f.workspace.id, owner)).toMatchObject({ status: 'unconfirmed' })
  await expect(registerWorkspace({ hostId: 'local', path: f.original }, owner, () => true)).rejects.toThrow(/different folder/)
  expect(f.save).not.toHaveBeenCalled()
})

it.skipIf(process.platform !== 'darwin')('does not adopt a redirected legacy address when the former mount cannot establish a move', async () => {
  const f = await fixture()
  const owner = f.owner()
  const { volume, inode, birthTime } = f.workspace.folderIdentity!
  const legacy = { ...f.workspace, folderIdentity: { inode, birthTime, volume: [volume[0] ^ 1, volume[1]] as [number, number] } }
  await owner.update(current => ({ ...current, workspaces: current.workspaces.map(item => item.id === legacy.id ? legacy : item) }))
  f.save.mockClear()
  await rename(f.original, f.moved)
  await symlink(f.moved, f.original)
  expect(await checkLocalFolder(legacy.id, owner)).toMatchObject({ status: 'unconfirmed' })
  expect(f.save).not.toHaveBeenCalled()
  const path = legacy.path
  expect(sameLocalFolder(legacy, { path, folderIdentity: { inode, birthTime, volume } })).toBe(false)
  expect(sameLocalFolder(legacy, { path, folderIdentity: { ...f.workspace.folderIdentity!, volume: [volume[0], volume[1] ^ 1] } })).toBe(false)
})

it.skipIf(process.platform !== 'darwin').each(['open', 'register'])(
  'upgrades a legacy mount at the original canonical address on %s and persists it once',
  async action => {
    const f = await fixture()
    const owner = f.owner()
    const { volumeUuid, volume, ...file } = f.workspace.folderIdentity!
    expect(volumeUuid).toBeTruthy()
    const legacy = { ...file, volume: [volume[0] ^ 1, volume[1]] as [number, number] }
    await owner.update(current => ({ ...current, workspaces: current.workspaces.map(item =>
      item.id === f.workspace.id ? { ...item, folderIdentity: legacy } : item) }))
    await f.reload()
    f.save.mockClear()
    if (action === 'open') {
      expect(await checkLocalFolder(f.workspace.id, owner)).toEqual({ status: 'updated', workspace: f.workspace })
    } else {
      expect(await registerWorkspace({ hostId: 'local', path: f.original }, owner, () => true))
        .toEqual({ changed: true, workspace: f.workspace })
    }
    await f.reload()
    expect(await checkLocalFolder(f.workspace.id, f.owner())).toEqual({ status: 'current', workspace: f.workspace })
    expect(f.save).toHaveBeenCalledOnce()
  }
)
