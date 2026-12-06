// @vitest-environment happy-dom
import { act } from 'react'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxHostedRuntimeService, connectAgentMuxRpc } from '@agentmux/core'
import { createCredentialAdministration } from '../../host/src/credential-administration.js'
import { createConnectionServices } from '../../../packages/connectors/src/connection-services.js'
import { registerConnectorIpc } from '../src/main/connector-ipc.js'
import { unwrapSessionInputOperationResult } from '../src/shared/session-input-result.js'
import { slackSettingsModule } from '../src/renderer/src/components/settings/modules/slack.js'
import { settingsCatalog, settingsNavGroups } from '../src/renderer/src/components/settings/settings-modules.js'
import { SettingsSearchResults } from '../src/renderer/src/components/settings/SettingsSearchResults.js'
import { api } from '../src/renderer/src/lib/api'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture.js'
import { useAppStore } from '../src/renderer/src/store'
import { ingressFixture } from '../../../packages/connectors/test/fixtures/ingress.js'
import { SlackAdapter } from '../../../packages/connectors/src/adapters/slack/index.js'
import { slackTransport, slackCredential } from '../../../packages/connectors/test/fixtures/slack.js'
import { feishuConfig } from '../../../packages/connectors/test/fixtures/feishu.js'

const dom = composerDOM(), cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { await dom.render(null); for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function fixture() {
  const original = await ingressFixture(true); cleanup.push(original.close)
  const wire = slackTransport()
  const adapter = new SlackAdapter()
  const services = await createConnectionServices({ directory: join(original.root, 'slack-settings'), adapters: [adapter],
    bindings: { spatial: original.spatial, checkpoint: ref => original.client.conversationCheckpoint(ref) }, ingress: { core: hostId => hostId === 'local' ? original.client : undefined } })
  cleanup.push(() => services.close())
  const hostingTarget = { hostId: 'local', runtimeId: 'slack-settings-runtime' }
  const identity = { runtimeId: hostingTarget.runtimeId, ownerInstanceId: 'slack-settings-owner', protocolVersion: 2, processId: process.pid, availability: 'connected' as const, ctxmux: original.client.runtimeIdentity() }
  const hosted = new AgentMuxHostedRuntimeService(original.client, original.store.path, () => identity)
  cleanup.push(() => hosted.dispose())
  services.connections.credential = createCredentialAdministration({ target: identity, secrets: services.secrets })
  const server = new AgentMuxControlServer({ socketPath: join(original.root, 'slack-ui.sock'), connections: services.connections, coreClients: original.coreClients, hostedRuntime: () => hosted })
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
  return { ...original, services, wire, calls, store, external, config, hostingTarget }
}
async function fill(label: string, text: string) {
  const input = dom.container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
  expect(input).not.toBeNull()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })) })
}
async function mount(f: Awaited<ReturnType<typeof fixture>>) {
  const Pane = slackSettingsModule.Pane
  await dom.render(<Pane active config={f.config} onClose={() => {}} onNavigate={() => {}} />)
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.querySelector('[data-enrollment-existing]')).not.toBeNull() })
}

it('renders the Slack brand in Settings search and the connector catalog', async () => {
  const presentation = settingsCatalog.channelPresentation({ domain: 'slack.com', appId: 'T123:A123:B123' }, 'slack')
  expect(presentation).toMatchObject({ section: 'slack', title: 'Slack' })
  const ConnectorIcon = presentation!.icon
  await dom.render(<>
    <SettingsSearchResults results={settingsCatalog.searchResults('slack')} query="slack" onChoose={() => {}} />
    <div data-connector-icon><ConnectorIcon size={24} /></div>
  </>)
  const settingsIcon = dom.container.querySelector<HTMLImageElement>('[data-settings-search-section="slack"] img')
  const connectorIcon = dom.container.querySelector<HTMLImageElement>('[data-connector-icon] img')
  expect(settingsIcon?.src).toMatch(/\/connector-icons\/slack\.png$/u)
  expect(connectorIcon?.src).toBe(settingsIcon?.src)
  expect(connectorIcon?.getAttribute('width')).toBe('24')
})

