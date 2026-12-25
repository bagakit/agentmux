import { lstat, realpath, rename, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxCreationAuthority } from '../../../packages/core/src/agent-creation-authority.js'
import { AgentMuxHostedRuntimeService } from '../../../packages/core/src/hosted-runtime-service.js'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { inspectMacosHostService, macosHostService, reloadReplacedMacosHost } from '../src/macos-service.js'

// Only the platform process table, launchd and Native observation are simulated.
// Both fenced RPCs and the authority read use the private original Session Store.
const platform = vi.hoisted(() => ({ exec: vi.fn(), native: vi.fn() }))
vi.mock('node:child_process', async original => ({
  ...await original<typeof import('node:child_process')>(),
  execFile: Object.assign(() => { throw Error('Unexpected process launch') },
    { [Symbol.for('nodejs.util.promisify.custom')]: platform.exec })
}))
vi.mock('@agentmux/core', async original => ({
  ...await original<typeof import('@agentmux/core')>(), inspectCompatibleAgentMuxRuntime: platform.native
}))

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  platform.exec.mockReset()
  platform.native.mockReset()
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function fixture() {
  const core = await rpcOwnerFixture()
  cleanup.push(core.close)
  const runtimeId = 'original-runtime'
  const authority = new AgentMuxCreationAuthority({ stateDirectory: core.root, runtimeId })
  const original = await authority.identity()
  await core.store.initializeRuntimeAddress(async () => ({ runtimeId, signerPublicKey: original.publicKey }))
  const peer = await new AgentMuxCreationAuthority({ stateDirectory: join(core.root, 'peer'), runtimeId: 'peer' }).identity()
  const pin = { sourceRuntimeId: peer.runtimeId, publicKey: peer.publicKey, targetRuntimeId: runtimeId,
    targetKeyFingerprint: original.fingerprint }
  const principal = { kind: 'user' as const, id: 'fixture-owner' }
  const creation = await authority.trust(pin, principal)
  const messages = await authority.trustMessageSource(pin, principal)

  const state = { swapped: true, runtimeId, ownerInstanceId: 'original-host' }
  const shutdown = vi.fn(() => { state.ownerInstanceId = 'replacement-host' })
  const hosted = new AgentMuxHostedRuntimeService(core.client, core.store.path, () => ({
    runtimeId: state.runtimeId, ownerInstanceId: state.ownerInstanceId, processId: process.pid,
    protocolVersion: 2, ctxmux: core.client.runtimeIdentity(), availability: 'connected'
  }), shutdown)
  cleanup.push(() => hosted.dispose())
  const server = new AgentMuxControlServer({ socketPath: join(core.root, 'original.sock'),
    hostedRuntime: () => hosted, coreClients: core.coreClients })
  cleanup.push(() => server.stop())
  await server.start()
  const file = join(core.root, 'host-image')
  await writeFile(file, 'candidate')
  const image = await lstat(file, { bigint: true })
  const service = macosHostService({ executable: await realpath(file), entrypoint: join(core.root, 'entry'),
    socketPath: server.path, storePath: core.store.path, mobileBuildDirectory: join(core.root, 'mobile'),
    environment: { AGENTMUX_RUNTIME_DIRECTORY: core.root, AGENTMUX_STATE_DIRECTORY: join(core.root, 'state') } })
  const activate = vi.fn(async () => {})
  platform.native.mockResolvedValue({ daemonInstanceId: 'fixture-runtime', buildId: 'fixture' })
  platform.exec.mockImplementation(async (command: string, args: string[]) => {
    const uid = process.getuid!(), pid = process.pid
    switch (basename(command)) {
      case 'ps': return { stdout: args.includes('command=')
        ? [service.executable, service.entrypoint, '--store', service.storePath].join(' ')
        : [uid, pid, 1, state.ownerInstanceId].join(' ') }
      case 'lsof': {
        const inode = state.swapped && state.ownerInstanceId === 'original-host' ? image.ino + 1n : image.ino
        return { stdout: ['ftxt', 'D0x' + image.dev.toString(16), 'i' + inode, 'n' + service.executable].join('\n') }
      }
      case 'launchctl':
        if (args[0] === 'managername') return { stdout: 'Aqua' }
        if (args[0] === 'manageruid') return { stdout: String(uid) }
        if (args[0] === 'list') return { stdout: 'PID Status Label\n' + pid + ' 0 ' + service.label }
        if (args[0] === 'kickstart') { await activate(); return { stdout: String(pid) } }
    }
    throw Error('Unexpected Host maintenance command')
  })
  const reload = () => reloadReplacedMacosHost(service, state.runtimeId)
  const confirmServing = async (ownerInstanceId: string) => {
    expect((await inspectMacosHostService(service)).owner).toMatchObject({ ownerInstanceId, runtimeId, availability: 'connected' })
    expect(core.inner.kernel.stop).not.toHaveBeenCalled()
  }
  return { core, authority, original, creation, messages, state, shutdown, activate, reload, confirmServing }
}

