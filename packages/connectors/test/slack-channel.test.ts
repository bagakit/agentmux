import { afterEach, expect, it, vi } from 'vitest'
import { appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ConnectionDelivery, ConnectionRecord } from '@agentmux/core/connections'
import { objectCliEnvironment, runCompiledObjectCli } from '../../core/test/helpers/object-cli-rpc.js'
import * as core from '../../core/src/index.js'
import { createWorkspaceLayout } from '../../core/src/spatial-layout.js'
import { rpcOwnerFixture } from '../../core/test/helpers/public-rpc-owner.js'
import { createConnectionServices } from '../src/connection-services.js'
import { createPublicationConversationPort } from '../src/core-conversation-port.js'
import { createBuiltinConnectionAdapters } from '../src/agent/index.js'
import { SlackAdapter } from '../src/adapters/slack/index.js'
import { slackConfig, slackCredential, slackTransport } from './fixtures/slack.js'
import { context } from './fixtures/room-binding.js'
import { readyTerminalConversation } from './fixtures/ready-terminal-conversation.js'

const cleanup: Array<() => unknown | Promise<unknown>> = []
const until = <T>(read: () => T | Promise<T>, options: { timeout?: number; interval?: number } = {}) => vi.waitFor(read, { timeout: 5_000, ...options })
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })
async function fixture() {
  const wire = slackTransport()
  let services: Awaited<ReturnType<typeof createConnectionServices>>
  class Owner extends core.AgentMuxClient {
    constructor(options: ConstructorParameters<typeof core.AgentMuxClient>[0]) {
      super({ ...options, externalConversationAuthority: { resolveConversationMessage: input => services.ingress!.recordAuthority(input) } })
    }
  }
  const f = await rpcOwnerFixture(['original-agent'], { AgentMuxClient: Owner, AgentMuxFileAgentSessionStore: core.AgentMuxFileAgentSessionStore }, root => ({ providerId: 'claude', executorId: 'claude', nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'original-native', transcriptPath: join(root, 'native.jsonl') } })); cleanup.push(f.close)
  const transcript = join(f.root, 'native.jsonl')
  await writeFile(transcript, JSON.stringify({ sessionId: 'original-native', uuid: 'header', type: 'system', subtype: 'init', cwd: f.root }) + '\n')
  f.client.providers.get('claude').planPromptInput = text => ({ kind: 'single-phase', data: text + '\r' })
  await readyTerminalConversation(f, 'original-agent')
  const spatial = new core.AgentMuxSpatialStateStore(join(f.root, 'spatial.json'))
  await spatial.commit({ expectedRevision: 0, graph: {
    spaces: [{ spaceId: 'space', kind: 'topic', name: 'Slack team', hostId: 'local', directoryPath: f.root, projectId: 'project' }],
    zones: [{ zoneId: 'zone', workspaceId: 'resource', kind: 'directory', hostId: 'local', directoryPath: f.root, branch: null }],
    tabs: [{ tabId: 'tab', zoneId: 'zone', workspaceId: 'resource', name: null, regionIds: ['region'] }],
    regions: [{ regionId: 'region', tabId: 'tab', kind: 'agent', agentSessionId: 'original-agent', runId: null, execution: { hostId: 'local', cwd: f.root } }],
    bindings: [{ zoneId: 'zone', spaceId: 'space' }], layouts: { resource: createWorkspaceLayout('group', ['tab']) },
    tabLayouts: { tab: { root: { type: 'leaf', regionId: 'region' }, activeRegionId: 'region' } }, resources: {}
  } })
  const options = { directory: join(f.root, 'connections'), bindings: { spatial, checkpoint: input => f.client.conversationCheckpoint(input) },
    ingress: { core: host => host === 'local' ? f.client : undefined }, publication: createPublicationConversationPort(f.coreClients) } satisfies Parameters<typeof createConnectionServices>[0]

  services = await createConnectionServices(options)
  const disk = new DatabaseSync(join(options.directory, 'connections.sqlite'))
  cleanup.push(() => disk.close())
  const custody: unknown[] = []
  wire.peer.onAck = id => custody.push(disk.prepare("SELECT count(*) AS n FROM connection_ingress_event WHERE app_id=? AND json_extract(raw_payload,'$.event_id')=?").get(slackConfig.application.appId, 'Ev' + id.split('-')[0])?.n)
  cleanup.push(() => services.close())
  expect(createBuiltinConnectionAdapters().map(adapter => adapter.adapterId)).toContain('slack')
  const credential = await services.secrets.store({ operationId: 'slack-secret', secret: slackCredential })
  await services.connections.configure({ operationId: 'slack-config', expectedRevision: null, connection: { ...slackConfig, credentialRef: credential.credentialRef } })
  const bind = async (chatId: string, bindingId: string, connection = slackConfig) => {
    const result = await services.connections.bindings!.bind({ operationId: 'bind-' + bindingId, bindingId, connectionId: connection.connectionId, expectedConnectionRevision: 1,
      executionHostId: 'local', agentSessionId: 'original-agent', regionAnchor: { regionId: 'region' }, externalConversationId: chatId,
      expectedSource: { providerId: 'claude', nativeSessionId: 'original-native' }, scope: { input: 'mentions-and-replies', publication: 'future-shared-conversation' } }, context)
    expect(result.state, JSON.stringify(result)).toBe('applied'); if (result.state !== 'applied') throw Error('The original Slack Binding is required')
    await services.connections.bindings!.grant({ operationId: 'grant-' + bindingId, bindingId, expectedBindingRevision: result.binding.revision, grantId: 'grant-' + bindingId, expectedRevision: null,
      actor: { application: connection.application, idType: 'user_id', userId: 'U400' }, capabilities: ['input'], state: 'active' }, context)
    return result.binding
  }

  const binding = await bind('C300', 'slack-binding')
  await until(() => expect(wire.sockets).toHaveLength(1))
  return { ...f, wire, spatial, binding, transcript, custody, disk, get services() { return services },
    async restart() { await services.close(); services = await createConnectionServices(options); await until(() => expect(wire.sockets).toHaveLength(2)) } }
}
const speech = (uuid: string, text: string) => JSON.stringify({ sessionId: 'original-native', uuid, type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] } }) + '\n'


