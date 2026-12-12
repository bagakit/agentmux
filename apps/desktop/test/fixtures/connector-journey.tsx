import type { ConnectionAdapter } from '../../../../packages/connectors/src/connection-host'
import { settingsCatalog } from '../../src/renderer/src/components/settings/settings-modules'
import { act } from 'react'
import { join, resolve } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { roomProvisioningFixture, config, core } from '../../../../packages/connectors/test/fixtures/room-provisioning.js'
import { createConnectionServices } from '../../../../packages/connectors/src/connection-services.js'
import { registerConnectorIpc } from '../../src/main/connector-ipc.js'
import { api } from '../../src/renderer/src/lib/api'
import { unwrapSessionInputOperationResult } from '../../src/shared/session-input-result'
import type { ConnectionHostingTarget, SessionInputOperationResult } from '../../src/shared/contracts'
import { useAppStore } from '../../src/renderer/src/store'
import { createWorkbenchTab, addWorkbenchRegion } from '../../src/renderer/src/lib/workbench-tabs'
import { WorkspaceWorkbench } from '../../src/renderer/src/components/WorkspaceWorkbench'
import { SettingsNavigation } from '../../src/renderer/src/components/SettingsNavigation'
import { composerConfig, composerDOM, composerSession } from '../helpers/composer-dom-fixture'
import type { ConnectionConfig, ConnectionMethod, ConnectionParamsMap, ConnectionResultMap } from '@agentmux/core/connections'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../../packages/core/test/helpers/object-cli-rpc.js'
import { rpcOwnerFixture } from '../../../../packages/core/test/helpers/public-rpc-owner.js'
import { feishuConfig, feishuSdkTransport, botOpenId } from '../../../../packages/connectors/test/fixtures/feishu.js'
import { createPublicationConversationPort } from '../../../../packages/connectors/src/core-conversation-port.js'
import { defaultHttpInstance, type RoomReadWire } from '../../../../packages/connectors/test/fixtures/room-discovery.js'
import type { AgentExternalConversationAuthorityPort } from '@agentmux/core'

