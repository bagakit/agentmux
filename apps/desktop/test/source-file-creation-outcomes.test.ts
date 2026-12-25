import { expect, it, vi } from 'vitest'
import { createSourceFilesWorkbench, emptySourceFilesInputs } from '../src/renderer/src/lib/source-files-workbench'
import type { FileWriteReceipt } from '@agentmux/core/files'

function fixture() {
  const state = emptySourceFilesInputs()
  let current = state
  const workspace = { id: 'w', hostId: 'ssh', path: '/work' }
  const target = { hostId: 'ssh', reference: { runtimeId: 'r', spaceId: 's' } }
  const resource = { workspaceId: 'w', hostId: 'local', workspacePath: '/work', zoneId: 'z', zonePath: '/work', path: '.' }
  const selected = { workspace, target, selection: { kind: 'directory', path: '/work' }, locator: { resource } }
  state.selections.w = selected as (typeof state.selections)[string]
  const write = vi.fn(async (): Promise<FileWriteReceipt> => ({ status: 'written', revision: 'new' }))
  const checkpoint = vi.fn(async () => {})
  const consume = vi.fn(async () => {})
  const api = {
    async call(_: unknown, method: string, params: { path: string }) {
      const witness = { device: '1', inode: '1', size: '0', ctimeNs: '1', mtimeNs: '1', birthtimeNs: '1' }
      const result =
        method === 'file.stat'
          ? { status: 'observed', observation: { root: witness, parent: witness, entry: { kind: 'absent' } } }
          : method === 'file.read'
            ? { status: 'deleted' }
            : await write()
      return { carrierCurrent: true, result: { resource: { ...resource, path: params.path }, result } }
    }
  }
  const client = createSourceFilesWorkbench({
    get: () => current,
    set: (update) => {
      current = update(current)
    },
    workspace: () => workspace,
    checkpoint,
    prepareEffect: () => consume,
    api: api as unknown as Parameters<typeof createSourceFilesWorkbench>[0]['api'],
    runtime: async () => 'r',
    topicAddress: () => undefined,
    register: async () => {
      throw Error('unexpected registration')
    }
  })
  return {
    mkdir: () => client.mkdir('w', 'new-dir'),
    pending: () => Object.keys(current.pending),
    create: () => client.createFile('w', 'file.txt'),
    inspect: () => client.inspectCreation(Object.keys(current.creations)[0]!),
    held: () => Object.keys(current.creations),
    change: () => {
      delete current.selections.w
    },
    write,
    checkpoint,
    consume
  }
}

it.each([
  [{ status: 'error', code: 'ENOSPC', message: 'Disk full' }, /Disk full/],
  [{ status: 'conflict', observedRevision: 'other' }, /exists|another name/i]
] as const)(
  'a definite %s settles only its own file creation and permits an explicit second attempt',
  async (receipt, message) => {
    const f = fixture()
    f.write.mockResolvedValueOnce(receipt)
    await expect(f.create()).rejects.toThrow(message)
    expect(f.held()).toEqual([])
    expect(f.write).toHaveBeenCalledTimes(1)
    await f.create()
    expect(f.consume).toHaveBeenCalledTimes(1)
    expect(f.write).toHaveBeenCalledTimes(2)
  }
)
it('an absent read is not an acknowledgement and cannot replay a possibly sent create', async () => {
  const f = fixture()
  f.write.mockResolvedValueOnce({ status: 'unknown', code: 'LOST', message: 'Save not confirmed' })
  await expect(f.create()).rejects.toThrow()
  await f.inspect()
  await expect(f.create()).rejects.toThrow()
  expect(f.write).toHaveBeenCalledTimes(1)
  expect(f.held()).toHaveLength(1)
})
it('a checkpoint refusal before dispatch cannot poison the next attempt', async () => {
  const f = fixture()
  f.checkpoint.mockRejectedValueOnce(Error('no space'))
  await expect(f.create()).rejects.toThrow('no space')
  expect(f.write).not.toHaveBeenCalled()
  expect(f.held()).toEqual([])
  await f.create()
  expect(f.write).toHaveBeenCalledTimes(1)
})
it('inspection cannot turn a late definite rejection into a missing receipt', async () => {
  const f = fixture()
  f.write.mockImplementationOnce(async () => {
    await f.inspect()
    return { status: 'error', code: 'NO', message: 'Refused' }
  })
  await expect(f.create()).rejects.toThrow('Refused')
  expect(f.held()).toEqual([])
})
it('a success stays final even if the tree refresh fails', async () => {
  const f = fixture()
  f.consume.mockRejectedValueOnce(Error('offline'))
  await expect(f.create()).rejects.toThrow(/created/i)
  expect(f.held()).toEqual([])
  expect(f.write).toHaveBeenCalledTimes(1)
})

it.each(['create', 'mkdir'] as const)('releases %s if selection changed during the checkpoint', async (method) => {
  const f = fixture()
  f.checkpoint.mockImplementationOnce(async () => f.change())
  await expect(f[method]()).rejects.toThrow(/selection changed/)
  expect(f.pending()).toEqual([])
  expect(f.held()).toEqual([])
  expect(f.write).not.toHaveBeenCalled()
})
it('keeps an unanswered dispatch, including after an unsuccessful inspection', async () => {
  const f = fixture()
  f.write.mockRejectedValueOnce(Error('lost reply'))
  await expect(f.create()).rejects.toThrow('lost reply')
  await f.inspect()
  await expect(f.create()).rejects.toThrow(/retained/)
  expect(f.write).toHaveBeenCalledTimes(1)
})
it('keeps the confirmed result and updates the tree if saving the final receipt fails', async () => {
  const f = fixture()
  f.checkpoint.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('full'))
  await f.create()
  expect(f.consume).toHaveBeenCalledTimes(1)
  expect(f.held()).toEqual([])
})
