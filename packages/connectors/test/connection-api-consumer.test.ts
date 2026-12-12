import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { afterEach, expect, it, vi } from 'vitest'
import { defaultHttpInstance } from '@larksuiteoapi/node-sdk'
import { DefaultRestOptions } from '@discordjs/rest'
import { AgentMuxControlServer } from '../../core/src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../../core/src/public-rpc-client.js'
import { rpcOwnerFixture } from '../../core/test/helpers/public-rpc-owner.js'
import { runCompiledObjectCli, objectCliEnvironment } from '../../core/test/helpers/object-cli-rpc.js'
import { createConnectionServices } from '../src/connection-services.js'
import type { ConnectionApiIdentity, ConnectionApiOperation, ConnectionApiRequest, ConnectionApiRequestInput } from '@agentmux/core/connections'

const clean: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const close of clean.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })
const secret = 'private-original-bot-secret', derived = 'private-original-derived-token', returned = 'native-returned-secret/a?b'
type Wire = { path: string; data: Buffer; contentType: string; method: string; authorization: string | undefined }
async function fixture(platform: 'feishu' | 'discord') {
  const owner = await rpcOwnerFixture(['original-agent'], undefined, root => {
    const path = join(root, 'original-native.jsonl')
    writeFileSync(path, JSON.stringify({ sessionId: 'original-native', uuid: 'original-message', type: 'user', message: { role: 'user', content: 'Original native task' } }) + '\n')
    return { providerId: 'claude', executorId: 'claude', nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'original-native', transcriptPath: path } }
  }); clean.push(owner.close)
  const saved = (await owner.store.readMetadata('original-agent'))!
  const path = join(owner.root, 'foreign-native.jsonl')
  writeFileSync(path, JSON.stringify({ sessionId: 'foreign-native', uuid: 'foreign-message', type: 'user', message: { role: 'user', content: 'Foreign native task' } }) + '\n')
  await owner.store.compareAndSwap(null, { ...saved, agentSessionId: 'foreign-agent', run: { runId: 'run-foreign-agent' }, nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'foreign-native', transcriptPath: path } })
  await owner.inner.registry.load('local')
  const wire: Wire[] = []
  let effect: (path: string) => unknown | Promise<unknown> = async () => ({ code: 0, id: 'native-message', app_token: 'native-resource-identifier', token: returned, reflected: { raw: secret, bearer: platform === 'feishu' ? derived : secret, mixed: encodeURIComponent(returned).replace('%2F', '%2f'), double: encodeURIComponent(encodeURIComponent(returned)).replace('252F', '252f') } })
  const nativeOrigin = platform === 'feishu' ? 'https://open.feishu.cn' : 'https://discord.com'
  let nativeDiscordApplication = '100000000000000001'
  const nativeIdentityReads: string[] = []
  const remote = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const body = Buffer.concat(chunks)
      if (request.url!.includes('/auth/')) { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ code: 0, expire: 7200, tenant_access_token: derived })); return }
      if (platform === 'discord' && request.url === '/api/v10/oauth2/applications/@me') {
        nativeIdentityReads.push(nativeDiscordApplication)
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ id: nativeDiscordApplication, bot: { id: '100000000000000004' } }))
        return
      }
      wire.push({ path: nativeOrigin + request.url, data: body, contentType: String(request.headers['content-type'] ?? ''),
        method: request.method!, authorization: request.headers.authorization })
      const value = await effect(request.url!)
      if (Buffer.isBuffer(value)) {
        response.writeHead(200, { 'content-type': 'application/octet-stream' })
        response.end(value)
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(value))
    } catch { response.destroy() }
  })
  await new Promise<void>(done => remote.listen(0, '127.0.0.1', done))
  clean.push(async () => { remote.closeAllConnections(); await new Promise<void>(done => remote.close(() => done())) })
  const localOrigin = `http://127.0.0.1:${(remote.address() as { port: number }).port}`
  if (platform === 'feishu') {
    const native = defaultHttpInstance.request.bind(defaultHttpInstance)
    vi.spyOn(defaultHttpInstance, 'request').mockImplementation(options => {
      const target = new URL(options.url!)
      expect(target.origin).toBe(nativeOrigin)
      return native({ ...options, url: localOrigin + target.pathname + target.search, proxy: false, adapter: 'http' })
    })
  } else {
    const native = DefaultRestOptions.makeRequest
    vi.spyOn(DefaultRestOptions, 'makeRequest').mockImplementation((url, options) => {
      const target = new URL(url)
      expect(target.origin).toBe(nativeOrigin)
      return native(localOrigin + target.pathname + target.search, options)
    })
  }
  const directory = join(owner.root, 'connections'), bindingOptions = { spatial: { read: async () => null }, session: async (ref: { hostId: string; agentSessionId: string }) => await owner.client.readAgentSession(ref.agentSessionId), checkpoint: owner.client.conversationCheckpoint.bind(owner.client) }
  let services = await createConnectionServices({ directory, bindings: bindingOptions })
  clean.push(() => services.close())
  const credential = await services.secrets.store({ operationId: 'original-credential', secret })
  const config = { connectionId: 'original-connection', adapterId: platform, application: platform === 'feishu' ? { domain: 'open.feishu.cn', appId: 'cli_original' } : { domain: 'discord.com', appId: '100000000000000001' }, label: 'Original bot', enabled: true, credentialRef: credential.credentialRef }
  await services.connections.configure({ operationId: 'original-configure', expectedRevision: null, connection: config })
  const bind = async (session: string, id: string) => {
    const result = await services.connections.bindings!.bind({ operationId: 'bind-' + id, bindingId: id, connectionId: config.connectionId, expectedConnectionRevision: 1, executionHostId: 'local', agentSessionId: session, externalConversationId: platform === 'feishu' ? 'oc_' + id : id === 'self-binding' ? '100000000000000002' : '100000000000000003', scope: { input: 'all-messages', publication: 'future-shared-conversation' }, expectedSource: { providerId: 'claude', nativeSessionId: session === 'original-agent' ? 'original-native' : 'foreign-native' } }, { actor: { kind: 'user', id: 'original-person' } })
    expect(result.state).toBe('applied')
  }
  await bind('original-agent', 'self-binding'); await bind('foreign-agent', 'foreign-binding')
  const server = new AgentMuxControlServer({ socketPath: join(owner.root, 'native.sock'), coreClients: owner.coreClients,
    connections: new Proxy({} as typeof services.connections, { get(_target, property) { return Reflect.get(services.connections, property) } }) })
  await server.start(); clean.push(() => server.stop())
  const sdk = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path }, credentials: owner.credentials }); clean.push(() => sdk.dispose())
  const env = objectCliEnvironment(owner.root, { AGENTMUX_AGENT_SESSION_ID: owner.credentials.agentSessionId, AGENTMUX_AGENT_CAPABILITY: owner.credentials.capability })
  const cli = async (args: string[], input?: unknown) => {
    const output = await runCompiledObjectCli(['--endpoint', 'unix:' + server.path, 'connection', 'api', ...args], env, input === undefined ? '' : JSON.stringify(input))
    expect(output.code, output.stdout + output.stderr).toBe(0)
    return JSON.parse(output.stdout).result
  }
  const identities = await cli(['identities', '--session', 'original-agent'])
  expect(identities.identities).toHaveLength(1)
  const identity: ConnectionApiIdentity = identities.identities[0]
  expect(identity).toMatchObject({ connectionId: config.connectionId, bindingId: 'self-binding', agentSessionId: 'original-agent', application: config.application })
  expect(JSON.stringify(identities)).not.toContain(credential.credentialRef)
  const request = (operationId: string, body: ConnectionApiRequest): ConnectionApiRequestInput => ({ operationId, identity: { bindingId: identity.bindingId, bindingRevision: identity.bindingRevision, connectionId: identity.connectionId, connectionRevision: identity.connectionRevision }, request: body })
  return { ...owner, wire, cli, sdk, request, identity, config, nativeIdentityReads,
    setNativeDiscordApplication(id: string) { nativeDiscordApplication = id },
    get services() { return services }, setEffect(next: typeof effect) { effect = next },
    async reopen() { await services.close(); services = await createConnectionServices({ directory, bindings: bindingOptions }) }
  }
}
const nativePath = (platform: 'feishu' | 'discord') => platform === 'feishu' ? '/open-apis/im/v1/messages' : '/channels/100000000000000002/messages'

