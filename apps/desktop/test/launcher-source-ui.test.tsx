// @vitest-environment happy-dom
import { symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => <div data-original-warm-terminal /> }))
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { SourceAgentTargetSetup } from '../src/renderer/src/components/SourceAgentTargetSetup'
import { ClusterQuickSettingsPane } from '../src/renderer/src/components/settings/quick/ClusterQuickSettingsPane'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { createWorkspaceLayout } from '@agentmux/layout'
import { projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { useAppStore } from '../src/renderer/src/store'
import * as storeModule from '../src/renderer/src/store'
import * as launcherState from '../src/renderer/src/lib/launcher-state'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { mountedAgentOpenInput, mountedAgentOpenKey, mountedOperationKey } from '../src/renderer/src/lib/space-mount-launch'
import { ordinarySourceLauncherRequests, projectedLaunchFailure } from '../src/renderer/src/lib/source-launcher-request'
import { originalSourceLauncherRegionId, originalSourceLauncherTabId, originalSourceRegionProjectionId } from '../src/renderer/src/lib/original-space-navigation'
import { mountedRegistrationKey, type MountedSpaceRegion } from '../src/renderer/src/lib/space-mount-view'
import { api } from '../src/renderer/src/lib/api'
import { spaceMountFixture, spaceMountTransport } from './helpers/space-mount-fixture'
import { createHostRouteInventoryFixture } from '../../../packages/core/test/helpers/host-route-inventory-fixture'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import type { AgentMuxRpcMethod, AgentMuxRpcParams, AgentMuxRpcResult } from '@agentmux/core'
import type { AgentMuxHostedForwardRpc } from '../../../packages/core/src/hosted-client-contract'
import type { LauncherSourceExecution } from '../src/renderer/src/lib/launcher-source'
import type { SpaceMountMethods } from '../src/shared/space-mount'

const dom = composerDOM(), cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks() })
const project = { id: 'original-A-project', hostId: 'source-B', name: 'Original project', path: '/original/project', kind: 'folder' as const }
const sourceHost = { id: 'source-B', kind: 'ssh' as const, label: 'Project device B', hostname: 'private-original.invalid' }
const button = (label: string) => [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)!

it('Remote preparation hands the original confirmed Source selection to its real Launcher draft without creating an Agent', async () => {
  const f = await spaceMountFixture(cleanup), b = f.cores[1]!, closed = vi.fn(), calls: string[] = []
  const config = { ...composerConfig, hosts: [...composerConfig.hosts, { ...sourceHost, id: b.id }], workspaces: [{ ...project, hostId: b.id }] }
  const tab = createWorkbenchTab('prepared-tab', { kind: 'launcher', regionId: 'prepared-slot', workspaceId: project.id })
  // This original local Launcher metadata port opens a retained tab; all Source
  // reads/registration below cross the actual trusted Main and original B owner.
  const openLauncher = vi.fn().mockReturnValue(tab.id)
  useAppStore.setState({ config, sessions: [], agentNames: {}, activeWorkspaceId: project.id, mountedSpaceInputs: {}, tabs: { [tab.id]: tab }, openLauncher })
  useLauncherState.setState({ drafts: { 'region:prepared-slot': { browser: 'Retained browser draft', note: 'Retained note draft' } }, sections: {}, executors: {} })
  vi.spyOn(api.spaceMounts, 'call').mockImplementation((method, input, signal) => { calls.push(method); return f.api.call(method, input, signal) })
  vi.spyOn(storeModule, 'checkpointMountedSpaceInputs').mockResolvedValue(undefined)
  await dom.render(<ClusterQuickSettingsPane config={config} active onClose={closed} onNavigate={vi.fn()}
    navigationRequest={{ section: 'remote-execution', field: 'prepare' }} />)
  await vi.waitFor(async () => { await act(async () => {}); expect(button('Open in Launcher').disabled).toBe(false) })
  await act(async () => button('Open in Launcher').click())
  await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce())
  expect(openLauncher).toHaveBeenCalledOnce()
  const selection = openLauncher.mock.calls[0]![0]
  expect(selection).toMatchObject({ workspaceId: project.id, reveal: true, initialExecution: { source: { target: { hostId: b.id, reference: { runtimeId: b.identity.runtimeId } }, agentTarget: { hostId: 'local', runtimeId: b.identity.runtimeId } } } })
  expect(useLauncherState.getState().drafts['region:prepared-slot']).toEqual({ browser: 'Retained browser draft', note: 'Retained note draft', sourceExecution: selection.initialExecution.source })
  expect(calls.filter(method => method === 'register')).toHaveLength(1); expect(calls).not.toContain('open')
  expect((await b.store.read())?.graph.regions).toHaveLength(0)
})

it('explicit ordinary preparation reads the original Source catalogue and registers only its exact project through actual Main without starting an Agent', async () => {
  const f = await spaceMountFixture(cleanup), b = f.cores[1]!, selected = vi.fn()
  let releaseChoices!: () => void
  b.hostChoiceReads.wait = new Promise<void>(resolve => { releaseChoices = resolve })
  try {
  const config = { ...composerConfig, hosts: [composerConfig.hosts[0]!, { ...sourceHost, id: b.id }], workspaces: [{ ...project, hostId: b.id }] }
  useAppStore.setState({ config, mountedSpaceInputs: {} })
  const calls: string[] = []
  vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (method, input, signal) => { calls.push(method); return await f.api.call(method, input, signal) })
  const checkpoint = vi.spyOn(storeModule, 'checkpointMountedSpaceInputs').mockResolvedValue(undefined)
  await dom.render(<SourceAgentTargetSetup config={config} fixedResourceWorkspaceId={project.id} active actionLabel="Apply" onApply={selected} />)
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('Update AgentMux Core') })
  await vi.waitFor(async () => { await act(async () => {}); expect(button('Apply').disabled).toBe(false) })
  await dom.click('[aria-label="Agent runs on"]')
  const deviceChoices = document.querySelector('[role="listbox"][aria-label="Agent runs on"]')!
  expect(deviceChoices.textContent).not.toContain('Reading this project device')
  expect(deviceChoices.textContent).toContain('Project device')
  await act(async () => deviceChoices.querySelector<HTMLElement>('[role="option"][data-value=\'["host","local"]\']')!.click())
  expect(calls).not.toContain('register'); expect(await b.store.read()).toBeNull()
  await act(async () => button('Apply').click())
  await vi.waitFor(() => expect(selected).toHaveBeenCalledOnce())
  expect(selected.mock.calls[0]![0]).toMatchObject({ resourceWorkspaceId: project.id, agentWorkspaceId: null,
    source: { target: { hostId: b.id, reference: { runtimeId: b.identity.runtimeId } }, agentTarget: { hostId: 'local', runtimeId: b.identity.runtimeId } } })
  expect(checkpoint).toHaveBeenCalledOnce(); expect(calls.filter(method => method === 'register')).toHaveLength(1)
  expect(calls).not.toContain('open'); expect((await b.store.read())?.graph.regions).toHaveLength(0)
  expect(await f.cores[0]!.store.read()).toBeNull()
  expect(b.hostChoiceReads.calls).toBe(1)
  } finally { releaseChoices() }
})

