// @vitest-environment happy-dom
import { act } from 'react'
import { connectionLinkUrl, connectionOfferUrl } from '@agentmux/relay/offer'
import { beforeEach, expect, it, vi } from 'vitest'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { HostSettingsPane } from '../src/renderer/src/components/settings/HostSettingsPane'
import { chooseField } from './helpers/selection-field'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import type { AppConfig } from '../src/shared/contracts'
import { meshDeviceMapId } from '../src/shared/mesh-device-link'
import type { SettingsNavigationRequest } from '../src/renderer/src/components/SettingsNavigation'
import { separateNodePublicationPrefix } from '../src/renderer/src/components/SettingsNavigation'
import type { MeshNetworkInspection, MeshNetworkSettings } from '@agentmux/core/mesh-network'
import type { MacMapLocationResult } from '../src/shared/mesh-map-locations'
import { SettingsObservationFrame, settingsObservationIntervalMs } from '../src/renderer/src/components/settings/SettingsObservation'
import { MeshPathsPane } from '../src/renderer/src/components/settings/MeshPathsPane'
import { DevicesSettingsPane } from '../src/renderer/src/components/settings/DevicesSettingsPane'
const dom = composerDOM()
const configuration: MeshNetworkSettings['configuration'] = { role: 'disabled', networkId: 'my-devices', members: [], peers: [{ peerId: 'saved-gateway-peer', endpoints: [{ endpoint: 'saved-gateway.internal:8444', useTls: true }] }], publishers: [], advertisedIngress: [], endpointAccess: { allowedClientKeys: [] } }
const saved: MeshNetworkSettings = { owner: { runtimeId: 'original-home-runtime', ownerInstanceId: 'original-home-instance' }, identity: null, revision: 'r1', configuration, operation: null }
const observed: MeshNetworkInspection = { owner: saved.owner, identity: null, source: 'managed', activeRevision: 'r1', desiredRevision: 'r1', apply: { state: 'disabled' }, gateway: { state: 'disabled' }, endpoint: { state: 'not-provided' }, coverage: { configuredOrigins: 0, observedOrigins: 0, complete: true }, network: null, observedAt: 1000 }
let config: AppConfig
const save = vi.fn(async () => {})
beforeEach(() => {
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!.get!
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('react-flow__renderer') ? 1000 : width.call(this)
  })
  config = { ...structuredClone(composerConfig), hosts: [...composerConfig.hosts, { id: 'selected-farm', kind: 'ssh', label: 'Farm same label', hostname: 'farm-original.internal' }, { id: 'neighbor-farm', kind: 'ssh', label: 'Farm same label', hostname: 'neighbor.internal', runtimeId: 'neighbor-original-runtime', transport: 'ssh-tailcat', tailcat: { address: 'fixture-private-credential', keyFile: 'fixture-client-key-path' } }] }
  useAppStore.setState({ config, meshDeviceLinks: { draft: '', saved: [] }, meshGatewayRuntimeId: null, sessions: [], hostChecks: {}, hostTransports: {}, tailcatConnectionDrafts: {}, meshSettingsDrafts: {} })
  vi.spyOn(api.mesh, 'call').mockImplementation(async method => structuredClone(method === 'mesh.networks'
    ? { owner: saved.owner, networks: [] } : method === 'mesh.inspect' ? observed : saved) as never)
  save.mockClear()
})
async function input(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const devicesNav = '.settings-sidebar [data-settings-target="devices"]'
const meshNav = '.settings-sidebar [data-settings-target="hosts"]'
const quickNav = '.settings-sidebar [data-settings-target="remote-execution"]'
const nodeNav = '.settings-sidebar [data-settings-target="network-node"]'
const join = '.mesh-gateway-join-action'
function tab(field: string) { return `.cluster-node-tabs [role="tab"][aria-controls$="-${field}"]` }
function pane(navigationRequest?: SettingsNavigationRequest, initialSection: 'hosts' | 'devices' | 'remote-execution' = 'hosts') { return <SettingsPanel initialSection={initialSection} onClose={vi.fn()} navigationRequest={navigationRequest} /> }
function editor() { return dom.container.querySelector<HTMLInputElement>('[data-cluster-node-panel="mesh-devices"] [data-host-name]')! }
async function meshReady() { await vi.waitFor(() => expect(dom.container.querySelector('[data-cluster-page="mesh"]')).not.toBeNull()) }
async function ready() { await vi.waitFor(() => expect(dom.container.querySelector('[data-cluster-host="selected-farm"]')).not.toBeNull()) }
async function nodeReady() { await vi.waitFor(() => expect(dom.container.querySelector('[data-cluster-page="node"]')).not.toBeNull()) }

it('copies the same local diagnostic report from Mesh and an unavailable Node gateway', async () => {
  const report = JSON.stringify({ original: { state: 'unavailable' }, separate: { peerId: 'fixture-peer' } }, null, 2)
  let finish!: (value: string) => void
  const read = vi.spyOn(api.ui, 'readMeshLocalDiagnostics').mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue(report)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const button = '.cluster-local-diagnostics button'
  await dom.render(pane()); await meshReady()
  expect(read).not.toHaveBeenCalled()
  await dom.click(button)
  expect(dom.container.querySelector(button)).toHaveProperty('disabled', true)
  expect(copy).not.toHaveBeenCalled()
  await act(async () => finish(report))
  expect(copy.mock.calls).toEqual([[report]])
  expect(dom.container.querySelector(button)?.textContent).toBe('Diagnostics copied')

  vi.mocked(api.mesh.call).mockRejectedValue(new Error('Original Mesh service unavailable'))
  vi.spyOn(api.ui, 'readLocalRuntimeRecovery').mockResolvedValue({ state: 'connecting', code: 'CONTROL_UNAVAILABLE' })
  await dom.render(pane({ section: 'network-node', field: 'mesh-configuration' })); await nodeReady()
  await vi.waitFor(() => expect(dom.container.textContent).toContain('CONTROL_UNAVAILABLE'))
  expect(read).toHaveBeenCalledTimes(1)
  read.mockRejectedValueOnce(new Error('Read failed'))
  await dom.click(button)
  expect(dom.container.querySelector('.cluster-local-diagnostics [role="alert"]')?.textContent).toContain('collect')
  expect(copy).toHaveBeenCalledTimes(1)
  copy.mockRejectedValueOnce(new Error('Clipboard unavailable'))
  await dom.click(button)
  expect(dom.container.querySelector('.cluster-local-diagnostics [role="alert"]')?.textContent).toContain('clipboard')
  await dom.click(button)
  expect(copy.mock.calls).toEqual([[report], [report], [report]])
  expect(dom.container.querySelector(button)?.textContent).toBe('Diagnostics copied')
  expect(dom.container.querySelector('.cluster-local-diagnostics [role="alert"]')).toBeNull()
})

it('settings observation shares one visible cadence and busy control across Mesh and Devices', async () => {
  const networkSignals: AbortSignal[] = []
  let holdNetwork = true
  let complete!: (reply: MeshNetworkInspection) => void
  vi.mocked(api.mesh.call).mockImplementation((method, _params, options) => {
    if (method === 'settings.mesh.inspect') return Promise.resolve(structuredClone(saved)) as never
    if (!holdNetwork) return Promise.resolve(structuredClone(observed)) as never
    networkSignals.push(options!.signal!)
    return new Promise<MeshNetworkInspection>(resolve => { complete = resolve }) as never
  })
  const routes = vi.spyOn(api.hostRoutes, 'call').mockResolvedValue({ edges: [] } as never)
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(settingsObservationIntervalMs) })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const setVisibility = async (state: DocumentVisibilityState) => {
    visibility.mockReturnValue(state)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  }
  try {
    await dom.render(<SettingsObservationFrame><MeshPathsPane active hosts={config.hosts}
      onGateway={() => {}} onDevice={() => {}} onSavedDevice={() => {}} /></SettingsObservationFrame>)
    expect(networkSignals).toHaveLength(1)
    const mesh = dom.container.querySelector('.mesh-paths-pane button[aria-busy="true"]')!
    expect(mesh.textContent).toBe('Refresh network')
    expect(mesh.getAttribute('aria-disabled')).toBe('true')
    await act(async () => (mesh as HTMLButtonElement).click())
    await tick()
    expect(networkSignals).toHaveLength(1)
    await act(async () => complete(structuredClone(observed)))
    await tick()
    expect(networkSignals).toHaveLength(2)
    await setVisibility('hidden')
    expect(networkSignals[1]!.aborted).toBe(true)
    await tick()
    expect(networkSignals).toHaveLength(2)
    await setVisibility('visible')
    expect(networkSignals).toHaveLength(3)
    holdNetwork = false
    await dom.render(<SettingsObservationFrame><DevicesSettingsPane active config={config}
      onClose={() => {}} onNavigate={() => {}} /></SettingsObservationFrame>)
    expect(networkSignals[2]!.aborted).toBe(true)
    expect(routes).toHaveBeenCalledTimes(1)
    expect(dom.container.querySelector('[data-cluster-page="devices"] button[aria-busy]')?.textContent).toBe('Refresh resources')
    await tick()
    expect(routes).toHaveBeenCalledTimes(2)
    await setVisibility('hidden')
    await tick()
    expect(routes).toHaveBeenCalledTimes(2)
    await setVisibility('visible')
    expect(routes).toHaveBeenCalledTimes(3)
  } finally {
    vi.useRealTimers()
  }
})

it('keeps a separate Node publication address bound to its original Runtime', async () => {
  const runtimeId = 'separate-mesh-core'
  const node = { runtimeId, ownerInstanceId: 'separate-instance', alias: '', displayName: 'SampleNode' }
  const policy = { alias: '', displayName: node.displayName, shareMeshProfile: true, shareResources: false, allowedPaths: [], deniedPaths: [], defaultPath: null }
  const owner = vi.spyOn(api.nodePublishing, 'owner').mockResolvedValue({ node, policy, policyRevision: 'revision-1', operation: null })
  useAppStore.setState({ meshGatewayRuntimeId: runtimeId, nodePublicationDrafts: {} })
  const request = { section: 'network-node', field: separateNodePublicationPrefix + runtimeId } as const
  await dom.render(<SettingsPanel navigationRequest={request} onClose={vi.fn()} />)
  await vi.waitFor(() => expect(dom.container.querySelector('input[name="displayName"]')).toHaveProperty('value', 'SampleNode'))
  expect(owner).toHaveBeenCalledWith({ hostId: 'local', expectedRuntimeId: runtimeId, separateMeshIdentity: true }, 'settings.node.inspect', {}, expect.any(AbortSignal))
  expect(dom.container.querySelector('[data-settings-field="monitoring"]')).toBeNull()

  await act(async () => useAppStore.setState({ meshGatewayRuntimeId: 'another-mesh-core' }))
  expect(dom.container.querySelector('input[name="displayName"]')).toBeNull()
  expect(dom.container.textContent).toContain('Original Node unavailable')
  expect(owner).toHaveBeenCalledTimes(1)
})