it('refuses the wrong Bot before native API admission and allows the original identity after correction', async () => {
  const f = await fixture('discord')
  f.setNativeDiscordApplication('100000000000000099')
  const input = f.request('same-original-operation', { method: 'GET', path: nativePath('discord') })
  await expect(f.sdk.call('connection.api.request', input)).rejects.toMatchObject({ code: 'CONNECTION_API_CREDENTIAL_MISMATCH' })
  expect(f.wire).toHaveLength(0)
  expect(await f.sdk.call('connection.api.inspect', { operationId: input.operationId })).toEqual({ operation: null })
  f.setNativeDiscordApplication(f.config.application.appId)
  expect(await f.sdk.call('connection.api.request', input)).toMatchObject({ state: 'responded' })
  expect(f.nativeIdentityReads).toEqual(['100000000000000099', f.config.application.appId])
  expect(f.wire).toHaveLength(1)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})
it.each(['feishu', 'discord'] as const)('actual managed CLI -> default Host -> %s SDK preserves original identity, response, upload and sealed credentials', async platform => {
  const f = await fixture(platform), input = f.request('native-business', { method: 'POST', path: nativePath(platform), query: { marker: 'original' }, body: [{ text: 'Original array is not object-merged' }] })
  const result: ConnectionApiOperation = await f.cli(['request', '--input', '-'], input)
  expect(JSON.stringify(result)).not.toContain(secret)
  expect(result).toMatchObject({ state: 'responded', response: { status: 200, redacted: true, body: { format: 'json', value: { code: 0, id: 'native-message', app_token: 'native-resource-identifier', token: '[redacted]' } } } })
  expect(f.wire).toHaveLength(1)
  const sent = f.wire[0]!
  expect(sent.path).toContain(platform === 'feishu' ? 'https://open.feishu.cn/open-apis/' : 'https://discord.com/api/v10/')
  expect(sent.data.toString()).toBe(JSON.stringify(input.request.body))
  const upload = f.request('native-upload', { method: 'POST', path: platform === 'feishu' ? '/open-apis/im/v1/images' : nativePath(platform), body: platform === 'feishu' ? { image_type: 'message' } : { content: 'Original upload' }, files: [{ field: platform === 'feishu' ? 'image' : 'files[0]', name: 'original.png', contentType: 'image/png', base64: Buffer.from('caller-transmitted-image-bytes').toString('base64') }] })
  const uploaded = await f.cli(['request', '--input', '-'], upload)
  expect(uploaded.state).toBe('responded'); expect(f.wire).toHaveLength(2)
  expect(f.wire[1]!.contentType).toMatch(/^multipart\/form-data; boundary=/u)
  expect(f.wire[1]!.data.includes(Buffer.from('caller-transmitted-image-bytes'))).toBe(true)
  expect(f.wire[1]!.data.toString()).toContain('filename="original.png"')
  const inspected = await f.cli(['inspect', '--operation-id', input.operationId])
  expect(inspected.operation).toEqual(result)
  const persisted = JSON.stringify(f.services.database!.prepare('SELECT * FROM connection_api_operation').all())
  for (const secretValue of [secret, ...(platform === 'feishu' ? [derived] : []), returned, encodeURIComponent(returned).replace('%2F', '%2f'), encodeURIComponent(encodeURIComponent(returned)).replace('252F', '252f')]) expect(JSON.stringify([result, uploaded, inspected, persisted])).not.toContain(secretValue)
  expect(persisted).not.toContain('caller-transmitted-image-bytes')
  await f.reopen()
  expect((await f.cli(['inspect', '--operation-id', input.operationId])).operation).toEqual(result)
  expect(await f.cli(['request', '--input', '-'], input)).toEqual(result)
  expect(f.wire).toHaveLength(2)
}, 25_000)
it('real managed request cannot borrow another Session binding or invoke credential endpoints and preserves healthy input', async () => {
  const f = await fixture('feishu'), input = f.request('foreign-attempt', { method: 'GET', path: '/open-apis/im/v1/messages' })
  await expect(f.sdk.call('connection.api.request', { ...input, identity: { ...input.identity, bindingId: 'foreign-binding' } })).rejects.toMatchObject({ code: 'CONNECTION_API_IDENTITY_UNAVAILABLE' })
  await expect(f.sdk.call('connection.api.request', { ...input, operationId: 'auth-exchange', request: { method: 'POST', path: '/open-apis/auth/v3/tenant_access_token/internal', body: {} } })).rejects.toMatchObject({ code: 'CONNECTION_API_ENDPOINT_UNAVAILABLE' })
  await expect(f.sdk.call('connection.api.request', { ...input, operationId: 'host-path', request: { ...input.request, files: [{ field: 'image', name: 'original.png', contentType: 'image/png', path: join(f.root, 'host-file') }] } } as never)).rejects.toMatchObject({ code: 'INVALID_CONNECTION_API_DATA' })
  expect(f.wire).toEqual([])
  expect(f.services.database!.prepare('SELECT COUNT(*) AS n FROM connection_api_operation').get()!.n).toBe(0)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  expect((await f.client.readAgentSession('original-agent'))!.run.runId).toBe('run-original-agent')
}, 20_000)

