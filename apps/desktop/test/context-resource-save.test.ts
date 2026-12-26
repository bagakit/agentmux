// @vitest-environment happy-dom
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dialog } from 'electron'
import { USER_CONTEXT_SAVE_PROGRESS } from '../src/shared/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import type { UserContextChannel } from '@agentmux/core'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { ContextMux } from '../../host/src/context/amux/index'

afterEach(() => {
  Reflect.deleteProperty(dialog, 'showSaveDialog')
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  bridge.invoke.mockReset()
})

const source = { adapterId: 'fixture', accountId: 'original', channelId: 'room' }
const target = { source, sequence: 1, resourceId: 'recording' }
const file = 'clip.mov'

async function setup(streamResource: NonNullable<UserContextChannel['streamResource']>) {
  const desktop = await owningBridge()
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
  const output = join(bridge.directory, 'destination')
  await mkdir(output)
  const path = join(output, file)
  const choose = vi.fn(async () => ({ canceled: false, filePath: path }))
  Object.assign(dialog, { showSaveDialog: choose })
  const owner = new ContextMux({ path: ':memory:', authorize: vi.fn(), profile: vi.fn(),
    channels: [{ adapterId: source.adapterId, account: async () => source.accountId,
      collect: async () => ({ cursor: 'end', more: false, events: [
        { id: 'message', at: 1, senderId: 'member', kind: 'video', text: '', resources: [target.resourceId] }
      ] }), streamResource }] })
  const server = new AgentMuxControlServer({ socketPath: join(bridge.directory, 'save.sock'), userContext: owner })
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  const dispose = async () => {
    await rpc.dispose()
    await server.stop()
    owner.close()
    await desktop.dispose()
  }
  try {
    await server.start()
    Object.assign(desktop.client, { forwardRpc: rpc.call.bind(rpc) })
    const { api } = await import('../src/renderer/src/lib/api')
    await api.userContext.call('context.source', { source, enabled: true, retention: 'full' })
    await api.userContext.call('context.collect', { source })
    return { sender: desktop.sender, path, output, save: api.userContext.saveResource!, choose, dispose }
  } catch (cause) { await dispose(); throw cause }
}

it('publishes more than 8 MiB from the original Host, exposing only progress to the trusted document', async () => {
  const length = 256 * 1024
  const parts = 33
  let pulls = 0
  const { sender, output, path, save, choose, dispose } = await setup(async function* () {
    while (pulls < parts) yield Buffer.alloc(length, ++pulls)
  })
  try {
    const progress: number[] = []
    const signal = new AbortController().signal
    const handler = bridge.handlers.get('userContext:save')!
    expect(() => handler({ sender, senderFrame: {} }, 'token', target, file)).toThrow('Untrusted application')
    for (const extra of [{ path }, { purpose: 'preview' }, { transfer: { offset: 0 } }])
      await expect(bridge.invoke('userContext:save', 'token', { ...target, ...extra }, file))
        .resolves.toMatchObject({ ok: false, error: { code: 'INVALID_CONTROL_REQUEST' } })
    expect(choose).not.toHaveBeenCalled()
    choose.mockResolvedValueOnce({ canceled: true, filePath: path })
    await expect(save(target, file, vi.fn(), signal)).resolves.toEqual({ status: 'cancelled' })
    expect(pulls).toBe(0)
    await expect(save(target, '../private/clip.mov', bytes => progress.push(bytes), signal))
      .resolves.toEqual({ status: 'saved', bytes: parts * length })
    expect(choose).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ defaultPath: file }))
    expect(progress[0]).toBe(length)
    expect(bridge.listeners.get(USER_CONTEXT_SAVE_PROGRESS)?.size).toBe(0)
    expect(await readdir(output)).toEqual([file])
    const data = await readFile(path)
    expect(data.length).toBe(parts * length)
    for (let i = 0; i < parts; i++)
      expect(data.subarray(i * length, (i + 1) * length).equals(Buffer.alloc(length, i + 1))).toBe(true)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
  } finally { await dispose() }
}, 60_000)

it('keeps the chosen file on stop, navigation, interruption and concurrent change, then allows a fresh save', async () => {
  let scenario = 'stop'
  let closed = 0
  const desktop = await setup(async function* () {
    try {
      yield Buffer.from('first')
      if (scenario === 'offline') throw Error('Offline')
      if (scenario.startsWith('race')) await writeFile(desktop.path, 'another writer')
      yield Buffer.from('last')
    } finally { closed++ }
  })
  const { output, path, save, dispose, sender } = desktop
  try {
    await writeFile(path, 'original')
    for (scenario of ['stop', 'navigation', 'offline', 'race', 'race-new', 'retry']) {
      if (scenario === 'race-new') await unlink(path)
      const controller = new AbortController()
      const pending = save(target, file, () => {
        if (scenario === 'stop') controller.abort()
        if (scenario === 'navigation') sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
      }, controller.signal)
      if (scenario === 'stop' || scenario === 'navigation') await expect(pending).resolves.toEqual({ status: 'cancelled' })
      if (scenario === 'offline') await expect(pending).rejects.toThrow()
      if (scenario === 'race') await expect(pending).rejects.toThrow('destination changed')
      if (scenario === 'race-new') await expect(pending).rejects.toThrow('new file appeared')
      if (scenario === 'retry') await expect(pending).resolves.toEqual({ status: 'saved', bytes: 9 })
      expect(await readFile(path, 'utf8')).toBe(scenario.startsWith('race') ? 'another writer' : scenario === 'retry' ? 'firstlast' : 'original')
      expect(await readdir(output)).toEqual([file])
    }
    expect(closed).toBe(6)
    expect(bridge.listeners.get(USER_CONTEXT_SAVE_PROGRESS)?.size).toBe(0)
  } finally { await dispose() }
}, 60_000)