async function showDevice(hostId: string) {
  const selector = `[data-cluster-host="${hostId}"] .cluster-machine-disclosure`
  if (dom.container.querySelector(selector)?.getAttribute('aria-expanded') !== 'true') await dom.click(selector)
}
async function manageDevice(hostId: string) {
  await showDevice(hostId)
  await dom.click(`[data-manage-connection="${hostId}"]`)
  await nodeReady()
}

it('keeps the Devices Manage Gateway target on the original separate Runtime, including after a replacement', async () => {
  const runtimeId = 'separate-mesh-core'
  const node = { runtimeId, ownerInstanceId: 'separate-instance', alias: '', displayName: 'Separate Node' }
  const policy = { alias: '', displayName: node.displayName, shareMeshProfile: true, shareResources: false, allowedPaths: [], deniedPaths: [], defaultPath: null }
  vi.spyOn(api.nodePublishing, 'owner').mockImplementation(async (_target, method) => {
    if (method !== 'settings.node.inspect') throw new Error('Fixture resources unavailable')
    return { node, policy, policyRevision: 'revision-1', operation: null } as never
  })
  useAppStore.setState({ meshGatewayRuntimeId: runtimeId, nodePublicationDrafts: {} })
  await dom.render(pane(undefined, 'devices')); await ready()
  const separateRow = [...dom.container.querySelectorAll('[data-cluster-host]')].find(row =>
    row.querySelector('.cluster-machine-identity small')?.textContent === 'Separate Mesh identity · This device')
  expect(separateRow).toBeDefined()
  await act(async () => separateRow!.querySelector<HTMLButtonElement>('.cluster-machine-manage')!.click())
  await nodeReady()
  expect(dom.container.querySelector<HTMLElement>('[aria-label="Node to manage"]')?.dataset.value).toBe('mesh:' + runtimeId)
  await vi.waitFor(() => expect(dom.container.querySelector('input[name="displayName"]')).toHaveProperty('value', 'Separate Node'))
  await input(dom.container.querySelector<HTMLInputElement>('input[name="displayName"]')!, 'Unpublished name')
  const mesh = vi.mocked(api.mesh.call)
  mesh.mockClear()
  await dom.click(tab('mesh-configuration'))
  await vi.waitFor(() => expect(mesh).toHaveBeenCalledWith('settings.mesh.inspect', {}, expect.objectContaining({ separateRuntimeId: runtimeId })))
  expect(mesh.mock.calls.every(([, , context]) => context?.separateRuntimeId === runtimeId)).toBe(true)
  await dom.click(tab('publishing'))
  expect(dom.container.querySelector('input[name="displayName"]')).toHaveProperty('value', 'Unpublished name')
  expect(dom.container.querySelector('input[name="shareMeshProfile"]')).toHaveProperty('checked', true)
  await dom.click(tab('mesh-configuration'))
  mesh.mockClear()
  await act(async () => useAppStore.setState({ meshGatewayRuntimeId: 'replacement-mesh-core' }))
  expect(dom.container.textContent).toContain('The separate Mesh identity is unavailable.')
  expect(mesh).not.toHaveBeenCalled()
})

it('keeps the Devices Manage Gateway target on the requested Host and follows an explicit switch back to This Mac', async () => {
  useAppStore.setState({ meshGatewayRuntimeId: 'different-separate-mesh' })
  await dom.render(pane(undefined, 'devices')); await ready()
  await manageDevice('neighbor-farm')
  const mesh = vi.mocked(api.mesh.call)
  mesh.mockClear()
  await dom.click(tab('mesh-configuration'))
  const target = { hostId: 'neighbor-farm', expectedRuntimeId: 'neighbor-original-runtime' }
  await vi.waitFor(() => expect(mesh).toHaveBeenCalledWith('settings.mesh.inspect', { target }, expect.anything()))
  expect(mesh.mock.calls.every(([, params, context]) => (params as { target?: typeof target }).target?.hostId === target.hostId && !context?.separateRuntimeId)).toBe(true)
  await dom.click(tab('publishing'))
  const picker = dom.container.querySelector<HTMLElement>('[aria-label="Node to manage"]')!
  expect(picker.dataset.value).toBe('neighbor-farm')
  await chooseField(picker, 'local')
  mesh.mockClear()
  await dom.click(tab('mesh-configuration'))
  await vi.waitFor(() => expect(mesh).toHaveBeenCalledWith('settings.mesh.inspect', {}, expect.anything()))
  expect(mesh.mock.calls.every(([, params, context]) => !(params as { target?: unknown }).target && !context?.separateRuntimeId)).toBe(true)
})

it('the SettingsPanel opens Mesh topology independently and follows its Devices shortcut', async () => {
  const routeReads = vi.spyOn(api.hostRoutes, 'call')
  const resourceReads = vi.spyOn(api.nodePublishing, 'owner')
  await dom.render(pane()); await meshReady()
  expect(dom.container.querySelector('[data-cluster-page="mesh"]')).not.toBeNull()
  expect([...dom.container.querySelectorAll('.settings-nav-section[data-settings-group="cluster"] .settings-nav-items > button')].map(button => button.textContent)).toEqual(['Quick', 'Mesh', 'Devices', 'Node'])
  expect([...dom.container.querySelectorAll('.settings-nav-children[aria-label="Mesh"] button')].map(button => button.textContent)).toEqual([])
  const map = dom.container.querySelector('[aria-label="Network relationship canvas"]')!
  expect(map).not.toBeNull()
  expect(map.closest('[hidden]')).toBeNull()
  const directory = dom.container.querySelector('[aria-label="Map nodes"]')!
  expect([...directory.querySelectorAll('[data-host-node]')].map(node => node.getAttribute('data-host-node'))).toEqual(['selected-farm', 'neighbor-farm'])
  expect(directory.textContent).toContain('not confirmed')
  expect(dom.container.querySelector('[aria-label="Map source"]')).toBeNull()
  await vi.waitFor(() => expect(dom.container.querySelector('[aria-label="Saved gateway targets"]')?.textContent).toContain('saved-gateway.internal:8444'))
  expect(dom.container.querySelector('[aria-label="Saved gateway targets"]')?.textContent).toContain('Not observed')
  expect(routeReads).not.toHaveBeenCalled()
  expect(resourceReads.mock.calls.some(([, method]) => method === 'settings.node.resources')).toBe(false)
  expect(dom.container.querySelector('[data-settings-pane="devices"]')).toBeNull()
  expect(dom.container.querySelector('[data-settings-field="mesh-machines"]')).toBeNull()
  await dom.click('.mesh-devices-action')
  await ready()
  expect(dom.container.querySelector(devicesNav)?.getAttribute('aria-current')).toBe('page')
  await vi.waitFor(() => expect(routeReads).toHaveBeenCalledWith({ hostId: 'local' }, 'route.edges', {}, expect.any(AbortSignal)))
  expect(dom.container.querySelector('[data-cluster-page="mesh"]')?.closest('[hidden]')).not.toBeNull()
  await showDevice('selected-farm')
  expect(dom.container.querySelector('[data-cluster-host="selected-farm"]')?.textContent).toContain('farm-original.internal')
  await showDevice('neighbor-farm')
  expect(dom.container.querySelector('[data-cluster-host="neighbor-farm"]')?.textContent).toContain('Tailcat')
  expect(dom.container.querySelector('[aria-label="Cluster machine resources"]')?.textContent).toContain('3 local and saved devices')
  expect(dom.container.querySelector('[aria-label="Selected network object"]')).toBeNull()
  expect(dom.container.querySelector('[data-cluster-page="node"]')).toBeNull()
  const filter = dom.container.querySelector<HTMLInputElement>('[aria-label="Filter saved devices"]')!, reads = vi.mocked(api.mesh.call).mock.calls.length
  for (const value of [ 'neighbor-farm', 'neighbor-original-runtime']) {
    await input(filter, value)
    expect([...dom.container.querySelectorAll('[data-cluster-host]')].map(node => node.getAttribute('data-cluster-host'))).toEqual(['neighbor-farm'])
  }
  await input(filter, 'Farm same label'); expect(dom.container.querySelectorAll('[data-cluster-host]')).toHaveLength(2)
  for (const value of ['fixture-private-credential', 'fixture-client-key-path', 'not-saved-here']) {
    await input(filter, value)
    expect(dom.container.querySelectorAll('[data-cluster-host]')).toHaveLength(0)
    expect(dom.container.querySelector('.cluster-machines-empty')?.textContent).toContain('No saved devices match this filter. 3 saved connections remain available.')
    expect(dom.container.querySelector('.cluster-machines-empty')?.textContent).not.toContain('No device connections have been saved')
  }
  await dom.click('.cluster-machines-empty button'); expect(dom.container.querySelectorAll('[data-cluster-host]')).toHaveLength(3)
  expect(dom.container.querySelector('[aria-label="Find a device"]')).not.toBeNull()
  expect(dom.container.querySelector('[aria-label="Network scope"]')).toBeNull()
  expect(vi.mocked(api.mesh.call).mock.calls).toHaveLength(reads)
  expect(save).not.toHaveBeenCalled()
})

it('opens the invitation form from search without joining a network or discarding a draft on return', async () => {
  await dom.render(pane())
  await meshReady()
  const search = dom.container.querySelector<HTMLInputElement>('[aria-label="Search settings"]')!
  await input(search, 'group invitation')
  const mesh = vi.mocked(api.mesh.call)
  const before = mesh.mock.calls.length
  await dom.click('[data-settings-search-result="remote-execution:mesh-join-network"]')
  const field = '[data-settings-field="mesh-join-network"]'
  await vi.waitFor(() => expect(dom.container.querySelector('[data-quick-view="mesh-join-network"] textarea')).toBeTruthy(), { timeout: 5000 })
  expect(dom.container.querySelector(field)?.closest('[hidden], [inert]')).toBeNull()
  expect(dom.container.querySelector('.settings-content__header h2')?.textContent).toBe('Add a Mesh network')
  const code = dom.container.querySelector<HTMLTextAreaElement>(field + ' textarea')!
  await input(code, 'draft invitation')
  expect(mesh.mock.calls).toHaveLength(before)
  await dom.click('[aria-label="Back to All Quick tasks"]')
  await dom.click('[data-quick-task="mesh-join-network"]')
  expect(dom.container.querySelector(field + ' textarea')).toBe(code)
  expect(code.value).toBe('draft invitation')
})

