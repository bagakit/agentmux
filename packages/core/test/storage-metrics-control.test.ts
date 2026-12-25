import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { generateKeyPair } from '@agentmux/relay/e2ee'
import * as http from '../src/public-rpc-http.js'
import * as relay from '../src/public-rpc-relay.js'
import { parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { forwardAgentMuxRpcStdio } from '../src/agentmux-rpc-stdio.js'
import { parseStorageObservation, type StorageObservation } from '../src/control.js'
import { AgentMuxControlServer, connectAgentMuxRpc } from '../src/control-host.js'
import { AgentMuxRpcService, type AgentMuxRpcCoreClient } from '../src/public-rpc-service.js'
import { AgentMuxRpcLines, rpcEncode } from '../src/public-rpc-wire.js'
import { parseRpcControlResult, rpcControlRequest } from '../src/rpc-business-codec.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'

const method = 'system.metrics.storage.inspect'
const args = method.split('.')
const local = { transport: 'unix', principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } } as const
const empty: StorageObservation = { latest: null, previous: null, scanning: false, scannedFiles: 0, error: null }
const reading = { bytes: 4096, logicalBytes: 7777, allocatedBytes: 8192, sharedBytes: 4096,
  fallbackBytes: 0, files: 2, complete: false }
const group = { ...reading, id: 'history', label: 'History' }
const latest = { ...reading, observedAt: 120, groups: [group] }
const observed = { latest, previous: { ...latest, observedAt: 110 }, scanning: false, scannedFiles: 2, error: 'partial' }

it('discovers only the fixed-root read and the explicit refresh', async () => {
  expect(agentMuxCommandHelp('system.metrics.storage')).toContain('amux system metrics storage inspect')
  expect(agentMuxCommandHelp(method)).toContain('[--refresh]')
  expect(await parseAgentMuxCliInvocation(args)).toMatchObject({ command: { method }, params: {} })
  expect((await parseAgentMuxCliInvocation([...args, '--refresh'])).params).toEqual({ refresh: true })
  for (const extra of [['--path', '/'], ['--host', 'other'], ['--refresh', 'false'], ['--apply']])
    await expect(parseAgentMuxCliInvocation([...args, ...extra])).rejects.toThrow()
  for (const bad of [{ path: '/' }, { refresh: 1 }, { refresh: null }, { operationId: 'another' }, { hostId: 'remote' }])
    expect(() => rpcControlRequest(method, bad)).toThrow()
})

it('preserves both observations and partial coverage, rejecting malformed or unrequested data', () => {
  expect(parseStorageObservation(empty)).toEqual(empty)
  expect(parseRpcControlResult(method, { observation: observed }, {})).toEqual({ observation: observed })
  const zero = { ...reading, bytes: 0, logicalBytes: 0, allocatedBytes: 0, sharedBytes: 0, files: 0, complete: true }
  const snapshot = { ...zero, observedAt: 100, groups: [] }
  const groups = Array.from({ length: 257 }, (_, i) => ({ ...zero, id: String(i), label: 'Group' }))
  expect(parseStorageObservation({ ...empty, latest: snapshot }).latest).toEqual(snapshot)
  for (const bad of [{ latest: undefined }, { scanning: 1 }, { scannedFiles: -1 }, { error: false },
    { previous: { ...latest, observedAt: Number.MAX_SAFE_INTEGER } },
    { previous: { ...latest, observedAt: NaN } }, { latest: null }, { latest: { ...latest, complete: true } },
    { latest: { ...latest, files: 3 } }, { latest: { ...snapshot, groups } },
    { latest: { ...latest, bytes: 1, groups: [{ ...group, bytes: 1 }] } },
    { latest: { ...latest, fallbackBytes: 5000, groups: [{ ...group, fallbackBytes: 5000 }] } },
    { error: 'e'.repeat(4097) }, { latest: { ...latest, complete: 'no' } },
    { latest: { ...snapshot, groups: [groups[0], groups[0]] } }, { latest: { ...latest, groups: [{ ...group, path: '/' }] } },
    { latest: { ...latest, groups: [{ ...group, sharedBytes: 3.5 }] } }])
    expect(() => parseRpcControlResult(method, { observation: { ...observed, ...bad } }, {})).toThrow()
  expect(() => parseRpcControlResult(method, { observation: empty, path: '/' }, {})).toThrow()
})