it('delivers a Slack mention only once to the original Agent across reconnect and acknowledges after durable intake', async () => {
  const f = await fixture()
  const { wire, disk } = f
  const counts = () => disk.prepare('SELECT count(*) AS n, sum(length(raw_payload)) AS bytes FROM connection_ingress_event').get()
  await until(() => expect(wire.calls.some(c => c.method === 'chat.postMessage')).toBe(true))
  const initial = counts(), calls = wire.calls.length
  wire.mention('101', {}, { team_id: 'T456' })
  wire.mention('102', {}, { api_app_id: 'A456' })
  wire.mention('103', {}, { is_ext_shared_channel: true })
  wire.mention('104', { bot_id: 'B777' })
  wire.mention('105', { source_team: 'T456' })
  wire.mention('106', {}, { context_team_id: 'T456' })
  wire.mention('107', {}, { is_ext_shared_channel: undefined })
  for (let i = 0; i < 500; i++) wire.mention('2'+i, { type: 'message' })
  await new Promise(resolve => setImmediate(resolve))
  expect(counts()).toEqual(initial)
  expect(wire.calls).toHaveLength(calls)
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
  wire.mention('901')
  await until(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  const ingress = (await f.services.ingress!.list({ connectionId: slackConfig.connectionId })).ingresses[0]!
  expect(ingress).toMatchObject({ externalMessageId: 'C300:101.901', actor: { idType: 'user_id', userId: 'U400' }, state: 'claimed' })
  const claimed = ingress.input
  if (!claimed || !('messageId' in claimed)) throw Error('Expected a Core message input')
  await until(async () => expect((await f.services.ingress!.inspect({ ingressId: ingress.ingressId })).inputReceipt).toMatchObject({
    key: { messageId: claimed.messageId, agentSessionId: 'original-agent' }, status: 'terminal-confirmed'
  }))
  expect((f.inner.kernel.input as ReturnType<typeof vi.fn>).mock.calls[0]![1].data).toContain('Original Slack input')
  expect(disk.prepare('SELECT raw_payload FROM connection_ingress_event').get()?.raw_payload).not.toContain('deprecated-verification-secret')
  const committed = counts()
  wire.mention('901', {}, {}, '901-retry')
  await until(() => expect(wire.acks).toEqual(['901','901-retry']))
  expect(counts()).toEqual(committed)
  await appendFile(f.transcript, speech('slack-public-reply', 'Exact original Slack reply <@U400>')); f.services.publication!.refresh()
  const posts = () => wire.calls.filter(c => c.method === 'chat.postMessage' && c.params.text?.includes('Exact original Slack reply'))
  await until(() => expect(posts()).toHaveLength(1))
  expect(posts()).toMatchObject([{ params: { channel: 'C300', text: expect.stringContaining('&lt;@U400&gt;'), mrkdwn: false } }])
  await f.restart()
  wire.mention('901', {}, {}, '901-reopen')
  await until(() => expect(wire.acks).toContain('901-reopen'))
  expect(counts()).toEqual(committed)
  expect(f.custody).toEqual([1,1,1])
  expect(posts()).toHaveLength(1)
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  for (const call of wire.calls) expect(call.authorization).toBe('Bearer ' + (call.method === 'apps.connections.open' ? 'xapp-fixture' : 'xoxb-fixture'))
  const raw = '{}'
  await expect(new SlackAdapter().verify(slackConfig, raw, { raw, config: slackConfig, signal: new AbortController().signal })).rejects.toMatchObject({ code: 'SLACK_TRANSPORT_PROOF_REQUIRED' })
})

it('keeps mismatched receipts unknown and refuses an unverified channel before posting Slack text', async () => {
  const wire = slackTransport()
  const adapter = createBuiltinConnectionAdapters().find(entry => entry.adapterId === 'slack')!
  cleanup.push(() => adapter.close?.())
  const target = { connectionId: slackConfig.connectionId, application: slackConfig.application, externalConversationId: 'C300' }
  const publication = adapter.publication!
  const prepared = publication.prepare({ operationId: 'exact-slack-reply', projectionId: 'native-reply', sourceRevision: 'exact',
    bindingId: 'binding', bindingRevision: 1, target,
    reference: { hostId: 'local', agentSessionId: 'original-agent', source: { kind: 'ingress', ingressId: 'original' } }, payload: { kind: 'speech', phase: 'final', text: 'Native reply.' },
    effect: 'upsert', fragment: { ordinal: 0, count: 1 }, state: 'pending' })
  const reportRateLimit = vi.fn()
  const send = () => publication.dispatch(prepared, target, slackCredential, new AbortController().signal, undefined, { readResource: vi.fn(), reportRateLimit })
  await expect(publication.dispatch(prepared, { ...target, externalConversationId: 'C666' }, slackCredential, new AbortController().signal)).rejects.toMatchObject({ code: 'SLACK_ORIGINAL_MESSAGE_UNCONFIRMED' })
  expect(await publication.dispatch(prepared, { ...target, application: { ...target.application, appId: 'T456:A123:B123' } }, slackCredential, new AbortController().signal)).toMatchObject({ state: 'not-applied' })
  wire.room.is_member = false
  expect(await send()).toMatchObject({ state: 'not-applied' })
  expect(wire.calls.some(c => c.method === 'chat.postMessage')).toBe(false)
  wire.room.is_member = true
  wire.room.is_shared = true
  expect(await send()).toMatchObject({ state: 'not-applied' })
  wire.room.is_shared = false
  wire.overrides['conversations.info'] = new Response(null, { status: 429, headers: { 'Retry-After': '39' } })
  expect(await send()).toMatchObject({ state: 'not-applied', reason: 'rate-limited' })
  expect(reportRateLimit).toHaveBeenCalledWith(expect.objectContaining({ resetSeconds: 39 }))
  expect(wire.calls.some(c => c.method === 'chat.postMessage')).toBe(false)
  delete wire.overrides['conversations.info']
  wire.overrides['chat.postMessage'] = new Response(null, { status: 401 })
  expect(await send()).toMatchObject({ state: 'not-applied', reason: 'platform-rejected' })
  wire.overrides['chat.postMessage'] = { ok: false, error: ['channel_not_found'] }
  expect(await send()).toMatchObject({ state: 'unknown', reason: 'effect-unconfirmed' })
  wire.overrides['chat.postMessage'] = { channel: 'C666', ts: '157.432' }
  expect(await send()).toMatchObject({ state: 'unknown' })
  wire.overrides['chat.postMessage'] = new Response(null, { status: 429, headers: { 'Retry-After': '23' } })
  expect(await send()).toMatchObject({ state: 'not-applied', reason: 'rate-limited' })
  expect(reportRateLimit).toHaveBeenCalledWith(expect.objectContaining({ resetSeconds: 23 }))
  delete wire.overrides['chat.postMessage']
  expect(await send()).toMatchObject({ state: 'confirmed', mapping: { messageId: 'C300:157.432' } })
})

async function connectionCli(f: Awaited<ReturnType<typeof fixture>>) {
  const server = new core.AgentMuxControlServer({ socketPath: join(f.root, 'cli.sock'), connections: f.services.connections, spatialState: f.spatial, coreClients: f.coreClients })
  await server.start(); cleanup.push(() => server.stop())
  vi.stubEnv('AGENTMUX_TEST_OBJECT_CLI', resolve('packages/core/bin/amux'))
  const run = (args: string[], input?: unknown) => runCompiledObjectCli(['--endpoint', 'unix:' + server.path, ...args], objectCliEnvironment(f.root), input === undefined ? undefined : JSON.stringify(input))
  return async <T>(args: string[], input?: unknown) => {
    const result = await run(args, input)
    expect(result.code, result.stderr).toBe(0)
    return JSON.parse(result.stdout).result as T
  }
}

it.each([
  { error: 'token_expired', state: 'not-applied', reason: 'platform-rejected' },
  { error: ['invalid_auth'], state: 'unknown', reason: 'effect-unconfirmed' }
])('reports $state and the original retry eligibility for Slack error $error', async ({ error, state, reason }) => {
  const f = await fixture()
  const cli = await connectionCli(f)
  await until(() => expect(f.wire.calls.some(c => c.method === 'chat.postMessage')).toBe(true))
  f.wire.overrides['chat.postMessage'] = { ok: false, error }
  const text = 'Check this exact delivery'
  await appendFile(f.transcript, speech('slack-receipt', text))
  f.services.publication!.refresh()
  const operationId = await until(async () => {
    const { deliveries } = await f.services.publication!.list({ connectionId: slackConfig.connectionId,
      bindingId: f.binding.bindingId, bindingRevision: f.binding.revision })
    const original = deliveries.find(d => d.state === 'not-applied' || d.state === 'unknown')
    expect(original).toBeDefined()
    return original!.operationId
  })
  const { delivery } = await cli<{ delivery: ConnectionDelivery }>(['connection', 'delivery', 'inspect', '--operation-id', operationId])
  expect(delivery).toMatchObject({ operationId, state, reason, target: { externalConversationId: 'C300' } })
  expect(delivery.retrySource).toEqual(state === 'not-applied' ? { kind: 'message', attempt: 1 } : undefined)
  expect(f.wire.calls.filter(c => c.method === 'chat.postMessage' && c.params.text?.includes(text))).toHaveLength(1)
})

it('exposes the original Slack connection through the compiled CLI and inspects an unauthorized mention through RPC', async () => {
  const f = await fixture()
  const cli = await connectionCli(f)
  const catalog = await cli<{ connections: ConnectionRecord[] }>(['connection', 'ls'])
  expect(catalog.connections[0]).toMatchObject({ config: { adapterId: 'slack' }, capabilities: { roomDiscovery: true, roomLink: false, roomCreation: false } })
  expect(JSON.stringify(catalog)).not.toContain('fixture')
  expect((await cli<ConnectionRecord>(['connection', 'test', '--connection', slackConfig.connectionId])).observation.authentication.state).toBe('ready')
  expect(await cli(['connection', 'room', 'ls', '--connection', slackConfig.connectionId, '--revision', '1'])).toMatchObject({
    rooms: [{ externalConversationId: 'C300', name: 'launch' }]
  })
  expect(await cli(['connection', 'room', 'members', '--connection', slackConfig.connectionId, '--revision', '1', '--room', 'C300'])).toMatchObject({
    members: [{ userId: 'U400' }, { userId: 'U401' }]
  })
  f.wire.mention('907', { user: 'U401' })
  await until(() => expect(f.wire.acks).toContain('907'))
  const refused = (await f.services.ingress!.list({ connectionId: slackConfig.connectionId })).ingresses[0]!
  expect(await cli(['connection', 'ingress', 'inspect', '--ingress', refused.ingressId])).toMatchObject({ ingress: { ingressId: refused.ingressId, application: slackConfig.application, code: 'INGRESS_ACTOR_NOT_AUTHORIZED' } })
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

it('closes an unrelated Socket Mode application without admitting its mentions or hiding working bot access', async () => {
  const wire = slackTransport()
  wire.peer.appId = 'A456'
  const adapter = new SlackAdapter()
  cleanup.push(() => adapter.close())
  const receive = vi.fn()
  const receiver = await adapter.transport.start({ config: slackConfig, credential: slackCredential, signal: new AbortController().signal, storage: () => { throw Error('unexpected storage') }, receive })
  await until(() => expect(wire.sockets[0]!.closed).toBe(true))
  wire.mention('905')
  await new Promise(resolve => setImmediate(resolve))
  expect(receive).not.toHaveBeenCalled()
  expect(wire.acks).toEqual([])
  expect(receiver.observation()).toMatchObject({ authentication: { state: 'ready' }, transport: { state: 'unavailable' } })
  expect(await adapter.test(slackConfig, slackCredential)).toMatchObject({ authentication: { state: 'ready' } })
})

it('uses Slack receiver recovery for the original authorization, platform delay and independent bot access', async () => {
  const wire = slackTransport(), adapter = new SlackAdapter()
  cleanup.push(() => adapter.close())
  const start = () => adapter.transport.start({ config: slackConfig, credential: slackCredential, signal: new AbortController().signal,
    storage: () => { throw Error('unexpected storage') }, receive: vi.fn() })
  wire.overrides['auth.test'] = new Response(null, { status: 401 })
  const rejected = await start()
  expect(rejected.closed.reason).toMatchObject({ automatic: false })
  expect(rejected.observation().authentication.state).toBe('unavailable')
  expect(wire.calls.map(c => c.method)).toEqual(['auth.test'])
  wire.overrides['auth.test'] = { ok: false, error: ['invalid_auth'] }
  const malformed = await start()
  expect(malformed.closed.reason).toMatchObject({ automatic: true })
  expect(malformed.observation().authentication.state).toBe('unknown')
  wire.overrides['auth.test'] = Response.json({ ok: false, error: 'invalid_auth' }, { status: 503 })
  const outage = await start()
  expect(outage.closed.reason).toMatchObject({ automatic: true })
  expect(outage.observation().authentication.state).toBe('unknown')
  delete wire.overrides['auth.test']
  wire.overrides['apps.connections.open'] = { ok: false, error: 'invalid_auth' }
  const denied = await start()
  expect(denied.closed.reason).toMatchObject({ automatic: false })
  expect(denied.observation()).toMatchObject({ authentication: { state: 'ready' }, transport: { state: 'unavailable' } })
  expect((await adapter.roomDiscovery.list({ config: slackConfig }, slackCredential)).rooms).toHaveLength(1)
  wire.overrides['apps.connections.open'] = new Response(null, { status: 429, headers: { 'Retry-After': '64' } })
  const before = Date.now()
  const throttled = await start()
  expect(throttled.closed.reason).toMatchObject({ automatic: true })
  expect(throttled.closed.reason.retryAt).toBeGreaterThanOrEqual(before + 64_000)
  expect(wire.sockets).toHaveLength(0)
  wire.overrides['apps.connections.open'] = new Response(null, { status: 503 })
  expect((await start()).closed.reason).toMatchObject({ automatic: true })
  delete wire.overrides['apps.connections.open']
  const ready = await start()
  await until(() => expect(ready.lifecycle().state).toBe('ready'))
  expect(wire.sockets).toHaveLength(1)
  wire.overrides['auth.test'] = { team_id: 'T999', user_id: 'U123', bot_id: 'B123' }
  expect((await adapter.test(slackConfig, slackCredential)).authentication.state).toBe('unavailable')
  await expect(adapter.roomDiscovery.list({ config: slackConfig }, slackCredential)).rejects.toMatchObject({ code: 'SLACK_APPLICATION_MISMATCH' })
  expect(wire.calls.filter(c => c.method === 'users.conversations')).toHaveLength(1)
})

it('a disconnected Slack receiver no longer reports the last socket’s intake as ready', async () => {
  const wire = slackTransport(), adapter = new SlackAdapter()
  cleanup.push(() => adapter.close())
  const receiver = await adapter.transport.start({ config: slackConfig, credential: slackCredential, signal: new AbortController().signal,
    storage: () => { throw Error('unexpected storage') }, receive: vi.fn().mockImplementation(async (_event, ack) => ack()) })
  await until(() => expect(receiver.lifecycle().state).toBe('ready'))
  wire.mention('907')
  await until(() => expect(receiver.observation().intake.state).toBe('ready'))
  wire.sockets[0]!.incoming({ type: 'disconnect', reason: 'refresh_requested' })
  await until(() => expect(receiver.closed.aborted).toBe(true))
  expect(receiver.observation().intake.state).toBe('unknown')
  expect(wire.acks).toEqual(['907'])
})

it('reconnects the real Slack Host without replaying input or honoring an old socket', async () => {
  const f = await fixture(), { wire } = f
  // Socket construction precedes the hello and binding handshake. Start this
  // reconnect scenario only after the first bound conversation is live.
  await until(() => expect(wire.calls.some(c => c.method === 'chat.postMessage')).toBe(true))
  wire.mention('942')
  await until(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  const original = wire.sockets[0]!
  original.incoming({ type: 'disconnect', reason: 'refresh_requested' })
  await until(() => expect(original.closed).toBe(true))
  await until(() => expect(wire.sockets).toHaveLength(2), { timeout: 16_000 })
  expect(wire.calls.filter(c => c.method === 'apps.connections.open')).toHaveLength(2)
  original.incoming({ type: 'events_api', envelope_id: 'old', payload: { type: 'event_callback', team_id: 'T123', api_app_id: 'A123',
    event_id: 'Ev900', is_ext_shared_channel: false, event: { type: 'app_mention', channel: 'C300', ts: '101.900', user: 'U400', text: 'Old socket' } } })
  wire.mention('942', {}, {}, '942-reconnect')
  await until(() => expect(wire.acks).toEqual(['942', '942-reconnect']))
  expect(f.custody).toEqual([1, 1])
  expect((await f.services.ingress!.list({ connectionId: slackConfig.connectionId })).ingresses).toHaveLength(1)
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})