it('opens Quick from Mesh and keeps the map and original gateway input on return', async () => {
  useAppStore.setState({ meshGatewayCode: '' })
  await dom.render(pane()); await meshReady()
  await dom.click(join)
  expect(dom.container.querySelector(quickNav)?.getAttribute('aria-current')).toBe('page')
  await vi.waitFor(() => expect(dom.container.querySelector('[data-quick-view="mesh-join"]')).not.toBeNull(), { timeout: 5000 })
  const draft = dom.container.querySelector<HTMLInputElement>('[aria-label="Gateway connection code"]')!
  await input(draft, 'original partially entered gateway code')
  await dom.click(meshNav)
  expect(dom.container.querySelector(meshNav)?.getAttribute('aria-current')).toBe('page')
  expect(dom.container.querySelector('[aria-label="Network relationship canvas"]')?.closest('[hidden]')).toBeNull()
  await dom.click(join)
  expect(dom.container.querySelector(quickNav)?.getAttribute('aria-current')).toBe('page')
  expect(dom.container.querySelector('[aria-label="Gateway connection code"]')).toBe(draft)
  expect(draft.value).toBe('original partially entered gateway code')
  expect(vi.mocked(api.mesh.call).mock.calls.some(([method]) => method === 'settings.mesh.configure')).toBe(false)
})

it('Quick opens the shared Devices directory and uses its single add-device form', async () => {
  useAppStore.setState({ meshDeviceLinks: { draft: '', saved: ['incomplete saved link'] } })
  await dom.render(pane(undefined, 'remote-execution'))
  await vi.waitFor(() => expect(dom.container.querySelector('[data-quick-task="open-device"]')).toBeTruthy())
  await dom.click('[data-quick-task="open-device"]')
  await ready()
  expect(dom.container.querySelector(devicesNav)?.getAttribute('aria-current')).toBe('page')
  expect(dom.container.querySelector('[aria-label="Device access link"]')).toBeNull()
  expect(dom.container.querySelector('[data-cluster-page=devices]')?.textContent).toContain('A saved device link needs its original complete address.')
  await dom.click('.cluster-add-device')
  await dom.click('[data-mesh-add="relay"]')
  expect([...dom.container.querySelectorAll('[aria-label="Device access link"]')]).toHaveLength(1)
  expect(dom.container.querySelector('[data-cluster-page=devices] [aria-label="Device access link"]')).toBeTruthy()
})

it('a saved-device action reaches its exact original Host despite duplicate labels and neighboring reordering', async () => {
  await dom.render(pane(undefined, 'devices')); await ready(); await manageDevice('selected-farm')
  expect(dom.container.querySelector('[data-resource-editor]')?.getAttribute('data-resource-editor')).toBe('selected-farm')
  expect(editor().value).toBe('Farm same label')
  config = { ...config, hosts: [config.hosts[2]!,config.hosts[0]!,config.hosts[1]!] }
  await act(async () => useAppStore.setState({ config }))
  expect(dom.container.querySelector('[data-resource-editor]')?.getAttribute('data-resource-editor')).toBe('selected-farm')
  await dom.click(devicesNav); await manageDevice('neighbor-farm')
  expect(dom.container.querySelector('[data-resource-editor]')?.getAttribute('data-resource-editor')).toBe('neighbor-farm')
  expect(save).not.toHaveBeenCalled()
})

it('a visited editor remains mounted and consumes a late authored input after returning home without losing its exact draft', async () => {
  await dom.render(pane(undefined, 'devices')); await ready(); await manageDevice('selected-farm')
  const original = editor(); await input(original, 'early-authored')
  await dom.click(devicesNav)
  expect(original.isConnected).toBe(true)
  expect(original.closest('[data-settings-pane]')?.hasAttribute('hidden')).toBe(true)
  await input(original, 'late original draft  ')
  await manageDevice('selected-farm')
  expect(editor()).toBe(original)
  expect(editor().value).toBe('late original draft  ')
  expect(save).not.toHaveBeenCalled()
})

it('one original add intent creates one unsaved Host through the original editor even when the same intent is rendered again', async () => {
  const intent = { intentId: 'one-original-presentation-intent' }
  await dom.render(<HostSettingsPane config={config} active addHostRequest={intent} onSave={save} />)
  const first = dom.container.querySelector('[data-resource-editor]')?.getAttribute('data-resource-editor')
  expect(first).toBeTruthy();expect(config.hosts.some(host => host.id === first)).toBe(false)
  const original = dom.container.querySelector<HTMLInputElement>('[data-host-name]')!; await input(original, 'authored new device  ')
  await dom.render(<HostSettingsPane config={config} active addHostRequest={{ ...intent }} onSave={save} />)
  expect(dom.container.querySelector('[data-resource-editor]')?.getAttribute('data-resource-editor')).toBe(first)
  expect(dom.container.querySelector<HTMLInputElement>('[data-host-name]')!.value).toBe('authored new device  ')
  await dom.render(<HostSettingsPane config={config} active={false} addHostRequest={intent} onSave={save} />)
  await dom.render(<HostSettingsPane config={config} active addHostRequest={intent} onSave={save} />)
  expect(dom.container.querySelector('[data-resource-editor]')?.getAttribute('data-resource-editor')).toBe(first)
  expect(save).not.toHaveBeenCalled()
})

it('the Devices page Add device action opens the original unsaved editor and returning does not replay creation', async () => {
  await dom.render(<SettingsPanel initialSection="devices" onClose={vi.fn()} />); await ready(); await dom.click('.cluster-add-device'); await dom.click('[data-mesh-add="ssh"]')
  await nodeReady()
  const first = dom.container.querySelector('[data-resource-editor]')?.getAttribute('data-resource-editor')
  expect(first).toBeTruthy(); expect(config.hosts.some(host => host.id === first)).toBe(false)
  await input(editor(), 'new original device draft  ')
  await dom.click(devicesNav)
  expect(dom.container.querySelectorAll('[data-cluster-host]')).toHaveLength(3)
  await dom.click(nodeNav); await dom.click(tab('mesh-devices'))
  expect(dom.container.querySelector('[data-resource-editor]')?.getAttribute('data-resource-editor')).toBe(first)
  expect(editor().value).toBe('new original device draft  ')
  expect(save).not.toHaveBeenCalled()
})

it.each(['saved-device', 'deep-link'] as const)('later %s navigation supersedes a deferred Add during the original save and retains both late drafts', async route => {
  config = { ...config, hosts: config.hosts.map(host => host.kind === 'ssh' && host.transport === 'ssh-tailcat' ? { ...host, tailcat: { ...host.tailcat!, address: 'tcfixture-private-credential' } } : host) }
  let release!: () => void, navigationRequest: SettingsNavigationRequest | undefined
  useAppStore.setState({ config })
  const heldSave = vi.spyOn(api.config, 'save').mockImplementation(async next => {
    await new Promise<void>(done => { release = done })
    return next
  })
  const render = () => dom.render(pane(navigationRequest, 'devices'))
  const saveButton = '[data-cluster-node-panel="mesh-devices"] .remote-management > [data-settings-save-bar] > button'
  await render(); await ready(); await manageDevice('selected-farm')
  await input(editor(), 'submitted original label')
  expect(dom.container.querySelector<HTMLButtonElement>(saveButton)?.disabled).toBe(false)
  await dom.click(saveButton)
  expect(heldSave).toHaveBeenCalledTimes(1)
  expect(dom.container.querySelector(saveButton)?.getAttribute('aria-busy')).toBe('true')
  await input(editor(), 'late original draft  ')
  await dom.click(devicesNav); await dom.click('.cluster-add-device'); await dom.click('[data-mesh-add="ssh"]')
  expect(dom.container.querySelector('[data-resource-editor]')?.getAttribute('data-resource-editor')).toBe('selected-farm')
  if (route === 'saved-device') {
    await dom.click(devicesNav); await manageDevice('neighbor-farm')
  } else {
    navigationRequest = { section: 'hosts', hostId: 'neighbor-farm', field: 'connection' }
    await render()
  }
  expect(dom.container.querySelector('[data-resource-editor]')?.getAttribute('data-resource-editor')).toBe('neighbor-farm')
  await input(editor(), 'new target late draft  ')
  await act(async () => release())
  expect(dom.container.querySelector(saveButton)?.getAttribute('aria-busy')).toBe('false')
  expect(dom.container.querySelector('[data-resource-editor]')?.getAttribute('data-resource-editor')).toBe('neighbor-farm')
  expect(editor().value).toBe('new target late draft  ')
  expect([...dom.container.querySelectorAll('[data-host-disclosure]')].map(node => node.getAttribute('data-host-disclosure'))).toEqual(config.hosts.map(host => host.id))
  await dom.click(devicesNav); await manageDevice('selected-farm')
  expect(editor().value).toBe('late original draft  ')
  expect(heldSave).toHaveBeenCalledTimes(1)
})