it('rejects storage before HTTP or Relay can send managed credentials', async t => {
  const fail = () => { throw new Error('unexpected transport') }
  const send = vi.spyOn(http, 'openAgentMuxRpcHttpRequest').mockImplementation(fail)
  const open = vi.fn(fail)
  const connect = vi.spyOn(relay, 'createAgentMuxRpcRelayClient').mockReturnValue({ open, dispose: vi.fn() })
  t.onTestFinished(() => { send.mockRestore(); connect.mockRestore() })
  const credentials = { agentSessionId: 'managed-reader', capability: 'must-stay-local' }
  const offer = { v: 2 as const, serverId: 'other', daemonPublicKeyB64: 'example',
    relay: { endpoint: '127.0.0.1:1', useTls: false } }
  const web = await connectAgentMuxRpc({ endpoint: { transport: 'http', url: 'http://127.0.0.1:1', token: 'test' }, credentials })
  const peer = await connectAgentMuxRpc({ endpoint: { transport: 'relay', offer }, relayKeyPair: generateKeyPair() })
  t.onTestFinished(async () => { await web.dispose(); await peer.dispose() })
  const denied = { code: 'CONTROL_PERMISSION_DENIED' }
  await expect(web.call(method, {})).rejects.toMatchObject(denied)
  await expect(peer.call(method, { refresh: true }, { credentials })).rejects.toMatchObject(denied)
  expect(send).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})