it('confirms the original address, signing key and separate grants across a Finder replacement', async () => {
  const f = await fixture()
  await f.reload()
  expect(f.shutdown).toHaveBeenCalledOnce()
  expect(f.activate).toHaveBeenCalledOnce()
  expect(await f.authority.identity(true)).toEqual(f.original)
  expect(await f.authority.listTrusted()).toEqual([f.creation])
  expect(await f.authority.listTrustedMessageSources()).toEqual([f.messages])
  await f.confirmServing('replacement-host')
})

it('keeps the original Host serving when its Runtime address or grants cannot be confirmed', async () => {
  const f = await fixture()
  f.state.runtimeId = 'unrelated-runtime'
  await expect(f.reload()).rejects.toMatchObject({ code: 'IDENTITY_SOURCE_MISSING' })
  f.state.runtimeId = f.original.runtimeId
  await writeFile(join(f.core.root, 'agent-message-trusted-sources', 'incomplete.json'), '{', { mode: 0o600 })
  await expect(f.reload()).rejects.toMatchObject({ code: 'UPGRADE_AUTHORITY_UNCONFIRMED' })
  f.state.swapped = false
  await f.reload()
  expect(f.shutdown).not.toHaveBeenCalled()
  expect(f.activate).not.toHaveBeenCalled()
  expect(await f.authority.listTrusted()).toEqual([f.creation])
  await f.confirmServing('original-host')
})

it.each(['creation', 'message'])('does not confirm or restore %s grants lost during the replacement', async purpose => {
  const f = await fixture()
  f.activate.mockImplementationOnce(() =>
    rename(join(f.core.root, 'agent-' + purpose + '-trusted-sources'), join(f.core.root, 'held')))
  await expect(f.reload()).rejects.toMatchObject({ code: 'UPGRADE_AUTHORITY_CHANGED' })
  expect(f.shutdown).toHaveBeenCalledOnce()
  expect(f.activate).toHaveBeenCalledOnce()
  expect(await f.authority.listTrusted()).toEqual(purpose === 'creation' ? [] : [f.creation])
  expect(await f.authority.listTrustedMessageSources()).toEqual(purpose === 'message' ? [] : [f.messages])
  await f.confirmServing('replacement-host')
})

it.each(['before', 'after'])('does not mint a missing bound signer %s Host replacement', async stage => {
  const f = await fixture()
  const signer = join(f.core.root, 'agent-creation-identity.json')
  const removeSigner = async () => {
    await rename(signer, signer + '.held')
    await rename(signer + '.original', signer + '.original.held')
  }
  if (stage === 'before') await removeSigner()
  else f.activate.mockImplementationOnce(removeSigner)
  await expect(f.reload()).rejects.toMatchObject({ code: 'UPGRADE_AUTHORITY_UNCONFIRMED' })
  expect(f.shutdown).toHaveBeenCalledTimes(stage === 'before' ? 0 : 1)
  expect(f.activate).toHaveBeenCalledTimes(stage === 'before' ? 0 : 1)
  await expect(lstat(signer)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(signer + '.original')).rejects.toMatchObject({ code: 'ENOENT' })
  await f.confirmServing(stage === 'before' ? 'original-host' : 'replacement-host')
})
