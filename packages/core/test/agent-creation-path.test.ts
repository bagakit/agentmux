import { afterEach, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { spawnOwnerFixture } from './helpers/a2a-spawn-owner.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const dispose of cleanups.splice(0).reverse()) await dispose()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})
const query = { hostId: 'local', expectedRuntimeId: 'target-runtime', agentSessionId: 'child' }
const method = 'agent.creation.path'
async function family() {
  const h = await spawnOwnerFixture(cleanups, true)
  const create = (agentSessionId: string, parent?: string) => h.create({
    agentSessionId, createOperationId: 'create-' + agentSessionId,
    ...(parent ? { creationCaller: { agentSessionId: parent, capability: h.launches.at(-1)!.env.AGENTMUX_AGENT_CAPABILITY! } } : {})
  }, false)
  await create('root')
  const middle = await create('middle', 'root')
  await create('child', 'middle')
  const rpc = await connectAgentMuxRpc({ endpoint: h.endpoint })
  cleanups.push(() => rpc.dispose())
  return { ...h, rpc, middle }
}

it('reads a confirmed creation path after the intermediate Session retires', async () => {
  const h = await family()
  await h.client.stopAgent('middle', h.middle.session.run)
  const path = await h.rpc.call(method, query)
  expect(path).toMatchObject({ query, end: 'root', hops: 2, next: null, path: [
    { childSessionId: 'middle', parent: { kind: 'spawn', agentSessionId: 'root', createOperationId: 'create-middle' } },
    { childSessionId: 'child', parent: { kind: 'spawn', agentSessionId: 'middle', createOperationId: 'create-child' } }
  ] })
})

it('reopens the retained creation path in a new process and returns the same edges through the CLI', async () => {
  const h = await family()
  await h.client.stopAgent('middle', h.middle.session.run)
  const request = { ...query, ancestorSessionId: 'root' }
  const expected = await h.rpc.call(method, request)
  expect(expected).toMatchObject({ end: 'ancestor', hops: 2 })
  const loader = new URL('./fixtures/agent-takeover-source-loader.mjs', import.meta.url)
  const run = async (entry: string, args: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath,
      ['--no-warnings', '--experimental-loader', loader.href, new URL(entry, import.meta.url).pathname, ...args],
      { env: objectCliEnvironment(h.root) })
    return JSON.parse(stdout)
  }
  const cli = await run('../src/agentmux.ts', ['--endpoint', 'unix://' + h.endpoint.path,
    'agent', 'creation', 'path', '--host', 'local', '--runtime', query.expectedRuntimeId, '--session', 'child', '--ancestor', 'root'])
  expect(cli).toMatchObject({ ok: true, result: expected })
  const reopened = await run('./fixtures/agent-creation-path-reader.mjs', [h.root, JSON.stringify(request)])
  expect(reopened.pid).not.toBe(process.pid)
  expect(reopened).toMatchObject({ controls: 0, graphUnchanged: true, result: expected })
  expect(h.start).toHaveBeenCalledTimes(3)
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
}, 60000)