it('Node groups the three transports and Devices restores its original filter and status', async () => {
  await dom.render(pane(undefined, 'devices')); await ready()
  const filter = dom.container.querySelector<HTMLInputElement>('[aria-label="Filter saved devices"]')!
  await input(filter, 'neighbor')
  await dom.click(nodeNav)
  await nodeReady()
  const tabs = dom.container.querySelector('[aria-label="Node settings"][role="tablist"]')
  expect([...tabs!.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Sharing & access', 'Gateway', 'Tailcat', 'Connections'])
  for (const field of ['mesh-configuration', 'incoming', 'mesh-devices']) {
    await dom.click(tab(field))
    expect(dom.container.querySelector(`[data-cluster-node-panel="${field}"]`)?.closest('[hidden]')).toBeNull()
    expect(dom.container.querySelector(tab(field))?.getAttribute('aria-selected')).toBe('true')
  }
  await dom.click(devicesNav)
  expect(dom.container.querySelector('[data-settings-field="mesh-machines"]')?.closest('[hidden]')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Filter saved devices"]')).toBe(filter)
  expect(filter.value).toBe('neighbor')
  expect(dom.container.querySelectorAll('[data-cluster-host]')).toHaveLength(1)
})

it('never substitutes the local Tailcat listener for another explicit Host', async () => {
  await dom.render(pane({ section: 'hosts', field: 'incoming', hostId: 'neighbor-farm' }))
  await nodeReady()
  expect(dom.container.querySelector('.host-local-incoming')).toBeNull()
  expect(dom.container.querySelector('[data-cluster-node-panel="incoming"]')?.textContent).toContain('The requested local Host is unavailable')
  await dom.click('[data-cluster-node-panel="incoming"] > button')
  expect(dom.container.querySelector('.host-local-incoming')?.closest('[hidden]')).toBeNull()
})

it('selects an exact saved Host from the diagram and shows its channel independently of a stale connection test', async () => {
  const host = config.hosts.find(item => item.id === 'neighbor-farm')!
  const stale = { ...host, label: 'Previous host form' }
  useAppStore.setState({
    hostTransports: { [host.id]: { state: 'connected', transport: 'tailcat', fallback: true, observedAt: 2000, establishedAt: 1000 } },
    hostChecks: { [host.id]: { state: 'ready', input: stale, observedAt: 850 } },
  })
  await dom.render(<SettingsPanel initialSection="hosts" onClose={vi.fn()} />)
  await meshReady()
  await dom.click('[aria-label="Network view"] button:nth-child(2)')
  await dom.click('[aria-label="Network relationship canvas"] [data-host-node="neighbor-farm"]')
  const detail = dom.container.querySelector('[aria-label="Selected saved connection"]')!
  expect(detail.textContent).toContain('neighbor.internal')
  expect(detail.textContent).toContain('Tailcat · Channel connected')
  expect(detail.textContent).not.toContain('Connection test')
  await dom.click('[aria-label="Selected saved connection"] .mesh-explorer__detail-actions button:last-child')
  await nodeReady()
  expect(dom.container.querySelector('[data-resource-editor]')?.getAttribute('data-resource-editor')).toBe('neighbor-farm')
  expect(save).not.toHaveBeenCalled()
})

it('shares the local map anchor and keeps saved Hosts during path focus, failed reads and Relay shutdown', async () => {
  const identity = { peerId: 'this-core', publicKey: 'fixture', epoch: 1 }
  let next = { ...observed, identity, apply: { state: 'active' }, network: {
    protocol: 1, networkId: 'fixture-network', state: 'active', identity,
    peers: [{ peerId: 'distant-gateway', state: 'connected', connectionId: 'mesh-fixture-link', rttMs: 11 }],
    records: [], routes: [], circuits: [],
  } } as MeshNetworkInspection
  let rejectObservation = false
  vi.mocked(api.mesh.call).mockImplementation(async method => {
    if (method === 'mesh.inspect' && rejectObservation) throw Error('Original Relay temporarily unavailable')
    return structuredClone(method === 'mesh.inspect' ? next : saved) as never
  })
  await dom.render(<SettingsPanel initialSection="hosts" onClose={vi.fn()} />)
  const canvas = () => dom.container.querySelector('[aria-label="Network relationship canvas"]')
  await vi.waitFor(() => {
    expect(dom.container.querySelector('[data-geography-row="saved:host:selected-farm"]')).not.toBeNull()
    expect(dom.container.querySelector('[data-geography-row="relay:distant-gateway"]')).not.toBeNull()
    expect(dom.container.querySelector('[data-geography-row="saved:client"]')).not.toBeNull()
    expect(dom.container.querySelector('[data-geography-row="relay:this-core"]')).toBeNull()
    expect(canvas()?.querySelectorAll('.react-flow')).toHaveLength(1)
  })
  expect(canvas()?.querySelector('.mesh-geography__atlas')).not.toBeNull()
  expect(canvas()?.querySelectorAll('[data-geographic-point], .mesh-explorer-edge')).toHaveLength(0)
  expect(dom.container.querySelector('.mesh-explorer__map-key')?.textContent).toContain('0 located')
  await dom.click('[aria-label="Network view"] button:nth-child(2)')
  expect(dom.container.querySelector('.mesh-explorer__map-key')?.textContent).toContain('Connection diagram')
  expect(dom.container.querySelector('[aria-label="Map source"]')).toBeNull()
  expect(canvas()?.querySelector('[data-id="saved:client"] [data-shared-local]')).not.toBeNull()
  await dom.click('[data-id="relay:distant-gateway"] button')
  await dom.click('[aria-label="Network scope"] button:last-of-type')
  expect(canvas()?.querySelector('[data-host-node="selected-farm"][data-dimmed]')).not.toBeNull()
  await dom.click('[aria-label="Network scope"] button:first-of-type')
  expect(canvas()?.querySelector('[data-host-node="selected-farm"]:not([data-dimmed])')).not.toBeNull()
  const refresh = '.mesh-explorer__header > button:last-child'
  rejectObservation = true
  await dom.click(refresh)
  expect(canvas()?.querySelector('[data-id="relay:distant-gateway"]')).not.toBeNull()
  expect(dom.container.querySelector('.mesh-explorer__heading')?.textContent).toContain('Last confirmed')
  await dom.click('[data-host-node="neighbor-farm"]')
  rejectObservation = false
  next = observed
  await dom.click(refresh)
  expect(canvas()?.querySelector('[data-id="relay:distant-gateway"]')).toBeNull()
  expect(canvas()?.querySelector('[data-host-node="selected-farm"]')).not.toBeNull()
  expect(canvas()?.querySelector('[data-id="saved:client"] .mesh-saved-client')).not.toBeNull()
  expect(dom.container.querySelector('[aria-label="Selected saved connection"]')?.textContent).toContain('Tailcat')
  expect(dom.container.querySelector('.mesh-explorer__heading')?.textContent).toContain('Mesh Relay is off on this Core')
})

it('keeps observed Relay peers separate when the local peer identity is unavailable', async () => {
  const unconfirmed: MeshNetworkInspection = { ...observed, apply: { state: 'active' }, network: {
    protocol: 1, networkId: 'fixture-network', state: 'active', identity: null,
    peers: [{ peerId: 'selected-farm', state: 'connected', connectionId: 'mesh-fixture-link', rttMs: 11 }],
    records: [], routes: [], circuits: [],
  } }
  vi.mocked(api.mesh.call).mockImplementation(async method => structuredClone(method === 'mesh.inspect' ? unconfirmed : saved) as never)
  await dom.render(<SettingsPanel initialSection="hosts" onClose={vi.fn()} />)
  await vi.waitFor(() => {
    expect(dom.container.querySelector('[data-geography-row="relay:selected-farm"]')).not.toBeNull()
    expect(dom.container.querySelector('[data-geography-row="saved:host:selected-farm"]')).not.toBeNull()
    expect(dom.container.querySelector('[data-geography-row="saved:client"]')).not.toBeNull()
    expect(dom.container.querySelector('[data-shared-local]')).toBeNull()
  })
})

it('continues to show saved routes when Mesh has only a local peer', async () => {
  const identity = { peerId: 'this-core', publicKey: 'fixture', epoch: 1 }
  const own: MeshNetworkInspection = { ...observed, identity, apply: { state: 'active' }, network: {
    protocol: 1, networkId: 'fixture-network', state: 'active', identity, peers: [], records: [], routes: [], circuits: [],
  } }
  vi.mocked(api.mesh.call).mockImplementation(async method => structuredClone(method === 'mesh.inspect' ? own : saved) as never)
  await dom.render(<SettingsPanel initialSection="hosts" onClose={vi.fn()} />)
  await meshReady()
  await vi.waitFor(() => expect(dom.container.querySelector('.mesh-explorer__heading')?.textContent).toContain('No Relay peers observed'))
  expect(dom.container.querySelector('[aria-label="Map nodes"] [data-host-node="selected-farm"]')).not.toBeNull()
})

it('fills only the local Mac map draft after an explicit OS location read and saves only the client annotation', async () => {
  const locate = vi.fn(async (): Promise<MacMapLocationResult> => ({ state: 'located', latitude: 0, longitude: 45 }))
  const saveConfig = vi.spyOn(api.config, 'save').mockImplementation(async next => next)
  const publish = vi.spyOn(api.nodePublishing, 'owner')
  api.ui.requestMacMapLocation = locate
  try {
    await dom.render(<SettingsPanel initialSection="hosts" onClose={vi.fn()} />)
    await dom.click('.mesh-explorer__header > button:first-of-type')
    const action = '.mesh-locations-panel__position button'
    const field = () => dom.container.querySelector<HTMLInputElement>('[aria-label="Latitude, longitude"]')!
    expect(locate).not.toHaveBeenCalled()
    await dom.click(action)
    expect(locate).toHaveBeenCalledTimes(1)
    expect(field().value).toBe('0.0000, 45.0000')
    expect(dom.container.querySelector('.mesh-location-picker .mesh-geography__pin')?.getAttribute('cx')).toBe('625')
    expect(dom.container.querySelector('[data-geographic-point="saved:client"]')).toBeNull()
    expect(saveConfig).not.toHaveBeenCalled()
    await dom.click('.mesh-locations-panel [data-settings-save-bar] button')
    await vi.waitFor(() => expect(dom.container.querySelector('[data-geographic-point="saved:client"]')?.getAttribute('data-world-x')).toBe('625'))
    expect(useAppStore.getState().config?.meshMapLocations).toEqual({ local: '0.0000, 45.0000' })
    expect(publish).not.toHaveBeenCalled()
  } finally { delete api.ui.requestMacMapLocation }
})

it('automatically plots the local public egress estimate and lets a manual pin take precedence', async () => {
  const estimate = vi.fn(async () => ({ source: 'public-egress' as const, label: 'Example region', latitude: 31, longitude: 121, accuracyKm: 120 }))
  const locate = vi.fn()
  const locations = vi.spyOn(api.nodePublishing, 'call')
  const remoteReads = () => locations.mock.calls.filter(([method, params]) => method === 'node.location' && 'hostId' in params && params.hostId === 'selected-farm')
  api.ui.estimateLocalMapLocation = estimate
  api.ui.requestMacMapLocation = locate
  vi.spyOn(api.config, 'save').mockImplementation(async next => next)
  try {
    await dom.render(<SettingsPanel initialSection="hosts" onClose={vi.fn()} />)
    const localPin = () => dom.container.querySelector('[data-geographic-point="saved:client"]')
    await vi.waitFor(() => expect(localPin()?.hasAttribute('data-approximate')).toBe(true))
    expect(dom.container.querySelector('[data-geography-row="saved:client"]')?.textContent).toContain('Estimated from public egress · ±120 km')
    expect(dom.container.querySelectorAll('[data-geographic-point]')).toHaveLength(1)
    expect(estimate).toHaveBeenCalledTimes(1)
    expect(locate).not.toHaveBeenCalled()
    expect(useAppStore.getState().config?.meshMapLocations).toBeUndefined()
    await dom.click('.mesh-explorer__header > button:first-of-type')
    await input(dom.container.querySelector<HTMLInputElement>('[aria-label="Latitude, longitude"]')!, '45, -90')
    await dom.click('.mesh-locations-panel [data-settings-save-bar] button')
    await vi.waitFor(() => expect(localPin()?.getAttribute('data-world-x')).toBe('250'))
    expect(localPin()?.hasAttribute('data-approximate')).toBe(false)
    expect(estimate).toHaveBeenCalledTimes(1)
    expect(remoteReads(), 'remote location reads after saving this device').toHaveLength(1)
    await input(dom.container.querySelector<HTMLInputElement>('[aria-label="Latitude, longitude"]')!, '')
    await dom.click('.mesh-locations-panel [data-settings-save-bar] button')
    await vi.waitFor(() => expect(localPin()?.hasAttribute('data-approximate')).toBe(true))
    expect(remoteReads(), 'remote location reads after clearing this device').toHaveLength(1)
  } finally {
    delete api.ui.estimateLocalMapLocation
    delete api.ui.requestMacMapLocation
  }
})

it('uses a published local location without asking for an IP estimate', async () => {
  const estimate = vi.fn(async () => null)
  api.ui.estimateLocalMapLocation = estimate
  const node = { runtimeId: 'local-original', ownerInstanceId: 'local-owner', alias: 'desktop' }
  const publishing = vi.spyOn(api.nodePublishing, 'call').mockResolvedValue({ node, location: { source: 'node', label: 'Office', latitude: 0, longitude: 45 } } as never)
  try {
    await dom.render(<SettingsPanel initialSection="hosts" onClose={vi.fn()} />)
    await vi.waitFor(() => expect(dom.container.querySelector('[data-geographic-point="saved:client"]')?.getAttribute('data-world-x')).toBe('625'))
    expect(estimate).not.toHaveBeenCalled()
  } finally {
    publishing.mockRestore()
    delete api.ui.estimateLocalMapLocation
  }
})

it('keeps the confirmed local position until its own refresh replies', async () => {
  const node = { runtimeId: 'local-original', ownerInstanceId: 'local-owner', alias: 'desktop' }
  const position = { source: 'node', label: 'Office', latitude: 0, longitude: 45 }
  const pending = Promise.withResolvers<{ node: typeof node; location: typeof position }>()
  let refresh = false
  let remoteReads = 0
  const publishing = vi.spyOn(api.nodePublishing, 'call').mockImplementation(async (method, params) => {
    if (method === 'node.location' && 'hostId' in params && params.hostId === 'local') {
      return (refresh ? await pending.promise : { node, location: position }) as never
    }
    if (method === 'node.location' && 'hostId' in params && params.hostId === 'selected-farm') remoteReads++
    return { node, location: null } as never
  })
  const pin = () => dom.container.querySelector('[data-geographic-point="saved:client"]')
  try {
    await dom.render(<SettingsPanel initialSection="hosts" onClose={vi.fn()} />)
    await vi.waitFor(() => expect(pin()?.getAttribute('data-world-x')).toBe('625'))
    refresh = true
    await dom.click('.mesh-explorer__header > button:last-of-type')
    await vi.waitFor(() => expect(remoteReads).toBe(2))
    expect(pin()?.getAttribute('data-world-x'), 'last local point while its own read is pending').toBe('625')
    await act(async () => pending.resolve({ node, location: { ...position, longitude: 90 } }))
    await vi.waitFor(() => expect(pin()?.getAttribute('data-world-x')).toBe('750'))
  } finally {
    publishing.mockRestore()
  }
})

it('a Mac location result after switching devices leaves the original and remote drafts untouched', async () => {
  let complete!: (result: MacMapLocationResult) => void
  const locate = vi.fn(() => new Promise<MacMapLocationResult>(resolve => { complete = resolve }))
  api.ui.requestMacMapLocation = locate
  try {
    await dom.render(<SettingsPanel initialSection="hosts" onClose={vi.fn()} />)
    await dom.click('.mesh-explorer__header > button:first-of-type')
    await dom.click('.mesh-locations-panel__position button')
    await dom.click('[data-host-node="neighbor-farm"]')
    await dom.click('[aria-label="Selected saved connection"] .mesh-explorer__detail-actions button:first-child')
    expect(dom.container.querySelector('.mesh-locations-panel__position button')).toBeNull()
    await act(async () => complete({ state: 'located', latitude: 40, longitude: 35 }))
    const field = () => dom.container.querySelector<HTMLInputElement>('[aria-label="Latitude, longitude"]')!
    expect(field().value).toBe('')
    await dom.click('.mesh-explorer__header > button:first-of-type')
    expect(field().value).toBe('')
    locate.mockResolvedValueOnce({ state: 'denied' })
    await input(field(), '12, 34')
    await dom.click('.mesh-locations-panel__position button')
    expect(field().value).toBe('12, 34')
    expect(dom.container.querySelector('.mesh-locations-panel__position [role=status]')?.textContent).toContain('allow AgentMux')
    await dom.click('.mesh-locations-panel__position button')
    await input(field(), '56, 78')
    await act(async () => complete({ state: 'located', latitude: 40, longitude: 35 }))
    expect(field().value).toBe('56, 78')
  } finally { delete api.ui.requestMacMapLocation }
})

it('saves the exact selected device map location, projects it alongside zero and leaves unplaced devices visible', async () => {
  const original = config.hosts
  vi.spyOn(api.config, 'save').mockImplementation(async next => next)
  await dom.render(<SettingsPanel initialSection="hosts" onClose={vi.fn()} />)
  await meshReady()
  await dom.click('[data-host-node="neighbor-farm"]')
  await dom.click('[aria-label="Selected saved connection"] .mesh-explorer__detail-actions button:first-child')
  const field = () => dom.container.querySelector<HTMLInputElement>('[aria-label="Latitude, longitude"]')!
  const saveButton = () => dom.container.querySelector<HTMLButtonElement>('.mesh-locations-panel [data-settings-save-bar] button')!
  const pin = (id: string) => dom.container.querySelector(`[data-geographic-point="${id}"]`)
  await input(field(), '100, 0')
  expect(saveButton().disabled).toBe(true)
  await input(field(), '45, -90')
  expect(pin('saved:host:neighbor-farm')).toBeNull()
  await dom.click('.mesh-locations-panel [data-settings-save-bar] button')
  await vi.waitFor(() => expect(pin('saved:host:neighbor-farm')?.getAttribute('data-world-y')).toBe('125'))
  expect(pin('saved:host:neighbor-farm')?.getAttribute('data-world-x')).toBe('250')
  const firstNode = dom.container.querySelector('[aria-label="Map nodes"] [data-geography-row]')
  expect(firstNode?.getAttribute('data-geography-row')).toBe('saved:host:neighbor-farm')
  expect(dom.container.querySelector('.mesh-explorer__canvas .mesh-geography__grid [data-equator]')?.getAttribute('y1')).toBe('250')
  expect(pin('saved:host:selected-farm')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Map nodes"]')?.textContent).toContain('Location unknown')
  expect(dom.container.querySelector('[data-host-node="selected-farm"]')).not.toBeNull()
  expect(useAppStore.getState().config?.hosts).toEqual(original)
  await dom.click('.mesh-explorer__header > button:first-of-type')
  const picker = dom.container.querySelector<HTMLButtonElement>('[aria-label="Pick device location on the map"]')!
  vi.spyOn(picker, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 40, 400, 200))
  await act(async () => picker.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: 320, clientY: 90 })))
  expect(field().value).toBe('45.0000, 90.0000')
  expect(pin('saved:client')).toBeNull()
  await act(async () => picker.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: 220, clientY: 140 })))
  expect(field().value).toBe('0.0000, 0.0000')
  await dom.click('.mesh-locations-panel [data-settings-save-bar] button')
  await vi.waitFor(() => expect(pin('saved:client')?.getAttribute('data-world-x')).toBe('500'))
  expect(pin('saved:client')?.getAttribute('data-world-y')).toBe('250')
  await input(field(), '')
  await dom.click('.mesh-locations-panel [data-settings-save-bar] button')
  await vi.waitFor(() => expect(pin('saved:client')).toBeNull())
  await dom.click('[data-host-node="neighbor-farm"]')
  await dom.click('[aria-label="Selected saved connection"] .mesh-explorer__detail-actions button:first-child')
  await input(field(), '')
  await dom.click('.mesh-locations-panel [data-settings-save-bar] button')
  await vi.waitFor(() => expect(dom.container.querySelectorAll('.mesh-explorer__canvas [data-geographic-point]')).toHaveLength(0))
  expect(dom.container.querySelector('.mesh-explorer__canvas .mesh-geography__atlas')).not.toBeNull()
  expect(useAppStore.getState().config?.meshMapLocations).toEqual({})
})