it('applies the project device for a retained Folder registration with multiple original Zones', async () => {
  const f = await spaceMountFixture(cleanup), local = f.cores[0]!, selected = vi.fn()
  const localProject = { ...project, hostId: local.id }
  const config = { ...composerConfig, workspaces: [localProject] }
  const registration = { runtimeId: local.identity.runtimeId, workspaceId: local.workspace.id,
    expectedResource: { hostId: local.workspace.hostId, workspacePath: local.workspace.path, projectRootPath: local.workspace.path } }
  const saved = await f.api.call('register', { hostId: local.id, registration })
  const state = (await local.store.read())!
  const zone = { ...state.graph.zones[0]!, zoneId: 'original-other-zone' }
  await local.store.commit({ expectedRevision: state.revision, graph: { ...state.graph,
    zones: [...state.graph.zones, zone], bindings: [...state.graph.bindings, { spaceId: saved.reference.spaceId, zoneId: zone.zoneId }] } })
  const before = await local.store.read()
  const input = { kind: 'folder-registration' as const, hostId: local.id, registration, submitted: true }
  useAppStore.setState({ config, mountedSpaceInputs: { [mountedRegistrationKey(input)]: input } })
  const calls = vi.spyOn(api.spaceMounts, 'call').mockImplementation((method, params, signal) => f.api.call(method, params, signal))
  await dom.render(<SourceAgentTargetSetup config={config} fixedResourceWorkspaceId={project.id} active actionLabel="Apply" onApply={selected}
    initialSelection={{ resourceWorkspaceId: project.id, agentWorkspaceId: null, source: {
      project: localProject,
      target: { hostId: local.id, reference: saved.reference, zoneId: saved.zoneId, workspaceId: saved.workspaceId },
      agentTarget: { hostId: 'local-original-remote', runtimeId: 'local-remote-runtime' }
    } }} />)
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(calls.mock.calls.some(([method]) => method === 'resources')).toBe(true)
    expect(dom.container.textContent).not.toContain('Reading launch support…')
  })
  await dom.click('[aria-label="Agent runs on"]')
  const projectDevice = document.querySelector<HTMLElement>('[role="option"][data-value=\'["host","local"]\']')!
  expect(projectDevice.getAttribute('aria-selected')).toBe('false')
  await act(async () => projectDevice.click())
  await vi.waitFor(async () => { await act(async () => {}); expect(button('Apply').disabled).toBe(false) })
  await act(async () => button('Apply').click())
  await vi.waitFor(async () => { await act(async () => {}); expect(selected).toHaveBeenCalledOnce() })
  expect(selected.mock.calls[0]![0]).toMatchObject({ source: {
    target: { hostId: local.id, reference: saved.reference, zoneId: saved.zoneId, workspaceId: saved.workspaceId },
    agentTarget: { hostId: 'local', runtimeId: local.identity.runtimeId }
  } })
  expect(calls.mock.calls.map(([method]) => method)).toContain('inspectRegistration')
  expect(calls.mock.calls.map(([method]) => method)).not.toContain('register')
  expect(await local.store.read()).toEqual(before)
})

async function routedLauncher(catalogue?: Promise<void>, explicit = true, observation?: { availability: 'missing' | 'check-failed'; cause: { code: string; message: string } }, withoutConfiguration = false,
  options: { roster?: number; afterMount?(): Promise<void>; waitForSelection?: boolean; emptyInventory?: boolean; missingCommand?: boolean; profiles?: boolean; check?: (id: string | undefined) => Promise<void>; launchFailure?: boolean } = {}) {
  const route = await createHostRouteInventoryFixture(cleanup as Array<() => Promise<void>>)
  const command = join(route.original.root, 'launcher-command')
  if (!withoutConfiguration) {
    const initial = (await route.original.client.listHostExecutors({ executorId: 'same-executor' })).executors[0]!
    if (!options.missingCommand) await symlink(process.execPath, command)
    await route.original.client.configureHostExecutor({ executorId: 'same-executor', expectedRevision: initial.configRevision,
      config: { providerId: initial.providerId, label: initial.label, command, args: [], env: {}, injectAgentMuxGuide: false,
        ...(options.profiles ? { rotation: { strategy: 'priority' as const, fallback: true, profiles: [{ id: 'west', label: 'West' }] } } : {}) } })
    for (let index = 0; index < (options.roster ?? 0); index++) {
      await route.original.client.configureHostExecutor({ executorId: 'choice-' + index,
        config: { providerId: initial.providerId, label: 'Configuration ' + index,
          command: index % 2 ? join(route.original.root, 'unconfigured-command') : process.execPath, args: [], env: {}, injectAgentMuxGuide: false } })
    }
    route.inventory.mockClear()
  }
  if (withoutConfiguration) {
    const registered = (await route.original.client.listHostExecutors()).executors.find(item => item.executorId === 'same-executor')!
    await route.original.client.removeHostExecutor({ executorId: registered.executorId, expectedRegistrationRevision: registered.registrationRevision! })
  }
  const source: LauncherSourceExecution = { project: { id: project.id, hostId: project.hostId, path: project.path },
    target: { hostId: project.hostId, reference: { runtimeId: route.b.identity.runtimeId, spaceId: 'original-space-B' }, workspaceId: 'B-project', zoneId: 'B-zone' },
    agentTarget: { hostId: 'collision', runtimeId: route.d.identity.runtimeId, adoptedRoute: route.route }, ...(explicit ? { executorId: 'same-executor' } : {}) }
  let supported = true
  let inspected: SpaceMountMethods['open']['result'] | undefined
  const opens: SpaceMountMethods['open']['input']['request'][] = [], methods: Array<{ method: string; params: unknown }> = []
  async function dispatch(method: AgentMuxRpcMethod, params: AgentMuxRpcParams<AgentMuxRpcMethod>, context?: Parameters<AgentMuxHostedForwardRpc>[2]): Promise<AgentMuxRpcResult<AgentMuxRpcMethod>> {
    methods.push({ method, params })
    // Only original Source identity/describe and final creation are controlled leaves.
    // D Provider options and selected inventory cross the real signed four-Core route.
    if (method === 'runtime.owner.identity') return { owner: { runtimeId: route.b.identity.runtimeId, ownerInstanceId: 'B-original-instance', protocolVersion: 2, processId: process.pid, ctxmux: null, availability: 'connected' } }
    if (method === 'agent.open.describe') return { source: { runtimeId: route.b.identity.runtimeId, ownerInstanceId: 'B-original-instance' }, contracts: { ordinaryLaunch: supported ? { revision: 1, destination: 'source-zone-background' } : null, externalAssociation: null, takeover: null } }
    if (method === 'agent.open') {
      const request = params as AgentMuxRpcParams<'agent.open'>; if (!request.operationId) throw Error('The original request must carry its operation.'); opens.push(request)
      return { operationId: request.operationId, outcome: 'unknown', from: null, to: null, agent: null, resource: null,
        save: { layoutApplied: false, clientStateWritten: false, storageFlushRequested: false, diskDurability: 'unconfirmed', reason: null }, issues: options.launchFailure
          ? [{ step: 'creation', code: 'AGENT_NOT_FOUND', message: 'The original command could not be started.' },
            { step: 'observation', code: 'AGENT_CREATION_UNKNOWN', message: 'There is no confirmed Session.' }] : [] }
    }
    if (method === 'space.inspect') { const input = params as AgentMuxRpcParams<'space.inspect'>; if (!('operationId' in input.target)) throw Error('Only the original operation is inspected.'); return { request: inspected ? { known: true, operationId: input.target.operationId, report: inspected } : { known: false, operationId: input.target.operationId } } }
    if (method === 'route.executors' && !(params as AgentMuxRpcParams<'route.executors'>).executorId) await catalogue
    if (method === 'route.executors' && options.check && (params as AgentMuxRpcParams<'route.executors'>).refresh) {
      // Delay delivery only after the real Host has checked the command.
      const result = await route.rpc.call('route.executors', params as AgentMuxRpcParams<'route.executors'>, context)
      await options.check((params as AgentMuxRpcParams<'route.executors'>).executorId)
      return result
    }
    if (method === 'route.executors' && options.emptyInventory) {
      const reply = await route.rpc.call('route.executors', params as AgentMuxRpcParams<'route.executors'>, context)
      return { ...reply, inventory: { ...reply.inventory, executors: [] } }
    }
    if (method === 'route.executors' && observation) {
      const reply = await route.rpc.call('route.executors', params as AgentMuxRpcParams<'route.executors'>, context)
      return { ...reply, inventory: { ...reply.inventory, executors: reply.inventory.executors.map(item => item.executorId === 'same-executor' ? { ...item, ...observation } : item) } }
    }
    return await route.rpc.call(method, params, context)
  }
  const forwardRpc: AgentMuxHostedForwardRpc = async <M extends AgentMuxRpcMethod>(method: M, params: AgentMuxRpcParams<M>, context?: Parameters<AgentMuxHostedForwardRpc>[2]) => await dispatch(method, params, context) as AgentMuxRpcResult<M>
  const transport = spaceMountTransport(cleanup, [{ id: project.hostId, carrier: { forwardRpc, subscribeRpc: route.rpc.subscribe.bind(route.rpc) } }])
  vi.spyOn(api.spaceMounts, 'call').mockImplementation((method, input, signal) => transport.api.call(method, input, signal))
  const checkpoint = vi.spyOn(storeModule, 'checkpointMountedSpaceInputs').mockResolvedValue(undefined)
  const localLaunch = vi.fn(), detect = vi.fn(), tab = createWorkbenchTab('original-tab', { kind: 'launcher', regionId: 'original-slot', workspaceId: project.id })
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, sourceHost], workspaces: [project] }, tabs: { [tab.id]: tab },
    layouts: { [project.id]: createWorkspaceLayout('group', [tab.id]) }, activeWorkspaceId: project.id, workbenchSpaceSelection: null, mountedSpaceInputs: {},
    agentComposerDrafts: { 'original-slot': '  original task\n' }, launcherNameDrafts: { 'original-slot': { agentName: 'Agent name', tabName: 'Tab name' } },
    launcherOptionDrafts: { 'original-slot': { claude: { 'original-unknown-option': 'retain-exact-value' } } }, agentComposerNotes: { 'original-slot': '  separate note\n' },
    launchAgent: localLaunch, detectExecutors: detect, prewarmTerminal: vi.fn(), sessions: [] })
  useLauncherState.setState({ drafts: { 'region:original-slot': { browser: '', note: '', sourceExecution: source } }, sections: {}, executors: {} })
  await dom.render(<NewTabSurface tabId={tab.id} regionId="original-slot" tabGroupId="group" />)
  await options.afterMount?.()
  if (withoutConfiguration) await vi.waitFor(() => expect(dom.container.textContent).toContain('Other Executors'))
  if (options.waitForSelection !== false) await vi.waitFor(async () => {
    await act(async () => {})
    const missing = observation?.availability === 'missing' || options.missingCommand === true
    expect(button('Launch').disabled).toBe(withoutConfiguration || missing)
    if (missing) expect(dom.container.querySelector('.source-availability[data-missing]')).not.toBeNull()
    if (!withoutConfiguration && !options.check) {
      expect(methods.some(m => m.method === 'route.executors' && (m.params as { refresh?: boolean }).refresh)).toBe(true)
      expect(dom.container.querySelector('.source-availability')?.textContent ?? '').not.toContain('Checking ')
    }
  }, { timeout: 5000 })
  return { route, source, command, opens, methods, localLaunch, detect, checkpoint, unsupported: () => { supported = false }, inspect: (value: typeof inspected) => { inspected = value } }
}

