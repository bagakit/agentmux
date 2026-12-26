import { afterEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { DefaultRestOptions } from '@discordjs/rest'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import * as core from '../../core/src/index.js'
import { createWorkspaceLayout } from '../../core/src/spatial-layout.js'
import { rpcOwnerFixture } from '../../core/test/helpers/public-rpc-owner.js'
import { createConnectionServices } from '../src/connection-services.js'
import { createPublicationConversationPort } from '../src/core-conversation-port.js'
import { createBuiltinConnectionAdapters } from '../src/agent/index.js'
import { context } from './fixtures/room-binding.js'
import { readyTerminalConversation } from './fixtures/ready-terminal-conversation.js'
import { discordTransport, discordConfig, discordRoomId, discordBotId } from './fixtures/discord.js'
import { discordConnectProxy, loopbackCertificate } from './fixtures/discord-connect-proxy.js'
import { connectionProxy } from '../../../apps/host/src/connection-egress.js'
import { savedQuestionEvent, savedQuestionJsonl, savedQuestionId } from '../../core/test/helpers/codex-saved-question.js'
import { codexQuestionAnswers } from '../../core/src/providers/app-server.js'
import { request as httpRequest } from 'node:http'
import { DiscordAdapter } from '../src/adapters/discord/index.js'
import { DatabaseSync } from 'node:sqlite'
import { createRequire } from 'node:module'
import { ChannelStorage } from '../src/channel-storage.js'
import { publicationEffectContext, publicationInteractionText } from '../src/publication-resource.js'
import type { ConnectionQueryReactions } from '@agentmux/core/connections'
import { parseAgentMuxMessagePrefix } from '../../core/src/agent-message-render.js'
import { imagePng } from '../../../apps/desktop/test/fixtures/mote-identity-image.js'

const cleanup: Array<() => void | Promise<void>> = []
// Real HTTP/WebSocket, durable storage and Core admission can cross Vitest's 1s default under concurrent local I/O.
const until = <T>(read: () => T | Promise<T>, options: { timeout?: number; interval?: number } = {}) => vi.waitFor(read, { timeout: 5_000, ...options })
async function nativeProof(name: string, value: unknown) {
  const directory = process.env.DISCORD_NATIVE_PROOF
  if (!directory) return
  await mkdir(directory, { recursive: true }); await writeFile(join(directory, name + '.json'), JSON.stringify(value, null, 2))
}
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })
async function fixture(providerId = 'claude', currentSource = false, queryReactions?: ConnectionQueryReactions, options: { proxy?: boolean; rejectGateway?: number; nativeInput?: true } = {}) {
  const tls = options.proxy ? await loopbackCertificate() : undefined
  const wire = await discordTransport(fetch, tls); cleanup.push(wire.close)
  if (tls) {
    const prior = getCACertificates()
    setDefaultCACertificates([...prior, tls.cert]); cleanup.push(() => setDefaultCACertificates(prior))
  }
  const port = new URL(wire.origin).port
  const proxy = options.proxy ? await discordConnectProxy(Number(port)) : undefined
  if (proxy) {
    cleanup.push(proxy.close)
    for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) vi.stubEnv(name, proxy.url)
    for (const name of ['NO_PROXY', 'no_proxy', 'ALL_PROXY', 'all_proxy']) vi.stubEnv(name, undefined)
    const nativeRequest = DefaultRestOptions.makeRequest
    vi.spyOn(DefaultRestOptions, 'makeRequest').mockImplementation((url, init) =>
      nativeRequest(new URL(url).href.replace('https://discord.com/', `https://localhost:${port}/`), init))
  } else vi.spyOn(DefaultRestOptions, 'makeRequest').mockImplementation(wire.http.makeRequest)
  wire.rejectGateway(options.rejectGateway)
  let services: Awaited<ReturnType<typeof createConnectionServices>>
  class Owner extends core.AgentMuxClient {
    constructor(options: ConstructorParameters<typeof core.AgentMuxClient>[0]) {
      super({ ...options, externalConversationAuthority: { resolveConversationMessage: input => services.ingress!.recordAuthority(input) } })
    }
  }
  const f = await rpcOwnerFixture(['original-agent'], { AgentMuxClient: Owner, AgentMuxFileAgentSessionStore: core.AgentMuxFileAgentSessionStore }, root => ({ providerId, executorId: providerId, nativeHandle: { kind: 'provider', providerId, sessionId: 'original-native', transcriptPath: join(root, 'native.jsonl') } })); cleanup.push(f.close)
  const transcript = join(f.root, 'native.jsonl'); await writeFile(transcript, providerId === 'codex' ? JSON.stringify({ type: 'session_meta', payload: { id: 'original-native', cwd: f.root, history_mode: 'paginated', cli_version: '0.163.0' } }) + '\n' : '')
  const provider = (f.client as unknown as { providers: { get(id: string): { planPromptInput(text: string): unknown } } }).providers.get(providerId)
  vi.spyOn(provider, 'planPromptInput').mockImplementation(text => ({ kind: 'single-phase', data: text + '\r' }))
  if (providerId === 'codex' || currentSource) {
    const native = f.client.providers.get(providerId)
    native.discoverNativeSession = async () => ({ handle: { kind: 'provider', providerId, sessionId: 'original-native', transcriptPath: transcript }, assertCurrent: async () => {} })
    native.observeSessionStatus = async () => ({ dispose() {} })
    f.inner.kernel.status = vi.fn(async (id: string) => ({ ...f.run(id), pid: 123 }))
  }
  if (providerId === 'claude' && !options.nativeInput) await readyTerminalConversation(f, 'original-agent')
  const spatial = new core.AgentMuxSpatialStateStore(join(f.root, 'spatial.json'))
  await spatial.commit({ expectedRevision: 0, graph: {
    spaces: [{ spaceId: 'space', kind: 'topic', name: 'Team', hostId: 'local', directoryPath: f.root, projectId: 'project' }],
    zones: [{ zoneId: 'zone', workspaceId: 'resource', kind: 'directory', hostId: 'local', directoryPath: f.root, branch: null }],
    tabs: [{ tabId: 'tab', zoneId: 'zone', workspaceId: 'resource', name: null, regionIds: ['region'] }],
    regions: [{ regionId: 'region', tabId: 'tab', kind: 'agent', agentSessionId: 'original-agent', runId: null, execution: { hostId: 'local', cwd: f.root } }],
    bindings: [{ zoneId: 'zone', spaceId: 'space' }], layouts: { resource: createWorkspaceLayout('group', ['tab']) },
    tabLayouts: { tab: { root: { type: 'leaf', regionId: 'region' }, activeRegionId: 'region' } }, resources: {}
  } })
  const conversation = createPublicationConversationPort(f.coreClients)
  const serviceOptions: Parameters<typeof createConnectionServices>[0] = { directory: join(f.root, 'connections'), ...(proxy ? { connectionProxy } : {}),
    bindings: { spatial, checkpoint: input => f.client.conversationCheckpoint(input) }, ingress: { core: host => host === 'local' ? f.client : undefined }, publication: conversation }
  services = await createConnectionServices(serviceOptions); cleanup.push(() => services.close())
  expect(createBuiltinConnectionAdapters().map(adapter => adapter.adapterId)).toContain('discord')
  const credential = await services.secrets.store({ operationId: 'discord-secret', secret: 'fixture-bot-token' })
  await services.connections.configure({ operationId: 'discord-config', expectedRevision: null, connection: { ...discordConfig, credentialRef: credential.credentialRef, ...(queryReactions ? { queryReactions } : {}) } })
  await until(async () => expect((await services.connections.test({ connectionId: discordConfig.connectionId })).observation.authentication.state).toBe('ready'))
  const result = await services.connections.bindings!.bind({ operationId: 'discord-bind', bindingId: 'discord-binding', connectionId: discordConfig.connectionId, expectedConnectionRevision: 1,
    executionHostId: 'local', agentSessionId: 'original-agent', regionAnchor: { regionId: 'region' }, externalConversationId: discordRoomId,
    expectedSource: { providerId, nativeSessionId: 'original-native' }, scope: { input: 'mentions-and-replies', publication: 'future-shared-conversation' } }, context)
  expect(result.state).toBe('applied')
  await services.connections.bindings!.grant({ operationId: 'discord-grant', bindingId: 'discord-binding', expectedBindingRevision: 1, grantId: 'discord-user-grant', expectedRevision: null,
    actor: { application: discordConfig.application, idType: 'snowflake', userId: '400' }, capabilities: ['input'], state: 'active' }, context)
  await until(() => expect(wire.sessions.length).toBeGreaterThan(0))
  // The SDK creates a socket before the original channel finishes binding.
  // Start ordinary terminal-input scenarios after that binding is published.
  if (providerId === 'claude' && !options.rejectGateway && !options.nativeInput)
    await until(() => expect(wire.calls.some(call => call.method === 'POST' && call.path === `/channels/${discordRoomId}/messages`)).toBe(true))
  return { ...f, wire, transcript, conversation, proxy, port, get services() { return services }, binding: result.state === 'applied' ? result.binding : (() => { throw Error('Original Binding required') })(),
    async restart(timeout = 5_000) {
      const previous = wire.sessions.length
      await services.close()
      services = await createConnectionServices(serviceOptions)
      await until(() => expect(wire.sessions.slice(previous).map(session => session.op)).toEqual([6]), { timeout })
      return services
    } }
}