it('bounds reads to exact path endpoints and preserves the original ancestor across pages', async () => {
  const h = await family()
  const seed = (await h.store.readMetadata('unrelated'))!
  for (let i = 0; i < 24; i++) {
    await h.store.compareAndSwap(null, { ...seed, agentSessionId: 'unrelated-' + i, run: { runId: 'run-unrelated-' + i } })
  }
  const reads = vi.spyOn(h.store, 'readHistorySource')
  const signing = vi.spyOn(h.client, 'agentCreationAuthority')
  const metadata = vi.spyOn(h.store, 'loadMetadata')
  const retired = vi.spyOn(h.store, 'loadRetiredAgentSessions')
  const connect = vi.spyOn(h.client, 'connectRuntime')
  const status = vi.spyOn(h.client, 'statusAgent')
  const timeline = vi.spyOn(h.client, 'sessionTimeline')
  const invocation = await parseAgentMuxCliInvocation(['agent', 'creation', 'path', '--host', 'local', '--runtime', query.expectedRuntimeId,
    '--session', 'child', '--limit', '1', '--ancestor', 'root'])
  const selected = { ...query, ancestorSessionId: 'root', limit: 1 }
  expect(invocation.command.method).toBe(method)
  expect(invocation.params).toEqual(selected)
  const first = await h.rpc.call(method, selected)
  expect(first).toMatchObject({ end: 'more', hops: 1, next: { ...selected, agentSessionId: 'middle' } })
  expect(reads.mock.calls.map(([id]) => id)).toEqual(['child', 'middle'])
  reads.mockClear()
  const next = await h.rpc.call(method, first.next!)
  expect(next).toMatchObject({ end: 'ancestor', hops: 1, next: null })
  expect(reads.mock.calls.map(([id]) => id)).toEqual(['middle', 'root'])
  reads.mockClear()
  expect([...next.path, ...first.path]).toEqual((await h.rpc.call(method, query)).path)
  expect(reads.mock.calls.map(([id]) => id)).toEqual(['child', 'middle', 'root'])
  for (const spy of [metadata, retired, connect, status, timeline, signing]) expect(spy).not.toHaveBeenCalled()
})