function submitKey(element: Element, mac: boolean) {
  const event = new KeyboardEvent('keydown', { key: 'Enter', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true })
  element.dispatchEvent(event)
  return event.defaultPrevented
}

it.each([true, false])('submits the selected configuration only from the prompt with the platform shortcut (Mac %s)', async mac => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(mac ? 'Mac' : 'Linux')
  const f = await routedLauncher()
  const prompt = dom.container.querySelector('[aria-label="Original Space task draft"]')!
  await act(async () => {
    submitKey(button('Launch'), mac)
    submitKey(prompt, !mac)
  })
  expect(f.opens).toHaveLength(0)
  await act(async () => { expect(submitKey(prompt, mac)).toBe(true) })
  await vi.waitFor(() => expect(f.opens).toHaveLength(1))
  expect(f.opens[0]?.content).toMatchObject({ executorId: 'same-executor', agentTarget: f.source.agentTarget,
    launchOptions: { 'original-unknown-option': 'retain-exact-value' } })
  const key = mountedOperationKey(f.source.target, f.opens[0]!.operationId!)
  expect(mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, key)?.origin?.names)
    .toEqual({ agentName: 'Agent name', tabName: 'Tab name' })
  expect(f.localLaunch).not.toHaveBeenCalled()
})

it.each(['original', 'unbound', 'moved'])('checks the %s directory Topic before dispatch through the registered project device', async condition => {
  const fixture = await routedLauncher()
  const { reference, workspaceId } = fixture.source.target
  const topicId = '23456789ABCD', zoneId = projectTopicZoneId(topicId)
  const projectTopic = { topicId, title: 'Original work' }
  const spaceId = reference.spaceId
  const zone = { kind: 'directory' as const, directoryPath: project.path, hostId: project.hostId, branch: null, projectTopic }
  const original = useAppStore.getState().tabs['original-tab']!
  await act(async () => useAppStore.setState({ tabs: { [original.id]: { ...original, space: { spaceId, zoneId } } },
    spaceZoneBindings: { [zoneId]: { workspaceId: project.id, resource: zone, spaceId, relations: { [spaceId]: true } } } }))
  const transport = vi.mocked(api.spaceMounts.call)
  const call = transport.getMockImplementation()!
  let observed = false
  transport.mockImplementation((method, input, signal) => {
    if (method !== 'snapshot') return call(method, input, signal)
    observed = true
    return Promise.resolve({ reference, source: { runtimeId: reference.runtimeId, ownerInstanceId: 'original' }, revision: 1,
      scope: { space: { spaceId, hostId: 'local', name: 'Original', kind: 'folder', projectId: spaceId, directoryPath: project.path },
        zones: [{ ...zone, workspaceId, zoneId, hostId: 'local', directoryPath: condition === 'moved' ? project.path + '/other' : project.path }],
        bindings: condition === 'unbound' ? [] : [{ zoneId, spaceId }], tabs: [], regions: [] } }) as never
  })
  await act(async () => button('Launch').click())
  await vi.waitFor(() => expect(observed || fixture.opens.length > 0).toBe(true))
  if (condition === 'original') {
    await vi.waitFor(() => expect(fixture.opens).toHaveLength(1))
    expect(fixture.opens[0]?.destination).toEqual({ spaceId, zoneId, newTab: true })
    const key = mountedOperationKey(fixture.source.target, fixture.opens[0]!.operationId!)
    expect(mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, key)?.target.zoneId).toBe(zoneId)
  } else {
    expect(fixture.opens).toHaveLength(0)
    expect(observed).toBe(true)
    expect(useAppStore.getState().agentComposerDrafts['original-slot']).toBe('  original task\n')
    expect(fixture.localLaunch).not.toHaveBeenCalled()
  }
})

it('clicking Terminal from the routed Launcher sends only the project device its original directory', async () => {
  const f = await routedLauncher()
  vi.spyOn(launcherState, 'initializeLauncherState').mockResolvedValue()
  vi.spyOn(launcherState, 'checkpointLauncherState').mockResolvedValue()
  const local = vi.fn()
  useAppStore.setState({ promoteWarmTerminal: local })
  const transport = vi.mocked(api.spaceMounts.call)
  transport.mockClear()
  transport.mockRejectedValueOnce(Error('Project disconnected'))
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[aria-label="Open Terminal"]')!.click())
  await vi.waitFor(() => expect(transport).toHaveBeenCalledWith('projectTerminal',
    expect.objectContaining({ ...f.source.target, workspacePath: project.path })))
  expect(local).not.toHaveBeenCalled()
  expect(useAppStore.getState().prewarmTerminal).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts['original-slot']).toBe('  original task\n')
  expect(f.opens).toHaveLength(0)
})

it('checks only the chosen command on D and recovers after it is installed without sending anything', async () => {
  const f = await routedLauncher(undefined, true, undefined, false, { missingCommand: true })
  const notice = dom.container.querySelector('.source-availability')!
  expect(notice.textContent).toContain('couldn’t find the command')
  expect(notice.textContent).toContain('runtime-D original')
  expect(button('Launch').disabled).toBe(true)
  await act(async () => button('Launch').click())
  await act(async () => {
    const prompt = dom.container.querySelector('[aria-label="Original Space task draft"]')!
    submitKey(prompt, navigator.userAgent.includes('Mac'))
  })
  expect(f.opens).toHaveLength(0)
  await symlink(process.execPath, f.command)
  await act(async () => notice.querySelector('button')!.click())
  await vi.waitFor(() => expect(button('Launch').disabled).toBe(false))
  expect(dom.container.querySelector('.source-availability')).toBeNull()
  expect(f.route.inventory.mock.calls.filter(([i]) => i?.refresh).map(([i]) => i?.executorId)).toEqual(['same-executor', 'same-executor'])
  expect(f.route.inventory.mock.calls.filter(([i]) => !i?.executorId)).toHaveLength(1)
  expect(f.opens).toHaveLength(0)
  expect(f.route.native).not.toHaveBeenCalled()
  expect(dom.draft('original-slot')).toBe('  original task\n')
})

it('keeps Source check errors until the original Host confirms that profiles are checked at launch', async () => {
  const check = vi.fn(async () => {}).mockRejectedValueOnce(Error('PROBE_TIMEOUT'))
  const f = await routedLauncher(undefined, true, undefined, false, { profiles: true, check })
  const notice = () => dom.container.querySelector('.source-availability')
  await vi.waitFor(() => expect(notice()?.textContent).toContain('PROBE_TIMEOUT'))
  await act(async () => notice()!.querySelector('button')!.click())
  await vi.waitFor(() => expect(notice()).toBeNull())
  expect(check.mock.calls).toEqual([['same-executor'], ['same-executor']])
  expect(button('Launch').disabled).toBe(false)
  expect(dom.draft('original-slot')).toBe('  original task\n')
  expect(f.opens).toHaveLength(0)
})