it('uses the Hosting Host route for both native REST and original Gateway resume through CONNECT', async () => {
  const f = await fixture('claude', false, undefined, { proxy: true })
  const inspect = async () => (await f.services.connections.inspect({ connectionId: discordConfig.connectionId })).connection
  await until(async () => expect((await inspect())?.receiver?.state).toBe('ready'))
  expect(f.proxy?.tunnels).toContain(`localhost:${f.port}`)
  expect(f.proxy?.tunnels).toContain(`127.0.0.1:${f.port}`)
  const gatewayTunnels = () => f.proxy?.tunnels.filter(host => host.startsWith('127.0.0.1:')).length ?? 0
  const first = gatewayTunnels()
  f.wire.disconnect()
  await until(() => expect(f.wire.pausedConnections).toBeGreaterThan(0))
  f.wire.resumeGateway()
  await until(async () => expect((await inspect())?.receiver?.state).toBe('ready'))
  expect(gatewayTunnels()).toBeGreaterThan(first)
  expect(f.wire.sessions.at(-1)?.op).toBe(6)
  const message = f.wire.message()
  await until(async () => expect((await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses)
    .toContainEqual(expect.objectContaining({ externalMessageId: message.id, state: 'claimed' })))
})

it('retains a native Gateway rejection with successful REST identity and an explicit same-receiver recovery', async () => {
  const f = await fixture('claude', false, undefined, { rejectGateway: 4014 })
  const inspect = async () => (await f.services.connections.inspect({ connectionId: discordConfig.connectionId })).connection
  await until(async () => expect(await inspect()).toMatchObject({ receiver: { state: 'ended', reason: 'native-rejected' },
    observation: { authentication: { state: 'ready' }, transport: { state: 'unavailable', reason: 'platform-rejected' } } }))
  const original = (await inspect())!.receiver!
  await new Promise(resolve => setTimeout(resolve, 5_100))
  expect(f.wire.sessions).toHaveLength(1)
  f.wire.rejectGateway(undefined)
  const recovered = await f.services.connections.receiver!.recover({ operationId: 'recover-original-gateway', connectionId: discordConfig.connectionId,
    expectedRevision: 1, receiverRef: original.ref }, context)
  expect(recovered.operation.disposition).toBe('scheduled')
  await until(async () => expect((await inspect())?.receiver).toMatchObject({ state: 'ready' }))
  expect((await inspect())?.config.connectionId).toBe(discordConfig.connectionId)
  expect(f.wire.sessions).toHaveLength(2)
})

let gatewayApplication = 200
async function originalGateway() {
  const wire = await discordTransport(), database = new DatabaseSync(':memory:')
  const config = { ...discordConfig, application: { ...discordConfig.application, appId: String(++gatewayApplication) } }
  wire.changeApplication(config.application.appId)
  const adapter = new DiscordAdapter({ http: wire.http }), storage = new ChannelStorage(database).namespace(config)
  const received: string[] = [], shutdown = new AbortController()
  cleanup.push(wire.close, () => database.close(), () => adapter.close(), () => shutdown.abort())
  const start = (signal: AbortSignal, connectionId = discordConfig.connectionId,
    available = () => storage, observeStages?: Parameters<typeof adapter.transport.start>[0]['observeStages'],
    receive?: (raw: string) => Promise<void>,
  ) => adapter.transport.start({ config: { ...config, connectionId }, credential: 'fixture-bot-token',
    signal: AbortSignal.any([signal, shutdown.signal]), storage: available, ...(observeStages ? { observeStages } : {}),
    receive: async ({ raw }) => {
      await receive?.(raw)
      received.push(JSON.parse(raw).d.id)
      return {} as Awaited<ReturnType<Parameters<typeof adapter.transport.start>[0]['receive']>>
    } })
  return { wire, start, received, storage }
}

it('preserves the original Gateway cursor on a temporary read failure and replays the offline event once', async () => {
  const f = await originalGateway(), first = new AbortController()
  await f.start(first.signal)
  await until(() => expect(f.storage.get('gateway-session:0')).not.toBeNull())
  first.abort()
  await until(() => expect(f.wire.openSockets).toBe(0))
  f.wire.message('700', 'Message while original receiver is offline')
  const second = new AbortController(), stages = vi.fn()
  await expect(f.start(second.signal, discordConfig.connectionId, () => ({
    ...f.storage, get() { throw new Error('Original cursor store temporarily unavailable') }
  }), stages)).rejects.toThrow()
  expect(stages).toHaveBeenLastCalledWith({ authentication: { state: 'ready' }, transport: { state: 'unknown', reason: 'cursor-unavailable' } })
  expect(f.wire.sessions.map(session => session.op)).toEqual([2])
  await f.start(second.signal)
  await until(() => expect(f.received).toEqual(['700']))
  expect(f.wire.sessions.map(session => session.op)).toEqual([2, 6])
})

it('reopens the original Gateway cursor through the hosted receiver after a temporary storage read failure', async () => {
  const f = await fixture()
  await until(async () => expect((await f.services.connections.inspect({ connectionId: discordConfig.connectionId })).connection?.receiver?.state).toBe('ready'))
  await f.services.close()
  await until(() => expect(f.wire.openSockets).toBe(0))
  const offline = f.wire.message('708')
  const storage = ChannelStorage.prototype.namespace
  let interrupted = false
  vi.spyOn(ChannelStorage.prototype, 'namespace').mockImplementation(function (this: ChannelStorage, scope) {
    const port = storage.call(this, scope)
    return { ...port, get(key) {
      if (!interrupted && key === 'gateway-session:0' && scope.application.appId === discordConfig.application.appId) {
        interrupted = true
        throw new Error('Original storage temporarily unavailable')
      }
      return port.get(key)
    } }
  })
  const restarted = f.restart(12_000)
  try {
    await until(async () => expect((await f.services.connections.inspect({ connectionId: discordConfig.connectionId })).connection?.observation.transport)
      .toEqual({ state: 'unknown', reason: 'cursor-unavailable' }))
    expect(f.wire.sessions.map(session => session.op)).toEqual([2])
  } finally { await restarted }
  expect(f.wire.sessions.map(session => session.op)).toEqual([2, 6])
  await until(async () => expect((await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses)
    .toMatchObject([{ externalMessageId: offline.id, state: 'claimed', input: { agentSessionId: 'original-agent' } }]))
  await until(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it.each(['discovery', 'handshake'] as const)('stops a cancelled Gateway during %s before it can identify', async phase => {
  const f = await originalGateway(), pending = new AbortController()
  const releaseDiscovery = phase === 'discovery' ? f.wire.holdGatewayDiscovery() : undefined
  if (phase === 'handshake') f.wire.disconnect()
  try {
    const finished = vi.fn()
    void f.start(pending.signal).then(finished, finished)
    if (phase === 'discovery') await until(() => expect(f.wire.calls.some(call => call.path === '/gateway/bot')).toBe(true))
    else await until(() => expect(f.wire.pausedConnections).toBe(1))
    pending.abort()
    releaseDiscovery?.()
    await until(() => expect(finished).toHaveBeenCalledWith(expect.any(Error)))
    await until(() => expect(f.wire.openSockets).toBe(0))
  } finally {
    releaseDiscovery?.()
    f.wire.resumeGateway()
  }
  const restored = new AbortController()
  await until(async () => expect((await f.start(restored.signal)).lifecycle().state).toBe('ready'))
  expect(f.wire.sessions.map(session => session.op)).toEqual([2])
})

it('opens one receiver when the same native Discord application starts under two connection IDs', async () => {
  const f = await originalGateway(), active = new AbortController()
  const two = await Promise.allSettled([f.start(active.signal), f.start(active.signal, 'second-local-connection')])
  expect(two.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
  expect(f.wire.sessions.map(session => session.op)).toEqual([2])
})

it('keeps Gateway recovering while an old message finishes before the new socket receives HELLO', async () => {
  const f = await originalGateway(), pending = Promise.withResolvers<void>(), active = new AbortController()
  const received = vi.fn(() => pending.promise)
  const receiver = await f.start(active.signal, discordConfig.connectionId, undefined, undefined, received)
  f.wire.message()
  await until(() => expect(received).toHaveBeenCalledOnce())
  f.wire.disconnect()
  try {
    await until(() => expect(f.wire.pausedConnections).toBe(1))
    pending.resolve()
    await until(() => expect(f.received).toEqual(['700']))
    expect(receiver.lifecycle().state).toBe('recovering')
  } finally { pending.resolve(); f.wire.resumeGateway() }
  await until(() => expect(receiver.lifecycle().state).toBe('ready'))
})

it('keeps native invalidation of the original Gateway cursor when an earlier message finishes later', async () => {
  const f = await originalGateway(), pending = Promise.withResolvers<void>(), active = new AbortController()
  const receiving = vi.fn(() => pending.promise)
  await f.start(active.signal, discordConfig.connectionId, undefined, undefined, receiving)
  f.wire.message()
  await until(() => expect(receiving).toHaveBeenCalledOnce())
  f.wire.disconnect(4007)
  try {
    await until(() => expect(f.wire.pausedConnections).toBe(1))
    expect(f.storage.get('gateway-session:0')?.value).toEqual({ kind: 'json', value: null })
    pending.resolve()
    await until(() => expect(f.received).toEqual(['700']))
    expect(f.storage.get('gateway-session:0')?.value).toEqual({ kind: 'json', value: null })
  } finally { pending.resolve(); f.wire.resumeGateway() }
  // Re-identification uses the SDK's five-second shard window and jitter.
  await until(() => expect(f.wire.sessions.map(session => session.op)).toEqual([2, 2]), { timeout: 8_000 })
})

it('preserves a terminal HTTP refusal from Gateway discovery apart from successful bot identity', async () => {
  const f = await originalGateway(), active = new AbortController()
  f.wire.setGatewayHttpStatus(403)
  const rejected = await f.start(active.signal)
  expect(rejected.observation()).toMatchObject({ authentication: { state: 'ready' }, transport: { state: 'unavailable', reason: 'platform-rejected' } })
  expect(rejected.closed.reason).toEqual({ automatic: false, reason: 'native-rejected' })
  expect(f.wire.sessions).toHaveLength(0)
  f.wire.setGatewayHttpStatus(200)
  expect((await f.start(active.signal)).lifecycle().state).toBe('ready')
})

it('checks the same credential after a native 401 instead of reusing an unauthenticated REST client', async () => {
  const wire = await discordTransport(), adapter = new DiscordAdapter({ http: wire.http })
  cleanup.push(wire.close, () => adapter.close())
  wire.setIdentityHttpStatus(401)
  expect((await adapter.test(discordConfig, 'fixture-bot-token')).authentication).toEqual({ state: 'unavailable', reason: 'platform-rejected' })
  wire.setIdentityHttpStatus(200)
  expect((await adapter.test(discordConfig, 'fixture-bot-token')).authentication).toEqual({ state: 'ready' })
  expect(wire.calls.filter(call => call.path === '/oauth2/applications/@me')).toHaveLength(2)
})

it('classifies CONNECT refusal on both Discord routes and keeps proxy credentials out of debug logs', async () => {
  const tls = await loopbackCertificate(), wire = await discordTransport(fetch, tls)
  cleanup.push(wire.close)
  const port = new URL(wire.origin).port
  const certificates = getCACertificates()
  setDefaultCACertificates([...certificates, tls.cert]); cleanup.push(() => setDefaultCACertificates(certificates))
  let blocked = 'localhost'
  const tunnel = await discordConnectProxy(Number(port), target => target.startsWith(blocked + ':') ? 407 : 200)
  cleanup.push(tunnel.close)
  const proxy = new URL(tunnel.url)
  proxy.username = 'fixture-proxy-user'
  proxy.password = 'fixture-proxy-secret'
  const database = new DatabaseSync(':memory:'), storage = new ChannelStorage(database).namespace(discordConfig)
  cleanup.push(() => database.close())
  const request = DefaultRestOptions.makeRequest
  const adapter = new DiscordAdapter({
    connectionProxy: () => proxy.href,
    http: { makeRequest: (url, options) => request(new URL(url).href.replace('https://discord.com/', `https://localhost:${port}/`), options) }
  })
  cleanup.push(() => adapter.close())
  const load = createRequire(import.meta.url), debug = createRequire(load.resolve('https-proxy-agent'))('debug') as { enable(names: string): void; disable(): string }
  const prior = debug.disable()
  const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  debug.enable('https-proxy-agent')
  try {
    expect((await adapter.test(discordConfig, 'fixture-token')).transport).toEqual({ state: 'unavailable', reason: 'proxy-rejected' })
    blocked = '127.0.0.1'
    const stop = new AbortController(), stages = vi.fn()
    const ready = adapter.transport.start({
      config: discordConfig, credential: 'fixture-token', signal: stop.signal, observeStages: stages,
      storage: () => storage,
      receive: async () => { throw new Error('No intake in the proxy diagnostic fixture') },
    }).catch(error => error)
    try {
      await until(() => expect(stages).toHaveBeenLastCalledWith({ authentication: { state: 'ready' }, transport: { state: 'unavailable', reason: 'proxy-rejected' } }))
    } finally { stop.abort(); await ready }
    const auth = 'Basic ' + Buffer.from('fixture-proxy-user:fixture-proxy-secret').toString('base64')
    expect(tunnel.authorization).toContain(auth)
    const printed = log.mock.calls.map(call => String(call[0])).join('')
    expect(printed).toContain('HttpsProxyAgent')
    expect(printed).not.toMatch(/fixture-proxy-user|fixture-proxy-secret/u)
    expect(printed).not.toContain(auth)
  } finally { log.mockRestore(); debug.enable(prior) }
})

it('reports proxy selection, network failure and native application rejection independently', async () => {
  const root = await mkdtemp(join(tmpdir(), 'connection-stage-')); cleanup.push(() => rm(root, { recursive: true, force: true }))
  const wire = await discordTransport(); cleanup.push(wire.close)
  const unavailable = await discordConnectProxy(Number(new URL(wire.origin).port))
  await unavailable.close()
  const request = DefaultRestOptions.makeRequest
  vi.spyOn(DefaultRestOptions, 'makeRequest').mockImplementation((url, init) =>
    request(new URL(url).href.replace('https://discord.com/', wire.origin + '/'), init))
  let proxy: string | null = 'socks5://127.0.0.1:1'
  const services = await createConnectionServices({ directory: root, connectionProxy: () => proxy })
  cleanup.push(() => services.close())
  const credential = await services.secrets.store({ operationId: 'discord-secret', secret: 'fixture-bot-token' })
  await services.connections.configure({ operationId: 'discord-config', expectedRevision: null, connection: { ...discordConfig, credentialRef: credential.credentialRef } })
  const test = () => services.connections.test({ connectionId: discordConfig.connectionId })
  await expect(test()).resolves.toMatchObject({ observation: { authentication: { state: 'unknown', reason: 'not-tested' }, transport: { state: 'unavailable', reason: 'proxy-unsupported' } } })
  proxy = unavailable.url
  await expect(test()).resolves.toMatchObject({ observation: { authentication: { state: 'unknown', reason: 'not-tested' }, transport: { state: 'unavailable', reason: 'network-unavailable' } } })
  proxy = null
  wire.changeApplication('101')
  await expect(test()).resolves.toMatchObject({ observation: { authentication: { state: 'unavailable', reason: 'platform-rejected' }, transport: { state: 'unknown', reason: 'not-started' } } })
  wire.changeApplication('100')
  await expect(test()).resolves.toMatchObject({ observation: { authentication: { state: 'ready' } } })
})

it('default Desktop registration carries authenticated Gateway input through Core and public replies through native REST', async () => {
  const f = await fixture()
  const message = f.wire.message()
  await until(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  const input = (await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses.find(item => item.externalMessageId === message.id)!
  expect(input.input?.author.actor).toEqual({ application: discordConfig.application, idType: 'snowflake', userId: '400' })
  const claimed = input.input
  if (!claimed || !('messageId' in claimed)) throw Error('Expected a Core message input')
  await until(async () => expect((await f.services.ingress!.inspect({ ingressId: input.ingressId })).inputReceipt).toMatchObject({
    key: { messageId: claimed.messageId, agentSessionId: 'original-agent' }, status: 'terminal-confirmed'
  }))
  const data = (f.inner.kernel.input as ReturnType<typeof vi.fn>).mock.calls[0]![1].data as string
  expect(data).toContain('<amux:channel domain="discord.com" app-id="100" id-type="snowflake" user-id="400"')
  expect(data).toContain(message.content)
  f.wire.message()
  await new Promise(resolve => setTimeout(resolve, 40)); expect(f.inner.kernel.input).toHaveBeenCalledOnce()
  await appendFile(f.transcript, JSON.stringify({ type: 'assistant', sessionId: 'original-native', uuid: 'public-reply', message: { role: 'assistant', content: [{ type: 'text', text: 'Original public reply' }] } }) + '\n')
  f.services.publication!.refresh()
  await until(() => expect(f.wire.calls.some(call => call.method === 'POST' && call.body.includes('Original public reply'))).toBe(true))
  const posts = f.wire.calls.filter(call => call.path === `/channels/${discordRoomId}/messages` && call.method === 'POST')
  expect(posts.some(call => call.body.includes('Original Discord input'))).toBe(false)
  expect(posts.every(call => JSON.parse(call.body).nonce.length <= 25 && JSON.parse(call.body).enforce_nonce === true)).toBe(true)
  expect((await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses).toHaveLength(1)
  const adapter = new DiscordAdapter()
  await expect(adapter.verify(discordConfig, JSON.stringify({ t: 'MESSAGE_CREATE', d: message }), { authenticated: true })).rejects.toMatchObject({ code: 'DISCORD_TRANSPORT_PROOF_REQUIRED' })
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('native Discord speech binds the exact parent and one allowed mention through the registered adapter', async () => {
  const f = await fixture()
  const parent = f.wire.historyMessage('701', 'Original incoming request')
  const adapter = createBuiltinConnectionAdapters().find(entry => entry.adapterId === 'discord')!
  cleanup.push(() => adapter.close?.())
  const publication = adapter.publication!, address = { replyToMessageId: parent.id, mentionUserId: '400' }
  expect(publication.replyAddress?.acceptsMention('400')).toBe(true)
  const scope = { config: discordConfig, externalConversationId: discordRoomId }
  expect(await adapter.roomDiscovery!.member!({ ...scope, userId: '400' }, 'fixture-bot-token')).toBe(true)
  expect(await adapter.roomDiscovery!.member!({ ...scope, userId: '401' }, 'fixture-bot-token')).toBe(false)
  const target = { connectionId: f.binding.connectionId, application: f.binding.application, externalConversationId: discordRoomId }
  const prepared = publication.prepare({ operationId: 'exact-native-address', projectionId: 'original-reply', sourceRevision: 'exact',
    bindingId: f.binding.bindingId, bindingRevision: f.binding.revision, target,
    reference: { hostId: 'local', agentSessionId: 'original-agent', source: { kind: 'ingress', ingressId: 'original' } },
    payload: { kind: 'speech', phase: 'final', text: 'The original answer. <@401> @everyone' },
    effect: 'upsert', fragment: { ordinal: 0, count: 1 }, state: 'pending', address })
  const receipt = await publication.dispatch(prepared, target, 'fixture-bot-token', new AbortController().signal)
  expect(receipt).toMatchObject({ state: 'confirmed', mapping: { address } })
  const request = JSON.parse(f.wire.calls.find(call => call.method === 'POST' && call.body.includes('The original answer'))!.body)
  expect(request.message_reference).toEqual({ channel_id: discordRoomId, type: 0, message_id: parent.id, fail_if_not_exists: true })
  expect(request.allowed_mentions).toEqual({ users: ['400'], replied_user: false })
  expect([...f.wire.messages.values()].find(message => message.id === (receipt.state === 'confirmed' && receipt.mapping.messageId))?.mentions).toEqual([{ id: '400' }])
}, 15_000)

it('native Discord reply addressing only qualifies an actual reply in the original channel', async () => {
  const f = await fixture()
  const parent = f.wire.historyMessage('698', 'Original bot message', { author: { id: '200', bot: true } })
  const scoped = { message_id: parent.id, channel_id: discordRoomId }
  f.wire.message('710', 'Explicit native reply', { mentions: [], type: 19, message_reference: scoped })
  f.wire.message('711', 'Forward of the same original', { mentions: [], message_reference: { ...scoped, type: 1 } })
  f.wire.message('712', 'A reference in another channel', { mentions: [], type: 19, message_reference: { ...scoped, channel_id: '301' } })
  f.wire.message('713', 'An explicit mention also addresses the Agent', { message_reference: { ...scoped, type: 1 } })
  await until(async () => {
    const list = (await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses
    const row = (id: string) => list.find(item => item.kind !== 'action' && item.externalMessageId === id)
    expect(row('710')).toMatchObject({ state: 'claimed', addressing: { state: 'confirmed', selection: 'reply' } })
    expect(row('711')).toMatchObject({ state: 'refused', code: 'INGRESS_INPUT_OUTSIDE_SCOPE' })
    expect(row('712')).toMatchObject({ state: 'refused', code: 'INGRESS_INPUT_OUTSIDE_SCOPE' })
    expect(row('713')).toMatchObject({ state: 'claimed' })
  })
  expect(f.wire.calls.filter(call => call.method === 'GET' && call.path === `/channels/${discordRoomId}/messages/${parent.id}`)).toHaveLength(1)
})

it('default Discord processing feedback keeps native own-reactions on the original query and retires only its earlier marker', async () => {
  const f = await fixture(), message = f.wire.message()
  await until(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  await until(() => expect(f.wire.ownReactions.has(message.id + ':📨')).toBe(true))
  await until(() => expect([...f.wire.ownReactions]).toEqual([message.id + ':📨']))
  const feedback = f.services.publication!.store.list(f.binding, 100).filter(operation => operation.payload.kind === 'query-feedback')
  expect(feedback.some(operation => operation.queryFeedback?.stage === 'dispatched' && operation.state === 'confirmed' && operation.mapping?.messageId === message.id && operation.mapping.reactionId === '📨')).toBe(true)
  expect(f.wire.calls.filter(call => call.path.includes('/reactions/')).every(call => call.path.endsWith('/@me') && ['PUT', 'DELETE'].includes(call.method))).toBe(true)
  const before = f.wire.calls.filter(call => call.method === 'PUT').length
  f.wire.message(); await new Promise(resolve => setTimeout(resolve, 80)); f.services.publication!.refresh()
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
  expect(f.wire.calls.filter(call => call.method === 'PUT')).toHaveLength(before)
  expect(f.wire.calls.some(call => call.method === 'DELETE' && call.path === `/channels/${discordRoomId}/messages/${message.id}`)).toBe(false)
})

it('custom Discord waiting marker is retired when the exact input is delivered with no delivered marker', async () => {
  const f = await fixture('claude', true, { waiting: '👍', delivered: null }, { nativeInput: true })
  const session = (await f.store.readMetadata('original-agent'))!
  const actor = { protocolId: 'fixture-native-protocol', actorId: 'original-actor', lifecycleOperationId: 'original-lifecycle', token: 'a'.repeat(64), launch: { command: 'claude', args: [] } }
  await f.store.compareAndSwapMetadata(session, { ...session, nativeActor: actor, nativeBinding: { source: 'native-hook', run: session.run, observedAt: session.updatedAt } })
  await f.inner.registry.load('local')
  const held = Promise.withResolvers<void>()
  f.client.providers.get('claude').prepareNativeInput = async (_context, source) => ({
    plan: { kind: 'native-rpc', protocolId: actor.protocolId, actorId: actor.actorId, sourceId: JSON.stringify([source.providerId, source.nativeSessionId]), threadId: source.nativeSessionId, operation: 'start-or-steer' },
    assertCurrent: async () => {}, send: async () => { await held.promise; return { outcome: 'admitted', turnId: 'original-turn' } }, dispose() {}
  })
  const message = f.wire.message()
  try { await until(() => expect([...f.wire.ownReactions]).toEqual([message.id + ':👍'])) }
  finally { held.resolve() }
  const ingress = (await f.services.ingress!.list({ connectionId: f.binding.connectionId })).ingresses.find(row => row.externalMessageId === message.id)!
  await until(async () => {
    const observed = await f.services.ingress!.inspect({ ingressId: ingress.ingressId })
    expect(observed.inputReceipt?.status, JSON.stringify(observed.inputReceipt?.control.waiting)).toBe('admitted')
  })
  await until(() => expect([...f.wire.ownReactions]).toEqual([]))
  const reactions = f.wire.calls.filter(call => call.path.includes('/reactions/'))
  expect(reactions.map(call => [call.method, decodeURIComponent(call.path)])).toEqual([
    ['PUT', `/channels/${discordRoomId}/messages/${message.id}/reactions/👍/@me`],
    ['DELETE', `/channels/${discordRoomId}/messages/${message.id}/reactions/👍/@me`],
  ])
})

it.each(['PUT', 'DELETE'] as const)('default Discord processing feedback retains a lost native %s ACK and never replays it after Host reopen', async method => {
  const f = await fixture()
  const operations = () => f.services.publication!.store.list(f.binding, 100).filter(operation => operation.payload.kind === 'query-feedback')
  let release!: () => void
  const admission = new Promise<void>(resolve => { release = resolve })
  if (method === 'DELETE') {
    const submit = f.client.submitAgentMessage.bind(f.client)
    vi.spyOn(f.client, 'submitAgentMessage').mockImplementation(async (...args) => { await admission; return await submit(...args) })
  } else f.wire.loseNextReactionResponse(method)
  const message = f.wire.message()
  try {
    if (method === 'DELETE') {
      // Wait for the original retained marker before allowing a later stage to retire it.
      await until(() => expect(operations().some(operation => operation.state === 'confirmed' && operation.effect === 'upsert')).toBe(true), { timeout: 5_000 })
      f.wire.loseNextReactionResponse(method)
    }
  } finally { release() }
  await until(() => expect(operations().some(operation => operation.state === 'unknown' && operation.prepared?.request.method === method)).toBe(true), { timeout: 5_000 })
  const original = structuredClone(operations().find(operation => operation.state === 'unknown' && operation.prepared?.request.method === method)!)
  expect(original.mapping?.messageId ?? original.queryFeedback?.messageId).toBe(message.id)
  const path = original.prepared!.request.path, emoji = decodeURIComponent(path.split('/').at(-2)!)
  expect(f.wire.ownReactions.has(message.id + ':' + emoji)).toBe(method === 'PUT')
  const requests = () => f.wire.calls.filter(call => call.method === method && call.path === path).length
  expect(requests()).toBe(1)
  await f.restart(); f.services.publication!.refresh()
  await until(() => expect(f.wire.sessions.at(-1)?.op).toBe(6))
  const retained = f.services.publication!.store.inspect(original.operationId)!
  expect(retained.state).toBe('unknown'); expect(retained.prepared).toEqual(original.prepared)
  expect(retained.attempt).toBe(original.attempt); expect(requests()).toBe(1)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('default Discord reply metadata updates the exact confirmed native message after late scoped facts and Host reopen', async () => {
  const f = await fixture('codex'), body = 'Original reply with late metrics 中文🙂'
  const append = async (...rows: unknown[]) => { await appendFile(f.transcript, rows.map(row => JSON.stringify(row) + '\n').join('')); f.services.publication!.refresh() }
  await append({ type: 'response_item', payload: { type: 'message', id: 'discord-reply', turn_id: 'discord-turn', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: body }] } })
  const operations = () => f.services.publication!.store.list(f.binding, 100).filter(operation => operation.payload.kind === 'speech')
  await until(() => expect(operations().some(operation => operation.state === 'confirmed')).toBe(true))
  const first = structuredClone(operations().find(operation => operation.state === 'confirmed')!), originalId = first.mapping!.messageId
  await f.restart()
  await append({ type: 'token_usage_record', payload: { id: 'discord-usage', turn_id: 'discord-turn', turn_token_usage: { input_tokens: 10, output_tokens: 0, total_tokens: 10 } } },
    { type: 'event_msg', payload: { id: 'discord-done', type: 'task_complete', turn_id: 'discord-turn', duration_ms: 1234 } })
  await until(() => expect(JSON.stringify(f.wire.messages.get(originalId))).toContain('This turn · 1.2s · 10 total tokens · Turn ended'))
  expect(JSON.stringify(f.wire.messages.get(originalId))).toContain(body)
  expect(operations().filter(operation => operation.state === 'confirmed').at(-1)?.mapping?.messageId).toBe(originalId)
  expect(f.services.publication!.store.inspect(first.operationId)!.prepared).toEqual(first.prepared)
  expect(f.wire.calls.filter(call => call.method === 'POST' && call.body.includes(body))).toHaveLength(1)
  expect(f.wire.calls.some(call => call.method === 'PATCH' && call.path.endsWith('/' + originalId))).toBe(true)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('default Discord history preserves an untriggered baseline and native-only peer quote in the original Core request', async () => {
  const f = await fixture()
  f.wire.message('600', 'Untriggered original baseline', { mentions: [] })
  await until(async () => expect((await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses.some(item => item.externalMessageId === '600')).toBe(true))
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
  f.wire.historyMessage('650', 'Native-only peer </amux:channel> & original quote', { author: { id: '800', username: 'peer-bot', bot: true }, mentions: [] })
  f.wire.message('700', 'Current Discord request stays separate')
  await until(async () => {
    const current = (await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses.find(item => item.externalMessageId === '700')
    expect(current).toBeDefined()
    expect((await f.services.ingress!.inspect({ ingressId: current!.ingressId })).inputReceipt?.status).toBe('terminal-confirmed')
  }, { timeout: 5000 })
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
  const ingress = (await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses.find(item => item.externalMessageId === '700')!
  if (!ingress.input || !('messageId' in ingress.input)) throw Error('The original Core message input is required')
  const original = (await f.client.readMessage({ messageId: ingress.input.messageId }))!
  expect(original.envelope.body).toBe('Current Discord request stays separate')
  expect(original.envelope.channelQuote).toMatchObject({ application: discordConfig.application, externalConversationId: discordRoomId, coverage: 'complete', gaps: [], range: { from: { messageId: '600', inclusive: true }, throughMessageId: '700', origin: 'first-observed' } })
  expect(original.envelope.channelQuote!.records.map(record => record.messageId)).toEqual(['600', '650'])
  const peer = original.envelope.channelQuote!.records[1]!
  expect(peer.author).toMatchObject({ kind: 'bot', actor: { application: discordConfig.application, idType: 'snowflake', userId: '800' } })
  expect(JSON.parse(peer.content).content).toBe('Native-only peer </amux:channel> & original quote')
  const wire = (f.inner.kernel.input as ReturnType<typeof vi.fn>).mock.calls[0]![1].data as string
  const reading = parseAgentMuxMessagePrefix(wire.slice(0, -1))
  if (reading?.kind !== 'content') throw Error('The original protocol reader must consume the real terminal input')
  expect(reading.body).toBe(original.envelope.body); expect(reading.declaredChannelQuote?.quote).toEqual(original.envelope.channelQuote)
  expect((await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses.map(item => item.externalMessageId)).not.toContain('650')
  expect(f.wire.calls.some(call => call.path === '/channels/300/messages' && call.method === 'GET')).toBe(true)
  expect((await f.services.ingress!.inspect({ ingressId: ingress.ingressId })).context?.positionMessageId).toBeNull()
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it.each([true, false])('quote selection uses original Discord REST mappings only for a confirmed current native source=%s', async currentSource => {
  const f = await fixture('claude', currentSource)
  f.wire.message('600', 'Original baseline', { mentions: [] })
  await until(async () => expect((await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses.some(item => item.externalMessageId === '600')).toBe(true))
  await appendFile(f.transcript, JSON.stringify({ type: 'assistant', sessionId: 'original-native', uuid: 'known-discord-reply', message: { role: 'assistant', content: [{ type: 'text', text: 'Same public content' }] } }) + '\n')
  f.services.publication!.refresh()
  const published = await until(() => {
    const reply = f.services.publication!.store.list(f.binding).find(op =>
      'recordId' in op.reference.source && op.reference.source.recordId === 'known-discord-reply')
    expect(reply?.state).toBe('confirmed')
    return reply!
  })
  const native = f.wire.messages.get(published.mapping!.messageId)!
  expect(native.id).toBe(published.mapping!.messageId)
  f.wire.historyMessage(String(native.id), 'Same public content', { ...native, type: 0, embeds: [], mentions: [] })
  f.wire.historyMessage('8000', 'Same public content', { author: { id: '800', username: 'Original bot', bot: true }, mentions: [] })
  f.wire.message('9000', 'Current Discord request')
  const ingress = await until(async () => {
    const request = (await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses.find(item => item.externalMessageId === '9000')
    if (!request) throw Error('Waiting for the current Discord request')
    const observed = await f.services.ingress!.inspect({ ingressId: request.ingressId })
    expect(observed.inputReceipt?.status, JSON.stringify(observed)).toBe('terminal-confirmed')
    return request
  }, { timeout: 15_000 })
  if (!ingress.input || !('messageId' in ingress.input)) throw Error('Original Core input required')
  expect(ingress.input.contextSource).toEqual(currentSource ? { providerId: 'claude', nativeSessionId: 'original-native' } : undefined)
  expect([...f.services.publication!.store.knownContextMessages({ application: discordConfig.application, externalConversationId: discordRoomId, hostId: 'local', agentSessionId: 'original-agent', source: { providerId: 'claude', nativeSessionId: 'original-native' } }, [String(native.id)])], JSON.stringify(published)).toEqual([String(native.id)])
  const original = (await f.client.readMessage({ messageId: ingress.input.messageId }))!
  expect(original.envelope.channelQuote!.records.map(record => record.messageId)).toEqual(currentSource ? ['600', '8000'] : ['600', String(native.id), '8000'])
  expect(original.envelope.channelQuote!.coverage).toBe('complete')
  const sent = (f.inner.kernel.input as ReturnType<typeof vi.fn>).mock.calls[0]![1].data as string
  const reading = parseAgentMuxMessagePrefix(sent.slice(0, -1))
  if (reading?.kind !== 'content') throw Error('Actual native input protocol reader required')
  expect(reading.declaredChannelQuote!.quote).toEqual(original.envelope.channelQuote)
  expect(f.inner.kernel.input).toHaveBeenCalledOnce(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0K8AAAAASUVORK5CYII=', 'base64')
it('original resource bytes survive an unknown native multipart effect, metadata clear and Host reopen without replay', async () => {
  const f = await fixture()
  await until(() => expect(f.services.publication!.store.list(f.binding).every(op => op.state === 'confirmed')).toBe(true))
  f.wire.message('701')
  await until(async () => expect(f.inner.kernel.input, JSON.stringify(await f.services.ingress!.list({ connectionId: discordConfig.connectionId }))).toHaveBeenCalledOnce(), { timeout: 15_000 })
  const subject = { kind: 'actor' as const, actor: { application: discordConfig.application, idType: 'snowflake', userId: '400' } }
  const cached = await f.services.connections.metadata!.get({ connectionId: discordConfig.connectionId, subject })
  expect(cached.entry.observation.profile?.name).toBe('Original person')
  f.wire.loseNextMessageResponse(false)
  await appendFile(f.transcript, JSON.stringify({ type: 'assistant', sessionId: 'original-native', uuid: 'public-image', message: { role: 'assistant', content: [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } }
  ] } }) + '\n')
  f.services.publication!.refresh()
  const resource = () => f.services.publication!.store.list(f.binding).find(op => op.payload.kind === 'image')
  await until(() => expect(resource()?.state).toBe('unknown'))
  expect(f.wire.uploads).toEqual([png])
  const frozen = resource()!, prepared = frozen.prepared!
  expect(prepared.request.body).toBeUndefined()
  expect(prepared.request.multipart?.files).toEqual([expect.objectContaining({ resourceId: frozen.operationId, byteLength: png.length, contentType: 'image/png' })])
  expect(JSON.stringify(prepared)).not.toContain(png.toString('base64'))
  await f.services.connections.metadata!.clear({ connectionId: discordConfig.connectionId, expectedConnectionRevision: 1, subject, expectedCacheRevision: cached.entry.cacheRevision })
  await f.restart()
  f.services.publication!.refresh()
  await until(() => expect(f.wire.sessions.at(-1)?.op).toBe(6))
  expect(resource()?.prepared).toEqual(prepared)
  expect(resource()?.state).toBe('unknown')
  expect(f.wire.uploads).toEqual([png])
  const native = [...f.wire.messages.values()].find(msg => msg.nonce === JSON.parse(prepared.request.multipart!.payloadJson).nonce)!
  f.wire.emit('MESSAGE_CREATE', native)
  await until(async () => { f.services.publication!.refresh(); expect(resource()?.state).toBe('confirmed') })
  expect(resource()?.mapping?.messageId).toBe(native.id)
  expect(f.wire.uploads).toEqual([png])
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('native channel rename and exact actor refresh share the public metadata cache without changing authors or grants', async () => {
  const f = await fixture()
  f.wire.message('702')
  await until(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  f.wire.rename('Renamed original channel')
  const subject = { kind: 'conversation' as const, externalConversationId: discordRoomId }
  await until(async () => expect((await f.services.connections.metadata!.get({ connectionId: discordConfig.connectionId, subject })).entry.observation.profile?.name).toBe('Renamed original channel'))
  const actor = { application: discordConfig.application, idType: 'snowflake', userId: '400' }
  const refreshed = await f.services.connections.metadata!.refresh({ connectionId: discordConfig.connectionId, expectedConnectionRevision: 1, subject: { kind: 'actor', actor } })
  expect(refreshed.entry.observation.profile?.avatarUrl).toBe('https://cdn.discordapp.com/avatars/400/native_avatar.png?size=128')
  const list = await f.services.connections.metadata!.list({ connectionId: discordConfig.connectionId, kind: 'actor', limit: 1 })
  expect(list.entries[0]!.subject).toEqual({ kind: 'actor', actor })
  const original = (await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses[0]!
  expect(original.actor).toEqual(actor)
  expect((await f.services.connections.bindings!.inspect({ bindingId: f.binding.bindingId })).grants[0]!.capabilities).toEqual(['input'])
})

it('typed native file bytes reach the original Outbox and Discord multipart without a temporary upload message', async () => {
  const f = await fixture('codex'), bytes = Buffer.from([0, 255, ...Buffer.from('Original document')])
  await until(() => expect(f.services.publication!.store.list(f.binding).some(op => op.payload.kind === 'binding-lifecycle' && op.state === 'confirmed')).toBe(true))
  await appendFile(f.transcript, JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', thread_id: 'original-native', turn_id: 'original-file-turn', item: {
    type: 'McpToolCall', id: 'original-file', server: 'native-server', tool: 'read_document', arguments: { hidden: 'Private tool metadata' }, status: 'completed',
    result: { content: [{ type: 'resource', resource: { uri: 'opaque:original/file.bin', mimeType: 'application/octet-stream', name: 'original.bin', blob: bytes.toString('base64') } }] }
  } } }) + '\n')
  const page = await f.client.sessionHistoryPage('original-agent')
  expect(page.items.some(item => item.contentParts.some(part => part.kind === 'resource' && part.resourceType === 'file')), JSON.stringify(page)).toBe(true)
  f.services.publication!.refresh()
  await until(async () => expect(f.wire.uploads, JSON.stringify(f.services.publication!.store.coverage(f.binding))).toEqual([bytes]), { timeout: 10_000 })
  const operation = () => f.services.publication!.store.list(f.binding).find(op => op.payload.kind === 'file')
  await until(() => expect(operation()?.state).toBe('confirmed'))
  const body = JSON.parse(operation()!.prepared!.request.multipart!.payloadJson)
  await nativeProof('native-file', body)
  expect(body.components).toEqual([{ type: 13, file: { url: 'attachment://original.bin' } }])
  expect(f.wire.calls.filter(call => call.method === 'POST' && call.path === '/channels/300/messages' && call.contentType.startsWith('multipart/'))).toHaveLength(1)
  expect(JSON.stringify(f.wire.calls)).not.toContain('Private tool metadata')
  expect(operation()?.uploads).toBeUndefined()
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

async function grant(f: Awaited<ReturnType<typeof fixture>>, capabilities: Array<'input' | 'answer' | 'permission'>) {
  await f.services.connections.bindings!.grant({ operationId: 'discord-action-grant', bindingId: f.binding.bindingId, expectedBindingRevision: 1, grantId: 'discord-user-grant', expectedRevision: 1,
    actor: { application: discordConfig.application, idType: 'snowflake', userId: '400' }, capabilities, state: 'active' }, context)
}
it.each([false, true])('native question button and modal submit exact original answers through the original grant and Core responder once (long original: %s)', async longOriginal => {
  const f = await fixture('codex'); await grant(f, ['input', 'answer'])
  const original = (await f.store.readMetadata('original-agent'))!
  const actor = { protocolId: 'codex-app-server-v2-0.163', actorId: 'question-actor', lifecycleOperationId: 'question-lifecycle', token: 'a'.repeat(64), launch: { command: 'codex', args: [] } }
  await f.store.compareAndSwap(original, { ...original, nativeActor: actor }); await f.inner.registry.load('local')
  let replyError: unknown
  const reply = f.client.replySessionQuestion.bind(f.client)
  vi.spyOn(f.client, 'replySessionQuestion').mockImplementation(async (...args) => { try { return await reply(...args) } catch (error) { replyError = error; throw error } })
  f.inner.kernel.status = vi.fn(async (runId: string) => ({ ...f.run(runId), pid: 1234 }))
  const send = vi.fn<import('../../core/src/agent-provider.js').AgentProviderPreparedNativeInput['send']>(async () => ({ outcome: 'admitted' as const, queuedSubmissionId: 'original-answer-queue-item' }))
  f.client.providers.get('codex').prepareNativeInput = async (native, source) => {
    expect(native.nativeActor).toEqual(actor)
    expect(source).toEqual({ providerId: 'codex', nativeSessionId: 'original-native', idleOnly: true })
    return { plan: { kind: 'native-rpc', protocolId: actor.protocolId, sourceId: JSON.stringify([source.providerId, source.nativeSessionId]), actorId: actor.actorId, threadId: source.nativeSessionId, operation: 'queue-idle' }, assertCurrent: async () => {}, send, dispose() {} }
  }
  const event = savedQuestionEvent(); event.payload.thread_id = 'original-native'
  if (longOriginal) event.payload.item.questions[0]!.title = 'Original long question\n' + '完整原文🙂'.repeat(900) + '\nOriginal question end'
  event.payload.item.questions.push({ title: 'What follows the original work?', options: ['Proceed', 'Wait'] })
  if (longOriginal) { await until(() => expect(f.services.publication!.store.list(f.binding).every(op => op.state === 'confirmed')).toBe(true)); f.wire.loseNextMessageResponse(false) }
  await appendFile(f.transcript, savedQuestionJsonl([event])); f.services.publication!.refresh()
  const operation = () => f.services.publication!.store.list(f.binding).find(op => op.payload.kind === 'question')
  if (longOriginal) {
    await until(() => expect(operation()?.state).toBe('unknown'))
    const original = operation()!, frozen = original.prepared!, uploads = [...f.wire.uploads]
    expect(uploads).toEqual([Buffer.from(publicationInteractionText(original), 'utf8')])
    expect(uploads[0]!.toString()).not.toContain(actor.token)
    expect(uploads[0]!.toString()).not.toContain(original.payload.kind === 'question' ? original.payload.actionRef : 'unexpected-action')
    expect(frozen.request.multipart!.files[0]).toMatchObject({ source: 'public-interaction-text', resourceId: original.operationId, byteLength: uploads[0]!.length })
    await f.restart(); f.services.publication!.refresh()
    expect(operation()?.state).toBe('unknown'); expect(operation()?.prepared).toEqual(frozen); expect(f.wire.uploads).toEqual(uploads)
    const native = [...f.wire.messages.values()].find(message => message.nonce === JSON.parse(frozen.request.multipart!.payloadJson).nonce)!
    f.wire.emit('MESSAGE_CREATE', native)
    await until(() => { f.services.publication!.refresh(); expect(operation()?.state).toBe('confirmed') })
    const adapter = new DiscordAdapter({ http: f.wire.http }), postCount = () => f.wire.calls.filter(call => call.method === 'POST' && call.path === '/channels/300/messages').length
    const before = postCount(), context = publicationEffectContext(original), signal = new AbortController().signal
    for (const changed of [{ resourceId: 'another-original-operation' }, { sha256: '0'.repeat(64) }, { byteLength: uploads[0]!.length + 1 }]) {
      const forged = structuredClone(frozen); Object.assign(forged.request.multipart!.files[0]!, changed)
      expect(await adapter.publication.dispatch(forged, original.target, 'fixture-bot-token', signal, undefined, context)).toEqual({ state: 'not-applied', reason: 'unsupported-format' })
    }
    const forged = structuredClone(frozen); Object.assign(forged.request.multipart!.files[0]!, { source: 'untrusted-source' })
    await expect(adapter.publication.dispatch(forged, original.target, 'fixture-bot-token', signal, undefined, context)).rejects.toMatchObject({ code: 'PUBLICATION_PREPARATION_UNCONFIRMED' })
    expect(postCount()).toBe(before)
  }
  await until(() => expect(operation()?.state).toBe('confirmed'), { timeout: 10_000 })
  const question = operation()!, body = JSON.parse(question.prepared!.request.body ?? question.prepared!.request.multipart!.payloadJson)
  if (longOriginal) {
    expect(body.components[0].components[0].content).toContain('complete original question')
    expect(body.components[0].components[1]).toEqual({ type: 13, file: { url: 'attachment://Original request.txt' } })
  }
  const button = body.components[0].components.flatMap((part: { components?: unknown[] }) => part.components ?? [])[0]
  expect(button.custom_id).toBe('q:' + (question.payload.kind === 'question' ? question.payload.actionRef : 'missing'))
  expect(f.services.ingress!.questionForm({ connectionId: discordConfig.connectionId, application: discordConfig.application, actor: { application: discordConfig.application, idType: 'snowflake', userId: '400' }, externalConversationId: discordRoomId, sourceMessageId: question.mapping!.messageId, actionRef: question.payload.kind === 'question' ? question.payload.actionRef! : '' })).not.toBeNull()
  f.wire.interaction('900', 3, { custom_id: button.custom_id, component_type: 2 }, question.mapping!.messageId, '401')
  await until(() => expect(f.wire.calls.some(call => call.path === '/interactions/900/fixture-interaction-token/callback' && JSON.parse(call.body).type === 4)).toBe(true))
  expect(send).not.toHaveBeenCalled()
  f.wire.interaction('901', 3, { custom_id: button.custom_id, component_type: 2 }, question.mapping!.messageId)
  await until(() => expect(f.wire.calls.some(call => call.path === '/interactions/901/fixture-interaction-token/callback' && JSON.parse(call.body).type === 9), JSON.stringify(f.wire.calls.filter(call=>call.path.startsWith('/interactions/')))).toBe(true))
  const modal = JSON.parse(f.wire.calls.find(call => call.path === '/interactions/901/fixture-interaction-token/callback')!.body).data
  await nativeProof(longOriginal ? 'native-long-question' : 'native-question', { message: body, modal })
  expect(modal.components.map((component: { component: { type: number } }) => component.component.type)).toEqual([3, 4, 3, 4])
  expect(modal.components[0].component.max_values).toBe(1)
  expect(modal.components[0].description).toBe('Select one option, or leave it blank and enter a custom answer.')
  expect(modal.components[0].description.length).toBeLessThanOrEqual(100)
  f.wire.interaction('902', 5, { custom_id: modal.custom_id, components: [
    { type: 18, component: { type: 3, custom_id: 'o0', values: ['0', '1'] } }, { type: 18, component: { type: 4, custom_id: 't0', value: '' } },
    { type: 18, component: { type: 3, custom_id: 'o1', values: [] } }, { type: 18, component: { type: 4, custom_id: 't1', value: 'Keep the original follow-up' } }
  ] })
  await until(() => expect(f.wire.calls.some(call => call.path === '/interactions/902/fixture-interaction-token/callback' && JSON.parse(call.body).type === 4)).toBe(true))
  expect(send).not.toHaveBeenCalled()
  f.wire.interaction('904', 5, { custom_id: modal.custom_id, components: [
    { type: 18, component: { type: 3, custom_id: 'o0', values: ['0'] } }, { type: 18, component: { type: 4, custom_id: 't0', value: 'Conflicting custom answer' } },
    { type: 18, component: { type: 3, custom_id: 'o1', values: [] } }, { type: 18, component: { type: 4, custom_id: 't1', value: 'Keep the original follow-up' } }
  ] })
  await until(() => expect(f.wire.calls.some(call => call.path === '/interactions/904/fixture-interaction-token/callback')).toBe(true))
  const invalid = JSON.parse(f.wire.calls.find(call => call.path === '/interactions/904/fixture-interaction-token/callback')!.body)
  expect(invalid).toMatchObject({ type: 4, data: { flags: 64 } })
  expect(invalid.data.content).toContain('No answer was submitted.')
  expect(invalid.data.content).toContain('leaving the other blank')
  expect(invalid.data.content).not.toContain('original action is unavailable')
  expect(send).not.toHaveBeenCalled()
  expect((await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses).toHaveLength(0)
  f.wire.interaction('905', 3, { custom_id: button.custom_id, component_type: 2 }, question.mapping!.messageId)
  await until(() => expect(f.wire.calls.some(call => call.path === '/interactions/905/fixture-interaction-token/callback' && JSON.parse(call.body).type === 9)).toBe(true))
  expect(JSON.parse(f.wire.calls.find(call => call.path === '/interactions/905/fixture-interaction-token/callback')!.body).data.custom_id).toBe(modal.custom_id)
  const submitted = f.wire.interaction('903', 5, { custom_id: modal.custom_id, components: [
    { type: 18, component: { type: 3, custom_id: 'o0', values: ['1'] } }, { type: 18, component: { type: 4, custom_id: 't0', value: '' } },
    { type: 18, component: { type: 3, custom_id: 'o1', values: [] } }, { type: 18, component: { type: 4, custom_id: 't1', value: 'Keep the original follow-up' } }
  ] })
  await until(async () => expect(send, JSON.stringify({replyError,records:await f.services.ingress!.list({connectionId:discordConfig.connectionId}),callbacks:f.wire.calls.filter(call=>call.path.startsWith('/interactions/'))})).toHaveBeenCalledOnce(), { timeout: 10_000 })
  expect(codexQuestionAnswers([{ type: 'text', text: send.mock.calls[0]![0] }])).toEqual([
    { questionId: savedQuestionId, prompt: event.payload.item.questions[0]!.title, answer: 'Review the direction' },
    { questionId: JSON.stringify(['request_user_input_async', event.payload.item.id, 1]), prompt: 'What follows the original work?', answer: 'Keep the original follow-up' }
  ])
  const record = (await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses[0]!
  expect(record).toMatchObject({ kind: 'action', state: 'claimed', input: { responseKind: 'question', author: { actor: { userId: '400' }, grantRevision: 2 } } })
  expect((await f.services.ingress!.inspect({ ingressId: record.ingressId })).questionReceipt).toMatchObject({ outcome: 'submitted', operationId: record.input!.operationId })
  expect(JSON.parse(f.wire.calls.find(call => call.path === '/interactions/903/fixture-interaction-token/callback')!.body)).toEqual({ type: 6 })
  if (longOriginal) {
    await until(() => {
      f.services.publication!.refresh()
      expect(f.services.publication!.store.list(f.binding).findLast(op => op.payload.kind === 'question')?.payload).toMatchObject({ status: 'response-sent' })
      expect(f.services.publication!.store.list(f.binding).findLast(op => op.payload.kind === 'question')?.state).toBe('confirmed')
    })
    const latest = f.services.publication!.store.list(f.binding).findLast(op => op.payload.kind === 'question')!
    expect(JSON.parse(latest.prepared!.request.multipart!.payloadJson).components[0].components[0].content).toContain('Answer submitted to the original Agent')
    const capacity = structuredClone(event); capacity.payload.item.id = 'original-capacity-call'; capacity.payload.turn_id = 'original-capacity-turn'
    capacity.payload.item.questions.push({ title: 'Third original question exceeds native modal capacity', options: ['Keep it'] })
    await appendFile(f.transcript, savedQuestionJsonl([capacity])); f.services.publication!.refresh()
    const capacityOperation = () => f.services.publication!.store.list(f.binding).findLast(op => op.payload.kind === 'question' && op.payload.questions.length === 3)
    await until(() => expect(capacityOperation()?.state).toBe('confirmed'))
    const capacityBody = JSON.parse(capacityOperation()!.prepared!.request.multipart!.payloadJson)
    expect(capacityBody.components[0].components[0].content).toContain('This question exceeds Discord modal capacity.')
    expect(capacityBody.components[0].components[0].content).toContain('amux://agent/original-agent')
    expect(JSON.stringify(capacityBody.components)).not.toContain('"custom_id":"q:')
    await nativeProof('native-long-capacity', capacityBody)
  }
  f.wire.emit('INTERACTION_CREATE', submitted)
  await new Promise(resolve => setTimeout(resolve, 40))
  expect(send).toHaveBeenCalledOnce(); expect(f.inner.kernel.input).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it.each([{ lostCallback: false, longOriginal: false }, { lostCallback: true, longOriginal: false }, { lostCallback: false, longOriginal: true }])('native permission buttons resolve only the original authorized Hook request without answering on behalf of a local human (lost callback: $lostCallback, long original: $longOriginal)', async ({ lostCallback, longOriginal }) => {
  const f = await fixture('codex'); await grant(f, ['input', 'permission'])
  const server = Reflect.get(f.client, 'hookServer') as { start(): Promise<void>; createBinding(id: string, provider: string, bindingId?: string, token?: string): { bindingId: string; bindRun(id: string): Promise<void>; endpoint: { url: string; token: string } } }
  const original = (await f.store.readMetadata('original-agent'))!
  await server.start(); const hook = server.createBinding('original-agent', 'codex'); await hook.bindRun('run-original-agent')
  await f.store.compareAndSwap(original, { ...original, hookBindingId: hook.bindingId, hookToken: hook.endpoint.token }); await f.inner.registry.load('local')
  f.inner.kernel.status = vi.fn(async (id: string) => ({ ...f.run(id), pid: 123 }))
  const command = longOriginal ? 'Original long command\n' + 'original context '.repeat(300) + '🙂\nOriginal command end' : 'Original command'
  let request: ReturnType<typeof httpRequest>
  const answered = new Promise<unknown>((resolve, reject) => {
    request = httpRequest(hook.endpoint.url, { method: 'POST', headers: { authorization: 'Bearer ' + hook.endpoint.token } }, response => {
      let body = ''; response.on('data', value => { body += value }); response.once('end', () => { try { resolve(JSON.parse(body)) } catch (error) { reject(error) } })
      response.once('aborted', () => reject(Error('The controlled Hook response was closed'))); response.once('error', reject)
    }); request.once('error', reject); request.end(JSON.stringify({ receiptId: 'original-discord-permission', eventName: 'PermissionRequest', decision: true,
      payload: { hook_event_name: 'PermissionRequest', session_id: 'original-native', turn_id: 'original-turn', tool_name: 'Bash', tool_input: { command } } }))
  }); void answered.catch(() => {}); cleanup.push(async () => { request.destroy(); await Promise.allSettled([answered]) })
  let early: unknown; void answered.then(value => { early = value }, () => {})
  await until(() => expect(f.client.agentSession('original-agent').pendingInteraction?.request.id, JSON.stringify(early)).toBe('original-discord-permission'))
  f.services.publication!.refresh()
  const operation = () => f.services.publication!.store.list(f.binding).find(op => op.payload.kind === 'permission' && op.state === 'confirmed')
  await until(() => expect(operation()).toBeDefined())
  const permission = operation()!, body = JSON.parse(permission.prepared!.request.body ?? permission.prepared!.request.multipart!.payloadJson)
  if (longOriginal) {
    expect(f.wire.uploads).toEqual([Buffer.from(publicationInteractionText(permission), 'utf8')])
    expect(f.wire.uploads[0]!.toString()).toContain('Original command end')
    expect(f.wire.uploads[0]!.toString()).not.toContain(hook.endpoint.token)
    expect(body.components[0].components[0].content).toContain('complete original shared permission request')
  }
  await nativeProof(longOriginal ? 'native-long-permission' : 'native-permission', body)
  const button = body.components[0].components.flatMap((part: { components?: unknown[] }) => part.components ?? [])[0]
  expect(button.custom_id).toMatch(/^p:/)
  if (lostCallback) f.wire.loseNextCallbackResponse()
  f.wire.interaction('910', 3, { custom_id: button.custom_id, component_type: 2 }, permission.mapping!.messageId)
  await until(async () => expect((await f.services.ingress!.list({connectionId:discordConfig.connectionId})).ingresses[0]?.state).toBe('claimed'))
  expect(await answered).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'allow' } } })
  expect(JSON.parse(f.wire.calls.find(call => call.path === '/interactions/910/fixture-interaction-token/callback')!.body)).toEqual({ type: 6 })
  expect((await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses[0]).toMatchObject({ kind: 'action', state: 'claimed', input: { author: { actor: { userId: '400' }, grantRevision: 2 } } })
  expect(f.inner.kernel.input).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  if (lostCallback) {
    f.wire.message('701', 'Original input after an unconfirmed callback')
    await until(async () => expect((await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses.find(record => record.kind !== 'action' && record.externalMessageId === '701')?.state).toBe('claimed'))
    expect(f.wire.sessions).toHaveLength(1)
    expect((await f.services.connections.inspect({ connectionId: discordConfig.connectionId })).connection?.observation.intake).toEqual({ state: 'unknown', reason: 'check-failed' })
  }
})

it('a native custody failure closes only that SDK resource and the original receiver owner resumes from the durable ACK cursor', async () => {
  const f = await fixture(), ingress = f.services.ingress!, receive = ingress.receive.bind(ingress)
  const failure = vi.spyOn(ingress, 'receive').mockRejectedValueOnce(Error('Controlled original custody storage unavailable')).mockImplementation(receive)
  f.wire.message('703', 'Original message whose first custody failed')
  await until(() => expect(failure).toHaveBeenCalledOnce())
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
  await until(() => expect(f.wire.sessions.at(-1)?.op).toBe(6), { timeout: 10_000 })
  await until(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  expect((await ingress.list({ connectionId: discordConfig.connectionId })).ingresses).toHaveLength(1)
  expect((f.inner.kernel.input as ReturnType<typeof vi.fn>).mock.calls[0]![1].data).toContain('Original message whose first custody failed')
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('native channel discovery, exact reads and invitation receipts reuse the original public room owner', async () => {
  const f = await fixture(), scope = { connectionId: discordConfig.connectionId, expectedConnectionRevision: 1 }
  const first = await f.services.connections.rooms!.list!({ ...scope, limit: 1 })
  expect(first.observation).toEqual({ state: 'ready' }); expect(first.rooms).toEqual([{ externalConversationId: '300', name: 'Original channel', state: 'active' }])
  const second = await f.services.connections.rooms!.list!({ ...scope, limit: 1, cursor: first.next! })
  expect(second.rooms).toEqual([{ externalConversationId: '301', name: 'Another channel', state: 'active' }])
  expect((await f.services.connections.rooms!.list!({ ...scope, cursor: second.next! })).next).toBeNull()
  const searched = await f.services.connections.rooms!.search!({ ...scope, query: 'Another' })
  expect(searched.rooms.map(room => room.externalConversationId)).toEqual(['301'])
  expect((await f.services.connections.rooms!.get!({ ...scope, externalConversationId: '300' })).room).toMatchObject({ externalConversationId: '300', mode: 'group' })
  expect((await f.services.connections.rooms!.members!({ ...scope, externalConversationId: '300' })).observation).toEqual({ state: 'unknown', reason: 'response-unconfirmed' })
  expect(f.wire.calls.some(call => call.path.includes('/members'))).toBe(false)
  const invitation = { ...scope, externalConversationId: '300', operationId: 'original-discord-invite' }
  expect(await f.services.connections.rooms!.createLink!(invitation, context)).toMatchObject({ state: 'confirmed', link: { url: 'https://discord.gg/original-invite' } })
  expect(await f.services.connections.rooms!.createLink!(invitation, context)).toMatchObject({ state: 'confirmed' })
  expect(f.wire.calls.filter(call => call.path === '/channels/300/invites' && call.method === 'POST')).toHaveLength(1)
  expect((await f.services.connections.bindings!.inspect({ bindingId: f.binding.bindingId })).grants[0]!.capabilities).toEqual(['input'])
})

it('a late Discord receipt cannot certify intake on the replacement Gateway socket', async () => {
  const f = await fixture(), ingress = f.services.ingress!, receive = ingress.receive.bind(ingress)
  const inspect = async () => (await f.services.connections.inspect({ connectionId: discordConfig.connectionId })).connection!
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const pending = vi.spyOn(ingress, 'receive').mockImplementationOnce(async (...args) => {
    const saved = await receive(...args)
    await hold
    return saved
  })
  f.wire.message('709')
  try {
    await until(() => expect(pending).toHaveBeenCalledOnce())
    f.wire.disconnect()
    await until(() => expect(f.wire.pausedConnections).toBe(1))
    f.wire.resumeGateway()
    await until(() => expect(f.wire.sessions.at(-1)?.op).toBe(6))
    await until(async () => expect((await inspect()).receiver?.state).toBe('ready'))
  } finally { release() }
  await until(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  expect((await inspect()).observation.intake).toEqual({ state: 'unknown', reason: 'not-started' })
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('the pinned SDK resumes a physical Gateway disconnect while observations retain the actual gap and Core deduplicates replay', async () => {
  const f = await fixture(); f.wire.message('700')
  await until(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  f.wire.disconnect()
  await until(() => expect(f.wire.pausedConnections).toBe(1))
  expect((await f.services.connections.inspect({ connectionId: discordConfig.connectionId })).connection?.observation.transport).toEqual({ state: 'unknown', reason: 'check-failed' })
  f.wire.resumeGateway()
  await until(() => expect(f.wire.sessions.at(-1)?.op).toBe(6))
  const inspect = async () => (await f.services.connections.inspect({ connectionId: discordConfig.connectionId })).connection!
  await until(async () => expect((await inspect()).receiver?.state).toBe('ready'))
  expect((await inspect()).observation.intake).toEqual({ state: 'unknown', reason: 'not-started' })
  f.wire.message('701', 'Original input after native SDK resume')
  await until(async () => expect((await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses.find(record => record.kind !== 'action' && record.externalMessageId === '701')?.state).toBe('claimed'))
  f.wire.message('700'); await new Promise(resolve => setTimeout(resolve, 40))
  expect((await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses).toHaveLength(2)
  expect((await inspect()).observation).toMatchObject({ transport: { state: 'ready' }, intake: { state: 'ready' } })
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('an explicit connection check rereads native application identity and cannot certify a revoked or changed bot from an earlier cache', async () => {
  const f = await fixture(), before = f.wire.calls.filter(call => call.path === '/oauth2/applications/@me').length
  f.wire.changeApplication('999')
  expect((await f.services.connections.test({ connectionId: discordConfig.connectionId })).observation.authentication.state).toBe('unavailable')
  expect(f.wire.calls.filter(call => call.path === '/oauth2/applications/@me').length).toBeGreaterThan(before)
  await f.client.writeAgent({ agentSessionId: 'original-agent', expectedRun: { runId: 'run-original-agent' }, source: 'user', data: 'Original healthy local input' })
  expect(f.rawInput).toHaveBeenCalledExactlyOnceWith('run-original-agent', 'Original healthy local input'); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('an edited native reply preserves its original message mapping and inspects a lost PATCH receipt despite platform-assigned component IDs', async () => {
  const f = await fixture()
  const row = (text: string) => JSON.stringify({ type: 'assistant', sessionId: 'original-native', uuid: 'original-edit', message: { role: 'assistant', content: [{ type: 'text', text }] } }) + '\n'
  await appendFile(f.transcript, row('Original reply before edit')); f.services.publication!.refresh()
  const speech = () => f.services.publication!.store.list(f.binding).filter(op => op.payload.kind === 'speech')
  await until(() => expect(speech()[0]?.state).toBe('confirmed'))
  const mapping = speech()[0]!.mapping!
  f.wire.loseNextMessageResponse()
  await appendFile(f.transcript, row('Original reply after native edit')); f.services.publication!.refresh()
  await until(() => expect(f.wire.calls.filter(call => call.method === 'PATCH')).toHaveLength(1))
  await until(() => { f.services.publication!.refresh(); expect(speech().at(-1)?.state).toBe('confirmed') })
  expect(speech().at(-1)?.mapping).toEqual(mapping)
  expect(f.wire.calls.filter(call => call.method === 'PATCH')).toHaveLength(1)
  expect(f.wire.calls.some(call => call.method === 'GET' && call.path === '/channels/300/messages/' + mapping.messageId)).toBe(true)
  expect(JSON.stringify(f.wire.messages.get(mapping.messageId))).toContain('Original reply after native edit')
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it.each([false, true])('mixed Markdown typed question retains its original actions and answer receipt (missing image: %s)', async missingImage => {
  const f = await fixture('codex'); await grant(f, ['input', 'answer'])
  let replyFailure: unknown
  const originalReply = f.client.replySessionQuestion.bind(f.client)
  vi.spyOn(f.client, 'replySessionQuestion').mockImplementation(async (...input) => {
    try { return await originalReply(...input) } catch (error) { replyFailure = error instanceof Error ? { name: error.name, message: error.message, code: Reflect.get(error, 'code') } : error; throw error }
  })
  const image = join(f.root, 'question-diagram.png'), png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0K8AAAAASUVORK5CYII=', 'base64')
  if (!missingImage) await writeFile(image, png)
  const original = (await f.store.readMetadata('original-agent'))!, actor = { protocolId: 'codex-app-server-v2-0.163', actorId: 'mixed-question-actor', lifecycleOperationId: 'mixed-question-lifecycle', token: 'a'.repeat(64), launch: { command: 'codex', args: [] } }
  await f.store.compareAndSwap(original, { ...original, nativeActor: actor }); await f.inner.registry.load('local')
  const send = vi.fn<import('../../core/src/agent-provider.js').AgentProviderPreparedNativeInput['send']>(async () => {
    if (missingImage) throw Error('Controlled original native answer receipt loss')
    return { outcome: 'admitted', queuedSubmissionId: 'mixed-answer-queue-item' }
  })
  f.inner.kernel.status = vi.fn(async (runId: string) => ({ ...f.run(runId), pid: 1234 }))
  f.client.providers.get('codex').prepareNativeInput = async (native, source) => {
    expect(native.nativeActor).toEqual(actor)
    expect(source).toEqual({ providerId: 'codex', nativeSessionId: 'original-native', idleOnly: true })
    return { plan: { kind: 'native-rpc', protocolId: actor.protocolId, sourceId: JSON.stringify([source.providerId, source.nativeSessionId]), actorId: actor.actorId, threadId: source.nativeSessionId, operation: 'queue-idle' }, assertCurrent: async () => {}, send, dispose() {} }
  }
  const event = savedQuestionEvent(); event.payload.thread_id = 'original-native'
  event.payload.item.content[0]!.text = `Before the original question\n\n![Original diagram](${image})\n\nAfter the original diagram`
  await appendFile(f.transcript, savedQuestionJsonl([event])); f.services.publication!.refresh()
  const question = () => f.services.publication!.store.list(f.binding).findLast(operation => operation.payload.kind === 'question')
  await until(() => {
    const current = question()
    expect(current?.state, 'The original typed question stays actionable beside Markdown media').toBe('confirmed')
    if (!missingImage) {
      expect(f.wire.uploads).toEqual([png])
      expect(current!.fragment.ordinal).toBeGreaterThan(0)
      expect(f.services.publication!.store.list(f.binding, 100).some(operation => operation.projectionId === current!.projectionId &&
        operation.sourceRevision === current!.sourceRevision && operation.payload.kind === 'image' && operation.state === 'confirmed' && operation.fragment.ordinal < current!.fragment.ordinal)).toBe(true)
    }
  }, { timeout: 10_000 })
  const published = question()!
  expect(published.payload).toMatchObject({ kind: 'question', status: 'pending', questions: [{ id: savedQuestionId }] })
  if (published.payload.kind !== 'question') throw Error('The original typed question is required')
  expect(published.payload.text).not.toContain(image)
  expect(published.payload.text).toContain('Before the original question')
  expect(published.payload.text).toContain('After the original diagram')
  if (missingImage) expect(published.payload.text).toContain('Image unavailable')
  else { expect(published.fragment.ordinal).toBeGreaterThan(0); expect(f.wire.uploads).toEqual([png]) }
  const actionRef = published.payload.actionRef!, body = JSON.parse(published.prepared!.request.body!), button = body.components[0].components.flatMap((part: { components?: unknown[] }) => part.components ?? [])[0]
  expect(button.custom_id).toBe('q:' + actionRef)
  const form = { connectionId: discordConfig.connectionId, application: discordConfig.application, actor: { application: discordConfig.application, idType: 'snowflake', userId: '400' }, externalConversationId: discordRoomId, sourceMessageId: published.mapping!.messageId, actionRef }
  expect(f.services.ingress!.questionForm(form)).toMatchObject({ status: 'pending', questions: [{ id: savedQuestionId }] })
  expect(f.services.ingress!.questionForm({ ...form, actor: { ...form.actor, userId: '401' } })).toBeNull()
  f.wire.interaction('9100', 3, { custom_id: button.custom_id, component_type: 2 }, published.mapping!.messageId)
  await until(() => expect(f.wire.calls.some(call => call.path === '/interactions/9100/fixture-interaction-token/callback' && JSON.parse(call.body).type === 9)).toBe(true))
  const modal = JSON.parse(f.wire.calls.find(call => call.path === '/interactions/9100/fixture-interaction-token/callback')!.body).data
  const submitted = f.wire.interaction('9101', 5, { custom_id: modal.custom_id, components: [
    { type: 18, component: { type: 3, custom_id: 'o0', values: ['0'] } }, { type: 18, component: { type: 4, custom_id: 't0', value: '' } }
  ] })
  try {
    await until(async () => expect(send, JSON.stringify({ replyFailure, ingress: await f.services.ingress!.list({ connectionId: discordConfig.connectionId }),
      callback: f.wire.calls.filter(call => call.path === '/interactions/9101/fixture-interaction-token/callback').map(call => JSON.parse(call.body)) })).toHaveBeenCalledOnce(), { timeout: 10_000 })
  } catch (error) {
    await nativeProof('mixed-question-failure-' + missingImage, { operations: f.services.publication!.store.list(f.binding, 100), coverage: f.services.publication!.store.coverage(f.binding) })
    throw error
  }
  expect(codexQuestionAnswers([{ type: 'text', text: send.mock.calls[0]![0] }])).toEqual([{ questionId: savedQuestionId, prompt: event.payload.item.questions[0]!.title, answer: 'Keep the original work' }])
  const record = (await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses[0]!
  expect(record).toMatchObject({ kind: 'action', state: 'claimed', input: { responseKind: 'question', author: { actionRef, actor: { userId: '400' } } } })
  await until(async () => expect((await f.services.ingress!.inspect({ ingressId: record.ingressId })).questionReceipt).toMatchObject({ operationId: record.input!.operationId, outcome: missingImage ? 'unknown' : 'submitted' }))
  const receipt = structuredClone((await f.services.ingress!.inspect({ ingressId: record.ingressId })).questionReceipt), uploads = f.wire.uploads.length
  await f.restart(); f.services.publication!.refresh()
  f.wire.emit('INTERACTION_CREATE', submitted)
  await until(() => expect(question()?.payload).toMatchObject({ status: missingImage ? 'unconfirmed' : 'response-sent' }))
  expect((await f.services.ingress!.inspect({ ingressId: record.ingressId })).questionReceipt).toEqual(receipt)
  expect(send).toHaveBeenCalledOnce(); expect(f.wire.uploads).toHaveLength(uploads)
  expect(f.inner.kernel.input).not.toHaveBeenCalled(); expect(f.client.agentSession('original-agent').run).toEqual(original.run)
}, 30_000)

it.each([{ multipart: false, withdrawn: false }, { multipart: true, withdrawn: false }, { multipart: false, withdrawn: true }])('an original Discord modal survives late media representation without new authority or repeated messages (multipart form: $multipart; withdrawn: $withdrawn)', async ({ multipart, withdrawn }) => {
  const f = await fixture('codex'); await grant(f, ['input', 'answer'])
  const original = (await f.store.readMetadata('original-agent'))!, actor = { protocolId: 'codex-app-server-v2-0.163', actorId: 'late-media-question-actor', lifecycleOperationId: 'late-media-question-lifecycle', token: 'a'.repeat(64), launch: { command: 'codex', args: [] } }
  await f.store.compareAndSwap(original, { ...original, nativeActor: actor }); await f.inner.registry.load('local')
  f.inner.kernel.status = vi.fn(async (runId: string) => ({ ...f.run(runId), pid: 1234 }))
  const send = vi.fn<import('../../core/src/agent-provider.js').AgentProviderPreparedNativeInput['send']>(async () => {
    if (multipart) throw Error('Controlled native queue receipt loss')
    return { outcome: 'admitted', queuedSubmissionId: 'late-media-answer-queue-item' }
  })
  f.client.providers.get('codex').prepareNativeInput = async (native, source) => {
    expect(native.nativeActor).toEqual(actor)
    expect(source).toEqual({ providerId: 'codex', nativeSessionId: 'original-native', idleOnly: true })
    return { plan: { kind: 'native-rpc', protocolId: actor.protocolId, sourceId: JSON.stringify([source.providerId, source.nativeSessionId]), actorId: actor.actorId, threadId: source.nativeSessionId, operation: 'queue-idle' }, assertCurrent: async () => {}, send, dispose() {} }
  }
  await mkdir(join(f.root, 'late-assets'), { recursive: true })
  const imageFile = join(f.root, 'late-assets/late-question-image.png'), event = savedQuestionEvent(); event.payload.thread_id = 'original-native'
  const png = imagePng(2, 2)
  let release = () => {}
  if (multipart) {
    await writeFile(imageFile, png)
    const held = new Promise<void>(resolve => { release = resolve }); cleanup.push(() => release())
    const resource = f.conversation.resource.bind(f.conversation)
    f.conversation.resource = async (...input) => { const result = await resource(...input); await held; return result }
  }
  event.payload.item.content[0]!.text = `Before the late original image\n\n![Late original image](${imageFile})\n\n` + (multipart ? 'Complete original explanation 中文🙂\n'.repeat(250) : 'After the late original image')
  await appendFile(f.transcript, savedQuestionJsonl([event])); f.services.publication!.refresh()
  const questions = () => f.services.publication!.store.list(f.binding, 100).filter(operation => operation.payload.kind === 'question')
  await until(() => expect(questions().at(-1)?.state).toBe('confirmed'), { timeout: 10_000 })
  const first = structuredClone(questions().at(-1)!), actionRef = first.payload.kind === 'question' ? first.payload.actionRef! : ''
  const form = { connectionId: discordConfig.connectionId, application: discordConfig.application, actor: { application: discordConfig.application, idType: 'snowflake', userId: '400' }, externalConversationId: discordRoomId, sourceMessageId: first.mapping!.messageId, actionRef }
  f.wire.interaction('9200', 3, { custom_id: 'q:' + actionRef, component_type: 2 }, first.mapping!.messageId)
  await until(() => expect(f.wire.calls.some(call => call.path === '/interactions/9200/fixture-interaction-token/callback' && JSON.parse(call.body).type === 9)).toBe(true))
  const modal = JSON.parse(f.wire.calls.find(call => call.path === '/interactions/9200/fixture-interaction-token/callback')!.body).data
  if (multipart) release()
  else {
    await until(() => expect(f.services.publication!.observation(f.binding.bindingId, f.binding.revision)).toEqual({ state: 'unavailable', reason: 'content-unconfirmed' }))
    expect(f.services.publication!.store.coverage(f.binding).state).toBe('incomplete')
    await writeFile(imageFile, png)
  }
  await until(() => {
    expect(f.wire.uploads.some(bytes => bytes.equals(png))).toBe(true)
    expect(questions().at(-1)?.mapping?.messageId).not.toBe(first.mapping!.messageId)
    expect(questions().at(-1)?.state).toBe('confirmed')
  }, { timeout: 15_000 })
  expect(f.services.ingress!.questionForm(form)).toMatchObject({ status: 'pending' })
  expect(f.services.ingress!.questionForm({ ...form, sourceMessageId: '999999' })).toBeNull()
  expect(f.services.ingress!.questionForm({ ...form, actor: { ...form.actor, userId: '401' } })).toBeNull()
  expect(f.wire.messages.has(first.mapping!.messageId)).toBe(true)
  if (withdrawn) {
    // Controlled rendering intention only: the real Outbox claims/prepares it,
    // native REST deletes the exact message, and settlement consumes the real ACK.
    const store = f.services.publication!.store, adapter = new DiscordAdapter({ http: f.wire.http })
    const { attempt: _attempt, prepared: _prepared, mapping: _mapping, receipt: _receipt, receiptObservedAt: _observed, ...originalIntent } = first
    const retirement = { ...originalIntent, operationId: first.operationId + '-explicit-retirement', predecessorOperationId: first.operationId, state: 'pending' as const, effect: 'withdraw' as const }
    store.database.prepare('INSERT INTO connector_publication_operation (operation_id,projection_id,source_revision,fragment_ordinal,binding_id,binding_revision,operation_json,state) VALUES (?,?,?,?,?,?,?,?)')
      .run(retirement.operationId, retirement.projectionId, retirement.sourceRevision, retirement.fragment.ordinal, retirement.bindingId, retirement.bindingRevision, JSON.stringify(retirement), retirement.state)
    const claimed = store.claimNext(f.binding, retirement.operationId, () => f.services.ingress!.permissions.authorized(retirement), adapter.publication)!
    expect(claimed?.state).toBe('dispatching')
    const receipt = await adapter.publication.dispatch(claimed.prepared!, claimed.target, 'fixture-bot-token', new AbortController().signal, claimed.mapping)
    expect(receipt).toEqual({ state: 'confirmed', mapping: first.mapping })
    expect(store.settle(claimed.operationId, claimed.attempt!, receipt).state).toBe('confirmed')
    expect(f.wire.messages.has(first.mapping!.messageId)).toBe(false)
    expect(f.services.ingress!.questionForm(form)).toBeNull()
    const current = questions().filter(operation => operation.effect === 'upsert').at(-1)!
    expect(f.services.ingress!.questionForm({ ...form, sourceMessageId: current.mapping!.messageId })).toMatchObject({ status: 'pending' })
    expect(send).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
    adapter.close(); return
  }
  f.wire.interaction('9201', 5, { custom_id: modal.custom_id, components: [
    { type: 18, component: { type: 3, custom_id: 'o0', values: ['0'] } }, { type: 18, component: { type: 4, custom_id: 't0', value: '' } }
  ] })
  await until(() => expect(send).toHaveBeenCalledOnce(), { timeout: 10_000 })
  const ingress = (await f.services.ingress!.list({ connectionId: discordConfig.connectionId })).ingresses[0]!
  expect(ingress).toMatchObject({ kind: 'action', input: { author: { sourceMessageId: first.mapping!.messageId, actionRef, actor: { userId: '400' } } } })
  await until(async () => expect((await f.services.ingress!.inspect({ ingressId: ingress.ingressId })).questionReceipt?.outcome).toBe(multipart ? 'unknown' : 'submitted'))
  const settle = () => vi.waitFor(() => {
    const lanes = Reflect.get(f.services.publication!, 'lanes') as Map<string, { work?: unknown; inspection?: unknown; contentReads?: Map<string, unknown> }>
    for (const lane of lanes.values()) { expect(lane.work).toBeUndefined(); expect(lane.inspection).toBeUndefined(); expect(lane.contentReads?.size ?? 0).toBe(0) }
  }, { timeout: 15_000 })
  await settle()
  const count = () => f.wire.calls.filter(call => call.method === 'POST' && call.path === '/channels/300/messages').length
  const stable = count(), originalReceipt = structuredClone((await f.services.ingress!.inspect({ ingressId: ingress.ingressId })).questionReceipt)
  for (let n = 0; n < 3; n++) { f.services.publication!.refresh(); await settle(); expect(count()).toBe(stable) }
  await f.restart(); await settle()
  expect(count()).toBe(stable)
  expect((await f.services.ingress!.inspect({ ingressId: ingress.ingressId })).questionReceipt).toEqual(originalReceipt)
  expect(send).toHaveBeenCalledOnce(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
}, 45_000)

it('refreshes the bot name and avatar from the exact native app independently of actor profiles', async () => {
  const wire = await discordTransport(), adapter = new DiscordAdapter({ http: wire.http })
  cleanup.push(wire.close, () => adapter.close())
  wire.changeBotAvatar('bot_icon')
  const read = () => adapter.profile.get(discordConfig, 3, 'fixture-bot-token', undefined, 'identity')
  expect(await read()).toMatchObject({
    state: 'observed', connectionRevision: 3, botId: discordBotId,
    profile: { name: 'Original bot', avatarUrl: 'https://cdn.discordapp.com/avatars/200/bot_icon.png?size=128' }
  })
  wire.changeApplication('999')
  await expect(read()).rejects.toThrow()
  expect(wire.calls.map(call => call.path)).toEqual(['/oauth2/applications/@me', '/oauth2/applications/@me'])
})