it('keeps annotations on the selected Relay peer within its network, independent of a saved Host with the same ID', async () => {
  const id = 'neighbor-farm'
  let networkId = 'first-network'
  const identity = { peerId: 'local-peer', publicKey: 'fixture', epoch: 1 }
  vi.mocked(api.mesh.call).mockImplementation(async method => (method === 'mesh.inspect' ? {
    ...observed, identity, network: { protocol: 1, networkId, state: 'active', identity,
      peers: [{ peerId: id, state: 'connected', connectionId: 'link', rttMs: 3 }], records: [], routes: [], circuits: [] },
  } : saved) as never)
  vi.spyOn(api.config, 'save').mockImplementation(async next => next)
  await dom.render(<SettingsPanel initialSection="hosts" onClose={vi.fn()} />)
  const peer = '[data-geography-row="relay:neighbor-farm"]'
  await vi.waitFor(() => expect(dom.container.querySelector(peer)).not.toBeNull())
  await dom.click(peer)
  await dom.click('[aria-label="Selected network object"] > div button')
  await input(dom.container.querySelector<HTMLInputElement>('[aria-label="Latitude, longitude"]')!, '0, -90')
  await dom.click('.mesh-locations-panel [data-settings-save-bar] button')
  const marker = () => dom.container.querySelector('[data-geographic-point="relay:neighbor-farm"]')
  await vi.waitFor(() => expect(marker()?.getAttribute('data-world-x')).toBe('250'))
  expect(useAppStore.getState().config?.meshNetworkMapLocations).toEqual({ [JSON.stringify([networkId, id])]: '0, -90' })
  expect(dom.container.querySelector('[data-geographic-point="saved:host:neighbor-farm"]')).toBeNull()
  await dom.click('[aria-label="Network view"] button:last-child')
  expect(dom.container.querySelector('[aria-label="Selected network object"]')?.textContent).toContain('Marked on this device')
  await dom.click('[aria-label="Network view"] button:first-child')
  expect(marker()).not.toBeNull()
  networkId = 'other-network'
  await dom.click('.mesh-explorer__header > button:last-child')
  await vi.waitFor(() => expect(marker()).toBeNull())
  expect(dom.container.querySelector(peer)).not.toBeNull()
})

