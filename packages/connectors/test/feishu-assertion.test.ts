import { afterEach, expect, it, vi } from 'vitest'
import { readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { defaultHttpInstance } from '@larksuiteoapi/node-sdk'
import * as core from '../../core/dist/index.js'
import { hostedTestOwner } from '../../core/test/helpers/hosted-runtime-port.js'
import { rpcOwnerFixture } from '../../core/test/helpers/public-rpc-owner.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../core/test/helpers/object-cli-rpc.js'
import { createConnectionServices, createFeishuConnectionAdapter, type FeishuAssertionSource } from '../dist/index.js'
import { FeishuAdapter } from '../dist/adapters/feishu/index.js'
import { ConnectionApiRedaction } from '../dist/connection-api-redaction.js'
import { feishuConfig, feishuSdkTransport, feishuPayload } from './fixtures/feishu.js'

const cleanup: Array<() => unknown | Promise<unknown>> = []
const descriptor = { type: 'example-identity-v1', ...feishuConfig.application, account: 'test.direct' }
const selector = JSON.stringify(descriptor)
const until = (verify: () => unknown) => vi.waitFor(verify, { timeout: 5000, interval: 30 })
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
})

function fixture() {
  const calls: { account: string; aud: string; signal: AbortSignal }[] = []
  const pending = Promise.withResolvers<void>()
  const source: FeishuAssertionSource = {
    format: descriptor.type,
    async retrieveToken(row, aud, signal) {
      if (Object.keys(row).some(key => !['type', 'domain', 'appId', 'account'].includes(key)) ||
          typeof row.account !== 'string' || !row.account.startsWith('test.')) throw Error('invalid selector')
      const n = calls.push({ account: row.account, aud, signal })
      if (row.account === 'test.fail') throw Error('synthetic-private-error')
      if (row.account === 'test.empty') return ''
      if (row.account === 'test.invalid') return 'invalid assertion'
      if (row.account === 'test.hang') return new Promise<string>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
      if (row.account === 'test.parallel') await pending.promise
      return 'synthetic-assertion-' + aud + '-' + n
    }
  }
  const wire = feishuSdkTransport(), original = wire.request.getMockImplementation()!
  let lifetime = 3600
  wire.request.mockImplementation(async input => {
    if (input.url?.endsWith('/oauth/v3/token')) return { access_token: 'synthetic-tenant', expires_in: lifetime }
    if (input.url?.endsWith('/open-apis/test/v1/item')) {
      const stream = Readable.from([Buffer.from(JSON.stringify({ code: 0, data: { ok: true } }))])
      return (input as any).transformResponse(stream, { 'content-type': 'application/json' }, 200)
    }
    return original(input)
  })
  vi.spyOn(defaultHttpInstance, 'request').mockImplementation(wire.http.request)
  const requests = (suffix: string) => wire.request.mock.calls.map(([req]) => req).filter(req => req.url?.endsWith(suffix))
  const adapter = new FeishuAdapter({ assertions: source })
  cleanup.push(() => adapter.close())
  return { source, wire, adapter, calls, pending, requests, expire: () => { lifetime = 1 } }
}

