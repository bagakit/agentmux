import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, connectAgentMuxRpc } from '@agentmux/core'
import type { AgentMuxRpcCallContext } from '../../core/src/public-rpc-service.js'
import type { LinkPreviewInput } from '@agentmux/core/connections'
import { ConnectionHost } from '../src/connection-host.js'
import { createFeishuLinkPreview } from '../src/adapters/feishu/link-preview.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../core/test/helpers/object-cli-rpc.js'
import { registerConnectorIpc } from '../../../apps/desktop/src/main/connector-ipc.js'
import type { ConnectionHostIpc } from '../../../apps/desktop/src/main/connection-host-ipc.js'

const wiki = 'https://team.feishu.cn/wiki/NodeA'
const docx = 'https://team.feishu.cn/docx/DocA?tab=one#heading'
const start = { action: 'authorize', authorizationId: 'preview-original', connectionId: 'saved-app', expectedRevision: 1 } as const
const confirmation = { action: 'confirm', authorizationId: start.authorizationId } as const
const read = (url: string): LinkPreviewInput => ({ action: 'read', url, authorizationId: start.authorizationId })
const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks() })

async function original() {
  let now = fixtureEpoch(2)
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const scope = 'wiki:node:read drive:drive.metadata:readonly'
  const native = vi.fn<typeof fetch>(async (input, options) => {
    const url = new URL(String(input))
    expect(options?.redirect).toBe('error')
    if (url.href === 'https://accounts.feishu.cn/oauth/v1/device_authorization') {
      expect((options!.body as URLSearchParams).get('scope')).toBe(scope)
      return Response.json({ device_code: 'private-device-code', user_code: 'ABCDE', verification_uri: 'https://accounts.feishu.cn/oauth/v1/device/verify', expires_in: 300, interval: 5 })
    }
    if (url.href === 'https://accounts.feishu.cn/oauth/v3/token') {
      expect((options!.body as URLSearchParams).get('device_code')).toBe('private-device-code')
      return Response.json({ access_token: 'private-user-token', token_type: 'Bearer', scope, expires_in: 7200 })
    }
    expect(new Headers(options?.headers).get('authorization')).toBe('Bearer private-user-token')
    if (url.href === 'https://open.feishu.cn/open-apis/authen/v1/user_info') {
      return Response.json({ code: 0, data: { name: 'Reader', open_id: 'ou_reader', tenant_key: 'tenant-original' } })
    }
    if (url.origin === 'https://open.feishu.cn' && url.pathname === '/open-apis/wiki/v2/spaces/get_node') {
      expect(url.searchParams.get('token')).toBe('NodeA')
      return Response.json({ code: 0, data: { node: { node_token: 'NodeA', title: 'Review notes' } } })
    }
    if (url.href === 'https://open.feishu.cn/open-apis/drive/v1/metas/batch_query') {
      expect(JSON.parse(String(options?.body))).toEqual({ request_docs: [{ doc_token: 'DocA', doc_type: 'docx' }] })
      return Response.json({ code: 0, data: { metas: [{ doc_token: 'DocA', doc_type: 'docx', title: 'Weekly document' }] } })
    }
    throw new Error('Unexpected native route')
  })
  const db = new DatabaseSync(':memory:')
  cleanup.push(() => db.close())
  const host = new ConnectionHost({ database: db, secrets: { resolve: async () => 'private-app-secret' },
    adapters: [{ adapterId: 'feishu', linkPreview: createFeishuLinkPreview(native), test: async () => { throw new Error('No bot check is part of preview') } }] })
  cleanup.push(() => host.close())
  await host.configure({ operationId: 'setup-original', expectedRevision: null, connection: {
    connectionId: 'saved-app', adapterId: 'feishu', application: { domain: 'open.feishu.cn', appId: 'cli_fixture' },
    label: 'Preview app', enabled: true, credentialRef: 'fixture-reference'
  } })
  const folder = await mkdtemp(join(tmpdir(), 'link-title-'))
  cleanup.push(() => rm(folder, { recursive: true, force: true }))
  const socketPath = join(folder, 'core.sock')
  const runtimeFence = { runtimeId: 'runtime-original', ownerInstanceId: 'instance-original' }
  const identity = { ...runtimeFence, protocolVersion: 2, processId: process.pid, availability: 'connected',
    ctxmux: { protocolVersion: 5, buildIdentity: 'fixture', hostId: 'local', processId: process.pid, instanceId: 'native-original' } }
  const server = new AgentMuxControlServer({ socketPath, connections: host, hostedRuntime: async () => ({
    assertFence: fence => expect(fence).toEqual(runtimeFence),
    async call(method) {
      expect(method).toBe('runtime.owner.identity')
      return { owner: identity } as never
    },
    async subscribe() { throw new Error('Preview does not use a hosted stream') }
  }) })
  await server.start()
  cleanup.push(() => server.stop())
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
  cleanup.push(() => client.dispose())
  const call = (input: LinkPreviewInput) => client.call('connection.link-preview', input, { runtimeFence })
  async function authorize() {
    const pending = await call(start)
    expect(pending).toMatchObject({ state: 'pending', authorizationId: start.authorizationId, userCode: 'ABCDE' })
    expect(JSON.stringify(pending)).not.toContain('private-device-code')
    expect(await call(confirmation)).toEqual(pending)
    expect(native).toHaveBeenCalledTimes(1)
    now += 5000
    const active = await call(confirmation)
    expect(active).toMatchObject({ state: 'enabled', account: 'Reader', tenant: 'tenant-original' })
    expect(JSON.stringify(active)).not.toContain('private-user-token')
  }
  const cli = (input: LinkPreviewInput) => runCompiledObjectCli(
    ['--endpoint', 'unix:' + socketPath, 'connection', 'link-preview', '--input', '-'], objectCliEnvironment(folder), JSON.stringify(input))
  return { call, cli, authorize, native, server, runtimeFence, advance: (ms: number) => { now += ms } }
}