it('a failed optional command probe keeps launch and original error details separate from connection status', async () => {
  const f = await routedLauncher(undefined, true, undefined, false, { check: async () => { throw Error('PROBE_TIMEOUT') }, launchFailure: true })
  await vi.waitFor(() => expect(dom.container.querySelector('.source-availability')?.textContent).toContain('PROBE_TIMEOUT'))
  await act(async () => button('Launch').click())
  await vi.waitFor(() => expect(dom.container.querySelector('.source-launch-feedback__status')?.textContent).toContain('Original Agent failed to start'))
  expect(dom.container.querySelector('.source-launch-feedback__status')?.textContent).toContain('original command')
  expect(dom.container.querySelector('[aria-label="Source observation issues"]')?.textContent).toContain('AGENT_CREATION_UNKNOWN')
  await act(async () => button('Check original status').click())
  await vi.waitFor(() => expect(f.methods.some(item => item.method === 'space.inspect')).toBe(true))
  expect(f.opens).toHaveLength(1)
  expect(dom.draft('original-slot')).toBe('  original task\n')
  const original = f.opens[0]!
  expect(dom.container.textContent).toContain('Launch new task uses runtime-D original')
  await act(async () => {
    useAppStore.getState().setAgentComposerDraft('original-slot', 'A different task')
    useLauncherState.getState().setSourceExecution('region:original-slot', { ...f.source, executorId: 'codex' })
  })
  await vi.waitFor(() => expect(button('Launch new task').disabled).toBe(false))
  expect(dom.container.textContent).toContain('and the draft below.')
  await act(async () => button('Launch new task').click())
  await vi.waitFor(() => expect(f.opens).toHaveLength(2))
  expect(f.opens[1]!.operationId).not.toEqual(original.operationId)
  expect(f.opens[1]!.content).toMatchObject({ executorId: 'codex', prompt: 'A different task' })
  const oldSlot = mountedOperationKey(f.source.target, f.opens[0]!.operationId!)
  expect(mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, oldSlot)?.request).toEqual(original)
  await act(async () => button('Continue original task').click())
  await vi.waitFor(() => expect(f.opens).toHaveLength(3))
  expect(f.opens[2]).toEqual(original)
  expect(dom.draft('original-slot')).toBe('A different task')
})

it.each([0, 1000])('only the exact failed Tab can read a launch failure among %i unrelated requests', count => {
  const reference = { runtimeId: 'source', spaceId: 'space' }, operationId = 'rejected'
  const target = { hostId: 'host', reference, workspaceId: 'workspace', zoneId: 'zone' }
  const regionId = originalSourceRegionProjectionId(target, originalSourceLauncherRegionId)
  const tab = { tabId: 'tab', name: null, zoneId: target.zoneId, workspaceId: target.workspaceId, regionIds: ['region'] }
  const member: MountedSpaceRegion = { key: 'member', reference, tab, zone: undefined, region: {
    regionId: 'region', tabId: tab.tabId, kind: 'agent', runId: null, agentSessionId: 'reserved', creationOperationId: operationId,
    execution: { hostId: 'local', cwd: '/project' } } }
  const failure = { step: 'creation', code: 'AGENT_NOT_FOUND', message: 'Earlier command unavailable' }
  for (const slot of [{ kind: 'region', tabId: originalSourceLauncherTabId(target), regionId },
    { kind: 'new-work', zoneId: target.zoneId, launcherId: 'region:' + regionId }] as const) {
    const key = mountedAgentOpenKey(target, slot), reads: string[] = []
    const destination = { spaceId: reference.spaceId, zoneId: target.zoneId, newTab: true }
    const request = { operationId, content: { kind: 'new-agent', executorId: 'original' }, destination, focus: false }
    const receipt = { operationId, outcome: 'unknown', agent: null, issues: [failure],
      to: { ...destination, workspaceId: target.workspaceId, tabId: tab.tabId, regionId: member.region.regionId } }
    const data = { ...Object.fromEntries(Array.from({ length: count }, (_, index) => [index, { request }])),
      [key]: { kind: 'agent-open', target, slot, request, submitted: true, receipt } }
    const inputs = new Proxy(data, { get(object, property, receiver) {
      reads.push(String(property))
      return Reflect.get(object, property, receiver)
    }, ownKeys() { throw Error('Do not enumerate unrelated private drafts') } })
    expect(projectedLaunchFailure(inputs, target, member)).toEqual({ issue: failure, slot })
    expect(reads).toHaveLength(slot.kind === 'region' ? 2 : 3)
    const addressed = mountedOperationKey(target, operationId)
    const original = data[key]
    const exact = new Proxy({ [addressed]: original }, {
      get(object, property, receiver) {
        expect(property).toBe(addressed)
        return Reflect.get(object, property, receiver)
      },
      ownKeys() { throw Error('History lookups must remain targeted') }
    })
    expect(projectedLaunchFailure(exact, target, member)).toEqual({ issue: failure, slot })
    expect(projectedLaunchFailure(inputs, { ...target, hostId: 'other' }, member)).toBeUndefined()
    expect(projectedLaunchFailure(inputs, target, { ...member, reference: { ...reference, runtimeId: 'other' } })).toBeUndefined()
    expect(projectedLaunchFailure(inputs, target, { ...member, region: { ...member.region, creationOperationId: 'other' } })).toBeUndefined()
    expect(projectedLaunchFailure(inputs, target, { ...member, region: { ...member.region, runId: 'live' } })).toBeUndefined()
    receipt.to.regionId = 'neighbor'
    expect(projectedLaunchFailure(inputs, target, member)).toBeUndefined()
  }
})

it('a late check from a different selection cannot suppress the current configuration', async () => {
  let release!: () => void, calls = 0
  const pending = new Promise<void>(resolve => { release = resolve })
  const f = await routedLauncher(undefined, true, undefined, false,
    { check: async () => { if (++calls === 1) await pending; else throw Error('UNVERIFIED_NEW_COMMAND') } })
  await vi.waitFor(() => expect(calls).toBe(1), { timeout: 5000 })
  await act(async () => {
    useLauncherState.getState().setSourceExecution('region:original-slot', { ...f.source, executorId: 'codex' })
  })
  await vi.waitFor(() => expect(dom.container.querySelector('.source-availability')?.textContent).toContain('UNVERIFIED_NEW_COMMAND'))
  await act(async () => { release(); await pending })
  await vi.waitFor(() => expect(f.route.inventory.mock.calls.some(([i]) => i?.refresh && i.executorId === 'same-executor')).toBe(true))
  expect(dom.container.querySelector('.source-availability')?.textContent).toContain('UNVERIFIED_NEW_COMMAND')
  expect(button('Launch').disabled).toBe(false)
  expect(f.opens).toHaveLength(0)
})

it('an unread original catalogue never claims that the Agent device has no configuration', async () => {
  let release!: () => void
  const catalogue = new Promise<void>(resolve => { release = resolve })
  try {
    await routedLauncher(catalogue, false, undefined, false, { afterMount: async () => {
      expect(dom.container.textContent).not.toContain('No Executor is configured')
      expect(dom.container.textContent).toContain('Agent configurations are unconfirmed')
      expect(dom.container.textContent).toContain('Reading the original Agent device configurations')
      expect(button('Launch').disabled).toBe(true)
      expect(useAppStore.getState().agentComposerDrafts['original-slot']).toBe('  original task\n')
      release()
    } })
    expect(dom.container.querySelector('[data-executor-id="same-executor"]')).not.toBeNull()
    expect(dom.container.textContent).not.toContain('Agent configurations are unconfirmed')
  } finally { release() }
})

it('a failed original catalogue keeps its cause and offers an original-source retry without an empty-configuration claim', async () => {
  let fail!: (cause: Error) => void
  const catalogue = new Promise<void>((_resolve, reject) => { fail = reject })
  const f = await routedLauncher(catalogue, false, undefined, false, { waitForSelection: false })
  await act(async () => fail(new Error('ORIGINAL_INVENTORY_UNAVAILABLE')))
  await vi.waitFor(() => expect(dom.container.textContent).toContain('ORIGINAL_INVENTORY_UNAVAILABLE'))
  expect(dom.container.textContent).not.toContain('No Executor is configured')
  const retry = dom.container.querySelector<HTMLButtonElement>('[aria-label="Refresh agents on this device"]')!
  expect(retry.disabled).toBe(false)
  const reads = f.methods.filter(item => item.method === 'route.executors').length
  await act(async () => retry.click())
  await vi.waitFor(() => expect(f.methods.filter(item => item.method === 'route.executors').length).toBeGreaterThan(reads))
  expect(f.localLaunch).not.toHaveBeenCalled()
  expect(f.detect).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts['original-slot']).toBe('  original task\n')
})