it('operator enrolls through compiled CLI, reopens the same credential and reconnects the official SDK receiver', async () => {
  const original = await rpcOwnerFixture(['caller'], core)
  cleanup.push(original.close)
  const f = fixture(), directory = join(original.root, 'connections')
  const runtime = new core.AgentMuxHostedRuntimeService(original.client, original.store.path, () => hostedTestOwner(original.client))
  cleanup.push(() => runtime.dispose())
  const spatial = new core.AgentMuxSpatialStateStore(join(original.root, 'spatial.json'))
  const open = async (external = true) => {
    const services = await createConnectionServices({ directory,
      ...(external ? { adapters: [createFeishuConnectionAdapter(f.source)] } : {}),
      bindings: { spatial, checkpoint: ref => original.client.conversationCheckpoint(ref) },
      ingress: { core: hostId => hostId === 'local' ? original.client : undefined } })
    const server = new core.AgentMuxControlServer({ socketPath: join(original.root, 'connector.sock'), coreClients: original.coreClients,
      hostedRuntime: () => runtime, connections: services.connections })
    await server.start()
    let closed = false
    const close = async () => { if (!closed) { closed = true; await server.stop(); await services.close() } }
    cleanup.push(close)
    const run = async (args: string[], stdin = '', agent = false, ok = true) => {
      const env = objectCliEnvironment(original.root, { AGENTMUX_TEST_OBJECT_CLI: resolve('packages/core/bin/amux'),
        ...(agent ? { AGENTMUX_AGENT_SESSION_ID: original.credentials.agentSessionId, AGENTMUX_AGENT_CAPABILITY: original.capability } : {}) })
      const result = await runCompiledObjectCli(['--endpoint', 'unix:' + server.path, 'connection', ...args], env, stdin)
      const output = result.stdout + result.stderr
      expect(output).not.toMatch(/test\.direct|synthetic-(private|assertion|tenant)/u)
      expect(result.code === 0, output).toBe(ok)
      const body = JSON.parse(result.stdout || result.stderr)
      return ok ? body.result : body.error
    }
    return { run, close, services }
  }
  const initial = await open(), operationId = 'original-enrollment'
  const enroll = ['credential', 'enroll', '--adapter', 'feishu', '--operation-id', operationId, '--secret-stdin']
  const discover = ['credential', 'discover']
  expect((await initial.run(discover)).hostIdentities).toContainEqual({ adapterId: 'feishu', format: descriptor.type })
  const managed = await initial.run(discover, '', true)
  expect(managed.adapters).not.toContain('feishu')
  expect(managed.hostIdentities).toBeUndefined()
  expect(await initial.run(enroll, selector, true, false)).toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(f.calls).toEqual([])
  expect(await initial.run(enroll, JSON.stringify({ ...descriptor, account: 'test.fail' }), false, false)).toMatchObject({ code: 'CONNECTION_CREDENTIAL_IDENTITY_UNCONFIRMED' })
  expect((await initial.services.connections.list()).connections).toEqual([])
  const probe = await initial.run(['credential', 'identify', '--adapter', 'feishu', '--secret-stdin'], selector)
  expect(probe).toEqual({ application: feishuConfig.application, name: null })
  expect((await initial.services.connections.list()).connections).toEqual([])
  const receipt = await initial.run(enroll, selector)
  expect(receipt).toMatchObject({ operationId, status: 'configured', connection: { revision: 1, config: { adapterId: 'feishu', application: feishuConfig.application } } })
  const { connectionId } = receipt.connection.config
  await until(() => expect(f.wire.sockets).toHaveLength(1))
  expect((await initial.run(['test', '--connection', connectionId])).observation.authentication.state).toBe('ready')
  for (const req of f.requests('/oauth/v3/token')) {
    expect(req).toMatchObject({ url: 'https://accounts.feishu.cn/oauth/v3/token', maxRedirects: 0,
      data: { client_id: descriptor.appId, client_assertion: expect.stringMatching(/^synthetic-assertion-accounts\.feishu\.cn-/u) } })
    expect(req.data).not.toHaveProperty('app_secret')
  }
  expect(f.requests('/oauth/v3/token')).toHaveLength(3)
  await (f.wire.sockets[0] as any).reConnect()
  await until(() => expect(f.wire.sockets).toHaveLength(2))
  const endpoints = f.requests('/callback/ws/endpoint')
  expect(endpoints).toHaveLength(2)
  for (const req of endpoints) expect(req).toMatchObject({ url: 'https://open.feishu.cn/callback/ws/endpoint', maxRedirects: 0,
    data: { AppID: descriptor.appId, AppSecret: '', ClientAssertion: expect.stringMatching(/^synthetic-assertion-open\.feishu\.cn-/u) } })
  expect(endpoints[0]!.data).not.toEqual(endpoints[1]!.data)
  await f.wire.receive(feishuPayload())
  await until(() => expect(f.wire.ack()).toContainEqual(expect.objectContaining({ code: 200 })))
  await initial.close()
  const before = f.wire.request.mock.calls.length
  const builtin = await open(false)
  const available = await builtin.run(discover)
  expect(available.hostIdentities).toEqual([])
  expect(available.adapters).toEqual(expect.arrayContaining(['telegram', 'discord', 'slack']))
  expect(available.adapters).not.toContain('feishu')
  expect((await builtin.run(['inspect', '--operation-id', operationId])).operation).toEqual(receipt)
  expect((await builtin.run(['test', '--connection', connectionId])).observation.authentication)
    .toEqual({ state: 'unavailable', reason: 'credential-format-unsupported' })
  expect(await builtin.run(['credential', 'identify', '--adapter', 'feishu', '--secret-stdin'], selector, false, false))
    .toMatchObject({ code: 'CONNECTION_CREDENTIAL_IDENTITY_UNSUPPORTED' })
  await builtin.close()
  expect(f.wire.request.mock.calls).toHaveLength(before)
  const reopened = await open()
  expect((await reopened.run(['inspect', '--operation-id', operationId])).operation).toEqual(receipt)
  expect(await reopened.run(enroll, selector)).toEqual(receipt)
  expect((await reopened.run(['test', '--connection', connectionId])).observation.authentication.state).toBe('ready')
  expect(await reopened.run(enroll, JSON.stringify({ ...descriptor, account: 'test.another' }), false, false)).toMatchObject({ code: 'CONNECTION_OPERATION_CONFLICT' })
  await reopened.close()
  for (const path of await readdir(directory)) if (path.startsWith('connections.sqlite')) {
    const bytes = await readFile(join(directory, path))
    expect(bytes.includes('synthetic-assertion')).toBe(false)
    expect(bytes.includes('synthetic-tenant')).toBe(false)
  }
  expect(f.requests('/auth/v3/tenant_access_token/internal')).toHaveLength(0)
})