it('consumes a private title through local public RPC only after exact personal authorization', async () => {
  const f = await original()
  expect(await f.call({ action: 'status' })).toEqual({ state: 'off' })
  expect(await f.call(read(wiki))).toMatchObject({ issue: 'disabled' })
  expect(f.native).not.toHaveBeenCalled()
  await f.authorize()
  expect(await f.call(read(wiki))).toMatchObject({ state: 'title', url: wiki, title: 'Review notes' })
  expect(await f.call(read(docx))).toMatchObject({ state: 'title', url: docx, title: 'Weekly document' })
  expect(await f.call(read('https://team.feishu.cn.example.test/wiki/NodeA'))).toMatchObject({ issue: 'unsupported' })
  const another: AgentMuxRpcCallContext = { transport: 'unix', principal: { kind: 'user', id: 'other' }, runtimeFence: f.runtimeFence }
  expect(await f.server.callRpc('connection.link-preview', read(wiki), another)).toMatchObject({ issue: 'disabled' })
  await expect(f.server.callRpc('connection.link-preview', read(wiki), { ...another, transport: 'http' })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(f.native).toHaveBeenCalledTimes(5)
  f.advance(7200000)
  expect(await f.call(read(wiki))).toMatchObject({ issue: 'authorization-expired' })
  expect(f.native).toHaveBeenCalledTimes(5)
})

it('the compiled connection CLI selects the original Host and returns the authorized title', async () => {
  const f = await original()
  await f.authorize()
  const result = await f.cli(read(wiki))
  expect(result.code, result.stderr + result.stdout).toBe(0)
  expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, operation: 'connection.link-preview',
    result: { state: 'title', url: wiki, title: 'Review notes' } })
})

it('the Desktop IPC entry keeps the authorized title on its exact local Host', async () => {
  const f = await original()
  const target = { hostId: 'local', runtimeId: f.runtimeFence.runtimeId }
  const runtime: ConnectionHostIpc = {
    connectionHostingTarget: vi.fn(async () => target),
    watchConnectionMetadata: vi.fn(),
    callConnectionHost: async (original, method, input) => {
      expect(original).toEqual(target)
      expect(method).toBe('connection.link-preview')
      return await f.call(input as LinkPreviewInput) as never
    }
  }
  const handlers = new Map<string, (...args: any[]) => Promise<unknown>>()
  const ipc = registerConnectorIpc({ runtime, handleWithEvent: (channel, handler) => { handlers.set(channel, handler) },
    metadata: { observation() {}, publish() {} } })
  cleanup.push(ipc.dispose)
  const originalTarget = await handlers.get('connections:hostingTarget')!({}, 'local')
  expect(originalTarget).toEqual(target)
  const readTitle = () => handlers.get('connections:call')!({}, 'connection.link-preview', read(wiki), originalTarget)
  expect(await readTitle()).toMatchObject({ ok: true, value: { state: 'unavailable', issue: 'disabled' } })
  expect(f.native).not.toHaveBeenCalled()
  await f.authorize()
  expect(await readTitle()).toMatchObject({ ok: true, value: { state: 'title', url: wiki, title: 'Review notes' } })
  expect(f.native).toHaveBeenCalledTimes(4)
})

it('discards a native title that arrives after disabling and coalesces the same original subject', async () => {
  const f = await original()
  await f.authorize()
  let release!: (value: Response) => void
  let started!: () => void
  const admission = new Promise<void>(resolve => { started = resolve })
  f.native.mockImplementationOnce(async () => { started(); return await new Promise(resolve => { release = resolve }) })
  const first = f.call(read(wiki))
  await admission
  const second = f.call(read(wiki + '#anchor'))
  expect(await f.call({ action: 'disable', authorizationId: start.authorizationId })).toEqual({ state: 'off' })
  release(Response.json({ code: 0, data: { node: { node_token: 'NodeA', title: 'Late private title' } } }))
  expect(await first).toMatchObject({ state: 'unavailable' })
  expect(await second).toMatchObject({ state: 'unavailable' })
  expect(f.native).toHaveBeenCalledTimes(4)
})