it('renders the Slack brand through bot setup and configures the bot through secure IPC and the same Hosted RPC owner', async () => {
  const f = await fixture()
  expect(settingsNavGroups('').find(group => group.id === 'connectors')!.items.map(item => item.id)).toContain('agent-connectors')
  expect(settingsCatalog.agentPlatforms.map(item => item.id)).toContain('slack')
  expect(settingsCatalog.searchResults('slack').map(result => result.module.id)).toContain('slack')
  await mount(f); await dom.click('[data-enrollment-existing]')
  expect(dom.container.querySelector<HTMLImageElement>('.connector-setup__mark img')?.src).toMatch(/\/connector-icons\/slack\.png$/u)
  expect(dom.container.textContent).toContain('Bot token'); expect(dom.container.textContent).not.toContain('Credentials & Basic Info')
  expect(dom.container.querySelector('[aria-label="Connection app ID"]')).toBeNull()
  expect(dom.container.textContent).toContain('connections:write')
  const passwords = () => [...dom.container.querySelectorAll<HTMLInputElement>('input[type=password]')]
  expect(passwords().map(input => [input.getAttribute('aria-label'), input.placeholder])).toEqual([['Bot token', 'xoxb-…'], ['App token', 'xapp-…']])
  const [bot, app] = slackCredential.split(' ')
  await fill('Bot token', app!)
  await fill('App token', bot!)
  await dom.click('[data-connection-save]')
  expect(dom.container.textContent).toContain('Enter both tokens')
  expect(f.wire.calls).toHaveLength(0)
  expect(f.store).not.toHaveBeenCalled()
  const Pane = slackSettingsModule.Pane
  await dom.render(<Pane active={false} config={f.config} onClose={() => {}} onNavigate={() => {}} />)
  await dom.render(<Pane active config={f.config} onClose={() => {}} onNavigate={() => {}} />)
  expect(passwords().map(input => input.value)).toEqual(['', ''])
  await fill('Bot token', bot!)
  await fill('App token', app!)
  await dom.click('[data-connection-save]')
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('Application saved.') }, { timeout: 5_000 })
  expect(dom.container.querySelector<HTMLImageElement>('.connector-setup__mark img')?.src).toMatch(/\/connector-icons\/slack\.png$/u)
  const record = (await f.services.connections.list()).connections[0]!
  expect(record.config).toMatchObject({ adapterId: 'slack', application: { domain: 'slack.com', appId: 'T123:A123:B123' } })
  expect(record.config.credentialRef).not.toBe(slackCredential)
  expect(f.store).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ secret: slackCredential }), f.hostingTarget)
  expect(f.calls.find(call => call.method === 'connection.configure')?.target).toEqual(f.hostingTarget)
  expect(JSON.stringify(f.calls)).not.toContain(slackCredential)
  expect(dom.container.querySelector('input[type=password]')).toBeNull()

  expect(record.config.label).toBe('Team · Agent')
  expect(f.wire.calls.some(call => call.method === 'bots.info' && call.params.bot === 'B123')).toBe(true)
  expect(JSON.stringify(record)).not.toContain('xoxb-fixture')
  expect(JSON.stringify(record)).not.toContain('xapp-fixture')
  expect(dom.container.textContent).toContain('app_mentions:read')
  expect(dom.container.textContent).toContain('Shared replies go to the channel')
  expect(dom.container.textContent).not.toContain('Group Privacy')
  await dom.click('[data-management-console]')
  expect(f.external).toHaveBeenCalledWith('https://api.slack.com/apps')
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
}, 20_000)