it('keeps the exact selection usable and reports an incomplete background check with a working retry', async () => {
  let fail = true
  const f = await routedLauncher(undefined, true, undefined, false, { roster: 2, check: async id => {
    if (!id && fail) throw Error('INCOMPLETE_ROSTER')
  } })
  await vi.waitFor(() => expect(dom.container.textContent).toContain('INCOMPLETE_ROSTER'))
  expect(button('Launch').disabled).toBe(false)
  expect(dom.container.textContent).toContain('Last results kept')
  for (const id of ['same-executor', 'choice-0', 'choice-1'])
    expect(dom.container.querySelector(`[data-executor-id="${id}"]`)).not.toBeNull()
  fail = false
  await act(async () => button('Check again').click())
  await vi.waitFor(() => {
    expect(f.route.inventory.mock.calls.filter(([item]) => !item?.executorId && item?.refresh)).toHaveLength(2)
    expect(dom.container.textContent).not.toContain('INCOMPLETE_ROSTER')
  })
  expect(f.opens).toHaveLength(0)
  expect(f.localLaunch).not.toHaveBeenCalled()
})

it('only a successful empty original catalogue shows no configuration and never suggests local Agent settings', async () => {
  await routedLauncher(undefined, false, undefined, false, { waitForSelection: false, emptyInventory: true })
  await vi.waitFor(() => expect(dom.container.textContent).toContain('No Agent is configured on the original Agent device'))
  expect(dom.container.textContent).not.toContain('Agent configurations are unconfirmed')
  expect(dom.container.textContent).not.toContain('Add one in Settings')
  expect(dom.container.textContent).not.toContain('Reading the selected Agent’s declarations')
  expect(button('Launch').disabled).toBe(true)
})

it('real ordinary Launcher uses selected D declarations and the complete Source request; unknown retains both names and Check never replays', async () => {
  const f = await routedLauncher(), before = useAppStore.getState()
  expect(dom.container.querySelector('.launcher-utility[data-section="terminal"]')).not.toBeNull()
  expect(useAppStore.getState().prewarmTerminal).not.toHaveBeenCalled()
  expect(dom.container.querySelector('.launcher-mote__actions')).toBeNull()
  expect(dom.container.textContent).not.toContain('Original Source utility unavailable')
  expect(f.opens).toHaveLength(0)
  expect(useAppStore.getState().agentComposerDrafts['original-slot']).toBe('  original task\n')
  expect(f.methods.filter(call => call.method === 'route.executors').map(call => call.params)).toEqual([
    { agentTarget: f.source.agentTarget, refresh: false }, { agentTarget: f.source.agentTarget, executorId: 'same-executor', refresh: false },
    { agentTarget: f.source.agentTarget, executorId: 'same-executor', refresh: true } ])
  expect(f.detect).not.toHaveBeenCalled(); expect(f.route.native).not.toHaveBeenCalled(); expect(f.route.creation).not.toHaveBeenCalled()
  await act(async () => button('Launch').click()); await vi.waitFor(() => expect(f.opens).toHaveLength(1))
  const key = mountedOperationKey(f.source.target, f.opens[0]!.operationId!)
  const retained = mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, key)!
  expect(retained.request).toEqual(f.opens[0]); expect(retained.origin?.names).toEqual({ agentName: 'Agent name', tabName: 'Tab name' })
  expect(f.opens[0]).toMatchObject({ content: { kind: 'new-agent', executorId: 'same-executor', agentTarget: f.source.agentTarget,
    prompt: '  original task\n', agentMuxNote: '  separate note\n', launchOptions: { 'original-unknown-option': 'retain-exact-value' } },
    destination: { spaceId: 'original-space-B', zoneId: 'B-zone', newTab: true }, focus: false })
  expect(f.checkpoint).toHaveBeenCalledOnce(); expect(f.localLaunch).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(useAppStore.getState().agentComposerDrafts['original-slot']).toBe('  original task\n')
  const status = dom.container.querySelector('[aria-label="Original launch status"]')!
  expect(status.querySelector('.source-launch-feedback__actions button')?.textContent).toBe('Check original status')
  expect(status.textContent).toContain('Continuing can send the saved original input.')
  expect(button('Launch new task').disabled).toBe(false)
  await act(async () => button('Check original status').click())
  await vi.waitFor(() => expect(f.methods.some(call => call.method === 'space.inspect')).toBe(true)); expect(f.opens).toHaveLength(1)
  f.unsupported()
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[aria-label="Refresh agents on this device"]')!.click())
  await vi.waitFor(() => expect(dom.container.textContent).toContain('Update AgentMux Core'))
  await act(async () => button('Continue original task').click()); await vi.waitFor(() => expect(f.opens).toHaveLength(2))
  expect(f.opens[1]).toEqual(retained.request); expect(f.route.creation).not.toHaveBeenCalled()
})

it('the Launcher requests Skills from the same adopted execution target as the selected Executor', async () => {
  const f = await routedLauncher()
  const inventory = await f.route.original.client.listHostExecutors({ executorId: 'same-executor', refresh: false })
  const executor = inventory.executors.find(item => item.executorId === 'same-executor')!
  await dom.click('[aria-label="Choose a skill"]')
  await vi.waitFor(() => expect(f.methods.find(call => call.method === 'skill.preview')?.params).toEqual({
    hostId: f.source.agentTarget.hostId, expectedRuntimeId: f.source.agentTarget.runtimeId, adoptedRoute: f.source.agentTarget.adoptedRoute,
    executorId: executor.executorId, executorRevision: executor.configRevision, workspacePath: null
  }))
  expect(f.opens).toHaveLength(0)
  expect(dom.draft('original-slot')).toBe('  original task\n')
})

it('the actual target configuration leads unchecked Provider defaults, which remain explicitly selectable through the same Source route', async () => {
  const f = await routedLauncher(undefined, false, undefined, false, { check: async id => {
    if (id === 'codex') throw Error('Optional observation unavailable')
  } })
  await vi.waitFor(() => expect(dom.container.querySelector('.source-availability')).toBeNull())
  const selected = dom.container.querySelector('[data-executor-id="same-executor"]')!
  expect(selected.getAttribute('aria-pressed')).toBe('true')
  expect(selected.querySelector('.agent-pick__unconfirmed')).toBeNull()
  expect(dom.container.querySelector('[data-executor-id="codex"]')).toBeNull()
  expect(dom.container.textContent).not.toContain('No Executor is configured')
  const otherTypes = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.startsWith('Other Executors'))!
  expect(otherTypes).toBeDefined()
  await act(async () => otherTypes.click())
  const codex = dom.container.querySelector<HTMLButtonElement>('[data-executor-id="codex"]')!
  expect(codex.disabled).toBe(false)
  expect(codex.querySelector('.agent-pick__unconfirmed')?.getAttribute('aria-label')).toBe('Not checked')
  await act(async () => codex.click())
  await vi.waitFor(() => expect(button('Launch').disabled).toBe(false))
  expect(useLauncherState.getState().drafts['region:original-slot']?.sourceExecution).toMatchObject({ executorId: 'codex', agentTarget: f.source.agentTarget })
  await act(async () => button('Launch').click())
  await vi.waitFor(() => expect(f.opens).toHaveLength(1))
  expect(f.opens[0]?.content).toMatchObject({ kind: 'new-agent', executorId: 'codex', agentTarget: f.source.agentTarget, prompt: '  original task\n' })
  expect(f.detect).not.toHaveBeenCalled(); expect(f.localLaunch).not.toHaveBeenCalled(); expect(f.route.native).not.toHaveBeenCalled()
})

it.each([
  ['missing', 'EXECUTABLE_NOT_FILE', 'Not available'],
  ['check-failed', 'EXACT_HOST_OBSERVATION_FAILED', 'Check failed'],
] as const)('the Source %s observation keeps its structured cause and precise presentation', async (availability, code, label) => {
  const f = await routedLauncher(undefined, true, { availability, cause: { code, message: 'Original Host cause' } })
  if (availability === 'missing') {
    const selected = dom.container.querySelector('[data-executor-id="same-executor"]')!
    expect(selected.getAttribute('aria-pressed')).toBe('true')
    expect(selected.querySelector('[data-state="missing"]')?.getAttribute('aria-label')).toBe(label)
    expect(dom.container.querySelector('.source-availability')?.textContent).not.toContain('Choose another Agent')
  } else {
    const selected = dom.container.querySelector<HTMLButtonElement>('[data-executor-id="same-executor"]')!
    expect(selected.disabled).toBe(false)
    expect(selected.querySelector('.agent-pick__unconfirmed')?.getAttribute('aria-label')).toBe(label)
  }
  expect(f.localLaunch).not.toHaveBeenCalled(); expect(f.detect).not.toHaveBeenCalled()
})