it('renews the OAuth grant at expiry and binds the Lark exchange to the selected account', async () => {
  const f = fixture()
  f.expire()
  const application = { ...descriptor, domain: 'open.larksuite.com', account: 'test.other' }
  const config = { ...feishuConfig, application: { domain: application.domain, appId: application.appId } }
  const check = () => f.adapter.test(config, JSON.stringify(application))
  await check()
  await check()
  const grants = f.requests('/oauth/v3/token')
  expect(grants.map(req => req.url)).toEqual(Array(2).fill('https://accounts.larksuite.com/oauth/v3/token'))
  expect(grants[0]!.data).not.toEqual(grants[1]!.data)
  expect(f.calls).toEqual(Array(2).fill(expect.objectContaining({ aud: 'accounts.larksuite.com', account: application.account })))
})

it('protects the assertion during a cold native API call, keeps business requests on the application origin', async () => {
  const f = fixture(), protection = new ConnectionApiRedaction()
  const result = await f.adapter.api.request(feishuConfig, selector, { method: 'GET', path: '/open-apis/test/v1/item' }, { protect: v => protection.protect(v) })
  expect(result).toMatchObject({ status: 200, body: { value: { data: { ok: true } } } })
  const assertion = (f.requests('/oauth/v3/token')[0]!.data as { client_assertion: string }).client_assertion
  expect(protection.sanitize({ text: assertion + ' synthetic-tenant', ClientAssertion: 'hidden-value' })).toEqual({
    value: { text: '[redacted] [redacted]', ClientAssertion: '[redacted]' }, redacted: true })
  expect(f.requests('/open-apis/test/v1/item')[0]).toMatchObject({ url: 'https://open.feishu.cn/open-apis/test/v1/item', maxRedirects: 0 })
  await expect(f.adapter.api.request(feishuConfig, selector, { method: 'GET', path: '/open-apis/auth/v3/tenant_access_token/internal' },
    { protect() {} })).rejects.toMatchObject({ code: 'CONNECTION_API_ENDPOINT_UNAVAILABLE' })
  expect(f.wire.request).toHaveBeenCalledTimes(2)
})