it('Slack library isolates its exact native adapter from Feishu and preserves the saved credential when renaming', async () => {
  const f = await fixture(), saved = await f.services.secrets.store({ operationId: 'slack-ui-secret', secret: slackCredential })
  await f.services.connections.configure({ operationId: 'slack-ui-seed', expectedRevision: null, connection: { connectionId: 'exact-slack', adapterId: 'slack', application: { domain: 'slack.com', appId: 'T123:A123:B123' }, label: 'Slack team', enabled: false, credentialRef: saved.credentialRef } })
  await f.services.connections.configure({ operationId: 'feishu-ui-seed', expectedRevision: null, connection: { ...feishuConfig, enabled: false, credentialRef: saved.credentialRef } })
  await mount(f)
  expect(dom.container.querySelectorAll('[data-connection]')).toHaveLength(1); expect(dom.container.textContent).not.toContain(feishuConfig.label)
  await dom.click('[data-connection="exact-slack"] button')
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.querySelector('[data-connection-check]')).not.toBeNull() }, { timeout: 5_000 })
  await dom.click('[data-connection-editor] .connector-editor-actions .small-button')
  expect([...dom.container.querySelectorAll<HTMLInputElement>('input[type=password]')].map(input => input.value)).toEqual(['', ''])
  expect(dom.container.textContent).toContain('Leave both blank')
  await fill('App token', 'xapp-replacement')
  await dom.click('[data-connection-save]')
  expect(dom.container.textContent).toContain('Enter both tokens')
  expect(f.store).not.toHaveBeenCalled()
  expect(f.wire.calls).toHaveLength(0)
  await fill('App token', '')
  const call = vi.mocked(api.connections.call)
  const forward = call.getMockImplementation()!
  let refuse = true
  call.mockImplementation(async (method, input, target) => {
    if (refuse && method === 'connection.configure') { refuse = false; throw new Error('Save not recorded') }
    return forward(method, input, target)
  })
  await fill('Connection name', 'Renamed Slack team'); await dom.click('[data-connection-save]')
  const waitForButton = async (label: string) => vi.waitFor(async () => {
    await act(async () => {})
    expect(dom.container.querySelector('[data-connection-save]')?.textContent).toBe(label)
  })
  await waitForButton('Check this save')
  await dom.click('[data-connection-save]')
  await waitForButton('Continue this save')
  await dom.click('[data-connection-save]')
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('Application saved.') }, { timeout: 5_000 })
  expect((await f.services.connections.inspect({ connectionId: 'exact-slack' })).connection!.config).toMatchObject({ label: 'Renamed Slack team', credentialRef: saved.credentialRef, adapterId: 'slack', application: { domain: 'slack.com', appId: 'T123:A123:B123' } })
  expect(f.store).not.toHaveBeenCalled(); expect(f.wire.calls).toHaveLength(0)
}, 20_000)

it('checks a lost manual bot removal receipt on the original Host without deleting another identity', async () => {
  const f = await fixture()
  const { credentialRef } = await f.services.secrets.store({ operationId: 'slack-delete-secret', secret: slackCredential })
  const { connection } = await f.services.connections.configure({ operationId: 'slack-delete-seed', expectedRevision: null, connection: {
    connectionId: 'remove-slack', adapterId: 'slack', application: { domain: 'slack.com', appId: 'T123:A123:B123' }, label: 'Slack to remove', enabled: false, credentialRef
  } })
  await f.services.connections.configure({ operationId: 'feishu-keep-seed', expectedRevision: null, connection: { ...feishuConfig, enabled: false, credentialRef } })
  const call = vi.mocked(api.connections.call)
  const forward = call.getMockImplementation()!
  call.mockImplementation(async (method, input, target) => {
    const result = await forward(method, input, target)
    if (method === 'connection.delete') throw new Error('Removal reply unavailable')
    return result
  })
  await mount(f)
  await dom.click('[data-connection="remove-slack"] button')
  await dom.click('[data-identity-remove]')
  const confirm = (label: string) => act(async () => document.querySelector<HTMLButtonElement>(`[data-confirm-label="${label}"]`)!.click())
  expect(document.querySelector('.connector-identity-removal__review')?.textContent).toContain('T123:A123:B123')
  expect(f.calls.filter(call => call.method === 'connection.delete')).toHaveLength(0)
  await confirm('Remove identity')
  await vi.waitFor(async () => { await act(async () => {}); expect(document.body.textContent).toContain('Removal result not confirmed') })
  await confirm('Check original removal')
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('Identity removed from AgentMux') })
  const deletion = f.calls.filter(call => call.method === 'connection.delete')
  expect(deletion).toEqual([{ method: 'connection.delete', target: f.hostingTarget, params: {
    connectionId: connection.config.connectionId, expectedRevision: connection.revision, operationId: expect.any(String)
  } }])
  expect(f.calls.filter(call => call.method === 'connection.delete.inspect')).toEqual([{ method: 'connection.delete.inspect', target: f.hostingTarget,
    params: { operationId: (deletion[0]!.params as { operationId: string }).operationId } }])
  expect((await f.services.connections.list()).connections.map(record => record.config.connectionId)).toEqual([feishuConfig.connectionId])
}, 20_000)
