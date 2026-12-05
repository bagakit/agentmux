// @vitest-environment happy-dom
import { act } from 'react'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxHostedRuntimeService, connectAgentMuxRpc } from '@agentmux/core'
import { createCredentialAdministration } from '../../host/src/credential-administration.js'
import { createConnectionServices } from '../../../packages/connectors/src/connection-services.js'
import { registerConnectorIpc } from '../src/main/connector-ipc.js'
import { unwrapSessionInputOperationResult } from '../src/shared/session-input-result.js'
import { discordSettingsModule } from '../src/renderer/src/components/settings/modules/discord.js'
import { settingsCatalog, settingsNavGroups } from '../src/renderer/src/components/settings/settings-modules.js'
import { api } from '../src/renderer/src/lib/api'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture.js'
import { useAppStore } from '../src/renderer/src/store'
import { ingressFixture } from '../../../packages/connectors/test/fixtures/ingress.js'
import { DiscordAdapter } from '../../../packages/connectors/src/adapters/discord/index.js'
import { discordTransport } from '../../../packages/connectors/test/fixtures/discord.js'
import { context } from '../../../packages/connectors/test/fixtures/room-binding.js'
import { feishuConfig } from '../../../packages/connectors/test/fixtures/feishu.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'

const dom = composerDOM(), cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { await dom.render(null); for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function fixture() {
  const original = await ingressFixture(true); cleanup.push(original.close)
  const wire = await discordTransport(); cleanup.push(wire.close)
  vi.stubGlobal('WebSocket', WebSocket)
  const browser = window as unknown as { happyDOM: { settings: { fetch: { disableSameOriginPolicy: boolean } } } }
  const cors = browser.happyDOM.settings.fetch.disableSameOriginPolicy
  browser.happyDOM.settings.fetch.disableSameOriginPolicy = true
  cleanup.push(() => { browser.happyDOM.settings.fetch.disableSameOriginPolicy = cors })
  let rejectCheck = false, alternateBot = false
  const adapter = new DiscordAdapter({ http: { makeRequest: async (url, init) => {
    if (!new URL(url).pathname.endsWith('/oauth2/applications/@me') || !rejectCheck && !alternateBot) return wire.http.makeRequest!(url, init)
    const body = rejectCheck ? { message: 'Unauthorized', code: 0 } : { id: '999', bot: { id: '998', username: 'Other bot' } }
    return new Response(JSON.stringify(body), { status: rejectCheck ? 401 : 200, headers: { 'content-type': 'application/json' } })
  } } })
  const services = await createConnectionServices({ directory: join(original.root, 'discord-settings'), adapters: [adapter],
    bindings: { spatial: original.spatial, checkpoint: ref => original.client.conversationCheckpoint(ref) }, ingress: { core: hostId => hostId === 'local' ? original.client : undefined } })
  cleanup.push(() => services.close())
  const hostingTarget = { hostId: 'local', runtimeId: 'discord-settings-runtime' }
  const identity = { runtimeId: hostingTarget.runtimeId, ownerInstanceId: 'discord-settings-owner', protocolVersion: 2, processId: process.pid, availability: 'connected' as const, ctxmux: original.client.runtimeIdentity() }
  const hosted = new AgentMuxHostedRuntimeService(original.client, original.store.path, () => identity)
  cleanup.push(() => hosted.dispose())
  services.connections.credential = createCredentialAdministration({ target: identity, secrets: services.secrets })
  const server = new AgentMuxControlServer({ socketPath: join(original.root, 'discord-ui.sock'), connections: services.connections, coreClients: original.coreClients, hostedRuntime: () => hosted })
  await server.start(); cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path }, runtimeFence: { runtimeId: identity.runtimeId, ownerInstanceId: identity.ownerInstanceId } })
  cleanup.push(() => rpc.dispose())
  const handlers = new Map<string, (...args: any[]) => Promise<any>>()
  const runtime: import('../src/main/connection-host-ipc').ConnectionHostIpc = {
    connectionHostingTarget: async () => structuredClone(hostingTarget),
    callConnectionHost: (target, method, params) => { expect(target).toEqual(hostingTarget); return rpc.call(method, params) },
    watchConnectionMetadata: (target, callbacks) => { expect(target).toEqual(hostingTarget); return rpc.subscribe('connection.metadata.watch', {}, callbacks) }
  }
  const registration = registerConnectorIpc({ handleWithEvent: (channel, handler) => { handlers.set(channel, handler) }, runtime, metadata: { publish() {}, observation() {} } })
  cleanup.push(() => registration.dispose())
  vi.spyOn(api.connections, 'hostingTarget').mockImplementation(hostId => runtime.connectionHostingTarget(hostId))
  const calls: Array<{ method: string; params: unknown; target: unknown }> = []
  vi.spyOn(api.connections, 'call').mockImplementation(async (method, params, target) => { calls.push({ method, params: structuredClone(params), target: structuredClone(target) }); return unwrapSessionInputOperationResult(await handlers.get('connections:call')!({}, method, params, target)) })
  vi.spyOn(api.connections, 'identifyCredential').mockImplementation((input, target) => handlers.get('connections:identifyCredential')!({}, input, target))
  const store = vi.spyOn(api.connections, 'storeCredential').mockImplementation((input, target) => handlers.get('connections:storeCredential')!({}, input, target))
  vi.spyOn(api.connections, 'inspectCredential').mockImplementation((operationId, target) => handlers.get('connections:inspectCredential')!({}, operationId, target))
  const external = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const config = composerConfig
  vi.spyOn(api.config, 'get').mockResolvedValue(config)
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [], timelines: {}, recoveryCandidates: [] })
  window.localStorage.clear(); await useAppStore.persist.rehydrate()
  const stopStartup = await useAppStore.getState().initialize(); stopStartup()
  const identify = (secret: string) => runCompiledObjectCli(['--endpoint', 'unix:' + server.path, 'connection', 'credential', 'identify', '--adapter', 'discord', '--secret-stdin'], objectCliEnvironment(original.root), secret)
  return { ...original, services, wire, calls, store, external, config, hostingTarget, identify, rejectCheck: () => { rejectCheck = true }, identifyOtherBot: () => { alternateBot = true } }
}
async function fill(label: string, text: string) {
  const input = dom.container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
  expect(input).not.toBeNull()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })) })
}
async function mount(f: Awaited<ReturnType<typeof fixture>>) {
  const Pane = discordSettingsModule.Pane
  await dom.render(<Pane active config={f.config} onClose={() => {}} onNavigate={() => {}} />)
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.querySelector('[data-enrollment-existing]')).not.toBeNull() })
}