it('a target with only unchecked default types asks for an explicit choice without hiding those launch capabilities', async () => {
  const f = await routedLauncher(undefined, false, undefined, true)
  expect(dom.container.querySelector('[data-executor-id="codex"]')).toBeNull()
  expect(dom.container.textContent).toContain('Choose an Executor above')
  const otherTypes = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.startsWith('Other Executors'))!
  expect(otherTypes).toBeDefined(); await act(async () => otherTypes.click())
  await dom.click('[data-executor-id="codex"]')
  await vi.waitFor(() => expect(button('Launch').disabled).toBe(false))
  expect(dom.container.querySelector('[data-executor-id="codex"]')?.getAttribute('aria-pressed')).toBe('true')
  expect(useAppStore.getState().agentComposerDrafts['original-slot']).toBe('  original task\n')
  expect(f.opens).toHaveLength(0); expect(f.detect).not.toHaveBeenCalled()
})

it('a late actual project registration retains its original confirmation without applying to a different ordinary Launcher', async () => {
  const f = await spaceMountFixture(cleanup), b = f.cores[1]!, actualProject = { ...project, hostId: b.id }
  const first = createWorkbenchTab('first-tab', { kind: 'launcher', regionId: 'first-slot', workspaceId: project.id })
  const second = createWorkbenchTab('second-tab', { kind: 'launcher', regionId: 'second-slot', workspaceId: project.id })
  let release!: () => void
  const delayedReply = new Promise<void>(resolve => { release = resolve }), calls: string[] = []
  vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (method, input, signal) => {
    calls.push(method); const result = await f.api.call(method, input, signal)
    if (method === 'register') await delayedReply
    return result
  })
  vi.spyOn(storeModule, 'checkpointMountedSpaceInputs').mockResolvedValue(undefined)
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, { ...sourceHost, id: b.id }], workspaces: [actualProject] },
    tabs: { [first.id]: first, [second.id]: second }, layouts: { [project.id]: createWorkspaceLayout('group', [first.id, second.id]) },
    activeWorkspaceId: project.id, workbenchSpaceSelection: null, mountedSpaceInputs: {}, prewarmTerminal: vi.fn(), detectExecutors: vi.fn(),
    agentComposerDrafts: { 'first-slot': 'Original first draft', 'second-slot': 'Original second draft' } })
  useLauncherState.setState({ drafts: {}, sections: {}, executors: {} })
  await dom.render(<NewTabSurface tabId={first.id} regionId="first-slot" tabGroupId="group" />)
  const action = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === text)!
  try {
    await dom.click('[aria-label="Agent location"]')
    if (action('Choose through the project device and its saved routes')) await act(async () => action('Choose through the project device and its saved routes').click())
    await vi.waitFor(async () => { await act(async () => {}); expect(action('Apply').disabled).toBe(false) })
    await act(async () => action('Apply').click()); await vi.waitFor(() => expect(calls).toContain('register'))
    await vi.waitFor(async () => expect((await b.store.read())?.graph.spaces).toHaveLength(1))
    await dom.render(<NewTabSurface tabId={second.id} regionId="second-slot" tabGroupId="group" />)
    await act(async () => { release(); await delayedReply }); await act(async () => {})
    expect(useLauncherState.getState().drafts['region:first-slot']?.sourceExecution).toBeUndefined()
    expect(useLauncherState.getState().drafts['region:second-slot']?.sourceExecution).toBeUndefined()
    expect(useAppStore.getState().agentComposerDrafts).toMatchObject({ 'first-slot': 'Original first draft', 'second-slot': 'Original second draft' })
    await vi.waitFor(() => expect(Object.values(useAppStore.getState().mountedSpaceInputs as Record<string, unknown>)).toContainEqual(expect.objectContaining({ kind: 'folder-registration', submitted: true, confirmed: true })))
    expect(calls).not.toContain('open'); expect(calls.filter(method => method === 'register')).toHaveLength(1)
  } finally { release() }
})

it('a failed original private checkpoint retains the complete unsent Source request and does not dispatch or mint a replacement', async () => {
  const f = await routedLauncher()
  f.checkpoint.mockRejectedValueOnce(Error('Private original user document was not acknowledged.'))
  await act(async () => button('Launch').click())
  const pending = await vi.waitFor(() => {
    const [input] = ordinarySourceLauncherRequests(useAppStore.getState().mountedSpaceInputs, 'region:original-slot')
    expect(input).toBeDefined()
    return input!
  })
  const key = mountedOperationKey(f.source.target, pending.request.operationId)
  await vi.waitFor(() => expect(mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, key)?.submitted).toBe(false))
  const original = mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, key)!
  expect(original.issue).toContain('not sent')
  expect(original.submitted).toBe(false); expect(f.opens).toHaveLength(0)
  await act(async () => button('Check original status').click())
  expect(mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, key)?.request).toBe(original.request)
  expect(f.opens).toHaveLength(0); expect(useAppStore.getState().agentComposerDrafts['original-slot']).toBe('  original task\n')
})

it('the actual selected declaration preserves Provider options when the optional unselected Executor catalogue remains pending', async () => {
  let release!: () => void
  const catalogue = new Promise<void>(resolve => { release = resolve })
  try {
    const f = await routedLauncher(catalogue)
    const declaration = f.route.original.client.catalog().find(provider => provider.id === 'claude')!.launchOptions
    expect(declaration.length).toBeGreaterThan(0)
    await dom.click('[aria-label="Launch options"]')
    expect(document.querySelector('.launch-refine__panel')?.textContent).toContain(declaration[0]!.label)
    await act(async () => button('Launch').click()); await vi.waitFor(() => expect(f.opens).toHaveLength(1))
    expect(f.opens[0]?.content).toMatchObject({ kind: 'new-agent', executorId: 'same-executor',
      launchOptions: { 'original-unknown-option': 'retain-exact-value' }, agentMuxNote: '  separate note\n' })
    expect(f.localLaunch).not.toHaveBeenCalled(); expect(f.detect).not.toHaveBeenCalled()
  } finally { release() }
})

it('a known unsupported Source is explained before a new Launch and leaves the original prompt and ordinary slot intact', async () => {
  const f = await routedLauncher(), before = useAppStore.getState()
  f.unsupported()
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[aria-label="Refresh agents on this device"]')!.click())
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('Update AgentMux Core') })
  await vi.waitFor(() => expect(f.route.inventory).toHaveBeenCalledTimes(6))
  await dom.click('[aria-label="Launch options"]')
  await vi.waitFor(() => expect(document.querySelector('.launch-refine__panel')?.textContent).toContain(f.route.original.client.catalog().find(provider => provider.id === 'claude')!.launchOptions[0]!.label))
  expect(button('Launch').disabled).toBe(true); expect(f.opens).toHaveLength(0)
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().agentComposerDrafts['original-slot']).toBe('  original task\n')
  expect(f.route.creation).not.toHaveBeenCalled(); expect(f.route.native).not.toHaveBeenCalled()
})

it('checking the same original Source operation updates the visible outcome while its old unknown receipt and draft remain retained', async () => {
  const f = await routedLauncher()
  await act(async () => button('Launch').click()); await vi.waitFor(() => expect(f.opens).toHaveLength(1))
  const pending = await vi.waitFor(() => {
    const [input] = ordinarySourceLauncherRequests(useAppStore.getState().mountedSpaceInputs, 'region:original-slot')
    expect(input).toBeDefined()
    return input!
  })
  const key = mountedOperationKey(f.source.target, pending.request.operationId)
  await vi.waitFor(() => expect(mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, key)?.receipt).toBeDefined())
  const original = mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, key)!
  f.inspect({ ...original.receipt!, outcome: 'opened' })
  await act(async () => button('Check original status').click())
  await vi.waitFor(() => expect(dom.container.querySelector('[aria-label="Original launch status"] .source-launch-feedback__status strong')?.textContent).toBe('Agent created'))
  expect(button('Continue original task')).toBeUndefined(); expect(f.opens).toHaveLength(1)
  expect(mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, key)?.receipt?.outcome).toBe('unknown')
  expect(useAppStore.getState().agentComposerDrafts['original-slot']).toBe('  original task\n')
})

it('a future private arrangement remains opaque on an attempted edit and cannot fall through to a local launch', async () => {
  const f = await routedLauncher(), future = { revision: 'future-contract', selected: { original: 'private intent' } }
  await act(async () => useLauncherState.setState(state => ({ drafts: { ...state.drafts,
    'region:original-slot': { ...state.drafts['region:original-slot']!, sourceExecution: future } } })))
  expect(button('Launch').disabled).toBe(true)
  await act(async () => { expect(useLauncherState.getState().setSourceExecution('region:original-slot', f.source)).toBe(false) })
  expect(useLauncherState.getState().drafts['region:original-slot']?.sourceExecution).toBe(future)
  const serialized = JSON.parse(JSON.stringify(useLauncherState.getState().drafts))
  expect(serialized['region:original-slot'].sourceExecution).toEqual(future)
  expect(f.localLaunch).not.toHaveBeenCalled(); expect(f.opens).toHaveLength(0)
  expect(useAppStore.getState().agentComposerDrafts['original-slot']).toBe('  original task\n')
})