it('finds a saved endpoint by its confirmed node name and opens the selected original device', async () => {
  const original = { v: 2 as const, serverId: 'endpoint-one', daemonPublicKeyB64: 'Hx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8=', relay: { endpoint: 'gateway.example', useTls: true } }
  const other = { ...original, serverId: 'endpoint-two' }
  const unbound = { ...original, daemonPublicKeyB64: 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=' }
  const urls = [original, other, unbound].map(offer => connectionLinkUrl('https://gateway.example', offer))
  useAppStore.setState({ meshDeviceLinks: { draft: '', saved: urls, bindings: {
    [meshDeviceMapId(original)]: { runtimeId: 'first-runtime', alias: 'studio-one' },
  } } })
  const open = vi.spyOn(api.ui, 'openMeshDevice').mockResolvedValue({ runtimeId: 'second-runtime', link: urls[1]! })
  const inspect = vi.spyOn(api.nodePublishing, 'readDevice').mockImplementation(async request => {
    if (request.method !== 'node.inspect') return null
    const index = urls.indexOf(request.link)
    if (index !== 0 && index !== 1) return null
    return { node: { runtimeId: index === 0 ? 'first-runtime' : 'second-runtime', ownerInstanceId: 'owner-' + index,
      alias: index === 0 ? 'studio-one' : 'studio-two', displayName: 'Studio Mac' } } as never
  })
  await dom.render(pane(undefined, 'devices'))
  await vi.waitFor(() => expect(useAppStore.getState().meshDeviceLinks.bindings?.[meshDeviceMapId(other)]?.displayName).toBe('Studio Mac'))
  await dom.click(meshNav)
  await meshReady()
  const initialReads = inspect.mock.calls.length
  await dom.click('[aria-label="Network view"] button:last-child')
  await dom.click('[aria-label="Network objects"] button:last-child')
  const search = dom.container.querySelector<HTMLInputElement>('.mesh-explorer__search input')!
  await input(search, 'sTuDiO mAc')
  const matches = [...dom.container.querySelectorAll<HTMLButtonElement>('[data-mesh-object="device"]')]
  expect(matches.map(row => row.querySelector('strong')?.textContent)).toEqual(['Studio Mac', 'Studio Mac'])
  expect(matches.map(row => row.querySelector('span:last-child small')?.textContent)).toEqual([original.serverId, other.serverId])
  await act(async () => matches[1]!.click())
  const detail = '[aria-label="Selected device endpoint"]'
  expect(dom.container.querySelector(detail + ' h4')?.textContent).toBe('Studio Mac')
  expect(dom.container.querySelector(detail + ' code')?.textContent).toBe(other.serverId)
  expect(inspect).toHaveBeenCalledTimes(initialReads)
  await dom.click(detail + ' .mesh-explorer__detail-actions button:last-child')
  const selected = '[data-expanded=true]'
  await vi.waitFor(() => expect(dom.container.querySelector(selected + ' .cluster-machine-disclosure')?.getAttribute('data-settings-field')).toBe('saved-device:' + meshDeviceMapId(other)))
  expect(open).not.toHaveBeenCalled()
  await dom.click(selected + ' .cluster-machine-manage')
  expect(open).toHaveBeenCalledExactlyOnceWith({ deviceLinks: [urls[1]], expectedRuntimeId: 'second-runtime' })
  const binding = () => useAppStore.getState().meshDeviceLinks.bindings?.[meshDeviceMapId(other)]
  expect(binding()?.displayName).toBe('Studio Mac')
  inspect.mockImplementation(async request => request.method === 'node.inspect' && request.link === urls[1]
    ? { node: { runtimeId: 'second-runtime', ownerInstanceId: 'owner-1', alias: 'studio-two' } } as never : null)
  await dom.click('[data-cluster-page="devices"] [data-settings-observation-refresh]')
  await vi.waitFor(() => expect(binding()).toEqual({ runtimeId: 'second-runtime', alias: 'studio-two' }))
})

it('places a device at its published location and opens the selected gateway route from its original Devices row', async () => {
  const offer = { v: 2 as const, serverId: 'outbound-workstation', daemonPublicKeyB64: 'Hx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8=', relay: { endpoint: 'gateway.example', useTls: true } }
  const second = { ...offer, relay: { ...offer.relay, endpoint: 'second.example' } }
  const urls = [offer, second].map(item => connectionLinkUrl('https://' + item.relay.endpoint, item))
  useAppStore.setState({ meshDeviceLinks: { draft: '', saved: urls } })
  const reads = vi.spyOn(api.nodePublishing, 'deviceLocation').mockResolvedValue({
    node: { runtimeId: 'endpoint-runtime', ownerInstanceId: 'endpoint-instance', alias: 'workstation' },
    location: { source: 'node', label: 'Workshop', latitude: 0, longitude: 90 },
  })
  const open = vi.spyOn(api.ui, 'openMeshDevice').mockResolvedValue(undefined)
  await dom.render(<SettingsPanel initialSection="hosts" onClose={vi.fn()} />)
  await vi.waitFor(() => expect(dom.container.querySelector('[data-geographic-point^="device:"]')?.getAttribute('data-world-x')).toBe('750'))
  expect(dom.container.querySelectorAll('[data-mesh-device="outbound-workstation"]')).toHaveLength(1)
  expect(open).not.toHaveBeenCalled()
  expect(reads).toHaveBeenCalledTimes(1)
  await dom.click('[data-mesh-device="outbound-workstation"]')
  await dom.click('[aria-label="Network view"] button:last-child')
  const inspector = '[aria-label="Selected device endpoint"]'
  expect(dom.container.querySelector(inspector)?.textContent).toContain('Workshop · Reported by node')
  await dom.click(inspector + ' .mesh-explorer__detail-actions button:last-child')
  const openedRow = '[data-expanded=true] .cluster-machine-disclosure'
  await vi.waitFor(() => expect(dom.container.querySelector(openedRow)?.getAttribute('aria-controls')).toBeTruthy())
  expect(dom.container.querySelector(openedRow)?.getAttribute('data-settings-field')).toBe('saved-device:' + meshDeviceMapId(offer))
  expect(open).not.toHaveBeenCalled()
  const explicit = dom.container.querySelector<HTMLButtonElement>('[data-expanded=true] button[aria-label="Remote View via second.example"]')!
  expect(explicit).toBeTruthy()
  await act(async () => explicit.click())
  expect(open).toHaveBeenCalledExactlyOnceWith(urls[1])
})

it('the Devices page opens the exact Remote View across saved Relay, SSH and Tailcat paths', async () => {
  const offer = { v: 2 as const, serverId: 'original-relay-device', daemonPublicKeyB64: 'Hx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8=', relay: { endpoint: 'gateway.example', useTls: true } }
  const url = connectionLinkUrl('https://gateway.example', offer)
  const close = vi.fn()
  const open = vi.spyOn(api.ui, 'openMeshDevice').mockResolvedValue(undefined)
  config = { ...config, hosts: [...config.hosts, { id: 'tailcat-device', label: 'Tailcat Studio', kind: 'ssh', transport: 'tailcat', hostname: '', tailcat: { address: 'tailcat-test', keyFile: 'test-key' } }] }
  useAppStore.setState({ config, meshDeviceLinks: { draft: '', saved: [url] } })
  vi.spyOn(api.nodePublishing, 'readDevice').mockResolvedValue({
    node: { runtimeId: 'neighbor-original-runtime', ownerInstanceId: 'endpoint-instance', alias: 'workstation' },
  } as never)
  await dom.render(<SettingsPanel initialSection="devices" onClose={close} />)
  await vi.waitFor(() => expect(dom.container.querySelectorAll('.cluster-machine')).toHaveLength(4))
  expect(dom.container.querySelector('.cluster-machine[data-cluster-host^="device:"]')).toBeNull()
  await dom.click('[data-cluster-host="neighbor-farm"] [aria-label^="Remote View for"]')
  await dom.click('[data-cluster-host="selected-farm"] [aria-label^="Remote View for"]')
  open.mockRejectedValueOnce(new Error('Tailcat authentication needs its original key.'))
  await dom.click('[data-cluster-host="tailcat-device"] [aria-label^="Remote View for"]')
  expect(open.mock.calls).toEqual([[{ candidates: [{ hostId: 'neighbor-farm' }, { deviceLinks: [url] }], expectedRuntimeId: 'neighbor-original-runtime' }],
    [{ hostId: 'selected-farm' }], [{ hostId: 'tailcat-device' }]])
  expect(dom.container.querySelector('[data-cluster-host="tailcat-device"] [role="status"]')?.textContent).toContain('original key')
  await dom.click('.cluster-add-device')
  await dom.click('[data-mesh-add="relay"]')
  expect(dom.container.querySelector('.cluster-machines [aria-label="Device access link"]')).not.toBeNull()
  await dom.click('[data-mesh-add="tailcat"]')
  await vi.waitFor(() => expect(dom.container.querySelector('input[aria-label="Tailcat address"]')).not.toBeNull())
  expect(close).not.toHaveBeenCalled()
})

it('shares the connected separate Mesh identity from the device directory', async () => {
  useAppStore.setState({ meshGatewayRuntimeId: 'separate-mesh-core' })
  await dom.render(<SettingsPanel initialSection="devices" onClose={vi.fn()} />)
  await ready()
  const button = (container: string, label: string) => {
    const buttons = [...dom.container.querySelectorAll<HTMLButtonElement>(container + ' button')]
    const node = buttons.find(item => item.textContent === label)
    expect(node).toBeTruthy()
    return node!
  }
  await act(async () => button('.cluster-machines-hero', 'Share this device').click())
  await vi.waitFor(() => expect(dom.container.querySelector('[data-quick-view="mesh-share"]')).not.toBeNull())
  await act(async () => button('[data-quick-view="mesh-share"]', 'Create the access link').click())
  const panel = '[data-cluster-node-panel="mesh-configuration"]'
  await vi.waitFor(() => expect(dom.container.querySelector(panel + ' .mesh-access-links')?.hasAttribute('open')).toBe(true))
  expect(vi.mocked(api.mesh.call).mock.calls.some(([method, , context]) =>
    method === 'settings.mesh.inspect' && context?.separateRuntimeId === 'separate-mesh-core')).toBe(true)
  expect(dom.container.querySelector(panel + ' .mesh-network-heading')?.textContent).toContain('Separate Mesh identity')
})

it('submits same-Runtime SSH, signed Relay and paired links, and reports the actual choice', async () => {
  const runtimeId = 'neighbor-original-runtime'
  const offer = { v: 2 as const, serverId: 'original-lan-device', daemonPublicKeyB64: 'Hx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8=', relay: { endpoint: 'original-device.local:8443', useTls: false } }
  const direct = connectionOfferUrl('http://original-device.local:8443', offer)
  const gateway = connectionOfferUrl('https://first-gateway.example', { ...offer, relay: { endpoint: 'first-gateway.example', useTls: true } })
  const open = vi.spyOn(api.ui, 'openMeshDevice').mockResolvedValue({ runtimeId, candidate: 2, link: gateway,
    failures: [{ candidate: 0, phase: 'transport', outcome: 'failed' }] })
  vi.spyOn(api.hostRoutes, 'call').mockResolvedValue({ edges: [
    { edgeId: 'paired-relay', kind: 'relay', runtimeId, label: 'Signed relay' },
    { edgeId: 'unrelated-relay', kind: 'relay', runtimeId: 'other-runtime', label: 'Another signed relay' },
  ] } as never)
  config = { ...config, hosts: config.hosts.map(host => host.id === 'neighbor-farm' && host.kind === 'ssh'
    ? { ...host, hostname: 'original-device.local', transport: 'ssh', runtimeId } : host) }
  const ssh = config.hosts.find(host => host.id === 'neighbor-farm')!
  useAppStore.setState({ config, meshDeviceLinks: { draft: '', saved: [direct, gateway],
    bindings: { [meshDeviceMapId(offer)]: { runtimeId, alias: 'Original device' } } },
    hostChecks: { [ssh.id]: { state: 'error', input: ssh, detail: 'SSH connection timed out', observedAt: 1000 } } })
  await dom.render(<SettingsPanel initialSection="devices" onClose={vi.fn()} />)
  const openPairedDevice = '[data-cluster-host="neighbor-farm"] [aria-label^="Remote View for"]'
  await vi.waitFor(() => {
    expect(dom.container.querySelector(openPairedDevice)).not.toBeNull()
    expect(dom.container.querySelector('.cluster-machine[data-cluster-host^="device:"]')).toBeNull()
  })
  await dom.click(openPairedDevice)
  expect(open).toHaveBeenCalledExactlyOnceWith({ expectedRuntimeId: runtimeId,
    candidates: [{ hostId: 'neighbor-farm' }, { relayEdgeId: 'paired-relay' }, { deviceLinks: [direct, gateway] }] })
  await showDevice('neighbor-farm')
  expect(dom.container.querySelector('[aria-label="Remote View opening"]')?.textContent).toContain('first-gateway.example')
  await dom.click('[aria-label="Remote View via Signed relay (Relay)"]')
  expect(open).toHaveBeenLastCalledWith({ relayEdgeId: 'paired-relay', expectedRuntimeId: runtimeId })
  const explicit = [...dom.container.querySelectorAll<HTMLButtonElement>('[data-cluster-host="neighbor-farm"] button')]
    .find(button => button.textContent?.startsWith('Remote View via SSH'))
  expect(explicit).toBeDefined()
  await act(async () => explicit!.click())
  expect(open).toHaveBeenLastCalledWith({ hostId: 'neighbor-farm', expectedRuntimeId: runtimeId })
})

it('searches for machine resources and opens the original section in Devices', async () => {
  await dom.render(pane()); await meshReady()
  const query = dom.container.querySelector<HTMLInputElement>('[aria-label="Search settings"]')!
  await input(query, 'machine resources')
  await vi.waitFor(() => expect(dom.container.querySelector('[data-settings-search-result="devices:mesh-machines"]')).not.toBeNull())
  expect(dom.container.querySelector('[data-settings-search-result="hosts:mesh-machines"]')).toBeNull()
  await dom.click('[data-settings-search-result="devices:mesh-machines"]')
  expect(dom.container.querySelector('[data-settings-pane="devices"] [data-settings-field="mesh-machines"]')?.closest('[hidden]')).toBeNull()
  await vi.waitFor(() => expect(document.activeElement).toBe(dom.container.querySelector('[data-settings-field="mesh-machines"]')))
})

it('device row disclosure shows only its own details and leaves Remote View independent', async () => {
  const open = vi.spyOn(api.ui, 'openMeshDevice').mockResolvedValue(undefined)
  await dom.render(pane(undefined, 'devices')); await ready()
  const row = (id: string) => dom.container.querySelector<HTMLElement>(`[data-cluster-host="${id}"]`)!
  const trigger = (id: string) => row(id).querySelector<HTMLButtonElement>('.cluster-machine-disclosure')!
  const details = (id: string) => document.getElementById(trigger(id).getAttribute('aria-controls')!)!
  const first = 'selected-farm', other = 'neighbor-farm'
  expect(details(first).hidden).toBe(true)
  await showDevice(first)
  expect(trigger(first).getAttribute('aria-expanded')).toBe('true')
  expect(details(first).hidden).toBe(false)
  expect(details(first).textContent).toContain('farm-original.internal')
  expect(details(other).hidden).toBe(true)
  expect(open).not.toHaveBeenCalled()
  await dom.click('[data-cluster-host="neighbor-farm"] [aria-label^="Remote View for"]')
  expect(open).toHaveBeenCalledExactlyOnceWith({ hostId: other, expectedRuntimeId: 'neighbor-original-runtime' })
  expect(details(first).hidden).toBe(false)
  expect(details(other).hidden).toBe(true)
  await showDevice(other)
  expect(details(first).hidden).toBe(true)
  expect(details(other).hidden).toBe(false)
  await dom.click(meshNav); await dom.click(devicesNav)
  expect(details(other).hidden).toBe(false)
  await dom.click('[data-cluster-host="neighbor-farm"] .cluster-machine-disclosure')
  expect(details(other).hidden).toBe(true)
})

it('keeps Mesh scope, direct neighbors and reachable endpoints separate', async () => {
  const self = '1'.repeat(64), gateway = '2'.repeat(64), other = '3'.repeat(64)
  const identity = { peerId: self, publicKey: 'fixture-public-key', epoch: 1 }
  let snapshot: MeshNetworkInspection = { ...observed, identity, apply: { state: 'active' }, network: {
    protocol: 1, state: 'active', identity, networkId: 'scope-fixture', records: [], circuits: [],
    peers: [{ peerId: gateway, state: 'connected', connectionId: 'fixture-connection', rttMs: 20 }],
    routes: [{ originPeerId: gateway, serverId: 'observed-endpoint', publisherGeneration: 'generation', hops: 1, path: [self, gateway], rttMs: 20, advertisedIngress: [] }],
  } }
  vi.mocked(api.mesh.call).mockImplementation(async method => (method === 'mesh.networks'
    ? { owner: saved.owner, networks: [] } : method === 'mesh.inspect' ? snapshot : saved) as never)
  await dom.render(pane()); await meshReady()
  const topology = () => dom.container.querySelector('.mesh-explorer__heading')?.textContent
  const facts = () => [...dom.container.querySelectorAll('.cluster-network-facts > div')].find(item => item.querySelector('dt')?.textContent === 'Direct neighbors')?.querySelector('dd')?.textContent
  await vi.waitFor(() => expect(dom.container.textContent).toContain('Manual peer network.'))
  expect(dom.container.querySelector('.mesh-paths-issue')).toBeNull()
  expect(dom.container.querySelector('.cluster-network-facts')?.textContent).toContain('Last check')
  expect(facts()).toBe('1')
  expect(topology()).toContain('2 known peers · 0 confirmed links · 1 reachable endpoint')

  snapshot = { ...snapshot, network: { ...snapshot.network!, membership: { revision: 2, validUntil: Date.now() + 60_000, members: [self, gateway, other] } } }
  await dom.click('.mesh-paths-pane [data-settings-observation-refresh]')
  await vi.waitFor(() => expect(dom.container.textContent).toContain('3 signed group members.'))
  expect(facts()).toBe('1')
  expect(topology()).toContain('3 known peers · 0 confirmed links · 1 reachable endpoint')
  expect(dom.container.textContent).not.toContain('Manual peer network.')
  expect(vi.mocked(api.mesh.call).mock.calls.every(([method]) => method === 'mesh.networks' || method === 'mesh.inspect' || method === 'settings.mesh.inspect')).toBe(true)
})

it('Mesh overview keeps the default network reachable during a pending directory read and after failure', async () => {
  let rejectDirectory!: (cause: Error) => void
  vi.mocked(api.mesh.call).mockImplementation(async method => {
    if (method === 'mesh.networks') return new Promise<never>((_, reject) => { rejectDirectory = reject })
    return structuredClone(method === 'mesh.inspect' ? observed : saved) as never
  })
  await dom.render(pane())
  await meshReady()
  await dom.click('.mesh-default-paths')
  await vi.waitFor(() => expect(api.mesh.call).toHaveBeenCalledWith('mesh.inspect', {}, expect.anything()))
  const paths = dom.container.querySelector('.mesh-paths-pane')
  expect(paths).not.toBeNull()
  await act(async () => rejectDirectory(Error('Directory unavailable')))
  expect(dom.container.textContent).toContain('Directory unavailable')
  expect(paths?.querySelector('.mesh-paths-issue')?.textContent).toContain('Showing the last confirmed network.')
  expect(paths?.querySelector('.cluster-network-facts')?.textContent).toContain('Last confirmed')
  expect(dom.container.querySelector('.mesh-paths-pane')).toBe(paths)
  await dom.click('.mesh-paths-pane [data-settings-observation-refresh]')
  expect(vi.mocked(api.mesh.call).mock.calls.filter(([method]) => method === 'mesh.inspect')).toHaveLength(2)
})

it('Mesh overview distinguishes published names, gateway addresses and peer IDs on a confirmed star', async () => {
  const own = '0'.repeat(64), hub = '8'.repeat(64), named = '1'.repeat(64), hidden = '2'.repeat(64)
  const domain = 'Studio'
  const identity = { peerId: own, publicKey: 'local-test-identity', epoch: 2 }
  const records = [own, named, hidden, hub].map(id => ({
    originPeerId: id, epoch: 2, revision: 1, networkId: domain, version: 1 as const, signature: 'fixture', publishers: [],
    advertisedIngress: id === hub ? [{ endpoint: 'relay.example:8444', useTls: true }] : [],
    neighbors: (id === hub ? [own, named, hidden] : [hub]).map(peerId => ({
      peerId, peerEpoch: 2, connectionId: [peerId, id].sort().join('-'), rttMs: 12,
      transport: { carrier: 'ws' as const, dialerPeerId: hub }
    }))
  }))
  const networks = [domain, 'Other'].map(domain => ({ domain, mode: 'manual', role: 'participant', apply: { state: 'active' } }))
  const snapshot = { ...observed, domain, identity, network: { protocol: 1, state: 'active', networkId: domain, identity,
    peers: [{ peerId: hub, state: 'connected', connectionId: records[0]!.neighbors[0]!.connectionId, rttMs: 12 }], records, routes: [], circuits: [],
    publishedNodes: [{ peerId: named, viaPeerId: hub, runtimeId: 'render-01', displayName: 'Render north', location: null }] } }
  vi.mocked(api.mesh.call).mockImplementation(async (method, input) => {
    if (method === 'mesh.networks') return { owner: observed.owner, originalDomain: domain, networks } as never
    if (method === 'mesh.inspect') return ('domain' in input && input.domain === domain ? snapshot : { ...observed, domain: 'Other', network: null }) as never
    throw Error('No extra reads or writes expected')
  })
  await dom.render(pane())
  const graph = () => dom.container.querySelector('[aria-label="Mesh domains connection diagram"]')!
  await vi.waitFor(() => expect(graph()?.textContent).toContain('Render north'))
  const source = (prefix: string) => graph().querySelector('[title^="' + prefix + '"]')!
  expect(source('Gateway address').getAttribute('title')).toContain('relay.example:8444')
  expect(source('Gateway address').textContent).toContain('relay.example:8444')
  expect(source('Published device name')).not.toBeNull()
  expect(source('Published device name').textContent).toContain('Render north')
  expect(source('Peer ID').getAttribute('title')).toContain(hidden)
  expect(graph().querySelectorAll('.mesh-domain-diagram__carrier')).toHaveLength(1)
  expect(graph().querySelector('.mesh-domain-diagram__carrier')?.textContent).toBe('WS')
  expect(graph().querySelector('details')?.textContent).toContain('shared Mesh profile')
  expect(vi.mocked(api.mesh.call).mock.calls.map(([method]) => method)).toEqual(['mesh.networks', 'mesh.inspect', 'mesh.inspect'])
})

it('shows independent Mesh domains in Settings and opens the shared endpoint through the selected domain', async () => {
  const self = '1'.repeat(64), target = '2'.repeat(64), hop = '3'.repeat(64)
  const daemonPublicKeyB64 = 'Hx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8='
  const identity = { peerId: self, publicKey: daemonPublicKeyB64, epoch: 1 }
  const first = 'workspace', other = 'laboratory'
  const offer = { v: 2 as const, serverId: 'shared-endpoint', daemonPublicKeyB64, originPeerId: target, relay: { endpoint: '127.0.0.1:8444', useTls: false } }
  const url = connectionOfferUrl('http://127.0.0.1:8444/', offer)
  const endpoint = { runtimeId: 'shared-runtime', daemonPublicKeyB64 }
  const snapshot = (domain: string): MeshNetworkInspection => {
    const path = domain === first ? [self, target] : [self, hop, target]
    return { ...observed, domain, identity, apply: { state: 'active' }, network: { protocol: 1, state: 'active', networkId: domain, identity,
      membership: { revision: 1, validUntil: Date.now() + 60_000, members: path },
      peers: [], records: [], circuits: [], routes: [{ originPeerId: target, serverId: offer.serverId, publisherGeneration: 'p', hops: path.length - 1, path, rttMs: 20, advertisedIngress: [], endpoint }],
      publishedNodes: [{ peerId: target, viaPeerId: target, runtimeId: endpoint.runtimeId, displayName: 'Shared Mac', location: null },
        ...(domain === other ? [{ peerId: hop, viaPeerId: hop, runtimeId: 'relay-runtime', displayName: 'Lab Relay', location: null }] : [])] } }
  }
  const second = snapshot(other)
  let secondReadFails = false
  const networks = [first, other].map(domain => ({ domain, role: 'participant', mode: 'signed', apply: { state: 'active' } }))
  vi.mocked(api.mesh.call).mockImplementation(async (method, input) => {
    if (method === 'mesh.networks') return { owner: saved.owner, originalDomain: first, networks } as never
    const domain = 'domain' in input ? input.domain : undefined
    if (method === 'mesh.inspect') {
      if (domain === other && secondReadFails) throw Error('The laboratory observation failed.')
      return snapshot(domain ?? first) as never
    }
    if (method === 'mesh.group.link') return { offer, url } as never
    return { ...saved, domain, configuration: { ...configuration, networkId: domain ?? first } } as never
  })
  vi.spyOn(api.hostRoutes, 'call').mockResolvedValue({ edges: [] } as never)
  const open = vi.spyOn(api.ui, 'openMeshDevice').mockResolvedValue({ runtimeId: endpoint.runtimeId, link: url })
  await dom.render(pane())
  await vi.waitFor(() => expect(dom.container.querySelector('[aria-label="Mesh domains connection diagram"]')).not.toBeNull())
  const list = dom.container.querySelector('[aria-label="Joined Mesh networks"]')!
  expect(list.querySelectorAll('article')).toHaveLength(2)
  expect(list.querySelector('[aria-label="Configure laboratory"]')).not.toBeNull()
  await dom.click('[aria-label="Inspect laboratory paths"]')
  await vi.waitFor(() => expect(dom.container.querySelector('.mesh-paths-pane .mesh-explorer__heading')?.textContent).toContain(other))
  expect(api.mesh.call).toHaveBeenCalledWith('settings.mesh.inspect', { domain: other }, expect.anything())
  secondReadFails = true
  await dom.click('.mesh-domain-diagram [data-settings-observation-refresh]')
  await vi.waitFor(() => expect(list.querySelector('article:last-child')?.textContent).toContain('Observation unavailable'))
  expect(list.querySelector('article:first-child')?.textContent).toContain('Active')
  expect(dom.container.querySelector('.mesh-paths-pane [role="status"]')?.textContent).toContain('Network observation unavailable')
  secondReadFails = false

  await dom.click(devicesNav)
  await vi.waitFor(() => expect(dom.container.querySelector('[aria-label="Devices across Mesh networks"]')).not.toBeNull())
  const device = dom.container.querySelector('[aria-label="Remote View Shared Mac on laboratory"]')!.closest('li')!
  expect(device.textContent).toContain('workspace · Mesh direct')
  expect(device.textContent).toContain('laboratory · Mesh via Lab Relay')
  expect(device.querySelectorAll('button')).toHaveLength(2)
  await dom.click('[aria-label="Remote View Shared Mac on laboratory"]')
  expect(api.mesh.call).toHaveBeenCalledWith('mesh.group.link', { networkId: other, domain: other, peerId: target, serverId: offer.serverId, ...endpoint }, { expectedOwner: second.owner })
  expect(open).toHaveBeenCalledOnce()
})

it('keeps manual access link sharing and its original endpoint on the Gateway page', async () => {
  const offer = { v: 2 as const, serverId: 'original-endpoint', daemonPublicKeyB64: 'Hx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8=', relay: { endpoint: '127.0.0.1:8444', useTls: false } }
  vi.mocked(api.mesh.call).mockImplementation(async method => (method === 'mesh.inspect' ? { ...observed, endpoint: { state: 'available', offer } } : saved) as never)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  await dom.render(pane({ section: 'network-node', field: 'mesh-configuration' })); await nodeReady()
  const manualLink = await vi.waitFor(() => {
    const details = dom.container.querySelector<HTMLDetailsElement>('details.mesh-access-links')
    expect(details?.querySelector('summary')?.textContent).toBe('Create an access link manually')
    return details!
  })
  await act(async () => { manualLink.open = true; manualLink.dispatchEvent(new Event('toggle')) })
  expect(manualLink.textContent).toContain('Open group members directly from Devices.')
  expect(manualLink.textContent).toContain('The target device approves who can open it.')
  await dom.click('.mesh-endpoint-source button')
  expect(copy).toHaveBeenCalledExactlyOnceWith(JSON.stringify(offer))
  expect(vi.mocked(api.mesh.call).mock.calls.every(([method]) => method === 'mesh.inspect' || method === 'settings.mesh.inspect' || method === 'mesh.code')).toBe(true)
})

it('opens the chosen group Runtime from Devices and retains the signed origin in Remote View', async () => {
  const self = '1'.repeat(64), peer = '2'.repeat(64), offline = '3'.repeat(64), unconfirmed = '4'.repeat(64)
  const key = 'Hx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8='
  const relay = { endpoint: '127.0.0.1:8444', useTls: false }
  const endpoints = ['runtime-one', 'runtime-two'].map((runtimeId, index) => ({
    serverId: 'group-endpoint-' + index, endpoint: { runtimeId, daemonPublicKeyB64: key }, originPeerId: peer,
    publisherGeneration: 'publication-' + index, path: [self, peer], hops: 1, rttMs: 20, advertisedIngress: [],
  }))
  const original = endpoints[1]!
  const offer = { v: 2 as const, serverId: original.serverId, daemonPublicKeyB64: key, originPeerId: peer, relay }
  const url = connectionOfferUrl('http://127.0.0.1:8444/', offer)
  const snapshot: MeshNetworkInspection = { ...observed, apply: { state: 'active' }, network: {
    protocol: 1, state: 'active', identity: { peerId: self, publicKey: key, epoch: 1 }, networkId: 'group-fixture',
    records: [], peers: [], circuits: [], routes: [...endpoints, {
      serverId: 'unconfirmed-endpoint', originPeerId: unconfirmed, publisherGeneration: 'unconfirmed-publication',
      path: [self, unconfirmed], hops: 1, rttMs: 24, advertisedIngress: [],
    }],
    membership: { revision: 3, validUntil: Date.now() + 60_000, members: [self, peer, offline, unconfirmed] },
  } }
  vi.mocked(api.mesh.call).mockImplementation(async method => {
    if (method === 'mesh.inspect') return snapshot as never
    if (method === 'mesh.group.link') return { offer, url } as never
    return saved as never
  })
  const open = vi.spyOn(api.ui, 'openMeshDevice').mockResolvedValue({ runtimeId: original.endpoint.runtimeId, link: url })
  await dom.render(pane(undefined, 'devices'))
  await vi.waitFor(() => expect(dom.container.querySelector('[aria-label="Remote View for runtime-two"]')).not.toBeNull())
  const groupDevices = dom.container.querySelector('[aria-label="Mesh group devices"]')
  expect(dom.container.querySelector('[data-cluster-page="devices"]')?.firstElementChild).toBe(groupDevices)
  expect(groupDevices?.textContent).toContain('The target device checks your access when you connect.')
  expect(groupDevices?.textContent).toContain('group-fixture · This Mac')
  expect(groupDevices?.textContent).not.toContain(snapshot.owner.runtimeId)
  expect(groupDevices?.textContent).toContain('Route available')
  expect(dom.container.querySelector('.cluster-machines-hero__content strong')?.textContent).toMatch(/local (or saved device|and saved devices)/)
  expect(dom.container.querySelector('[aria-label="Remote View for runtime-one"]')).not.toBeNull()
  expect(groupDevices?.textContent).toContain('No endpoint path observed')
  expect(groupDevices?.textContent).toContain('Endpoint identity unconfirmed')
  expect(groupDevices?.querySelectorAll('.cluster-discovered-device button').length).toBe(2)
  expect(open).not.toHaveBeenCalled()
  await dom.click('[aria-label="Remote View for runtime-two"]')
  expect(api.mesh.call).toHaveBeenCalledWith('mesh.group.link', {
    networkId: 'group-fixture', peerId: peer, serverId: original.serverId, ...original.endpoint,
  }, { expectedOwner: snapshot.owner })
  expect(open).toHaveBeenCalledOnce()
  expect(open).toHaveBeenCalledWith({ deviceLinks: [url], expectedRuntimeId: original.endpoint.runtimeId })
})