it('the compiled credential CLI returns native bot identity and rejected tokens leave the real settings save untouched', async () => {
  const f = await fixture()
  const result = await f.identify('synthetic-read-only-token')
  expect(result.code, result.stdout + result.stderr).toBe(0)
  expect(JSON.parse(result.stdout).result).toMatchObject({ application: { domain: 'discord.com', appId: '100' } })
  expect(result.stdout + result.stderr).not.toContain('synthetic-read-only-token')
  expect((await f.services.connections.list()).connections).toEqual([])
  f.rejectCheck()
  await mount(f); await dom.click('[data-enrollment-existing]'); await fill('Connection app secret', 'synthetic-rejected-token')
  await dom.click('[data-connection-save]')
  await vi.waitFor(() => expect(dom.container.textContent).toContain('The platform rejected this bot token.'))
  expect(f.store).not.toHaveBeenCalled()
  expect(f.calls.find(call => call.method === 'connection.configure')).toBeUndefined()
  expect((await f.services.connections.list()).connections).toEqual([])
}, 20_000)

it('refuses a different bot token when continuing a save whose original credential was never stored', async () => {
  const f = await fixture()
  f.store.mockRejectedValueOnce(new Error('The credential write did not reach its Host'))
  await mount(f); await dom.click('[data-enrollment-existing]'); await fill('Connection app secret', 'synthetic-original-token')
  await dom.click('[data-connection-save]')
  await vi.waitFor(() => expect(dom.container.querySelector('[data-connection-save]')?.textContent).toBe('Check this save'))
  await dom.click('[data-connection-save]')
  await vi.waitFor(() => expect(dom.container.querySelector('[data-connection-save]')?.textContent).toBe('Continue this save'))
  f.identifyOtherBot()
  await fill('Connection app secret', 'synthetic-other-token')
  await dom.click('[data-connection-save]')
  await vi.waitFor(() => expect(dom.container.textContent).toContain('That token belongs to a different bot.'))
  expect(f.store).toHaveBeenCalledOnce()
  expect((await f.services.connections.list()).connections).toEqual([])
  expect(Object.values(useAppStore.getState().manualConnectionIntents).find(intent => intent.pending)?.pending?.connection.application.appId).toBe('100')
}, 20_000)