it('lets a managed caller trace only its own ancestry and refuses a different original Runtime', async () => {
  const h = await family()
  const credentials = { agentSessionId: 'child', capability: h.launches.at(-1)!.env.AGENTMUX_AGENT_CAPABILITY! }
  const reads = vi.spyOn(h.store, 'readHistorySource')
  const page = await h.rpc.call(method, query, { credentials })
  expect(page).toMatchObject({end:'root', hops:2, next:null})
  expect(page.path.map(edge => edge.parent.agentSessionId)).toEqual(['root','middle'])
  expect(JSON.stringify(page)).not.toContain(h.root)
  expect(reads.mock.calls.map(([id]) => id)).toEqual(['child','middle','root'])
  const short = await h.rpc.call(method, { ...query, limit:1 }, { credentials })
  expect(short).toMatchObject({end:'scope', hops:1, next:null})
  expect(short.path[0]?.parent.agentSessionId).toBe('middle')
  reads.mockClear()
  await expect(h.rpc.call(method, { ...query, agentSessionId: 'middle' }, { credentials })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(h.rpc.call(method, { ...query, expectedRuntimeId: 'elsewhere' })).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  expect(reads).not.toHaveBeenCalled()
  const wide = await h.rpc.call(method, query)
  expect(parseRpcNativeResult(method, wide, query, credentials)).toEqual(page)
  expect(() => parseRpcNativeResult(method, page, query, h.credentials)).toThrow()
  expect(h.inner.kernel.stop).not.toHaveBeenCalled()
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
})

it('distinguishes unknown, root and invalid paths and rejects forged distances or continuations', async () => {
  const h = await family()
  for (const agentSessionId of ['missing', 'unrelated'])
    expect(await h.rpc.call(method, { ...query, agentSessionId })).toMatchObject({ end: 'unknown', hops: 0, path: [], next: null })
  expect(await h.rpc.call(method, { ...query, agentSessionId: 'root' })).toMatchObject({ end: 'root', hops: 0 })
  for (const input of [{ limit: 0 }, { limit: 101 }, { ancestorSessionId: 'child' }, { agentSessionId: 'self' }])
    await expect(h.rpc.call(method, { ...query, ...input })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  const actual = await h.rpc.call(method, query)
  for (const replacement of [
    { hops: 1 }, { path: [...actual.path].reverse() }, { next: query }, { query: { ...query, hostId: 'another' } },
    { end: 'ancestor' }, { path: [{ ...actual.path[0], body: 'private' }, actual.path[1]] }
  ]) expect(() => parseRpcNativeResult(method, { ...actual, ...replacement }, query)).toThrow()
  const source = (await h.store.readHistorySource('middle'))!
  vi.spyOn(h.client, 'sessionHistorySources').mockResolvedValueOnce([source])
  await expect(h.rpc.call(method, query)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
})

it('routes a remote creation path to one exact owner, preserves its alias and rejects a replacement during the read', async () => {
  const h = await family()
  const forwarded = vi.fn((_method: typeof method, input: typeof query) => h.rpc.call(method, input))
  const proxy = Object.assign(Object.create(h.client), { forwardRpc: forwarded })
  const server = new AgentMuxControlServer({ socketPath: join(h.root, 'route.sock'),
    coreClients: () => [{ hostId: 'elsewhere', client: proxy }, ...h.coreClients()] })
  await server.start()
  cleanups.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanups.push(() => rpc.dispose())
  const input = { ...query, hostId: 'elsewhere', limit: 1 }
  const first = await rpc.call(method, input)
  expect(first).toMatchObject({ query: input, end: 'more', next: { ...input, agentSessionId: 'middle' } })
  expect(forwarded.mock.calls[0]?.slice(0, 2)).toEqual([method, { ...input, hostId: 'local' }])
  expect(await rpc.call(method, first.next!)).toMatchObject({ end: 'root', hops: 1 })
  vi.spyOn(proxy, 'semanticRuntimeAddress').mockReturnValueOnce(query.expectedRuntimeId).mockReturnValueOnce('changed')
  await expect(rpc.call(method, input)).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
})

it('stops at deleted or cyclic records and never traverses a different Runtime with the same Session ID', async () => {
  const h = await family()
  const middle = (await h.store.readHistorySource('middle'))!
  const child = (await h.store.readHistorySource('child'))!
  const read = vi.spyOn(h.client, 'sessionHistorySources')
  const unknown = { path: [], hops: 0, next: null, end: 'unknown' }
  read.mockResolvedValueOnce([child]).mockResolvedValueOnce([{ hostId: 'local', agentSessionId: 'middle', state: 'deleted' }])
  expect(await h.rpc.call(method, query)).toMatchObject(unknown)
  const cyclic = structuredClone(middle)
  cyclic.history!.creation!.createdBy!.agentSessionId = 'child'
  read.mockResolvedValueOnce([child]).mockResolvedValueOnce([cyclic])
  expect(await h.rpc.call(method, query)).toMatchObject(unknown)
  const outside = structuredClone(child)
  outside.history!.creation!.createdBy!.owner = { kind: 'runtime', runtimeId: 'different-owner' }
  read.mockClear().mockResolvedValueOnce([outside])
  expect(await h.rpc.call(method, { ...query, ancestorSessionId: 'middle' })).toMatchObject({
    end: 'scope', next: null, hops: 1, path: [{ parent: { agentSessionId: 'middle', owner: { kind: 'runtime', runtimeId: 'different-owner' } } }]
  })
  expect(read).toHaveBeenCalledOnce()
})

it('uses a page budget without capping the creation path length', async () => {
  const h = await family()
  const child = (await h.store.readHistorySource('child'))!
  const read = vi.spyOn(h.client, 'sessionHistorySources').mockImplementation(async options => {
    const id = options!.agentSessionId!
    const ordinal = Number(id.slice(1))
    const original = structuredClone(child)
    original.agentSessionId = id
    original.history!.creation = { initialPrompt: 'not-requested', createOperationId: 'operation-' + ordinal,
      createdRun: { runId: 'run-' + ordinal },
      ...(ordinal ? { createdBy: { agentSessionId: 's' + (ordinal - 1), owner: { kind: 'local' }, run: { runId: 'run-' + (ordinal - 1) } } } : {}) }
    return [original]
  })
  const first = await h.rpc.call(method, { ...query, agentSessionId: 's34', ancestorSessionId: 's0' })
  expect(first).toMatchObject({ end: 'more', hops: 32, next: { agentSessionId: 's2', ancestorSessionId: 's0' } })
  expect(read).toHaveBeenCalledTimes(33)
  const second = await h.rpc.call(method, first.next!)
  expect(second).toMatchObject({ end: 'ancestor', hops: 2, next: null })
  expect(second.path.at(-1)?.childSessionId).toBe(first.path[0]?.parent.agentSessionId)
})