it.each([0, 256])('checks only the selected Outpost from Quick with %i unrelated devices', async unrelatedCount => {
  const route = await createHostRouteInventoryFixture(cleanup as Array<() => Promise<void>>)
  const sourceRuntime = route.b.identity.runtimeId
  const forwardRpc: AgentMuxHostedForwardRpc = async (method, params, context) => {
    if (method === 'runtime.owner.identity') return { owner: { runtimeId: sourceRuntime, ownerInstanceId: 'source-instance',
      protocolVersion: 2, processId: process.pid, availability: 'connected', ctxmux: null } } as never
    if (method === 'settings.executors.discover') return route.b.rpc.call(method, params, context)
    return route.rpc.call(method, params, context)
  }
  const transport = spaceMountTransport(cleanup, [{ id: project.hostId, carrier: { forwardRpc, subscribeRpc: route.rpc.subscribe.bind(route.rpc) } }])
  const config = { ...composerConfig, hosts: [...composerConfig.hosts, sourceHost], workspaces: [project] }
  useAppStore.setState({ config, mountedSpaceInputs: {}, activeWorkspaceId: project.id })
  const reads = vi.spyOn(api.spaceMounts, 'call').mockImplementation(<M extends keyof SpaceMountMethods>(
    method: M, input: SpaceMountMethods[M]['input'], signal?: AbortSignal
  ) => {
    // The selected project and saved direct Host are controlled leaves. Executor inventories cross the original signed route or direct Host.
    if (method === 'resources') return Promise.resolve({ hostId: project.hostId, runtimeId: sourceRuntime, workspaces: [{ ...project, hostId: 'local', workspaceId: project.id }] }) as never
    if (method === 'hostChoices') return Promise.resolve({ runtimeId: sourceRuntime, hosts: [
      { hostId: 'collision', kind: 'ssh', label: 'Direct device', runtimeId: 'different-runtime' },
      ...Array.from({ length: unrelatedCount }, (_, index) => ({
        hostId: `other-${index}`, kind: 'ssh', label: `Other device ${index}`, runtimeId: `other-runtime-${index}`
      }))
    ] }) as never
    if (method === 'describe') return Promise.resolve({ source: { runtimeId: sourceRuntime, ownerInstanceId: 'source-instance' }, contracts: {
      ordinaryLaunch: { revision: 1, destination: 'source-zone-background' }, externalAssociation: null, takeover: null } }) as never
    return transport.api.call(method, input, signal)
  })
  await dom.render(<ClusterQuickSettingsPane active config={config} onClose={vi.fn()} onNavigate={vi.fn()} navigationRequest={{ section: 'remote-execution', field: 'prepare' }} />)
  await vi.waitFor(async () => { await act(async () => {}); expect(reads.mock.calls.some(([method]) => method === 'routeChoices')).toBe(true) })
  async function selectOption(kind: 'route' | 'host') {
    await dom.click('[aria-label="Agent runs on"]')
    const option = await vi.waitFor(() => {
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => {
        const value = item.dataset.value
        if (!value?.startsWith('[')) return false
        const parts = JSON.parse(value)
        return parts[0] === kind && (kind === 'route' || parts[1] === 'collision')
      })
      expect(option).toBeDefined(); return option!
    })
    await act(async () => option.click())
  }
  const inventoryReads = () => reads.mock.calls.map(([method]) => method).filter(method => method === 'executors' || method === 'routeExecutors')
  await selectOption('route')
  expect(inventoryReads()).toEqual([])
  async function inspect() {
    const details = dom.container.querySelector<HTMLDetailsElement>('.agent-work-outpost')!
    await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
    return details
  }
  const detail = await inspect()
  await vi.waitFor(async () => { await act(async () => {}); expect(detail.textContent).toContain('runtime-D original · claude') })
  expect(detail.textContent).not.toContain('Hermes')
  expect(detail.textContent).toContain('Launch checks native tools and project access')
  expect(route.inventory).toHaveBeenCalledExactlyOnceWith({ refresh: false, view: 'outpost' })
  await selectOption('host')
  const other = await inspect()
  await vi.waitFor(async () => { await act(async () => {}); expect(other.textContent).toContain('different Runtime') })
  expect(other.textContent).not.toContain('runtime-D original')
  expect(inventoryReads()).toEqual(['routeExecutors', 'executors'])
  expect(button('Open in Launcher').disabled).toBe(false)
  expect(reads.mock.calls.map(([method]) => method)).not.toContain('register')
  expect(route.creation).not.toHaveBeenCalled()
})

it.each([0, 1000])('shares one request lookup across Launchers with %i unrelated inputs and reopens the exact draft', async count => {
  const f = await routedLauncher()
  await act(async () => button('Launch').click())
  await vi.waitFor(() => expect(f.opens).toHaveLength(1))
  const first = f.opens[0]!, key = mountedOperationKey(f.source.target, first.operationId!)
  const original = mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, key)!
  const other = { ...original, origin: { ...original.origin!, launcherId: 'other' },
    request: { ...original.request, operationId: 'second' }, receipt: undefined }
  const second = mountedOperationKey(f.source.target, 'second')
  const data = { ...Object.fromEntries(Array.from({ length: count }, (_, i) => ['draft-' + i, { kind: 'draft' }])),
    [key]: original, [second]: other, unreadable: { kind: 'agent-open', origin: { launcherId: 'broken' } } }
  let scans = 0, unrelatedReads = 0
  const snapshot = new Proxy(data, {
    ownKeys(entries) { scans++; return Reflect.ownKeys(entries) },
    get(entries, field, receiver) {
      if (typeof field === 'string' && field.startsWith('draft-')) unrelatedReads++
      return Reflect.get(entries, field, receiver)
    }
  })
  const launcher = original.origin!.launcherId
  expect(ordinarySourceLauncherRequests(snapshot, launcher)).toEqual([original])
  const initial = unrelatedReads
  expect(ordinarySourceLauncherRequests(snapshot, 'other')).toEqual([other])
  expect(() => ordinarySourceLauncherRequests(snapshot, 'broken')).toThrow()
  expect(ordinarySourceLauncherRequests(snapshot, 'empty')).toEqual([])
  expect(ordinarySourceLauncherRequests(snapshot, launcher)[0]?.request).toBe(original.request)
  expect(scans).toBe(1)
  expect(unrelatedReads).toBe(initial)
  const restored = JSON.parse(JSON.stringify({ ...data, [key]: { ...original, origin: { ...original.origin, launcherId: 'moved' } } }))
  expect(ordinarySourceLauncherRequests(restored, launcher)).toEqual([])
  expect(ordinarySourceLauncherRequests(restored, 'moved')[0]?.request).toEqual(first)
  expect(f.opens).toHaveLength(1)
})

it('independent submissions survive multiple failures and restored private input without replaying another request', async () => {
  const f = await routedLauncher(undefined, true, undefined, false, { launchFailure: true })
  const retained = () => ordinarySourceLauncherRequests(useAppStore.getState().mountedSpaceInputs, 'region:original-slot')
  for (const draft of ['first', 'second', 'third']) {
    await act(async () => useAppStore.getState().setAgentComposerDraft('original-slot', draft))
    const before = f.opens.length, launch = button(before ? 'Launch new task' : 'Launch')
    expect(launch.disabled).toBe(false)
    await act(async () => { launch.click(); launch.click() })
    await vi.waitFor(() => expect(retained()[before]?.receipt?.issues[0]?.code).toBe('AGENT_NOT_FOUND'))
    expect(f.opens).toHaveLength(before + 1)
    expect(f.opens[before]!.content).toMatchObject({ prompt: draft })
  }
  expect(new Set(f.opens.map(r => r.operationId)).size).toBe(3)
  const serialized = JSON.stringify(useAppStore.getState().mountedSpaceInputs)
  await act(async () => useAppStore.setState({ mountedSpaceInputs: JSON.parse(serialized) }))
  expect(retained().map(item => item.request)).toEqual(f.opens)
  const second = dom.container.querySelectorAll('.source-launch-feedback')[1]!
  await act(async () => Array.from(second.querySelectorAll('button')).find(item => item.textContent === 'Continue original task')!.click())
  await vi.waitFor(() => expect(f.opens).toHaveLength(4))
  expect(f.opens[3]).toEqual(f.opens[1])
  expect(retained()).toHaveLength(3)
  expect(dom.draft('original-slot')).toBe('third')
})