it('the real Discord settings contribution stores the token through secure IPC and configures the original native adapter with exact application identity', async () => {
  const f = await fixture()
  const group = settingsNavGroups('').find(group => group.id === 'connectors')!
  expect(group.items.map(item => item.id)).toContain('agent-connectors')
  expect(settingsCatalog.agentPlatforms.map(item => item.id)).toContain('discord')
  expect(settingsCatalog.searchResults('discord').map(result => result.module.id)).toContain('discord')
  await mount(f); await dom.click('[data-enrollment-existing]')
  expect(dom.container.textContent).toContain('Bot token'); expect(dom.container.textContent).not.toContain('Credentials & Basic Info')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Connection app secret"]')!.type).toBe('password')
  expect(dom.container.querySelector('[aria-label="Connection app ID"]')).toBeNull()
  await fill('Connection app secret', 'private-discord-token')
  await dom.click('[data-connection-save]')
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('Application saved.') })
  const record = (await f.services.connections.list()).connections[0]!
  expect(record.config).toMatchObject({ adapterId: 'discord', application: { domain: 'discord.com', appId: '100' } })
  expect(record.config.credentialRef).not.toBe('private-discord-token')
  expect(f.store).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ secret: 'private-discord-token' }), f.hostingTarget)
  expect(f.calls.find(call => call.method === 'connection.configure')?.target).toEqual(f.hostingTarget)
  expect(JSON.stringify(f.calls)).not.toContain('private-discord-token')
  expect(dom.container.querySelector<HTMLInputElement>('input[type=password]')).toBeNull()
  expect(f.calls.some(call => call.method.startsWith('connection.setup.') || call.method.startsWith('connection.profile.'))).toBe(false)
  await vi.waitFor(() => expect(f.wire.sessions, JSON.stringify(f.wire.calls)).toHaveLength(1))
  const before = f.wire.calls.filter(call => call.path === '/oauth2/applications/@me').length
  await dom.click('[data-connection-check]')
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('Connection checked.') })
  expect(f.wire.calls.filter(call => call.path === '/oauth2/applications/@me').length).toBeGreaterThan(before)
  expect(dom.container.textContent).toContain('receiving not yet confirmed')
  f.rejectCheck()
  await dom.click('[data-connection-check]')
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.querySelector('[data-connection-stage=authentication]')?.getAttribute('data-state')).toBe('unavailable') })
  expect(dom.container.querySelector('[data-connection-stage=transport]')?.getAttribute('data-state')).toBe('ready')
  expect(dom.container.textContent).toContain('The credential check needs attention.')
  expect(dom.container.textContent).not.toContain('Reading Mote associations')
  const independent = (await f.services.connections.inspect({ connectionId: record.config.connectionId })).connection!.observation
  expect(independent.transport.state).toBe('ready'); expect(independent.authentication.state).toBe('ready')
  expect(await f.services.bindings!.bind({ ...f.input, connectionId: record.config.connectionId, externalConversationId: '300', scope: { ...f.input.scope, input: 'all-messages' } }, context)).toMatchObject({ state: 'applied' })
  expect(await f.services.bindings!.grant({ ...f.grant, actor: { application: record.config.application, idType: 'snowflake', userId: '400' } }, context)).toMatchObject({ state: 'applied' })
  f.wire.message('888', 'Healthy input after an independent credential check failure')
  await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  await act(async () => { dom.container.querySelector<HTMLDetailsElement>('[data-channel-setup=discord]')!.open = true })
  expect(dom.container.textContent).toContain('Message Content Intent')
  expect(dom.container.textContent).toContain('Saving credentials does not confirm Gateway connection')
  await dom.click('[data-management-console]'); expect(f.external).toHaveBeenCalledWith('https://discord.com/developers/applications')
  expect(f.inner.kernel.input).toHaveBeenCalledOnce(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
}, 20_000)