/** Original Renderer/IPC and Unix Core owners; hosting route, adapter and terminal I/O leaves are controlled. */
export function connectorJourneyFixture(options: { platform?: (request: RoomReadWire) => Promise<unknown>; publication?: boolean; ingress?: boolean; retired?: boolean; conversationAuthority?: AgentExternalConversationAuthorityPort; connection?: ConnectionConfig; adapter?(): ConnectionAdapter; additionalAdapters?(): ConnectionAdapter[] } = {}) {
  const dom = composerDOM(), settings = vi.fn()
  // Unmount can leave an original diagnosis or history read in flight. Keep its owner alive
  // until that request settles, before removing the private Session database.
  const pending = new Set<Promise<unknown>>()
  async function tracked<T>(request: Promise<T>): Promise<T> {
    pending.add(request)
    try { return await request } finally { pending.delete(request) }
  }
  let original: Awaited<ReturnType<typeof roomProvisioningFixture>>, services: Awaited<ReturnType<typeof createConnectionServices>>
  let server: InstanceType<typeof core.AgentMuxControlServer>, calls: { method: ConnectionMethod; input: unknown; result?: unknown }[]
  let forward: <M extends ConnectionMethod>(method: M, params: ConnectionParamsMap[M], target?: ConnectionHostingTarget) => Promise<ConnectionResultMap[M]>
  let platformCalls: RoomReadWire[], connectionConfig = config
  const hostingTarget = { hostId: 'local', runtimeId: 'controlled-connection-owner' }
  let rpc: Awaited<ReturnType<typeof core.connectAgentMuxRpc>>
  let ingressTransport: ReturnType<typeof feishuSdkTransport> | null = null
  beforeEach(async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    // Use the original startup/hydration owner to admit real UI intent persistence.
    localStorage.removeItem('agentmux-workbench-v1')
    vi.spyOn(api.config, 'get').mockResolvedValue(composerConfig)
    vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [], timelines: {}, recoveryCandidates: [] })
    await useAppStore.persist.rehydrate()
    const stopStartup = await useAppStore.getState().initialize(); stopStartup()
    const artifactDirectory = process.env['AGENTMUX_TEST_CONNECTOR_ARTIFACTS']
    original = await roomProvisioningFixture(options.retired === undefined ? {} : { retired: options.retired })
    if (options.ingress) {
      // The ordinary journey uses a retired history reader. Live ingress needs an original Core input owner.
      const OwnerClient = options.conversationAuthority ? class extends core.AgentMuxClient {
        constructor(input: ConstructorParameters<typeof core.AgentMuxClient>[0]) { super({ ...input, externalConversationAuthority: options.conversationAuthority! }) }
      } : core.AgentMuxClient
      const history = original, owner = await rpcOwnerFixture(['original-agent'], { ...core, AgentMuxClient: OwnerClient }, () => ({ providerId: 'claude', executorId: 'claude', nativeHandle: history.session.nativeHandle! }))
      const provider = (owner.client as unknown as { providers: { get(id: string): { planPromptInput(text: string): unknown } } }).providers.get('claude')
      vi.spyOn(provider, 'planPromptInput').mockImplementation(text => ({ kind: 'single-phase', data: text + '\r' }))
      original = { ...history, client: owner.client, session: (await owner.store.readMetadata('original-agent'))!, checkpoint: ref => owner.client.conversationCheckpoint(ref),
        async close() { await owner.close(); await history.close() } }
    }
    if (artifactDirectory) vi.stubEnv('AGENTMUX_TEST_CONNECTOR_ARTIFACTS', artifactDirectory)
    platformCalls = []; connectionConfig = options.connection ?? (options.platform ? feishuConfig : config)
    ingressTransport = options.ingress ? feishuSdkTransport() : null
    if (options.platform) vi.spyOn(defaultHttpInstance, 'request').mockImplementation(async input => {
      if (ingressTransport && input.url?.endsWith('/callback/ws/endpoint')) return await ingressTransport.request(input)
      if (ingressTransport && input.url?.endsWith('/bot/v3/info')) return { code: 0, bot: { open_id: botOpenId } }
      if (input.url?.includes('/auth/v3/')) return { code: 0, tenant_access_token: 'fixture-tenant-token', app_access_token: 'fixture-app-token', expire: 3600 }
      platformCalls.push({ url: input.url, method: input.method, params: input.params, data: input.data } as RoomReadWire)
      return await options.platform!(input as RoomReadWire)
    })
    vi.stubEnv('AGENTMUX_TEST_OBJECT_CLI', resolve('packages/core/bin/amux'))
    services = await createConnectionServices({ directory: join(original.root, 'ui-connections'), ...(options.platform && !options.additionalAdapters ? {} : { adapters: [options.adapter?.() ?? original.adapter, ...options.additionalAdapters?.() ?? []] }), bindings: { spatial: original.spatial, checkpoint: original.checkpoint, session: async ref => {
      if (ref.hostId !== 'local') return null
      const session = await original.client.readAgentSession(ref.agentSessionId)
      return session ? { hostId: 'local', agentSessionId: session.agentSessionId } : null
    } },
      ...(options.ingress ? { ingress: { core: hostId => hostId === 'local' ? original.client : undefined } } : {}),
      ...(options.publication ? { publication: createPublicationConversationPort(() => [{ hostId: 'local', client: original.client }]) } : {}) })
    const secret = await services.secrets.store({ operationId: 'ui-credential', secret: 'controlled-host-credential' })
    await services.connections.configure({ operationId: 'ui-configure', expectedRevision: null, connection: { ...connectionConfig, credentialRef: secret.credentialRef } })
    const socketPath = join(original.root, 'ui.sock')
    server = new core.AgentMuxControlServer({ socketPath, connections: services.connections, spatialState: original.spatial, coreClients: () => [{ hostId: 'local', client: original.client }] })
    await server.start()
    const handlers = new Map<string, (...args: any[]) => Promise<unknown>>()
    rpc = await core.connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
    const runtime: import('../../src/main/connection-host-ipc').ConnectionHostIpc = {
      connectionHostingTarget: async () => structuredClone(hostingTarget),
      callConnectionHost: async (target, method, params) => {
        if (JSON.stringify(target) !== JSON.stringify(hostingTarget)) throw Error('The original controlled connection transport does not own this target')
        return await rpc.call(method, params)
      },
      watchConnectionMetadata: async (_target, handlers) => rpc.subscribe('connection.metadata.watch', {}, handlers)
    }
    registerConnectorIpc({ handleWithEvent: (channel, handler) => { handlers.set(channel, handler) },  runtime, metadata: { publish() {}, observation() {} } })
    vi.spyOn(api.connections, 'hostingTarget').mockImplementation(hostId => runtime.connectionHostingTarget(hostId))
    calls = []; settings.mockReset()
    forward = async (method, params, target) => {
      const call: typeof calls[number] = { method, input: structuredClone(params) }; calls.push(call)
      const envelope = structuredClone(await tracked(handlers.get('connections:call')!({}, method, params, target))) as SessionInputOperationResult<ConnectionResultMap[typeof method]>
      const result = unwrapSessionInputOperationResult(envelope)
      call.result = result; return result
    }
    vi.spyOn(api.connections, 'call').mockImplementation(forward)
    vi.spyOn(api.connections, 'onMetadataChanged').mockImplementation(listener => services.onChannelMetadataChanged(listener))
    const session = { ...composerSession(original.session.agentSessionId, 'claude'), workspacePath: original.root, nativeHandle: original.session.nativeHandle!, label: 'Original Mote Agent' }
    let tab = createWorkbenchTab('ui-tab', { kind: 'agent', phase: 'attached', workspaceId: 'workspace', regionId: 'original-region', sessionId: session.id })
    tab = addWorkbenchRegion(tab, 'original-region', 'right', { kind: 'agent', phase: 'attached', workspaceId: 'workspace', regionId: 'other-region', sessionId: session.id })
    useAppStore.setState({ loading: false, config: { ...composerConfig, workspaces: [{ ...composerConfig.workspaces[0]!, path: original.root }] }, sessions: [session],
      tabs: { [tab.id]: tab }, layouts: { workspace: createWorkspaceLayout('ui-group', [tab.id]) }, activeWorkspaceId: 'workspace', mainSurface: 'workbench', viewModes: { [session.id]: 'terminal' },
      agentComposerDrafts: { [session.id]: 'Keep the original draft 中' }, connectorRoomIntents: {}, connectorRoomDrafts: {}, agentNames: {}, agentSteerQueues: {}, agentSteerInFlight: {}, timelines: {} })
    vi.spyOn(api.sessions, 'historyPage').mockImplementation(async (reference, options) => tracked(original.client.sessionHistoryPage(reference.agentSessionId, options)))
    vi.spyOn(api.sessions, 'notifyInputOccupation').mockResolvedValue(undefined)
  })
  afterEach(async () => {
    if (calls?.length) {
      const test = expect.getState().currentTestName!, directory = resolve(process.env['AGENTMUX_TEST_CONNECTOR_ARTIFACTS'] ?? '.bagakit/feature-tracker/features/f-2wr8fmvnv/artifacts/T-013-relationship-consumers')
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, createHash('sha256').update(test).digest('hex').slice(0, 12) + '.json'), JSON.stringify({
        test, scope: 'Mounted original Workbench/menu/Composer through registered IPC handlers and public Core/Unix owners. Hosting identity/routing, adapter I/O and terminal rendering are controlled; no RuntimeController, installed App, platform or provider qualification.',
        publicCalls: calls, platformBoundary: options.platform ? 'Original default adapter registry and official SDK; HTTP I/O only is controlled.' : 'Controlled room adapter.', platformCalls,
        originalRoomRequests: original.create.mock.calls.map(call => call[0]), originalMemberRequests: original.addMembers.mock.calls.map(call => call[0]),
        retainedClientIntents: useAppStore.getState().connectorRoomIntents, originalDraft: useAppStore.getState().agentComposerDrafts['original-agent']
      }, null, 2) + '\n')
    }
    await dom.render(null)
    while (pending.size) await Promise.allSettled([...pending])
    await rpc?.dispose()
    await server?.stop()
    await services?.close()
    await original?.close()
    vi.unstubAllEnvs()
  })
  async function mount() { await dom.render(<SettingsNavigation.Provider value={{ open: settings, openToolkit: () => {}, openHost: () => {}, openChannel: settings, channelPresentation: settingsCatalog.channelPresentation, channelEntries: settingsCatalog.channelEntries, openMoteConnection: settings, chooseAgent: () => {} }}><WorkspaceWorkbench workspaceId="workspace" /></SettingsNavigation.Provider>) }
  async function journey(mode: 'create' | 'existing' | 'details', regionId = 'original-region', context = false) {
    const trigger = document.querySelector<HTMLElement>('[data-workbench-region-id="' + regionId + '"] .agent-region-header__more')
    expect(trigger, 'original Agent More trigger').not.toBeNull()
    await act(async () => {
      if (context) document.querySelector('[data-workbench-region-id="' + regionId + '"]')!.dispatchEvent(new MouseEvent('contextmenu', { button: 2, clientX: 24, clientY: 24, bubbles: true, cancelable: true }))
      else { trigger!.focus(); trigger!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) }
    })
    const label = mode === 'details' ? 'Shared group details' : 'Connect group…'
    const connections = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent?.trim() === 'Connections' && node.hasAttribute('aria-haspopup'))
    if (connections) await act(async () => { connections.focus(); connections.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
    let item: HTMLElement | undefined
    await vi.waitFor(async () => { await act(async () => {}); item = [...document.querySelectorAll<HTMLElement>('[data-connector-menu-group] [role="menuitem"]')].find(node => node.textContent?.trim() === label); expect(item, 'actual ' + label + ' action').toBeDefined() }, { timeout: 6000 })
    await act(async () => item!.click())
    await vi.waitFor(async () => { await act(async () => {}); expect(document.querySelector('[role="dialog"]')).not.toBeNull() })
    await vi.waitFor(async () => { await act(async () => {}); expect(document.querySelector<HTMLElement>('[aria-label="Group application"]')?.dataset.value, document.querySelector('[role="dialog"]')?.textContent).toBe(connectionConfig.connectionId) }, { timeout: 6000 })
    const modeChoice = document.querySelector<HTMLButtonElement>(`button[aria-pressed][aria-label="${mode === 'create' ? 'New group' : 'Existing group'}"]`)
    if (mode !== 'details' && modeChoice) await act(async () => { modeChoice.focus(); modeChoice.click() })
  }
  async function fill(label: string, value: string) {
    const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>('[aria-label="' + label + '"]')!
    expect(input).not.toBeNull()
    const folded: HTMLDetailsElement[] = []
    for (let parent = input.parentElement; parent; parent = parent.parentElement) if (parent instanceof HTMLDetailsElement && !parent.open) folded.push(parent)
    for (const details of folded.reverse()) { await act(async () => details.querySelector('summary')!.click()); expect(details.open).toBe(true) }
    await act(async () => { Object.getOwnPropertyDescriptor(input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) })
  }
  async function button(label: string) {
    let item: HTMLButtonElement | undefined
    await vi.waitFor(async () => { await act(async () => {}); item = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(node => node.textContent?.trim() === label); expect(item, label).toBeDefined(); expect(item!.disabled, label + ' is an eligible original action').toBe(false) }, { timeout: 6000 })
    const folded: HTMLDetailsElement[] = []
    for (let parent = item!.parentElement; parent; parent = parent.parentElement) if (parent instanceof HTMLDetailsElement && !parent.open) folded.push(parent)
    for (const details of folded.reverse()) { await act(async () => details.querySelector('summary')!.click()); expect(details.open).toBe(true) }
    await act(async () => item!.click())
  }
  async function cli(args: string[]) {
    const output = await runCompiledObjectCli(['--endpoint', 'unix:' + server.path, 'connection', ...args], objectCliEnvironment(original.root))
    expect(output.code, output.stdout + output.stderr).toBe(0)
    return JSON.parse(output.stdout).result
  }
  return { dom, mount, hostingTarget, journey, fill, button, cli, settings, get config() { return connectionConfig }, get platformCalls() { return platformCalls }, get ingressTransport() { return ingressTransport }, get original() { return original }, get services() { return services }, get calls() { return calls }, get forward() { return forward }, get session() { return useAppStore.getState().sessions[0]! } }
}