it('requires a current local Unix principal before the owner or a forwarded Desktop request', async t => {
  const inspectStorage = vi.fn(async () => observed), subscribe = vi.fn()
  const owner = new AgentMuxRpcService({ coreClients: () => [], metrics: { inspectStorage, subscribe } })
  const forwarded = vi.fn(async () => { throw new Error('unexpected forward') })
  const proxy = new AgentMuxRpcService({ coreClients: () => [], forwardControl: forwarded })
  const absent = new AgentMuxRpcService({ coreClients: () => [] })
  t.onTestFinished(async () => { await owner.dispose(); await proxy.dispose(); await absent.dispose() })
  for (const service of [owner, proxy]) {
    for (const context of [{}, { ...local, transport: 'http' as const }, { ...local, transport: 'relay' as const },
      { ...local, principal: { kind: 'device' as const, id: 'other' } }, { ...local, principal: { kind: 'user' as const, id: 'foreign' } }])
      await expect(service.call(method, { refresh: true }, context)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    await expect(service.call(method, { refresh: true, path: '/' } as { refresh: boolean }, local)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
    await expect(service.call(method, {}, { ...local, assertCurrent: () => { throw new Error('revoked') } })).rejects.toThrow('revoked')
  }
  expect(forwarded).not.toHaveBeenCalled()
  await expect(absent.call(method, {}, local)).rejects.toMatchObject({ code: 'METRICS_UNSUPPORTED' })
  const controller = new AbortController()
  controller.abort()
  await expect(owner.call(method, { refresh: true }, { ...local, signal: controller.signal })).rejects.toThrow()
  expect(inspectStorage).not.toHaveBeenCalled()
  const { signal } = new AbortController()
  expect(await owner.call(method, { refresh: false }, { ...local, signal })).toEqual({ observation: observed })
  expect(inspectStorage).toHaveBeenCalledWith({ refresh: false }, signal)
  expect(subscribe).not.toHaveBeenCalled()
})

it('authenticates a managed local reader only at its confirmed local owner', async t => {
  const caller = { agentSessionId: 'exact-session', capability: 'local-credential' }
  const verify = vi.fn(async () => ({ agentSessionId: caller.agentSessionId, hostId: 'local', run: { runId: 'run' }, workspacePath: '/work' }))
  const remote = vi.fn(() => { throw new Error('do not send the credential to a remote Host') })
  const route = (hostId: string, authorizeRetainedAgentCaller: unknown) =>
    ({ hostId, client: { authorizeRetainedAgentCaller } }) as AgentMuxRpcCoreClient
  const routes = [route('remote', remote)]
  const coreClients = vi.fn(() => routes)
  const inspectStorage = vi.fn(async () => empty)
  const owner = new AgentMuxRpcService({ coreClients, metrics: { inspectStorage, subscribe: vi.fn() } })
  t.onTestFinished(() => owner.dispose())
  await expect(owner.call(method, {}, { ...local, caller })).rejects.toMatchObject({ code: 'AGENT_CALLER_UNAVAILABLE' })
  expect(inspectStorage).not.toHaveBeenCalled()
  routes.push(route('local', verify))
  expect(await owner.call(method, {}, { ...local, caller })).toEqual({ observation: empty })
  expect(coreClients).toHaveBeenCalledWith('local')
  expect(verify).toHaveBeenCalledWith(caller.capability, caller.agentSessionId)
  expect(remote).not.toHaveBeenCalled()
})

it('reads and refreshes the original owner through Unix CLI and denies remote stdio without consuming a scan', async t => {
  const root = await mkdtemp(join(tmpdir(), 'amx-storage-'))
  const progress = { ...empty, scanning: true, scannedFiles: 7 }
  let frame = empty
  const inspectStorage = vi.fn(async (input: { refresh?: boolean }) => input.refresh ? progress : frame)
  const server = new AgentMuxControlServer({ coreClients: () => [], metrics: { inspectStorage, subscribe: vi.fn() } }, join(root, 'owner.sock'))
  t.onTestFinished(async () => { await server.stop(); await rm(root, { recursive: true, force: true }) })
  await server.start()
  const endpoint = { transport: 'unix' as const, path: server.path }
  const client = await connectAgentMuxRpc({ endpoint })
  t.onTestFinished(() => client.dispose())
  expect(await client.call(method, {})).toEqual({ observation: empty })
  const cli = await runSourceObjectCli(['--endpoint', 'unix:' + server.path, ...args, '--refresh'], objectCliEnvironment(root, { HOME: root }))
  expect(cli.code, cli.stderr).toBe(0)
  expect(JSON.parse(cli.stdout)).toMatchObject({ ok: true, operation: method, result: { observation: progress } })
  frame = observed
  const partial = await runSourceObjectCli(['--endpoint', 'unix:' + server.path, ...args], objectCliEnvironment(root, { HOME: root }))
  expect(partial.code, partial.stderr).toBe(1)
  expect(JSON.parse(partial.stdout)).toMatchObject({ operation: method, result: { observation: observed } })
  const input = new PassThrough(), output = new PassThrough(), abort = new AbortController()
  const lines = new AgentMuxRpcLines(), responses: unknown[] = []
  output.on('data', chunk => lines.accept(chunk, value => { responses.push(value) }))
  const bridge = forwardAgentMuxRpcStdio({ endpoint, input, output, signal: abort.signal })
  try {
    input.write(rpcEncode({ jsonrpc: '2.0', id: 'request', method, params: { refresh: true } }))
    await vi.waitFor(() => expect(responses).toMatchObject([{ id: 'request', error: { data: { code: 'CONTROL_PERMISSION_DENIED' } } }]))
  } finally { abort.abort(); await bridge; input.destroy(); output.destroy() }
  expect(inspectStorage.mock.calls.map(([input]) => input)).toEqual([{}, { refresh: true }, {}])
}, 30_000)