it('reads exact Feishu post and standalone images through the managed RPC and CLI without recording opaque bytes', async () => {
  const f = await fixture('feishu')
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
  const revision = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
  const messagePath = nativePath('feishu')
  const resourceId = 'img_original', threadId = 'thread_original'
  expect(f.identity.api).toMatchObject({ messageImageRead: true, responseFormats: ['json', 'empty'] })
  const identity = f.request('unused', { method: 'GET', path: messagePath }).identity
  const selection = { identity, messageId: 'om_post', resourceId, threadId, maxBytes: 4096 }
  f.setEffect(path => {
    if (path.includes('/resources/')) {
      if (path.includes('/om_refused/')) return { code: 230002, msg: 'Native media refusal' }
      return bytes
    }
    const messageId = path.slice(path.lastIndexOf('/') + 1)
    const post = messageId !== 'om_direct'
    return { code: 0, data: { items: [{
      message_id: messageId, chat_id: messageId === 'om_foreign' ? 'oc_foreign-binding' : 'oc_self-binding',
      thread_id: threadId, msg_type: post ? 'post' : 'image', deleted: messageId === 'om_deleted',
      body: { content: JSON.stringify(post ? { zh_cn: { content: [[{ tag: 'img', image_key: resourceId }]] } } : { image_key: resourceId }) }
    }] } }
  })

  const selected = await f.sdk.call('connection.api.image', selection)
  expect(selected).toEqual({ identity, messageId: 'om_post', resourceId, threadId,
    image: { status: 'read', mimeType: 'image/png', width: 1, height: 1, byteLength: bytes.length, revision, dataBase64: bytes.toString('base64') } })
  const path = join(f.root, 'original-image.png')
  const exported = await f.cli(['image', '--input', '-', '--output', path], { ...selection, messageId: 'om_direct' })
  expect(exported.image).toEqual({ status: 'read', mimeType: 'image/png', width: 1, height: 1, byteLength: bytes.length, revision })
  expect(readFileSync(path)).toEqual(bytes)
  expect(statSync(path).mode & 0o777).toBe(0o600)
  expect(f.wire.filter(row => row.path.includes('/resources/')).map(row => row.path)).toEqual([
    'https://open.feishu.cn' + messagePath + '/om_post/resources/img_original?type=image',
    'https://open.feishu.cn' + messagePath + '/om_direct/resources/img_original?type=image'
  ])
  expect(f.wire.every(row => row.method === 'GET' && !row.data.length && row.authorization === 'Bearer ' + derived)).toBe(true)

  const noDownload = f.wire.filter(row => row.path.includes('/resources/')).length
  for (const changed of [{ resourceId: 'img_wrong' }, { messageId: 'om_foreign' }, { messageId: 'om_deleted' }, { threadId: 'thread_wrong' }])
    expect((await f.sdk.call('connection.api.image', { ...selection, ...changed })).image).toEqual({
      status: 'unavailable', phase: 'message', reason: 'mismatch', httpStatus: 200
    })
  await expect(f.sdk.call('connection.api.image', { ...selection, identity: { ...identity, bindingId: 'foreign-binding' } }))
    .rejects.toMatchObject({ code: 'CONNECTION_API_IDENTITY_UNAVAILABLE' })
  expect(f.wire.filter(row => row.path.includes('/resources/'))).toHaveLength(noDownload)
  expect((await f.sdk.call('connection.api.image', { ...selection, maxBytes: 8 })).image).toMatchObject({ status: 'unavailable', phase: 'resource', reason: 'too-large' })
  expect((await f.sdk.call('connection.api.image', { ...selection, messageId: 'om_refused' })).image).toEqual({
    status: 'unavailable', phase: 'resource', reason: 'native-refusal', httpStatus: 200, nativeCode: 230002
  })
  expect(f.services.database!.prepare('SELECT COUNT(*) AS n FROM connection_api_operation').get()!.n).toBe(0)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
}, 25_000)
it('native HTTP200 refusal and original ambiguous effect are useful, independent, inspectable and never replayed', async () => {
  const f = await fixture('feishu')
  f.setEffect(async () => ({ code: 230002, msg: 'Bot is not in this chat' }))
  expect(await f.cli(['request', '--input', '-'], f.request('native-refusal', { method: 'POST', path: nativePath('feishu'), body: {} }))).toMatchObject({ state: 'responded', response: { status: 200, body: { value: { code: 230002 } } } })
  f.setEffect(async () => { throw Error(secret + derived) })
  const unknown = f.request('unknown-original', { method: 'POST', path: nativePath('feishu'), body: {} })
  expect(await f.cli(['request', '--input', '-'], unknown)).toMatchObject({ state: 'unknown', code: 'CONNECTION_API_OUTCOME_UNKNOWN' })
  expect(f.wire).toHaveLength(2)
  await f.reopen()
  expect(await f.cli(['request', '--input', '-'], unknown)).toMatchObject({ state: 'unknown' })
  expect(f.wire).toHaveLength(2)
}, 20_000)