it('refuses a different application, domain or format before using the signer or network', async () => {
  const f = fixture()
  for (const change of [{ appId: 'cli_different' }, { domain: 'open.larksuite.com' }, { type: 'other' }, { account: '' },
    { command: 'forbidden' }, { oauthBaseUrl: 'https://foreign.invalid' }, { appSecret: 'forbidden' }, { clientAssertion: 'forbidden' }])
    await expect(f.adapter.test(feishuConfig, JSON.stringify({ ...descriptor, ...change }))).rejects.toHaveProperty('code')
  await expect(f.adapter.test(feishuConfig, '{invalid')).rejects.toHaveProperty('code')
  expect(f.calls).toEqual([])
  expect(f.wire.request).not.toHaveBeenCalled()
})

it('built-in adapter never forwards a saved descriptor as a secret and still handles ordinary bots', async () => {
  const f = fixture()
  const builtin = new FeishuAdapter()
  cleanup.push(() => builtin.close())
  expect(builtin.hostIdentity).toBeUndefined()
  for (const input of [selector, '  ' + selector, '{invalid']) {
    await expect(builtin.withClient(feishuConfig, input, client => client.request({ url: '/open-apis/bot/v3/info' })))
      .rejects.toHaveProperty('code')
    await expect(builtin.transport.start({ config: feishuConfig, credential: input, signal: new AbortController().signal,
      storage: () => { throw Error('unexpected storage') }, receive: async () => { throw Error('unexpected event') } })).rejects.toHaveProperty('code')
  }
  expect(f.wire.request).not.toHaveBeenCalled()
  expect(f.wire.sockets).toHaveLength(0)
  await builtin.test(feishuConfig, 'original-app-secret')
  expect(f.requests('/auth/v3/tenant_access_token/internal')[0]!.data).toMatchObject({ app_secret: 'original-app-secret' })
  expect(f.calls).toEqual([])
})

it('keeps App Secret bots usable across signer failures and never falls back', async () => {
  const f = fixture()
  for (const account of ['test.fail', 'test.empty', 'test.invalid'])
    await expect(f.adapter.test(feishuConfig, JSON.stringify({ ...descriptor, account }))).rejects.toHaveProperty('code')
  expect(f.wire.request).not.toHaveBeenCalled()
  await f.adapter.test({ ...feishuConfig, connectionId: 'secret-bot' }, 'original-app-secret')
  expect(f.requests('/auth/v3/tenant_access_token/internal')[0]!.data).toMatchObject({ app_secret: 'original-app-secret' })
  expect((await f.adapter.test(feishuConfig, selector)).authentication.state).toBe('ready')
  expect(f.requests('/oauth/v3/token')).toHaveLength(1)
})

it('shares a single in-flight assertion, cancels only abandoned lookups and keeps unrelated calls cheap', async () => {
  const f = fixture()
  const one = new AbortController()
  const call = (credential: string, signal?: AbortSignal) => f.adapter.withClient(feishuConfig, credential,
    client => client.request({ url: '/open-apis/bot/v3/info', method: 'GET' }), signal)
  const abandoned = call(JSON.stringify({ ...descriptor, account: 'test.hang' }), one.signal)
  const aborted = expect(abandoned).rejects.toHaveProperty('code')
  await until(() => expect(f.calls).toHaveLength(1))
  one.abort()
  await aborted
  expect(f.calls[0]!.signal.aborted).toBe(true)
  const key = JSON.stringify({ ...descriptor, account: 'test.parallel' })
  const cancel = new AbortController()
  const cancelled = expect(call(key, cancel.signal)).rejects.toHaveProperty('code')
  const parallel = Promise.all(Array.from({ length: 6 }, () => call(key)))
  await until(() => expect(f.calls).toHaveLength(2))
  cancel.abort()
  await cancelled
  expect(f.calls[1]!.signal.aborted).toBe(false)
  f.pending.resolve()
  await parallel
  for (let i = 0; i < 1000; i++) f.adapter.releaseConnection('unrelated' + i)
  await call(key)
  expect(f.calls).toHaveLength(2)
  f.adapter.releaseConnection(feishuConfig.connectionId)
  await call(key)
  expect(f.calls).toHaveLength(3)
})