it('Discord library excludes other platforms and edits its original identity while keeping the saved token private', async () => {
  const f = await fixture(), credential = await f.services.secrets.store({ operationId: 'discord-ui-credential', secret: 'private-original-token' })
  await f.services.connections.configure({ operationId: 'discord-ui-seed', expectedRevision: null, connection: { connectionId: 'exact-discord', adapterId: 'discord', application: { domain: 'discord.com', appId: '100' }, label: 'Saved Discord team', enabled: false, credentialRef: credential.credentialRef } })
  await f.services.connections.configure({ operationId: 'lark-ui-seed', expectedRevision: null, connection: { ...feishuConfig, enabled: false, credentialRef: credential.credentialRef } })
  await mount(f)
  expect(dom.container.querySelectorAll('[data-connection]')).toHaveLength(1)
  expect(dom.container.textContent).not.toContain(feishuConfig.label)
  await dom.click('[data-connection="exact-discord"] button')
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.querySelector('[data-connection-check]')).not.toBeNull() })
  await dom.click('[data-connection-editor] .connector-editor-actions .small-button')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Connection app secret"]')!.value).toBe('')
  await fill('Connection name', 'Renamed Discord team'); await dom.click('[data-connection-save]')
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('Application saved.') })
  const edited = (await f.services.connections.inspect({ connectionId: 'exact-discord' })).connection!
  expect(edited.revision).toBe(2); expect(edited.config).toMatchObject({ connectionId: 'exact-discord', adapterId: 'discord', application: { domain: 'discord.com', appId: '100' }, label: 'Renamed Discord team', enabled: false, credentialRef: credential.credentialRef })
  expect(f.store).not.toHaveBeenCalled(); expect(f.wire.sessions).toHaveLength(0)
  expect(JSON.stringify(f.calls)).not.toContain('private-original-token')
})

it('reconnects a rejected original receiver in Settings before any group is bound and inspects its lost reply on reopen', async () => {
  const f = await fixture()
  f.wire.rejectGateway(4014)
  const credential = await f.services.secrets.store({ operationId: 'receiver-setting-secret', secret: 'private-fixture-token' })
  const connectionId = 'unbound-discord'
  await f.services.connections.configure({ operationId: 'receiver-setting-save', expectedRevision: null, connection: {
    connectionId, adapterId: 'discord', application: { domain: 'discord.com', appId: '100' }, label: 'Saved bot', enabled: true, credentialRef: credential.credentialRef } })
  const inspect = async () => (await f.services.connections.inspect({ connectionId })).connection!
  await vi.waitFor(async () => expect((await inspect()).receiver?.state).toBe('ended'), { timeout: 10_000 })
  const original = (await inspect()).receiver!
  await mount(f)
  await dom.click('[data-connection="unbound-discord"] button')
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.querySelector('[data-receiver-action=recover]')).not.toBeNull() })
  f.wire.rejectGateway(undefined)
  await dom.click('[data-connection-check]')
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('Connection checked.') })
  expect((await inspect()).receiver?.ref).toBe(original.ref)
  expect(f.wire.sessions).toHaveLength(1)

  const call = vi.mocked(api.connections.call), send = call.getMockImplementation()!
  call.mockImplementation(async (method, params, target) => {
    const result = await send(method, params, target)
    if (method === 'connection.receiver.recover') throw Error('Synthetic lost recovery reply')
    return result
  })
  await dom.click('[data-receiver-action=recover]')
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('Recovery reply unconfirmed.') })
  const [attempt] = f.calls.filter(c => c.method === 'connection.receiver.recover')
  expect(attempt).toMatchObject({ target: f.hostingTarget, params: { connectionId, expectedRevision: 1, receiverRef: original.ref, operationId: expect.any(String) } })
  const { operationId } = attempt!.params as { operationId: string }
  expect(useAppStore.getState().connectorRoomIntents[operationId]).toMatchObject({ target: null, hostingTarget: f.hostingTarget, input: attempt!.params })
  await vi.waitFor(async () => expect((await inspect()).receiver?.state).toBe('ready'))
  await dom.render(null)
  const Pane = discordSettingsModule.Pane
  await dom.render(<Pane active config={f.config} onClose={() => {}} onNavigate={() => {}} />)
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(f.calls).toContainEqual({ method: 'connection.receiver.inspect', params: { operationId }, target: f.hostingTarget })
    expect(dom.container.textContent).toContain('Connected')
  })
  expect(f.calls.filter(c => c.method === 'connection.receiver.recover')).toHaveLength(1)
  expect(f.wire.sessions).toHaveLength(2)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
}, 25_000)