it('does not treat a changed configuration as an optional probe failure or start a replacement by ID', async () => {
  const f = await routedLauncher(undefined, true, undefined, false, { missingCommand: true })
  const client = f.route.original.client
  const read = async () => (await client.listHostExecutors({ executorId: 'same-executor' })).executors[0]!
  const before = await read()
  await client.configureHostExecutor({ executorId: before.executorId, expectedRevision: before.configRevision,
    config: { providerId: before.providerId, label: 'Updated configuration', command: process.execPath, args: [], env: {}, injectAgentMuxGuide: false } })
  const after = await read()
  expect(after.configRevision).not.toEqual(before.configRevision)
  await act(async () => dom.container.querySelector<HTMLButtonElement>('.source-availability button')!.click())
  await vi.waitFor(() => expect(dom.container.textContent).toContain('configuration changed'))
  expect(button('Launch').disabled).toBe(true)
  expect(f.opens).toHaveLength(0)
  expect(dom.draft('original-slot')).toBe('  original task\n')
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[aria-label="Refresh agents on this device"]')!.click())
  await vi.waitFor(() => {
    expect(dom.container.textContent).toContain(after.label)
    expect(button('Launch').disabled).toBe(false)
    expect(dom.container.querySelector('.source-availability')).toBeNull()
  })
  await act(async () => button('Launch').click())
  await vi.waitFor(() => expect(f.opens).toHaveLength(1))
  expect(f.opens[0]!.content).toMatchObject({ executorId: before.executorId, executorRevision: after.configRevision })
})

it.each([2, 12])('checks the other %i configurations with one target read and keeps the full-size picker', async roster => {
  const f = await routedLauncher(undefined, true, undefined, false, { roster })
  const first = () => dom.container.querySelector('[data-executor-id="choice-0"]')
  await vi.waitFor(() => {
    expect(first()?.getAttribute('title')).toContain('Available')
    expect(dom.container.querySelector('[data-executor-id="choice-1"]')).toBeNull()
  })
  const reads = () => f.route.inventory.mock.calls.filter(([input]) => input?.refresh && !input.executorId)
  expect(reads()).toHaveLength(1)
  expect(f.route.inventory.mock.calls.filter(([q]) => q?.executorId && q.executorId !== 'same-executor')).toHaveLength(0)
  const unavailable = button('Unavailable · ' + roster / 2)
  await act(async () => unavailable.click())
  expect(dom.container.querySelector('.launcher-unavailable-agents')?.textContent).toContain('Configuration 1')
  await dom.click('[data-executor-id="choice-0"]')
  await vi.waitFor(() => expect(first()?.getAttribute('aria-pressed')).toBe('true'))
  expect(reads()).toHaveLength(1)
  expect(f.opens).toHaveLength(0)
})

it('a Goal explains the selected execution device failure and offers the same check without creating', async () => {
  const f = await routedLauncher(undefined, true, undefined, false, { missingCommand: true })
  const { GoalSourceCreation } = await import('../src/renderer/src/components/GoalSourceCreation')
  useAppStore.setState({ goalAgentCreationDrafts: {} })
  await dom.render(<GoalSourceCreation goalId="goal" role="assignees" config={useAppStore.getState().config!}
    selection={f.source} onSelection={() => {}} disabled={false} onBusy={() => {}} onCreated={() => {}} />)
  await vi.waitFor(() => expect(dom.container.querySelector('.source-availability')?.textContent).toContain('couldn’t find the command'))
  expect(button('Create Agent').disabled).toBe(true)
  await symlink(process.execPath, f.command)
  await act(async () => button('Check again').click())
  await vi.waitFor(() => expect(button('Create Agent').disabled).toBe(false))
  expect(f.opens).toHaveLength(0)
})

it('returning to an unchanged missing command preserves the last result during a delayed check', async () => {
  let release!: () => void, checks = 0
  const delayed = new Promise<void>(resolve => { release = resolve })
  const f = await routedLauncher(undefined, true, undefined, false, { missingCommand: true,
    check: async id => { if (id === 'same-executor' && ++checks === 2) await delayed } })
  const choose = (executorId: string) => act(async () => useLauncherState.getState().setSourceExecution('region:original-slot', { ...f.source, executorId }))
  try {
    await choose('codex')
    await vi.waitFor(() => expect(f.route.inventory.mock.calls.some(([q]) => q?.refresh && q.executorId === 'codex')).toBe(true))
    await choose('same-executor')
    await vi.waitFor(() => expect(checks).toBe(2))
    expect(dom.container.querySelector('.source-availability[data-missing]')).not.toBeNull()
    expect(button('Launch').disabled).toBe(true)
  } finally { release() }
  await vi.waitFor(() => expect(button('Check again')).toBeDefined())
  expect(f.opens).toHaveLength(0)
})

it('a failed continuation checkpoint preserves submission and never sends again', async () => {
  const f = await routedLauncher()
  await act(async () => button('Launch').click())
  await vi.waitFor(() => expect(f.opens).toHaveLength(1))
  f.checkpoint.mockRejectedValueOnce(Error('Save unavailable'))
  await act(async () => button('Continue original task').click())
  const current = () => ordinarySourceLauncherRequests(useAppStore.getState().mountedSpaceInputs, 'region:original-slot')[0]!
  await vi.waitFor(() => expect(current().issue).toContain('Save unavailable'))
  expect(current().submitted).toBe(true)
  expect(current().request).toEqual(f.opens[0])
  expect(f.opens).toHaveLength(1)
})

it('checking a retired operation leaves its history intact and permits a new intent on the same Executor', async () => {
  const f = await routedLauncher(undefined, true, undefined, false, { launchFailure: true })
  await act(async () => button('Launch').click())
  const current = () => ordinarySourceLauncherRequests(useAppStore.getState().mountedSpaceInputs, 'region:original-slot')[0]!
  await vi.waitFor(() => expect(current().receipt?.outcome).toBe('unknown'))
  const original = current()
  f.inspect({ ...original.receipt!, outcome: 'retired', issues: [] })
  await act(async () => button('Check original status').click())
  await vi.waitFor(() => expect(dom.container.querySelector('.source-launch-feedback__status')?.textContent).toContain('Agent retired'))
  expect(button('Continue original task')).toBeUndefined()
  expect(f.opens).toHaveLength(1)
  await act(async () => button('Launch new task').click())
  await vi.waitFor(() => expect(f.opens).toHaveLength(2))
  expect(f.opens[1]!.operationId).not.toBe(original.request.operationId)
  expect(current()).toEqual(original)
})

it.each([false, true])('references only the project mount, including a changed mapping (changed=%s)', async changed => {
  const f = await routedLauncher()
  const { target: mount, project } = f.source
  const carrier = { hostId: mount.hostId, reference: mount.reference }
  const resource = { zoneId: mount.zoneId, zonePath: project.path, workspaceId: mount.workspaceId,
    workspacePath: project.path, hostId: 'local', path: '.' }
  const resolve = vi.spyOn(api.sourceFiles, 'resolve').mockResolvedValue({ status: 'located', locator: { mount, resource } })
  const list = vi.spyOn(api.sourceFiles, 'call').mockResolvedValue({ carrierCurrent: true,
    result: { resource: changed ? { ...resource, workspaceId: 'other-project' } : resource,
      result: { status: 'directory-listed', entries: [{ name: 'guide.md', path: 'guide.md', isDirectory: false, isSymlink: false }],
        complete: true, partialReason: null } } })
  const local = vi.spyOn(api.files, 'readDirectory')
  await dom.click('[aria-label="Reference files for the Agent"]')
  await vi.waitFor(() => expect(list).toHaveBeenCalledOnce())
  expect(resolve).toHaveBeenCalledWith(carrier, { kind: 'mount', mount }, expect.anything())
  expect(list).toHaveBeenCalledWith(carrier, 'file.list', expect.objectContaining({
    spaceId: mount.reference.spaceId, zoneId: mount.zoneId, path: '.', mode: 'directory',
    expectedResource: { workspaceId: mount.workspaceId, workspacePath: project.path, hostId: 'local' } }), expect.anything())
  const item = () => document.querySelector('[data-reference-path="guide.md"]')
  if (changed) {
    await vi.waitFor(() => expect(document.body.textContent).toContain('directory is unconfirmed'))
    expect(item()).toBeNull()
  } else await vi.waitFor(() => expect(item()).not.toBeNull())
  expect(local).not.toHaveBeenCalled()
  expect(f.opens).toHaveLength(0)
})