it('uses a confirmed Main bot through CLI and RPC without intake, fences role changes and keeps old receipts', async () => {
  const owner = await rpcOwnerFixture(['original-agent'])
  clean.push(owner.close)
  const management = { actor: { kind: 'user' as const, id: 'person' } }
  const target = { spaceId: JSON.stringify(['local', '/fixture/my Mote']), zoneId: 'home', expectedResource: { hostId: 'local', workspaceId: 'mote-files', workspacePath: 'mote-home' } }
  const application = { domain: 'chat.example', appId: 'sample' }
  const current = { hostId: 'local', sessionId: 'original-agent', displayWorkspaceId: 'w', groupId: 'g', tabId: 't', regionId: 'r' }
  let roleRevision = 'first', changeDuringAuth = false, locked = false
  const readCurrentMoteMain = vi.fn(async () => ({ target, identity: { hostId: 'local', moteId: 'original' },
    status: 'ready' as const, resource: null, documentRevision: 'file', current: { ...current }, roleRevision, issue: null }))
  const main = { candidates: () => ({ spaceIds: [target.spaceId], incomplete: false }),
    reader: () => ({ readCurrentMoteMain, assertCurrent: async () => {},
      async withRole<T>(_target: typeof target, work: () => Promise<T>) {
        locked = true
        try { return await work() } finally { locked = false }
      } }), prepare: async () => { throw Error('No Main creation') } }
  const request = vi.fn(async () => {
    expect(locked).toBe(false)
    return { status: 200, body: { format: 'json' as const, value: { ok: true } } }
  })
  const unused = async (): Promise<never> => { throw Error('No chat or publication needed') }
  const services = await createConnectionServices({ directory: join(owner.root, 'connections'),
    bindings: { spatial: { read: async () => null }, checkpoint: unused, executionRuntimeId: () => 'original-runtime' },
    adapters: [{ adapterId: 'sample', test: unused, api: {
      description: { documentationUrl: 'https://chat.example/native', requestFormats: ['json'], responseFormats: ['json'], messageImageRead: true },
      validate: () => {}, authenticate: async () => { expect(locked).toBe(false); if (changeDuringAuth) roleRevision = 'new-role' }, request
    } }],
    moteChat: { assertTarget: async () => {}, main, agents: { prepare: unused, create: unused, inspect: unused, activity: unused, prepareInput: unused } }
  })
  clean.push(() => services.close())
  const credential = await services.secrets.store({ operationId: 'store', secret })
  const connection = { connectionId: 'bot', adapterId: 'sample', label: 'Main bot', enabled: true, application, credentialRef: credential.credentialRef }
  await services.connections.configure({ operationId: 'save-bot', expectedRevision: null, connection })
  const values = { connection: { connectionId: 'bot', application }, enabled: true, conversationIdleMs: 60000, strangerMessageLimit: 0 }
  const config = { target, expectedConnectionRevision: 1, values }
  const server = new AgentMuxControlServer({ socketPath: join(owner.root, 'main.sock'), coreClients: owner.coreClients,
    connections: services.connections, moteChat: services.moteChat! })
  await server.start(); clean.push(() => server.stop())
  const sdk = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path }, credentials: owner.credentials })
  clean.push(() => sdk.dispose())
  const env = objectCliEnvironment(owner.root, { AGENTMUX_AGENT_SESSION_ID: owner.credentials.agentSessionId, AGENTMUX_AGENT_CAPABILITY: owner.credentials.capability })
  const cli = async (args: string[], input?: unknown) => {
    const result = await runCompiledObjectCli(['--endpoint', 'unix:' + server.path, 'connection', 'api', ...args], env, input === undefined ? '' : JSON.stringify(input))
    expect(result.code, result.stdout + result.stderr).toBe(0)
    return JSON.parse(result.stdout).result
  }
  const discover = () => sdk.call('connection.api.identities', { agentSessionId: 'original-agent' })
  const save = (revision: number, extra = {}) => services.moteChat!.configure({ ...config, operationId: 'chat-' + revision,
    expectedRevision: revision || null, ...extra }, management)
  await save(0)
  await save(1, { mainIdentity: null })
  expect((await discover()).identities, 'legacy receive-only settings').toEqual([])
  await save(2, { confirmMainBot: true })
  const missing = vi.spyOn(services.bindings!, 'bindingIds').mockImplementationOnce(() => { throw Error('ordinary index unavailable') })
  // Main independently checks its publication audience through the healthy owner.
  expect(await cli(['identities', '--session', 'original-agent'])).toMatchObject({ identities: [{ moteSpaceId: target.spaceId }], bindingsUnconfirmed: true })
  missing.mockRestore()
  const page = await cli(['identities', '--session', 'original-agent'])
  expect(page.identities).toHaveLength(1)
  const { moteSpaceId, bindingId, bindingRevision, connectionId, connectionRevision } = page.identities[0]
  expect(moteSpaceId).toBe(target.spaceId)
  expect(page.identities[0]).not.toHaveProperty('externalConversationId')
  expect(page.identities[0].api).not.toHaveProperty('messageImageRead')
  expect((await services.connections.bindings!.list({})).bindings).toEqual([])
  const input = { operationId: 'original-read', identity: { moteSpaceId, bindingId, bindingRevision, connectionId, connectionRevision },
    request: { method: 'GET' as const, path: '/business' } }
  await save(3, { values: { ...values, strangerMessageLimit: 3 } })
  await services.connections.service!.configure({ operationId: 'pause', expectedRevision: 0, service: { enabled: false } })
  const result = await cli(['request', '--input', '-'], input)
  expect(result.state).toBe('responded')
  expect(JSON.stringify(result)).not.toContain(secret)
  current.sessionId = 'other-agent'; roleRevision = 'second'
  expect((await discover()).identities).toEqual([])
  const other = { actor: { kind: 'agent' as const, id: current.sessionId }, session: { agentSessionId: current.sessionId, hostId: 'local' } }
  expect((await services.connections.api!.identities({ agentSessionId: current.sessionId }, other)).identities).toHaveLength(1)
  await expect(services.connections.api!.inspect({ operationId: input.operationId }, other)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  current.sessionId = 'original-agent'; roleRevision = 'third'
  await expect(sdk.call('connection.api.request', { ...input, operationId: 'old-role' })).rejects.toMatchObject({ code: 'CONNECTION_API_IDENTITY_CHANGED' })
  const fresh = { ...input, operationId: 'race', identity: { ...input.identity, bindingId: (await discover()).identities[0]!.bindingId } }
  changeDuringAuth = true
  await expect(sdk.call('connection.api.request', fresh)).rejects.toMatchObject({ code: 'CONNECTION_API_IDENTITY_CHANGED' })
  expect((await sdk.call('connection.api.inspect', { operationId: 'race' })).operation).toBeNull()
  changeDuringAuth = false
  const last = (await discover()).identities[0]!
  await save(4, { values: { ...values, enabled: false, groupsEnabled: false } })
  expect((await discover()).identities).toEqual([])
  await expect(sdk.call('connection.api.request', { ...fresh, identity: { ...fresh.identity, bindingId: last.bindingId } })).rejects.toMatchObject({ code: 'CONNECTION_API_IDENTITY_UNAVAILABLE' })
  readCurrentMoteMain.mockClear()
  expect((await sdk.call('connection.api.inspect', { operationId: input.operationId })).operation).toEqual(result)
  expect(await sdk.call('connection.api.request', input)).toEqual(result)
  expect(readCurrentMoteMain).not.toHaveBeenCalled()
  // Restart with neither binding nor publication storage usable. Only the original receipt is needed.
  services.database!.exec(`DROP INDEX room_binding_session;
    ALTER TABLE room_binding_head RENAME TO retained_head;
    CREATE TABLE room_binding_head (unavailable TEXT);
    CREATE TABLE connector_publication_operation (retained TEXT)`)
  await services.close()
  const reopened = await createConnectionServices({ directory: join(owner.root, 'connections'), adapters: [],
    bindings: { spatial: { read: async () => null }, checkpoint: unused },
    publication: { checkpoint: unused, changes: unused, inspect: unused, observe: unused, notification: unused, message: unused } })
  clean.push(() => reopened.close())
  const originalActor = { actor: { kind: 'agent' as const, id: 'original-agent' }, session: { hostId: 'local', agentSessionId: 'original-agent' } }
  await expect(reopened.connections.bindings!.list({})).rejects.toMatchObject({ code: 'CONNECTION_STORAGE_UNAVAILABLE' })
  expect((await reopened.connections.api!.inspect({ operationId: input.operationId }, originalActor)).operation).toEqual(result)
  expect(await reopened.connections.api!.request(input, originalActor)).toEqual(result)
  expect(request).toHaveBeenCalledTimes(1)
}, 60000)
