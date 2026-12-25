// @vitest-environment happy-dom
import { fixturePath } from '../../../test/fixture-values.mjs'
import * as storeModule from '../src/renderer/src/store'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { installFileTreeGeometry } from './helpers/file-tree-geometry'
import { deferred } from './helpers/deferred'
import { ProjectFilesTool } from '../src/renderer/src/components/ProjectFilesTool'
import { originalSpaceWorkspace } from '../src/renderer/src/lib/original-space-navigation'
import { MeshAccessHelp } from '../src/renderer/src/components/MeshAccessHelp'
import { SettingsNavigation, meshDomainSettingsTarget } from '../src/renderer/src/components/SettingsNavigation'
import { deviceProjects } from '../src/renderer/src/components/SourceFolderNavigation'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { meshDeviceMapId } from '../src/shared/mesh-device-link'
import { meshSpaceSourceId } from '../src/shared/mesh-space-source'
import { originalGroupId } from '../src/renderer/src/lib/cross-device-project-groups'
import { hideSourceFolderInput, mountedSpaceTarget } from '../src/renderer/src/lib/space-mount-view'
import { spaceMountKey } from '../src/shared/space-mount'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const owner = { runtimeId: 'local-runtime', ownerInstanceId: 'local-owner' }
const runtimeId = 'studio-node-runtime', peerId = 'a'.repeat(64), own = 'b'.repeat(64)
const endpoint = { runtimeId, daemonPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' }
const route = { originPeerId: peerId, serverId: 'original-endpoint', endpoint, path: [own, peerId] }
const reference = { runtimeId, spaceId: 'retained-folder' }
const domain = 'bagakit-farm', zoneId = 'original-zone', workspaceId = 'original-workspace-id'
const hostId = meshSpaceSourceId({ ...endpoint, peerId, domain, serverId: route.serverId })
const approvedHostId = meshSpaceSourceId({ ...endpoint, peerId, domain: 'other-domain', serverId: route.serverId })
const target = { hostId: approvedHostId, reference, zoneId, workspaceId }
const resource = { id: workspaceId, hostId: 'local', path: fixturePath('workspace/example/work'), name: 'Original project' }
const snapshot = {
  reference, source: { runtimeId, ownerInstanceId: 'original-endpoint-owner' }, revision: 2,
  scope: { space: { spaceId: reference.spaceId, name: resource.name, kind: 'folder', hostId: 'local', directoryPath: resource.path, projectId: null },
    zones: [{ zoneId, workspaceId, kind: 'directory', hostId: 'local', directoryPath: resource.path, branch: null }],
    bindings: [{ spaceId: reference.spaceId, zoneId }],
    tabs: [{ tabId: 'held-tab', zoneId, workspaceId, name: 'Retained Studio Node Tab', regionIds: ['original-region'] }],
    regions: [{ tabId: 'held-tab', regionId: 'original-region', kind: 'launcher', agentSessionId: null, runId: null }] }
}

afterEach(() => vi.restoreAllMocks())

async function search(value: string) {
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Find Spaces"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('reads only the selected device, mounts its original Tab and preserves the current work on a failed read', async () => {
  let offline = false
  let networks = [domain, 'other-domain']
  const mesh = vi.spyOn(api.mesh, 'call').mockImplementation(async (method, params) => {
    if (offline) throw new Error('Original Mesh observation is unavailable.')
    if (method === 'mesh.networks') return { owner, networks: networks.map(domain => ({ domain, mode: 'signed', apply: { state: 'active' } })) } as never
    const selected = (params as { domain: string }).domain
    return { owner, domain: selected, apply: { state: selected === domain ? 'active' : 'unavailable' }, network: {
      identity: { peerId: own, epoch: 1 }, records: [], peers: [], circuits: [], membership: { members: [peerId, own] },
      routes: [selected === domain ? route : { ...route, path: [own, 'another-relay', peerId] }], publishedNodes: [{ displayName: 'Studio Node', peerId, runtimeId }]
    } } as never
  })
  const mount = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (method, input) => {
    if (method === 'pathStyle') return { runtimeId, home: fixturePath('workspace/example') } as never
    if (method === 'meshFolders') {
      if (input.hostId !== approvedHostId) throw new Error('The original device did not authorize this reader.')
      return [{ target, resource }] as never
    }
    if (method === 'snapshot') return snapshot as never
    throw new Error('Opening an existing Space must not register or write anything.')
  })
  const before = useAppStore.getState().workbenchSpaceSelection
  await dom.render(<WorkspaceSidebar />)
  const click = async (label: string, container: ParentNode = dom.container) => {
    const button = [...container.querySelectorAll('button')].find(value => value.textContent?.includes(label))!
    expect(button, `Visible Space entry ${label}`).toBeDefined()
    await act(async () => button.click())
  }
  expect(mesh).toHaveBeenCalledTimes(3)
  expect(dom.container.querySelectorAll('.mesh-space-device')).toHaveLength(1)
  expect(mount).not.toHaveBeenCalled()
  expect(dom.container.querySelector('[aria-label="Open Studio Node home"]')?.textContent).toContain('~')
  expect(dom.container.querySelector('[aria-label="Open Folder on Studio Node"]')).toBeTruthy()
  await dom.click('.mesh-trigger')
  const failure = dom.container.querySelector('.mesh-space-notice details')!
  expect(failure.hasAttribute('open')).toBe(false)
  expect(failure.querySelector('summary')?.textContent).toContain('Read failed')
  await dom.click('.mesh-space-notice summary')
  expect(failure.hasAttribute('open')).toBe(true)
  expect(failure.textContent).toContain('did not authorize')
  expect(failure.textContent).toContain(domain)
  expect(mount).toHaveBeenCalledTimes(1)
  await dom.click('[aria-label="Refresh Spaces on Studio Node"]')
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(before)
  await click('other-domain')
  const discovered = dom.container.querySelector<HTMLButtonElement>('[data-device-runtime] .project-rail-row')!
  expect(discovered.getAttribute('aria-description')).toBe('Studio Node\n~/work')
  expect(discovered.title).toBe('')
  expect(discovered.querySelector('small')).toBeNull()
  await click('Original project')
  expect(dom.container.querySelector('[data-device-runtime] .source-folder-projects .project-rail-row')?.getAttribute('aria-description')).toContain('~/work')
  const state = useAppStore.getState()
  expect(mount.mock.calls.map(([method, input]) => [method, input])).toEqual([
    ['meshFolders', { hostId }], ['meshFolders', { hostId }], ['meshFolders', { hostId: approvedHostId }],
    ['pathStyle', { hostId: approvedHostId, expectedRuntimeId: runtimeId }], ['snapshot', { hostId: approvedHostId, reference }]
  ])
  expect(mountedSpaceTarget(state.mountedSpaceInputs, spaceMountKey(reference))).toEqual(target)
  expect(state.workbenchSpaceSelection).toMatchObject({ sourceRuntimeId: runtimeId, spaceId: reference.spaceId, zoneId })
  expect(Object.values(state.tabs)).toContainEqual(expect.objectContaining({ name: 'Retained Studio Node Tab', source: expect.objectContaining({ reference, tabId: 'held-tab' }) }))
  expect([...dom.container.querySelectorAll('.project-rail-row')].filter(row => row.textContent?.includes(resource.name))).toHaveLength(1)
  await search('not-in-this-network')
  expect(dom.container.querySelector('[data-device-runtime]')).toBeNull()
  await search('Studio project')
  expect(dom.container.querySelector('[aria-current="page"]')?.textContent).toContain('Original project')
  await search('')
  expect(mesh).toHaveBeenCalledTimes(3)
  expect(mount).toHaveBeenCalledTimes(5)
  networks = [domain]
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[aria-label="Refresh Mesh devices"]')!.click())
  expect(mount).toHaveBeenCalledTimes(6)
  const refreshed = useAppStore.getState()
  expect(refreshed.workbenchSpaceSelection).toBe(state.workbenchSpaceSelection)
  expect(refreshed.agentComposerDrafts['agent-1']).toBe('Keep my draft')
  expect(refreshed.tabs).toBe(state.tabs)
  expect(refreshed.mountedSpaceInputs).toBe(state.mountedSpaceInputs)
  await act(async () => useAppStore.setState({ workbenchSpaceSelection: before, activeWorkspaceId: 'this-mac' }))
  networks = []
  await dom.click('[aria-label="Refresh Mesh devices"]')
  expect(dom.container.querySelector('.mesh-space-device')).toBeNull()
  expect(dom.container.textContent).toContain('Path unconfirmed')
  offline = true
  await dom.click('[aria-label="Refresh Mesh devices"]')
  const opened = dom.container.querySelector('[data-device-runtime] .source-folder-projects')!
  await click('Original project', opened)
  expect(mount).toHaveBeenCalledTimes(6)
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ sourceRuntimeId: runtimeId, spaceId: reference.spaceId, zoneId })
})

it('keeps a signed device without a path, then refreshes that device without probing other members', async () => {
  const gateway = 'c'.repeat(64), outsider = 'd'.repeat(64)
  let observedAt = Date.now()
  let state: 'unrouted' | 'routed' | 'failed' = 'unrouted'
  const mesh = vi.spyOn(api.mesh, 'call').mockImplementation(async method => {
    if (method === 'mesh.networks') return { owner, networks: [{ domain, mode: 'signed', apply: { state: 'active' } }] } as never
    if (state === 'failed') throw new Error('Mesh observation interrupted')
    const neighbors = [{ peerId: gateway, transport: { dialerPeerId: peerId } }]
    const publishers = [{ serverId: route.serverId, endpoint }]
    const other = Array.from({ length: 32 }, (_, index) => ({
      originPeerId: String(index).padStart(64, '0'), serverId: 'member-' + index,
      endpoint: { ...endpoint, runtimeId: 'runtime-' + index }, path: [own, gateway, String(index).padStart(64, '0')]
    }))
    return { owner, domain, observedAt, apply: { state: 'active' }, network: {
      identity: { peerId: own, epoch: 1 }, peers: [], circuits: [],
      membership: { members: [own, peerId, gateway, ...other.map(item => item.originPeerId)] },
      records: [{ originPeerId: peerId, neighbors, publishers, advertisedIngress: [] },
        { originPeerId: outsider, neighbors: [], publishers: [{ serverId: 'removed', endpoint: { ...endpoint, runtimeId: 'removed' } }], advertisedIngress: [] }],
      routes: state === 'routed' ? [...other, { ...route, path: [own, gateway, peerId] }] : other,
      publishedNodes: [{ peerId: gateway, displayName: 'CN1' }]
    } } as never
  })
  const mount = vi.spyOn(api.spaceMounts, 'call').mockResolvedValue([] as never)
  useAppStore.setState({ meshDeviceLinks: { draft: '', saved: [], bindings: {
    [meshDeviceMapId({ ...endpoint, serverId: route.serverId })]: { runtimeId, displayName: 'Studio Node', alias: 'studio-node' }
  } } })
  await dom.render(<WorkspaceSidebar />)
  const press = async (selector: string) => {
    const button = dom.container.querySelector<HTMLButtonElement>(selector)
    expect(button, selector).toBeTruthy()
    await act(async () => button!.click())
  }
  expect(mesh).toHaveBeenCalledTimes(2)
  const device = () => [...dom.container.querySelectorAll('[data-device-runtime]')].find(row => row.textContent?.includes('Studio Node'))
  expect(dom.container.querySelectorAll('.mesh-space-device')).toHaveLength(33)
  expect(device()?.querySelector('.mesh-trigger')?.getAttribute('aria-label')).toContain('No path')
  await act(async () => device()!.querySelector<HTMLButtonElement>('.mesh-trigger')!.click())
  expect(device()?.textContent).toContain('Last reported neighbor')
  expect(device()?.textContent).toContain('CN1')
  expect(mount).not.toHaveBeenCalled()
  const checkAgain = () => act(async () => device()!.querySelector<HTMLButtonElement>('.mesh-space-notice button')!.click())
  observedAt += 60_000
  await checkAgain()
  expect(device()?.textContent).toContain(new Date(observedAt).toLocaleTimeString())
  expect(mount).not.toHaveBeenCalled()
  state = 'routed'
  await checkAgain()
  expect(device()?.textContent).toContain('Via CN1')
  expect(device()?.textContent).not.toContain('Last reported neighbor')
  expect(mount.mock.calls.map(([method, input]) => [method, input])).toEqual([['meshFolders', { hostId }]])
  state = 'failed'
  await press('[aria-label="Refresh Mesh devices"]')
  expect(device()?.textContent).toContain('Unconfirmed')
  expect(dom.container.textContent).toContain('Mesh observation interrupted')
  expect(mount).toHaveBeenCalledTimes(1)
  expect(mesh).toHaveBeenCalledTimes(8)
})

it('joins only pinned Host identities, keeps same-name destinations separate and discovers a Mesh-only peer without opening it', async () => {
  const hosts = [
    { id: 'saved', label: 'Build', runtimeId }, { id: 'unbound', label: 'Build' },
    { id: 'other', label: 'Build', runtimeId: 'other-runtime' }
  ].map(host => ({ ...host, kind: 'ssh' as const, hostname: 'shared.invalid' }))
  const openHostHome = vi.fn().mockResolvedValue(undefined)
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, ...hosts] }, openHostHome })
  const extra = 'f'.repeat(64)
  const inspect = vi.spyOn(api.mesh, 'call').mockImplementation(async method => method === 'mesh.networks'
    ? { owner, networks: [{ domain, mode: 'signed' }, { domain: 'manual', mode: 'manual' }] } as never
    : { owner, domain, network: { identity: { peerId: own }, membership: { members: [own, peerId, extra] },
      records: [], routes: [route, { ...route, originPeerId: extra, path: [own, extra], endpoint: { ...endpoint, runtimeId: 'mesh-only' } }],
      publishedNodes: [{ peerId, runtimeId, displayName: 'Published alias' }, { peerId: extra, runtimeId: 'mesh-only', displayName: 'New device' }]
    } } as never)
  const mount = vi.spyOn(api.spaceMounts, 'call').mockResolvedValue([] as never)
  await dom.render(<WorkspaceSidebar visible={false} />)
  expect(inspect).not.toHaveBeenCalled()
  await dom.render(<WorkspaceSidebar />)
  expect(dom.container.querySelectorAll('[data-space-device]')).toHaveLength(5)
  const saved = '[data-folder-host="saved"]'
  const heading = dom.container.querySelector(saved + ' .space-section-heading')!
  const browse = heading.querySelector<HTMLButtonElement>('.mesh-trigger')!
  expect(browse.getAttribute('aria-label')).toContain('Published alias')
  expect(heading.textContent).not.toContain('Published alias')
  expect(heading.textContent).not.toContain(domain)
  expect(heading.querySelector('.space-section-add')).toBeTruthy()
  expect(dom.container.querySelectorAll('[data-folder-host="unbound"] .mesh-space-device, [data-folder-host="other"] .mesh-space-device')).toHaveLength(0)
  const origins = [...dom.container.querySelectorAll('.space-section-heading .device-qualifier')]
  expect(origins.map(node => node.getAttribute('title')).sort()).toEqual(['other', 'saved', 'unbound'])
  expect(origins.every(node => node.textContent?.includes('SSH'))).toBe(true)
  expect(dom.container.querySelector('[data-device-runtime="mesh-only"]')?.textContent).toContain('New device')
  expect(dom.container.querySelector('[data-device-runtime="mesh-only"] [aria-label="Open Folder on New device"]')).toBeTruthy()
  await search('Published alias')
  expect(dom.container.querySelectorAll('[data-space-device]')).toHaveLength(1)
  await dom.click(saved + ' .space-section-label')
  expect(openHostHome).toHaveBeenCalledWith('saved')
  await search(domain)
  expect(dom.container.querySelectorAll('[data-space-device]')).toHaveLength(2)
  await search('')
  expect(inspect.mock.calls.map(([method]) => method)).toEqual(['mesh.networks', 'mesh.inspect'])
  expect(mount).not.toHaveBeenCalled()
  await dom.click(saved + ' .mesh-trigger')
  expect(mount.mock.calls.map(([method, input]) => [method, input])).toEqual([['meshFolders', { hostId }]])
  const backup = { ...hosts[0]!, id: 'backup', label: 'Backup', runtimeId }
  await act(async () => useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, ...hosts, backup] } }))
  expect(dom.container.querySelectorAll('[data-space-device]')).toHaveLength(5)
  expect(dom.container.querySelectorAll('[data-device-runtime="studio-node-runtime"] [data-folder-host]')).toHaveLength(2)
  await dom.click('[data-folder-host="backup"] .space-section-label')
  expect(openHostHome).toHaveBeenLastCalledWith('backup')
  expect(mount).toHaveBeenCalledTimes(1)
})

it('releases hidden readers and ignores late discovery without touching the current workface', async () => {
  let resolve!: (result: never) => void
  const mesh = vi.spyOn(api.mesh, 'call').mockImplementationOnce(() => new Promise<never>(done => { resolve = done }))
    .mockResolvedValue({ owner, networks: [] } as never)
  const before = useAppStore.getState()
  await dom.render(<WorkspaceSidebar />)
  const signal = mesh.mock.calls[0]![2]!.signal!
  expect(signal.aborted).toBe(false)
  await dom.render(<WorkspaceSidebar visible={false} />)
  expect(signal.aborted).toBe(true)
  await dom.render(<WorkspaceSidebar />)
  await act(async () => resolve({ owner, networks: [{ domain, mode: 'signed' }] } as never))
  expect(mesh.mock.calls.map(([method]) => method)).toEqual(['mesh.networks', 'mesh.networks'])
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})

function observeSelectedMesh(hasPath: () => boolean, relay = false) {
  return vi.spyOn(api.mesh, 'call').mockImplementation(async method => method === 'mesh.networks'
    ? { owner, networks: [{ domain, mode: 'signed' }] } as never
    : { owner, domain, observedAt: Date.now(), network: { identity: { peerId: own }, membership: { members: [peerId, own] },
      routes: hasPath() ? [relay ? { ...route, path: [own, 'relay-hop', peerId] } : route] : [], publishedNodes: [{ peerId, runtimeId, displayName: 'Office' }],
      records: [{ originPeerId: peerId, neighbors: [], advertisedIngress: [], publishers: [{ serverId: route.serverId, endpoint }] }]
    } } as never)
}

it.each(['CONTROL_UNAVAILABLE', 'MESH_LINK_UNAVAILABLE', 'CONTROL_PERMISSION_DENIED', 'RUNTIME_MISMATCH'])(
  'limits directory recovery to the selected transient route (%s)', async code => {
    const retryable = code === 'CONTROL_UNAVAILABLE' || code === 'MESH_LINK_UNAVAILABLE'
    const mesh = observeSelectedMesh(() => true, code === 'MESH_LINK_UNAVAILABLE')
    const mount = vi.spyOn(api.spaceMounts, 'call')
      .mockRejectedValueOnce(Object.assign(new Error('Remote read interrupted'), { code }))
      .mockResolvedValue([] as never)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await dom.render(<WorkspaceSidebar />)
      await dom.click('.mesh-trigger')
      expect(mount).toHaveBeenCalledTimes(1)
      if (code === 'CONTROL_PERMISSION_DENIED') {
        expect(dom.container.querySelector('.mesh-space-notice summary')?.textContent).toContain('Access denied')
        expect(dom.container.querySelector<HTMLDetailsElement>('.mesh-space-notice > details')?.open).toBe(false)
        expect(dom.container.querySelector('.mesh-space-notice > button')?.textContent).toBe('Retry')
      }
      await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
      expect(mesh).toHaveBeenCalledTimes(retryable ? 4 : 2)
      expect(mount.mock.calls.map(([method, input]) => [method, input])).toEqual(Array(retryable ? 2 : 1).fill(['meshFolders', { hostId }]))
      expect(dom.container.textContent?.includes('No folder Spaces')).toBe(retryable)
    } finally { vi.useRealTimers() }
  })

it('stops after one transient retry and releases a pending retry when hidden', async () => {
  const mesh = observeSelectedMesh(() => true)
  const mount = vi.spyOn(api.spaceMounts, 'call').mockRejectedValue(Object.assign(Error('Lost'), { code: 'CONTROL_CONNECTION_FAILED' }))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await dom.render(<WorkspaceSidebar />)
    await dom.click('.mesh-trigger')
    await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
    expect(mount).toHaveBeenCalledTimes(2)
    expect(mesh).toHaveBeenCalledTimes(4)
    await dom.click('[aria-label="Refresh Spaces on Office"]')
    await dom.render(<WorkspaceSidebar visible={false} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
    expect(mount).toHaveBeenCalledTimes(3)
    expect(mount.mock.calls[2]?.[2]?.aborted).toBe(true)
  } finally { vi.useRealTimers() }
})

it('refreshes an exhausted visible directory once and leaves healthy and filtered directories alone', async () => {
  const mesh = observeSelectedMesh(() => true)
  let down = true
  const mount = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async () => {
    if (down) throw Object.assign(Error('Disconnected'), { code: 'CONTROL_UNAVAILABLE' })
    return [] as never
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const refresh = () => dom.click('[aria-label="Refresh Mesh devices"]')
    const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    await dom.render(<WorkspaceSidebar />)
    await dom.click('.mesh-trigger')
    await settle()
    expect(mount).toHaveBeenCalledTimes(2)
    await refresh()
    await settle()
    expect(mount).toHaveBeenCalledTimes(3)
    expect(mesh).toHaveBeenCalledTimes(6)
    down = false
    await refresh()
    expect(dom.container.textContent).toContain('No folder Spaces')
    await refresh()
    expect(mount).toHaveBeenCalledTimes(4)
    await dom.click('.mesh-trigger')
    down = true
    await dom.click('.mesh-trigger')
    await settle()
    expect(mount).toHaveBeenCalledTimes(6)
    await search('unrelated-device')
    await refresh()
    await settle()
    expect(mount).toHaveBeenCalledTimes(6)
  } finally { vi.useRealTimers() }
})

it('separates Host transport loss from path formatting and leaves healthy Hosts alone on a Mesh recheck', async () => {
  const ssh = { id: 'saved', label: 'Station', hostname: 'station.invalid', runtimeId: 'other-runtime', kind: 'ssh' as const }
  const remote = { ...composerConfig.workspaces[0]!, hostId: ssh.id }
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, ssh], workspaces: [remote] } })
  observeSelectedMesh(() => true)
  let down = true
  const mount = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async method => {
    if (method === 'meshFolders' || down) throw Object.assign(Error('Lost'), { code: 'CONTROL_CONNECTION_FAILED' })
    return { runtimeId: ssh.runtimeId, home: '/work' } as never
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await dom.render(<WorkspaceSidebar />)
    expect(dom.container.textContent).toContain('Home path unconfirmed')
    expect(dom.container.textContent).not.toContain('Host disconnected')
    const notice = dom.container.querySelector('.mesh-space-notice')!
    expect(notice.textContent).toContain('Couldn’t reach AgentMux over SSH')
    expect(notice.textContent).toContain('Retry checks only this home directory')
    expect(notice.querySelector('details details')?.textContent).toContain('Lost')
    expect(notice.querySelector('details details')?.hasAttribute('open')).toBe(false)
    expect(dom.container.querySelector('.mesh-space-notice button')?.getAttribute('aria-busy')).toBe('true')
    down = false
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(dom.container.textContent).not.toContain('Home path unconfirmed')
    await dom.click('.mesh-trigger')
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(mount.mock.calls.filter(([method]) => method === 'pathStyle').map(([, input]) => input)).toEqual(
      Array(2).fill({ hostId: ssh.id, expectedRuntimeId: ssh.runtimeId }))
    expect(mount.mock.calls.filter(([method]) => method === 'meshFolders')).toHaveLength(2)
  } finally { vi.useRealTimers() }
})

it('rechecks an unavailable device without refreshing healthy homes and reserves a full refresh for the directory header', async () => {
  const ssh = { id: 'saved', label: 'Station', hostname: 'station.invalid', runtimeId: 'other-runtime', kind: 'ssh' as const }
  const remote = { ...composerConfig.workspaces[0]!, hostId: ssh.id }
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, ssh], workspaces: [remote] } })
  let routed = false
  observeSelectedMesh(() => routed)
  const mount = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async method =>
    (method === 'pathStyle' ? { runtimeId: ssh.runtimeId, home: '/work' } : []) as never)
  const home = ['pathStyle', { hostId: ssh.id, expectedRuntimeId: ssh.runtimeId }]
  const requests = () => mount.mock.calls.map(([method, input]) => [method, input])
  await dom.render(<WorkspaceSidebar />)
  await dom.click('.mesh-trigger')
  expect(requests()).toEqual([home])
  routed = true
  await dom.click('.mesh-space-notice button')
  expect(requests()).toEqual([home, ['meshFolders', { hostId }]])
  expect(dom.container.textContent).toContain('No folder Spaces')
  await dom.click('[aria-label="Refresh Mesh devices"]')
  expect(requests()).toEqual([home, ['meshFolders', { hostId }], home])
})

it('suspends a filtered failed directory and never describes a stale empty result as current', async () => {
  observeSelectedMesh(() => true)
  const mount = vi.spyOn(api.spaceMounts, 'call').mockResolvedValueOnce([] as never)
    .mockRejectedValueOnce(Object.assign(Error('Disconnected'), { code: 'CONTROL_UNAVAILABLE' }))
    .mockResolvedValue([] as never)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await dom.render(<WorkspaceSidebar />)
    await dom.click('.mesh-trigger')
    expect(dom.container.textContent).toContain('No folder Spaces')
    await dom.click('.mesh-trigger')
    await dom.click('.mesh-trigger')
    expect(dom.container.textContent).toContain('Read failed')
    expect(dom.container.textContent).not.toContain('No folder Spaces')
    await search('unrelated-device')
    expect(dom.container.querySelector('.mesh-trigger')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(mount).toHaveBeenCalledTimes(2)
    await search('')
    expect(mount.mock.calls.map(([method, input]) => [method, input])).toEqual(Array(3).fill(['meshFolders', { hostId }]))
    expect(dom.container.textContent).toContain('No folder Spaces')
    expect(dom.container.textContent).not.toContain('Read failed')
  } finally { vi.useRealTimers() }
})

it('rechecks topology once after a lost relay and reopens only the original path on explicit retry', async () => {
  let path = true
  const mesh = observeSelectedMesh(() => path)
  const mount = vi.spyOn(api.spaceMounts, 'call').mockImplementationOnce(async () => {
    path = false
    throw Object.assign(new Error('Original transport interrupted'), { code: 'CONTROL_UNAVAILABLE' })
  }).mockResolvedValue([] as never)
  await dom.render(<WorkspaceSidebar />)
  await dom.click('.mesh-trigger')
  expect(mesh).toHaveBeenCalledTimes(4)
  expect(dom.container.textContent).toContain('No path')
  expect(dom.container.textContent).toContain('Original transport interrupted')
  expect(mount).toHaveBeenCalledTimes(1)
  path = true
  await dom.click('.mesh-space-notice button')
  expect(mount.mock.calls.map(([method, input]) => [method, input])).toEqual(Array(2).fill(['meshFolders', { hostId }]))
  expect(dom.container.textContent).toContain('No folder Spaces')
})

it('loads the Space index on directory rejection and resolves only confirmed bindings of the selected Space', async () => {
  const mesh = observeSelectedMesh(() => true)
  const before = useAppStore.getState().workbenchSpaceSelection
  let bindings = false
  const mount = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (method, input) => {
    if (method === 'meshFolders') throw Object.assign(new Error('Directory field not accepted'), { code: 'INVALID_CONTROL_REQUEST' })
    if (method === 'meshSpaceIndex') return [{ target: { hostId, reference }, resource: { hostId: resource.hostId, name: resource.name, path: resource.path } }] as never
    if (method === 'snapshot') {
      expect(input).toEqual({ hostId, reference })
      return { ...snapshot, scope: { ...snapshot.scope, bindings: bindings ? [...snapshot.scope.bindings, { spaceId: reference.spaceId, zoneId: 'second-zone' }] : [],
        zones: [...snapshot.scope.zones, { ...snapshot.scope.zones[0], zoneId: 'second-zone', workspaceId: 'second-ws', directoryPath: '/second' }] } } as never
    }
    throw new Error('Unexpected operation')
  })
  await dom.render(<WorkspaceSidebar />)
  await dom.click('.mesh-trigger')
  expect(dom.container.textContent).toContain('Directory field not accepted')
  expect(dom.container.textContent).not.toContain('Read failed')
  expect(dom.container.querySelector('.mesh-space-folders .mesh-space-status summary')?.textContent).toBe('Space list details')
  const folder = '[data-device-runtime] .project-rail-row'
  expect(mount.mock.calls.map(([method, input]) => [method, input])).toEqual([['meshFolders', { hostId }], ['meshSpaceIndex', { hostId }], ['pathStyle', { hostId, expectedRuntimeId: runtimeId }]])
  expect(dom.container.querySelector(folder)?.textContent).toContain(resource.name)
  await dom.click(folder)
  expect(dom.container.textContent).toContain('No matching folder is bound')
  bindings = true
  await dom.click(folder)
  expect(dom.container.querySelectorAll(folder)).toHaveLength(2)
  expect(useAppStore.getState().workbenchSpaceSelection).toBe(before)
  await dom.click(folder + '[aria-description$="/second"]')
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ sourceRuntimeId: runtimeId, spaceId: reference.spaceId, zoneId: 'second-zone' })
  expect(mount).toHaveBeenCalledTimes(6)
  expect(mesh).toHaveBeenCalledTimes(2)
})

it('never treats a permission denial or an error string as a rejected directory parameter', async () => {
  const mesh = observeSelectedMesh(() => true)
  const mount = vi.spyOn(api.spaceMounts, 'call').mockRejectedValue(Object.assign(new Error('INVALID_CONTROL_REQUEST'), { code: 'CONTROL_PERMISSION_DENIED' }))
  await dom.render(<WorkspaceSidebar />)
  await dom.click('.mesh-trigger')
  expect(dom.container.textContent).not.toContain('Browse by Space')
  expect(dom.container.textContent).toContain('INVALID_CONTROL_REQUEST')
  expect(mount).toHaveBeenCalledTimes(1)
  expect(mesh).toHaveBeenCalledTimes(2)
})

it('keeps Files on the selected original binding after a relay retry and a rejected catalogue parameter', async () => {
  observeSelectedMesh(() => true)
  const mount = vi.spyOn(api.spaceMounts, 'call').mockRejectedValueOnce(Object.assign(new Error('Connection closed'), { code: 'CONTROL_UNAVAILABLE' }))
    .mockImplementation(async method => {
      if (method === 'meshFolders') throw Object.assign(new Error('Unsupported directory'), { code: 'INVALID_CONTROL_REQUEST' })
      if (method === 'meshSpaceIndex') return [{ target: { hostId, reference }, resource: { hostId: resource.hostId, name: resource.name, path: resource.path } }] as never
      if (method === 'snapshot') return { ...snapshot, scope: { ...snapshot.scope,
        zones: [...snapshot.scope.zones, { ...snapshot.scope.zones[0], zoneId: 'side-zone', workspaceId: 'side-project', directoryPath: '/side' }],
        bindings: [...snapshot.scope.bindings, { spaceId: reference.spaceId, zoneId: 'side-zone' }],
        tabs: [...snapshot.scope.tabs, { tabId: 'side-tab', zoneId: 'side-zone', workspaceId: 'side-project', name: 'Side project', regionIds: ['side-region'] }],
        regions: [...snapshot.scope.regions, { tabId: 'side-tab', regionId: 'side-region', kind: 'launcher', agentSessionId: null, runId: null }]
      } } as never
      throw Error(method)
    })
  const current = { hostId, reference, workspaceId, zoneId }
  const directory = { hostId: 'local', workspaceId, zoneId, workspacePath: resource.path, zonePath: resource.path, path: '.' }
  installFileTreeGeometry()
  vi.spyOn(api.sourceFiles, 'watch').mockResolvedValue({ initial: {}, start: async () => {}, dispose: () => {} } as never)
  const resolve = vi.spyOn(api.sourceFiles, 'resolve').mockResolvedValue({ status: 'located', locator: { mount: current, resource: directory } } as never)
  const files = vi.spyOn(api.sourceFiles, 'call').mockImplementation(async (source, method) => {
    if (method !== 'file.list') throw Error(method)
    return { carrierCurrent: true, result: { resource: directory, result: { status: 'directory-listed', complete: true, omitted: 'none', partialReason: null,
      entries: [{ name: 'from-original.md', path: 'from-original.md', isDirectory: false, isSymlink: false }] } } } as never
  })
  await dom.render(<WorkspaceSidebar />)
  await dom.click('.mesh-trigger')
  await dom.click('.mesh-space-notice button')
  expect(mount.mock.calls.map(([method]) => method)).toEqual(['meshFolders', 'meshFolders', 'meshSpaceIndex', 'pathStyle'])
  expect(dom.container.textContent).not.toContain('Read failed')
  await dom.click('[data-device-runtime] .project-rail-row')
  await dom.click(`[data-device-runtime] .project-rail-row[aria-description$="${resource.path}"]`)
  const state = useAppStore.getState()
  const workspace = originalSpaceWorkspace(state, state.activeWorkspaceId)!
  expect(workspace.hostId).toBe(hostId)
  await dom.render(<ProjectFilesTool workspace={workspace} visible actions={null} />)
  expect(dom.container.textContent).not.toContain('Selected directory is unconfirmed')
  expect(dom.container.textContent).not.toContain(hostId)
  expect(dom.container.querySelector('[data-zone-id="original-zone"]')?.getAttribute('aria-pressed')).toBe('true')
  expect(resolve.mock.calls[0]?.[0]).toEqual({ hostId, reference })
  await vi.waitFor(() => expect(files).toHaveBeenCalled())
  await vi.waitFor(() => expect(dom.container.textContent).toContain('from-original.md'))
  expect(files.mock.calls[0]?.slice(0, 2)).toEqual([{ hostId, reference }, 'file.list'])
  expect(files.mock.calls[0]?.[2]).toMatchObject({ zoneId, expectedResource: { workspaceId, workspacePath: resource.path } })
  await dom.click('[data-zone-id="side-zone"]')
  const after = useAppStore.getState()
  expect(after.workbenchSpaceSelection).toMatchObject({ sourceRuntimeId: runtimeId, zoneId: 'side-zone' })
  expect(Object.values(after.tabs)).toContainEqual(expect.objectContaining({ name: 'Side project', workspaceId: after.activeWorkspaceId }))
  expect(after.layouts[state.activeWorkspaceId!]).toEqual(state.layouts[state.activeWorkspaceId!])
})

const previous = { target: { hostId, reference, workspaceId: 'old', zoneId: 'saved' }, resource: { ...resource, id: 'old' } }
const live = { target: { hostId, reference, workspaceId, zoneId }, resource }
const twins = { ...snapshot, scope: { ...snapshot.scope,
  bindings: [{ spaceId: reference.spaceId, zoneId: 'saved' }, ...snapshot.scope.bindings],
  zones: [{ ...snapshot.scope.zones[0], zoneId: 'saved', workspaceId: 'old' }, ...snapshot.scope.zones],
  tabs: snapshot.scope.tabs.map(tab => ({ ...tab, zoneId: 'saved', workspaceId: 'old' })) } }
const listed = { hostId: 'local', workspaceId, path: resource.path }

function observeTwins(index: boolean, inventory: () => unknown) {
  observeSelectedMesh(() => true)
  return vi.spyOn(api.spaceMounts, 'call').mockImplementation(async method => {
    if (method === 'meshFolders') {
      if (index) throw Object.assign(new Error('Directory field not accepted'), { code: 'INVALID_CONTROL_REQUEST' })
      return [previous, live] as never
    }
    if (method === 'meshSpaceIndex') return [{ target: { hostId, reference }, resource: { hostId: resource.hostId, name: resource.name, path: resource.path } }] as never
    if (method === 'resources') return inventory() as never
    if (method === 'snapshot') return twins as never
    throw Error(method)
  })
}

it.each([true, false])('enters one verified current folder and keeps old Tabs independent (index %s)', async index => {
  const mounts = observeTwins(index, () => ({ hostId, runtimeId, workspaces: [listed] }))
  await dom.render(<WorkspaceSidebar />)
  await dom.click('.mesh-trigger')
  const row = '[data-device-runtime] .project-rail-row'
  expect(dom.container.querySelectorAll(row)).toHaveLength(1)
  expect(mounts.mock.calls.filter(([m]) => m === 'resources')).toHaveLength(0)
  await dom.click(row)
  const state = useAppStore.getState()
  expect(state.workbenchSpaceSelection).toMatchObject({ zoneId, sourceRuntimeId: runtimeId })
  expect(mounts.mock.calls.filter(([m]) => m === 'resources')).toHaveLength(1)
  expect(dom.container.querySelectorAll('[data-device-runtime] .project-rail-row')).toHaveLength(1)
  expect(dom.container.querySelector('[data-device-runtime] .source-folder-projects [aria-current="page"] strong')?.textContent).toBe(resource.name)
  const directory = { ...listed, zoneId, workspacePath: resource.path, zonePath: resource.path, path: '.' }
  installFileTreeGeometry()
  vi.spyOn(api.sourceFiles, 'watch').mockResolvedValue({ initial: {}, start: async () => {}, dispose: () => {} } as never)
  vi.spyOn(api.sourceFiles, 'resolve').mockImplementation(async (_, input) => {
    const mount = input.kind === 'mount' ? input.mount : input.registration
    return mount?.workspaceId === workspaceId ? { status: 'located', locator: { mount, resource: directory } } as never
      : { status: 'unconfirmed', issue: { code: 'SPACE_RESOURCE_CHANGED', message: 'Unavailable previous workspace' } } as never
  })
  const files = vi.spyOn(api.sourceFiles, 'call').mockImplementation(async (_, method, query) => {
    expect(method).toBe('file.list')
    expect(query).toMatchObject({ zoneId, expectedResource: { workspaceId } })
    return { carrierCurrent: true, result: { resource: directory, result: { status: 'directory-listed', complete: true,
      entries: [{ name: 'from-device.md', path: 'from-device.md', isDirectory: false, isSymlink: false }] } } } as never
  })
  const observer = vi.spyOn(api.files,'readDirectory').mockRejectedValue(Error('wrong machine'))
  function Files() {
    const active = useAppStore(x => x.activeWorkspaceId)
    const ws = originalSpaceWorkspace(useAppStore.getState(), active)!
    return <ProjectFilesTool workspace={ws} visible actions={null} />
  }
  await dom.render(<Files />)
  await vi.waitFor(() => expect(dom.container.textContent).toContain('from-device.md'))
  expect(dom.container.querySelector('.workspace-zones-panel')).toBeNull()
  expect(dom.container.querySelector('.workspace-tools-resize-handle')).toBeNull()
  await dom.click('.original-folder-choices summary')
  await dom.click('[data-zone-id="saved"]')
  await vi.waitFor(() => expect(useAppStore.getState().workbenchSpaceSelection?.zoneId).toBe('saved'))
  await vi.waitFor(() => expect(dom.container.textContent).toContain('from-device.md'))
  expect(dom.container.textContent).not.toContain('Could not read workspace')
  expect(dom.container.textContent).not.toContain('Folder access needs checking')
  expect(files).toHaveBeenCalled()
  expect(observer).not.toHaveBeenCalled()
  expect(Object.values(useAppStore.getState().tabs)).toContainEqual(expect.objectContaining({ source: expect.objectContaining({ tabId: 'held-tab', zoneId: 'saved' }) }))
  const count = mounts.mock.calls.length
  await act(async () => useAppStore.setState({ sessions: Array.from({length: 300}, (_, i) => composerSession('unrelated-'+i)) }))
  expect(mounts.mock.calls).toHaveLength(count)
  await dom.render(<WorkspaceSidebar />)
  await dom.click('[data-device-runtime] .source-folder-projects .project-rail-row')
  await vi.waitFor(() => expect(useAppStore.getState().workbenchSpaceSelection?.zoneId).toBe(zoneId))
  expect(useAppStore.getState().agentComposerDrafts['agent-1']).toBe('Keep my draft')
})

it.each(['unavailable','wrong device','multiple','none','partial'])('keeps exact choices without guessing when the device list is %s', async kind => {
  observeTwins(false, () => {
    if (kind === 'unavailable') throw Error('Device list unavailable')
    if (kind === 'partial') return { hostId, runtimeId, workspaces: [listed], workspaceIssue: 'Incomplete list' }
    return { hostId, runtimeId: kind === 'wrong device' ? 'other' : runtimeId,
      workspaces: kind === 'multiple' ? [listed, { ...listed, workspaceId: 'old' }] : kind === 'none' ? [] : [listed] }
  })
  const before = useAppStore.getState().workbenchSpaceSelection
  await dom.render(<WorkspaceSidebar />)
  await dom.click('.mesh-trigger')
  await dom.click('[data-device-runtime] .project-rail-row')
  expect(useAppStore.getState().workbenchSpaceSelection).toBe(before)
  expect(dom.container.querySelectorAll('.original-folder-choices button')).toHaveLength(3)
  await dom.click('.original-folder-choices button')
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({zoneId:'saved', sourceRuntimeId:runtimeId})
})

it('groups opened device projects across routes, retains real parents in search and opens the exact child', async () => {
  const mesh = vi.spyOn(api.mesh, 'call').mockResolvedValue({ owner, networks: [] } as never)
  const calls = vi.spyOn(api.spaceMounts, 'call').mockRejectedValue(Error('Tree navigation cannot register a project'))
  const entries = ['home', 'home/code', 'home/code/tools/alpha', 'home/code/tools/beta', 'home/code/alpha-child'].map((path, index) => {
    const workspaceId = 'folder-' + index, reference = { runtimeId, spaceId: 'space-' + index }
    const route = index % 2 ? hostId : approvedHostId
    return [spaceMountKey(reference), { target: { hostId: route, reference, zoneId: 'zone-' + index, workspaceId },
      resource: { id: workspaceId, name: path.split('/').at(-1), hostId: 'local', kind: 'folder', path: '/' + path }, drafts: {} }]
  })
  const inputs = Object.fromEntries(entries)
  useAppStore.setState({ mountedSpaceInputs: inputs, collapsedProjectGroups: {} })
  await dom.render(<WorkspaceSidebar />)
  const root = '[data-device-runtime]'
  const names = () => [...dom.container.querySelectorAll(root + ' .project-rail-row strong')].map(el => el.textContent)
  const row = (name: string) => [...dom.container.querySelectorAll<HTMLButtonElement>(root + ' .project-rail-row')].find(item => item.querySelector('strong')?.textContent === name)!
  const header = dom.container.querySelector<HTMLButtonElement>(root + ' .project-rail-group__header')!
  expect(header.textContent).toBe('tools')
  expect(header.dataset.spaceParent).toBe(row('code').dataset.spaceNav)
  expect(row('code').dataset.spaceParent).toBe(row('home').dataset.spaceNav)
  expect(row('alpha').dataset.spaceParent).toBe(header.dataset.spaceNav)
  expect(row('alpha-child').dataset.spaceParent).toBe(row('code').dataset.spaceNav)
  const reads = mesh.mock.calls.length
  await dom.click(root + ' .project-rail-group__header')
  expect(names()).toEqual(['home', 'code', 'alpha-child'])
  await dom.click(root + ' [aria-label="Collapse code"]')
  expect(names()).toEqual(['home', 'code'])
  await search('beta')
  expect(names()).toEqual(['home', 'code', 'beta'])
  await search('')
  expect(names()).toEqual(['home', 'code'])
  await dom.click(root + ' [aria-label="Expand code"]')
  expect(names()).toEqual(['home', 'code', 'alpha-child'])
  await dom.click(root + ' .project-rail-group__header')
  expect(mesh).toHaveBeenCalledTimes(reads)
  expect(useAppStore.getState().mountedSpaceInputs).toBe(inputs)
  await act(async () => row('beta').click())
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: 'space-3', zoneId: 'zone-3', sourceRuntimeId: runtimeId })
  expect(row('beta').getAttribute('aria-current')).toBe('page')
  expect(calls).not.toHaveBeenCalled()
})

it('opens the project menu on the original device path and keyboard without operating on a matching local project', async () => {
  const mesh = vi.spyOn(api.mesh, 'call').mockResolvedValue({ owner, networks: [] } as never)
  const mount = vi.spyOn(api.spaceMounts, 'call').mockRejectedValue(Error('Menus read the existing row'))
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue()
  const path = '/studio/code/feature'
  const local = { ...composerConfig.workspaces[0]!, id: workspaceId, name: 'code', path, repoPath: '/studio/code' }
  const remote = { ...local, kind: 'worktree', branch: 'topic/code' }
  const inputs = { [spaceMountKey(reference)]: { target, resource: remote, drafts: {} } }
  useAppStore.setState({ config: { ...composerConfig, workspaces: [local] }, localHome: '/studio',
    activeWorkspaceId: local.id, mountedSpaceInputs: inputs, collapsedProjectGroups: {} })
  await dom.render(<WorkspaceSidebar />)
  const original = dom.container.querySelector<HTMLButtonElement>('[data-device-runtime] .source-folder-projects .project-rail-row')!
  const configured = dom.container.querySelector<HTMLButtonElement>('[data-folder-host="local"] .project-rail-row')!
  const reads = mesh.mock.calls.length
  const actions = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  const choose = async (name: string) => {
    await act(async () => actions().find(item => item.textContent === name)!.click())
    await act(async () => new Promise(resolve => setTimeout(resolve, 10)))
    expect(document.querySelector('[role="menu"]')).toBeNull()
  }
  const pointer = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
  await act(async () => original.querySelector('strong')!.dispatchEvent(pointer))
  expect(pointer.defaultPrevented).toBe(true)
  expect(actions().map(item => item.textContent)).toEqual(['Change icon…', 'Directory settings…', 'Group across devices...', 'Copy Path', 'Copy Branch Name', 'Remove from Project Rail'])
  await choose('Copy Path')
  expect(copy).toHaveBeenCalledWith(path)
  expect(document.activeElement).toBe(original)

  original.focus()
  await act(async () => original.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, shiftKey: true, key: 'F10' })))
  await choose('Copy Branch Name')
  expect(copy).toHaveBeenLastCalledWith('topic/code')
  expect(document.activeElement).toBe(original)
  expect(original.dataset.spaceIconTarget).toBeTruthy()
  expect(original.dataset.spaceIconTarget).not.toBe(configured.dataset.spaceIconTarget)
  await act(async () => configured.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ContextMenu' })))
  expect(actions().map(item => item.textContent)).toEqual(expect.arrayContaining([
    'Change icon…', 'Directory settings…', 'Group across devices...', 'Copy Path', 'Open in Terminal', 'Remove from Project Rail'
  ]))
  await choose('Copy Path')
  expect(copy).toHaveBeenLastCalledWith('~/code')
  expect(document.activeElement).toBe(configured)
  expect(useAppStore.getState().activeWorkspaceId).toBe(local.id)
  expect(useAppStore.getState().mountedSpaceInputs).toBe(inputs)
  expect(mesh).toHaveBeenCalledTimes(reads)
  expect(mount).not.toHaveBeenCalled()

  const save = vi.spyOn(api.config, 'save').mockImplementation(async next => next)
  await act(async () => original.querySelector('strong')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 })))
  await choose('Change icon…')
  for (const label of ['Book icon', 'Save icon']) {
    const button = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find(node => node.getAttribute('aria-label') === label || node.textContent === label)
    expect(button, label).toBeDefined()
    await act(async () => button!.click())
  }
  expect(save).toHaveBeenCalledTimes(1)
  expect(save.mock.calls[0]![0].appearance.spaceObjectIcons).toEqual({ [original.dataset.spaceIconTarget!]: 'book' })
  expect(original.querySelector('[data-space-icon="book"]')).not.toBeNull()
  expect(configured.querySelector('[data-space-icon="book"]')).toBeNull()
  expect(mount).not.toHaveBeenCalled()
})

it('uses the same project identity, path layout and branch search for configured and opened folders', async () => {
  vi.spyOn(api.mesh, 'call').mockResolvedValue({ owner, networks: [] } as never)
  const appearance = vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'directory', icon: null })
  const mount = vi.spyOn(api.spaceMounts, 'call')
  const record = { ...composerConfig.workspaces[0]!, name: 'Studio', path: '/work/Studio', branch: 'fix/navigation' }
  const inputs = { [spaceMountKey(reference)]: { target,
    resource: { ...record, id: workspaceId }, drafts: {} } }
  useAppStore.setState({ config: { ...composerConfig, workspaces: [record] }, mountedSpaceInputs: inputs,
    collapsedProjectGroups: {}, spaceObjectIcons: {} })
  await dom.render(<WorkspaceSidebar />)
  await search('fix/navigation')
  const rows = [...dom.container.querySelectorAll<HTMLButtonElement>('.space-devices .project-rail-row')]
  expect(rows).toHaveLength(2)
  for (const row of rows) {
    expect(row.querySelector('strong')?.textContent).toBe(record.name)
    expect(row.querySelector('small')).toBeNull()
    expect(row.querySelector('[data-monogram]')?.textContent).toBe('S')
    expect(row.getAttribute('aria-description')).toContain(record.path)
  }
  expect(appearance).toHaveBeenCalledTimes(1)
  expect(appearance).toHaveBeenCalledWith(record.id)
  expect(mount).not.toHaveBeenCalled()
})

const openedRow = '[data-device-runtime] .source-folder-projects .project-rail-row'
const originalId = originalGroupId(reference)
function showGroup(input: unknown) {
  useAppStore.setState({ mountedSpaceInputs: { [spaceMountKey(reference)]: input },
    projectGroups: [{ groupId: 'shared', name: 'Design', projectIds: [originalId, 'other'] }] })
}
const member = () => [...dom.container.querySelectorAll<HTMLButtonElement>('[data-project-group-member]')]
  .find(button => button.dataset.projectGroupMember === originalId)!

it('keeps a readable directory and group available when its private layout is damaged', async () => {
  observeSelectedMesh(() => true)
  const input = { ...live, drafts: { original: 'keep' }, view: { composition: {} } }
  showGroup(input)
  await dom.render(<WorkspaceSidebar />)
  expect(dom.container.querySelector(openedRow)).toBeTruthy()
  expect(member().getAttribute('aria-disabled')).toBe('false')
  await act(async () => member().click())
  expect(useAppStore.getState().workbenchSpaceSelection?.zoneId).toBe(zoneId)
  expect(useAppStore.getState().mountedSpaceInputs).toMatchObject({ [spaceMountKey(reference)]: input })
})

it.each([0, 400])('does not read drafts in %i other mounted projects during a sidebar change', async count => {
  observeSelectedMesh(() => true)
  const read = vi.fn(() => 'private')
  const others = Object.fromEntries(Array.from({ length: count }, (_, i) => {
    const ref = { runtimeId, spaceId: 'other-' + i }
    return [spaceMountKey(ref), { hiddenFromProjectRail: true,
      target: { ...live.target, reference: ref, workspaceId: 'w' + i, zoneId: 'z' + i },
      resource: { ...resource, id: 'w' + i, path: '/other/' + i }, drafts: { get data() { return read() } } }]
  }))
  const inputs = { ...others, [spaceMountKey(reference)]: { ...live, drafts: {} } }
  useAppStore.setState({ mountedSpaceInputs: inputs })
  await dom.render(<WorkspaceSidebar />)
  expect(dom.container.querySelector(openedRow)).toBeTruthy()
  read.mockClear()
  await act(async () => useAppStore.setState({ mountedSpaceInputs: hideSourceFolderInput(inputs, live) }))
  expect(dom.container.querySelector(openedRow)).toBeNull()
  expect(read).not.toHaveBeenCalled()
})

it('uses the bound device tree for Mesh children without merging another device at the same path', async () => {
  observeSelectedMesh(() => true)
  const config = { ...composerConfig, hosts: [...composerConfig.hosts,
    { id: 'station', kind: 'ssh' as const, hostname: 'station.invalid', label: 'Station', runtimeId }],
    workspaces: ['local', 'station'].map(id => ({ id, name: 'Parent', kind: 'folder' as const, path: fixturePath('workspace/example'), hostId: id })) }
  useAppStore.setState({ config, mountedSpaceInputs: { [spaceMountKey(reference)]: { ...live, drafts: {} } } })
  await dom.render(<WorkspaceSidebar />)
  const rows = (id: string) => [...dom.container.querySelectorAll<HTMLButtonElement>('[data-folder-host="' + id + '"] .project-rail-row')]
  expect(rows('local')).toHaveLength(1)
  expect(rows('station')).toHaveLength(2)
  expect(rows('station')[1]!.dataset.spaceParent).toBe(rows('station')[0]!.dataset.spaceNav)
  await search(resource.name)
  expect(rows('local')).toHaveLength(0)
  expect(rows('station')).toHaveLength(2)
})

it.each(['member', 'reopened group', 'row'])('selects the same verified workspace via %s when an old binding still has Tabs', async source => {
  const reads = observeTwins(false, () => ({ hostId, runtimeId, workspaces: [listed] }))
  showGroup({ ...previous, drafts: {} })
  await dom.render(<WorkspaceSidebar />)
  if (source === 'row') await dom.click(openedRow)
  else {
    if (source === 'reopened group') {
      const heading = '.project-group__heading .project-rail-row'
      const before = useAppStore.getState().workbenchSpaceSelection
      await dom.click(heading)
      expect(dom.container.querySelector('[data-project-group-member]')).toBeNull()
      await dom.click(heading)
      expect(useAppStore.getState().workbenchSpaceSelection).toBe(before)
      expect(reads.mock.calls.map(([method]) => method)).toEqual(['pathStyle'])
    }
    await act(async () => member().click())
  }
  await vi.waitFor(() => expect(useAppStore.getState().workbenchSpaceSelection?.zoneId).toBe(zoneId))
  expect(reads.mock.calls.map(([method]) => method)).toEqual(['pathStyle', 'snapshot', 'resources'])
})

it.each([
  { entry: 'row', last: 'Home', failed: false },
  { entry: 'member', last: 'Home', failed: true },
  { entry: 'catalog', last: 'Home', failed: false },
  { entry: 'row', last: 'Mesh', failed: true },
  { entry: 'member', last: 'Mesh', failed: false },
  { entry: 'catalog', last: 'Mesh', failed: false }
])('honors the last $last click across a pending home read and Mesh $entry (failed=$failed)', async ({ entry, last, failed }) => {
  observeSelectedMesh(() => true, entry === 'member')
  const home = composerConfig.workspaces[0]!
  const original = { ...home, id: 'other', path: home.path + '/other' }
  useAppStore.setState({ config: { ...composerConfig, workspaces: [home, original] }, activeWorkspaceId: original.id })
  if (entry !== 'catalog') showGroup({ ...live, drafts: { original: 'keep' } })
  const directory = deferred<typeof snapshot>(), read = deferred<{ routeHostId: string; homeDirectory: string }>()
  const lookup = vi.spyOn(api.hosts, 'home').mockReturnValue(read.promise)
  const calls = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async method => {
    if (method === 'pathStyle') return { runtimeId, home: fixturePath('workspace/example') } as never
    if (method === 'meshFolders') return [live] as never
    if (method === 'snapshot') return await directory.promise as never
    throw Error(method)
  })
  await dom.render(<WorkspaceSidebar />)
  if (entry === 'catalog') await dom.click('.mesh-trigger')
  const openHome = () => dom.click('[data-folder-host="local"] .space-section-label')
  if (last === 'Mesh') await openHome()
  if (entry === 'member') await act(async () => member().click())
  else await dom.click('[data-device-runtime] .project-rail-row')
  if (last === 'Home') await openHome()
  expect(lookup).toHaveBeenCalledOnce()
  expect(calls.mock.calls.filter(([method]) => method === 'snapshot')).toHaveLength(1)
  const finishHome = () => act(async () => read.resolve({ routeHostId: 'local', homeDirectory: home.path }))
  const finishMesh = () => act(async () => failed ? directory.reject(Error('Offline')) : directory.resolve(snapshot))
  await (last === 'Mesh' ? finishHome() : finishMesh())
  const interim = useAppStore.getState().activeWorkspaceId
  await (last === 'Mesh' ? finishMesh() : finishHome())
  expect(interim).toBe(original.id)
  if (last === 'Mesh') expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ sourceRuntimeId: runtimeId, zoneId })
  else {
    expect(useAppStore.getState().activeWorkspaceId).toBe(home.id)
    expect(dom.container.textContent).not.toContain('Open failed')
  }
})

it.each(['resolved', 'rejected'])('ignores a late %s directory read after local removal', async outcome => {
  observeSelectedMesh(() => true)
  let finish!: () => void
  const read = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async method => {
    if (method !== 'snapshot') throw Error(method)
    return await new Promise<never>((resolve, reject) => {
      finish = () => outcome === 'resolved' ? resolve(snapshot as never) : reject(Error('Offline'))
    })
  })
  showGroup({ ...live, drafts: { original: 'keep' } })
  await dom.render(<WorkspaceSidebar />)
  const before = useAppStore.getState().workbenchSpaceSelection
  await dom.click(openedRow)
  expect(finish).toBeTypeOf('function')
  await act(async () => { await useAppStore.getState().hideOriginalProject(live) })
  expect(dom.container.querySelector(openedRow)).toBeNull()
  await act(async () => finish())
  expect(dom.container.querySelector(openedRow)).toBeNull()
  expect(useAppStore.getState().workbenchSpaceSelection).toBe(before)
  expect(useAppStore.getState().mountedSpaceInputs).toMatchObject({
    [spaceMountKey(reference)]: { hiddenFromProjectRail: true, drafts: { original: 'keep' } }
  })
  expect(read.mock.calls.map(([method]) => method)).toEqual(['pathStyle', 'snapshot'])
  read.mockResolvedValue(snapshot as never)
  await act(async () => member().click())
  expect(dom.container.querySelector(openedRow)).toBeTruthy()
  expect(useAppStore.getState().workbenchSpaceSelection?.zoneId).toBe(zoneId)
})

it.each([false, true])('opens home and a chosen directory on the same confirmed device (relay=%s)', async relay => {
  observeSelectedMesh(() => true, relay)
  const paths = vi.spyOn(api.spaceMounts, 'call').mockResolvedValue({ runtimeId, home: fixturePath('workspace/example') } as never)
  const resolve = vi.spyOn(api.sourceFiles, 'resolve').mockImplementation(async (_target, selection) => {
    if (selection.kind !== 'directory') throw Error('Expected directory')
    const path = selection.path
    return { status: 'located', locator: { mount: { ...target, hostId },
      resource: { hostId: 'local', zonePath: path, workspacePath: path, zoneId, workspaceId } },
      folder: { ...resource, path } } as never
  })
  const add = vi.spyOn(api.workspaces, 'add')
  const reveal = vi.spyOn(useAppStore.getState(), 'openOriginalSpaceLocation')
  await dom.render(<WorkspaceSidebar />)
  expect(paths).not.toHaveBeenCalled()
  expect(dom.container.querySelector('.mesh-trigger')?.getAttribute('aria-label')).toContain(relay ? 'Via' : 'Direct')
  await dom.click('[aria-label="Open Office home"]')
  expect(reveal).toHaveBeenCalledWith({ target: { ...target, hostId }, resource: { ...resource, path: fixturePath('workspace/example') } })
  expect(paths.mock.calls[0]?.slice(0, 2)).toEqual(['pathStyle', { hostId, expectedRuntimeId: runtimeId }])
  await dom.click('[aria-label="Open Folder on Office"]')
  const input = document.querySelector<HTMLInputElement>('.host-folder-dialog input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '~/work')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => document.querySelector<HTMLButtonElement>('.host-folder-dialog [type="submit"]')!.click())
  expect(resolve.mock.calls.map(([target, selection]) => [target, selection])).toEqual([fixturePath('workspace/example'), resource.path].map(path =>
    [{ hostId, expectedRuntimeId: runtimeId }, { kind: 'directory', path }]))
  expect(reveal).toHaveBeenLastCalledWith({ target: { ...target, hostId }, resource })
  expect(add).not.toHaveBeenCalled()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it.each(['pathStyle', 'resolve'] as const)('keeps a home hidden after a late Mesh %s until explicitly reopened', async step => {
  observeSelectedMesh(() => true, step === 'resolve')
  const style = { runtimeId, home: resource.path }
  const located = { status: 'located', locator: { mount: live.target,
    resource: { hostId: 'local', zonePath: resource.path, workspacePath: resource.path, zoneId, workspaceId } }, folder: resource }
  const paths = vi.spyOn(api.spaceMounts, 'call').mockResolvedValue(style as never)
  const resolve = vi.spyOn(api.sourceFiles, 'resolve').mockResolvedValue(located as never)
  useAppStore.setState({ config: composerConfig, activeWorkspaceId: 'workspace' })
  showGroup({ ...live, drafts: { original: 'keep' } })
  await dom.render(<WorkspaceSidebar />)
  const before = useAppStore.getState()
  let finish!: () => void
  if (step === 'pathStyle') paths.mockImplementationOnce(() => new Promise<never>(done => { finish = () => done(style as never) }))
  else resolve.mockImplementationOnce(() => new Promise<never>(done => { finish = () => done(located as never) }))
  await dom.click('[aria-label="Open Office home"]')
  expect(finish).toBeTypeOf('function')
  await act(async () => useAppStore.getState().hideOriginalProject(live))
  expect(dom.container.querySelector(openedRow)).toBeNull()
  await act(async () => finish())
  expect(useAppStore.getState().activeWorkspaceId).toBe(before.activeWorkspaceId)
  expect(useAppStore.getState().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
  expect(useAppStore.getState().mountedSpaceInputs).toMatchObject({
    [spaceMountKey(reference)]: { hiddenFromProjectRail: true, drafts: { original: 'keep' } }
  })
  expect(dom.container.querySelector(openedRow)).toBeNull()
  await dom.click('[aria-label="Open Office home"]')
  expect(dom.container.querySelector(openedRow)).toBeTruthy()
  expect(useAppStore.getState().workbenchSpaceSelection?.zoneId).toBe(zoneId)
})

it('cancels a late Mesh home on navigation and refuses the wrong runtime on retry', async () => {
  observeSelectedMesh(() => true)
  let finish!: (result: never) => void
  vi.spyOn(api.spaceMounts, 'call').mockImplementationOnce(() => new Promise<never>(done => { finish = done }))
    .mockResolvedValue({ runtimeId: 'unrelated', home: '/wrong' } as never)
  const resolve = vi.spyOn(api.sourceFiles, 'resolve')
  await dom.render(<WorkspaceSidebar />)
  await dom.click('[aria-label="Open Office home"]')
  await act(async () => useAppStore.setState({ activeWorkspaceId: 'another' }))
  await act(async () => finish({ runtimeId, home: fixturePath('workspace/example') } as never))
  expect(resolve).not.toHaveBeenCalled()
  await dom.click('[aria-label="Open Office home"]')
  expect(dom.container.querySelector('[aria-label="Retry opening Office home"]')).toBeTruthy()
  expect(resolve).not.toHaveBeenCalled()
})

it('uses the retained directory tree and the same context menu while browsing the relay', async () => {
  observeSelectedMesh(() => true, true)
  const root = { target: { ...target, hostId }, resource }
  const child = { target: { ...target, hostId, reference: { ...reference, spaceId: 'child' }, zoneId: 'child', workspaceId: 'child' },
    resource: { ...resource, name: 'Library', id: 'child', path: resource.path + '/lib' } }
  vi.spyOn(api.spaceMounts, 'call').mockImplementation(async method => {
    if (method === 'meshFolders') return [child, root] as never
    if (method === 'pathStyle') return { runtimeId, home: fixturePath('workspace/example') } as never
    throw Error('Unexpected write')
  })
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  await dom.render(<WorkspaceSidebar />)
  await dom.click('.mesh-trigger')
  const rows = () => [...dom.container.querySelectorAll<HTMLButtonElement>('[data-device-runtime] .project-rail-row')]
  expect(rows()).toHaveLength(2)
  expect(rows()[1]!.dataset.spaceParent).toBe(rows()[0]!.dataset.spaceNav)
  await dom.click('[aria-label="Collapse Original project"]')
  expect(rows()).toHaveLength(1)
  await search('~/work/lib')
  expect(rows()[1]!.querySelector('small')?.textContent).toBe('~/work/lib')
  await act(async () => rows()[1]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))
  const menu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(menu.map(item => item.textContent)).toEqual(['Change icon…', 'Directory settings…', 'Group across devices...', 'Copy Path'])
  await act(async () => menu.find(item => item.textContent === 'Copy Path')!.click())
  expect(copy).toHaveBeenCalledWith('~/work/lib')
})

it('checks an unknown home registration before offering a separate, explicit retry with the original witness', async () => {
  observeSelectedMesh(() => true, true)
  const path = fixturePath('workspace/example')
  const directory = { hostId: 'local' as const, workspacePath: path, projectRootPath: path,
    witness: { realPath: path, device: '1', inode: '2' } }
  const packet = { runtimeId, directory }
  const checkpoint = vi.spyOn(storeModule, 'checkpointMountedSpaceInputs').mockResolvedValue()
  const resolve = vi.spyOn(api.sourceFiles, 'resolve').mockResolvedValue({ status: 'registration-required', registration: packet })
  const writes: unknown[] = []
  vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (method, input) => {
    if (method === 'pathStyle') return { runtimeId, home: path } as never
    if (method !== 'register') throw Error('Unexpected operation')
    writes.push(input)
    if (writes.length === 1) throw Error('Reply lost')
    return { reference, workspaceId, zoneId, diskDurability: 'confirmed', resource: directory } as never
  })
  const before = useAppStore.getState().activeWorkspaceId
  await dom.render(<WorkspaceSidebar />)
  await dom.click('[aria-label="Open Office home"]')
  expect(writes).toEqual([{ hostId, registration: packet }])
  expect(useAppStore.getState().activeWorkspaceId).toBe(before)
  await dom.click('[aria-label="Retry opening Office home"]')
  expect(resolve).toHaveBeenLastCalledWith({ hostId, expectedRuntimeId: runtimeId }, { kind: 'directory', path, expectedResource: directory })
  expect(writes).toHaveLength(1)
  const confirm = document.querySelector<HTMLButtonElement>('.host-folder-dialog [type="submit"]')!
  expect(confirm.textContent).toBe('Register folder')
  await act(async () => confirm.click())
  expect(checkpoint).toHaveBeenCalledTimes(2)
  expect(writes).toEqual(Array(2).fill({ hostId, registration: packet }))
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ sourceRuntimeId: runtimeId, spaceId: reference.spaceId, zoneId })
  expect(Object.values(useAppStore.getState().sourceFilesInputs.folderRequests)).toHaveLength(0)
})

// Drive actual viewport entries. Mounting a large directory alone supplies no demand.
function iconViewport() {
  const targets = new Map<Element, (visible: boolean) => void>()
  vi.spyOn(window, 'IntersectionObserver', 'get').mockReturnValue(class {
    constructor(private notify: (entries: unknown[]) => void) {}
    observe(target: Element) { targets.set(target, isIntersecting => this.notify([{ target, isIntersecting }])) }
    unobserve(target: Element) { targets.delete(target) }
    disconnect() { targets.clear() }
  } as unknown as typeof IntersectionObserver)
  return async (count = Infinity, visible = true) => {
    await act(async () => { for (const emit of [...targets.values()].slice(0, count)) emit(visible) })
  }
}

const originalIcon = 'data:image/svg+xml;base64,PHN2Zy8+'
const artwork = { kind: 'repository', icon: originalIcon }

it.each([false, true])('Space icons distinguish confirmed homes and read only visible original projects (relay=%s)', async relay => {
  const show = iconViewport()
  observeSelectedMesh(() => true, relay)
  const local = { ...composerConfig.workspaces[0]!, name: 'Worker', path: fixturePath('workspace/example') }
  const home = { target: { ...live.target, reference: { runtimeId, spaceId: 'home' } },
    resource: { ...resource, path: fixturePath('workspace/example'), name: 'Worker' } }
  const localProbe = vi.spyOn(api.workspaces, 'appearance')
  const calls = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async method => {
    if (method === 'pathStyle') return { home: home.resource.path, runtimeId, copyPathsAsAbsolute: true } as never
    if (method === 'meshFolders') return [home, live] as never
    if (method === 'folderAppearance') return artwork as never
    throw Error(method)
  })
  useAppStore.setState({ localHome: local.path + '/', config: { ...composerConfig, workspaces: [local], copyPathsAsAbsolute: true } })
  await dom.render(<WorkspaceSidebar />)
  await show()
  expect(calls).not.toHaveBeenCalled()
  await dom.click('.mesh-trigger')
  const selectors = ['[data-folder-host="local"]', '[data-device-runtime]']
  for (const [index, root] of selectors.entries()) {
    const row = dom.container.querySelector(root + ' .project-rail-row-shell')!
    expect(row.querySelector('[data-semantic-icon="object.home-directory-' + (index ? 'remote' : 'local') + '"]')).toBeTruthy()
    const hint = row.querySelector('.project-rail-row')!.getAttribute('aria-description')!
    expect(hint).toContain(index ? 'Remote home directory' : 'Local home directory')
    expect(hint).toContain(fixturePath('workspace/example'))
  }
  expect(localProbe).not.toHaveBeenCalled()
  const probes = () => calls.mock.calls.filter(([method]) => method === 'folderAppearance')
  expect(probes()).toHaveLength(0)
  await show()
  expect(probes().map(([, input]) => input)).toEqual([{ hostId, reference, resourceHostId: 'local', repoPath: resource.path }])
  expect(dom.container.querySelector('[data-device-runtime] img')?.getAttribute('src')).toBe(originalIcon)
  const remoteHome = dom.container.querySelector('[data-device-runtime] .project-rail-row')!
  await act(async () => useAppStore.setState({ spaceObjectIcons: { [remoteHome.getAttribute('data-space-icon-target')!]: 'rocket' } }))
  expect(dom.container.querySelector('[data-device-runtime] [data-space-icon="rocket"]')).toBeTruthy()
  expect(dom.container.querySelector('[data-semantic-icon="object.home-directory-remote"]')).toBeNull()
  await show()
  expect(probes()).toHaveLength(1)
})

it('Space icons share a retained original across Project groups and retry only on the same route, preserving the last good image', async () => {
  const show = iconViewport()
  observeSelectedMesh(() => true)
  showGroup({ ...live, target: { ...live.target, reference: { spaceId: reference.spaceId, runtimeId } }, drafts: { original: 'keep' } })
  let result: 'ready' | 'unknown' | 'absent' = 'ready'
  const calls = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async method => {
    if (method === 'pathStyle') return { home: fixturePath('workspace/example'), runtimeId } as never
    if (method !== 'folderAppearance') throw Error(method)
    if (result === 'unknown') throw Error('Artwork access denied')
    return { ...artwork, icon: result === 'ready' ? originalIcon : null } as never
  })
  const probes = () => calls.mock.calls.filter(([method]) => method === 'folderAppearance')
  const before = useAppStore.getState()
  await dom.render(<WorkspaceSidebar />)
  await show()
  const row = () => dom.container.querySelector(openedRow)!
  expect(probes()).toHaveLength(1)
  for (const item of [row(), member()]) expect(item.querySelector('img')?.getAttribute('src')).toBe(originalIcon)
  await show(Infinity, false)
  await show()
  expect(probes()).toHaveLength(1)
  result = 'unknown'
  await dom.click('[aria-label="Refresh Mesh devices"]')
  await show()
  expect(probes()).toHaveLength(2)
  expect(row().getAttribute('aria-description')).toContain('Refresh devices to retry')
  expect(row().querySelector('[data-project-image="unavailable"] img')?.getAttribute('src')).toBe(originalIcon)
  result = 'absent'
  await dom.click('[aria-label="Refresh Mesh devices"]')
  await show()
  expect(probes()).toHaveLength(3)
  expect(row().querySelector('[data-project-image="absent"] [data-monogram]')?.textContent).toBe('O')
  expect(row().getAttribute('aria-description')).not.toContain('unavailable')
  const after = useAppStore.getState()
  expect(after.activeWorkspaceId).toBe(before.activeWorkspaceId)
  expect(after.sessions).toBe(before.sessions)
  expect(after.mountedSpaceInputs).toBe(before.mountedSpaceInputs)
})

it('Space icons cap visible SSH reads, cancel hidden and queued work and ignore late replies across a Host change', async () => {
  const show = iconViewport()
  vi.spyOn(api.mesh, 'call').mockResolvedValue({ owner, networks: [] } as never)
  const localProbe = vi.spyOn(api.workspaces, 'appearance')
  const ssh = { id: 'saved', label: 'Station', hostname: 'station.invalid', runtimeId, kind: 'ssh' as const }
  const workspaces = Array.from({ length: 120 }, (_, i) => ({ id: 'ws' + i, name: 'Item ' + i, path: '/work/' + i, hostId: ssh.id, kind: 'folder' as const }))
  const config = { ...composerConfig, hosts: [...composerConfig.hosts, ssh], workspaces }
  const held: Array<() => void> = []
  const calls = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (method, input) => {
    if (method === 'pathStyle') return { runtimeId: 'expectedRuntimeId' in input && input.expectedRuntimeId, home: '/elsewhere' } as never
    if (method !== 'folderAppearance') throw Error(method)
    if ('expectedRuntimeId' in input && input.expectedRuntimeId === 'replacement') return { kind: 'directory', glyph: 'book', icon: null } as never
    return await new Promise<never>(resolve => held.push(() => resolve(artwork as never)))
  })
  const probes = () => calls.mock.calls.filter(([method]) => method === 'folderAppearance')
  useAppStore.setState({ config, localHome: workspaces[0]!.path })
  await dom.render(<WorkspaceSidebar />)
  expect(probes()).toHaveLength(0)
  expect(dom.container.querySelector('[data-semantic-icon="object.home-directory-remote"]')).toBeNull()
  await search('Item 0')
  await show()
  expect(probes()).toHaveLength(0)
  await search('')
  await show(8)
  expect(probes()).toHaveLength(3)
  for (const [, input] of probes()) {
    expect(input).toMatchObject({ hostId: ssh.id, expectedRuntimeId: runtimeId })
    expect(input).toHaveProperty('workspaceId')
  }
  await act(async () => held.shift()!())
  expect(probes()).toHaveLength(4)
  await dom.render(<WorkspaceSidebar visible={false} />)
  expect(probes().slice(1).every(([, , signal]) => signal?.aborted)).toBe(true)
  await act(async () => useAppStore.setState({ config: { ...config, hosts: [...composerConfig.hosts, { ...ssh, runtimeId: 'replacement' }] } }))
  await dom.render(<WorkspaceSidebar />)
  await show(1)
  expect(probes()).toHaveLength(5)
  await act(async () => held.forEach(release => release()))
  expect(probes()).toHaveLength(5)
  expect(dom.container.querySelector('[data-folder-host="saved"] [data-space-icon="book"]')).toBeTruthy()
  expect(dom.container.querySelector('[data-folder-host="saved"] img')).toBeNull()
  expect(localProbe).not.toHaveBeenCalled()
})

it('Space icons wait for an unbound SSH identity without waiting for an unrelated Mesh read', async () => {
  const show = iconViewport()
  vi.spyOn(api.mesh, 'call').mockImplementation(() => new Promise<never>(() => {}))
  const ssh = { id: 'unbound', label: 'Station', hostname: 'station.invalid', kind: 'ssh' as const }
  const remote = { ...composerConfig.workspaces[0]!, hostId: ssh.id }
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, ssh], workspaces: [remote] } })
  let release!: () => void
  const calls = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async method => {
    if (method === 'pathStyle') return new Promise<never>(resolve => { release = () => resolve({ runtimeId, home: '/elsewhere' } as never) })
    if (method === 'folderAppearance') return artwork as never
    throw Error(method)
  })
  await dom.render(<WorkspaceSidebar />)
  await show()
  expect(calls.mock.calls.map(([method]) => method)).toEqual(['pathStyle'])
  await act(async () => release())
  await show()
  expect(calls.mock.calls.map(([method]) => method)).toEqual(['pathStyle', 'folderAppearance'])
  expect(calls.mock.calls[1]![1]).toEqual({ hostId: ssh.id, workspaceId: remote.id, repoPath: remote.path, expectedRuntimeId: runtimeId })
  expect(dom.container.querySelector('[data-folder-host="unbound"] img')?.getAttribute('src')).toBe(originalIcon)
})

it('Space icons release all overdue reads, showing the next project even when home discovery failed', async () => {
  const show = iconViewport()
  observeSelectedMesh(() => true)
  const entries = Array.from({ length: 4 }, (_, i) => ({
    target: { ...live.target, reference: { runtimeId, spaceId: 'project-' + i } },
    resource: { ...resource, path: resource.path + i, name: 'Project ' + i }
  }))
  const calls = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (method, input) => {
    if (method === 'pathStyle') throw Error('Home unavailable')
    if (method === 'meshFolders') return entries as never
    if (method !== 'folderAppearance') throw Error(method)
    if ('repoPath' in input && input.repoPath === entries[3]!.resource.path) return artwork as never
    return new Promise<never>(() => {})
  })
  const probes = () => calls.mock.calls.filter(([method]) => method === 'folderAppearance')
  await dom.render(<WorkspaceSidebar />)
  await dom.click('.mesh-trigger')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await show()
    expect(probes()).toHaveLength(3)
    await act(async () => vi.advanceTimersByTime(15_001))
    expect(probes()).toHaveLength(4)
    expect(probes().slice(0, 3).every(([, , signal]) => signal?.aborted)).toBe(true)
    const rows = dom.container.querySelectorAll('[data-device-runtime] .project-rail-row')
    expect(rows).toHaveLength(4)
    for (const row of [...rows].slice(0, 3)) {
      expect(row.querySelector('[data-project-image="unavailable"] [data-monogram]')).toBeTruthy()
      expect(row.getAttribute('aria-description')).toContain('Refresh devices to retry')
      expect(row.getAttribute('aria-disabled')).toBeNull()
    }
    expect(rows[3]?.querySelector('img')?.getAttribute('src')).toBe(originalIcon)
  } finally { vi.useRealTimers() }
})

it('directs permission recovery to the selected receiving device and network, including an alternate route', async () => {
  vi.spyOn(api.mesh, 'call').mockImplementation(async (method, params) => {
    if (method === 'mesh.networks') return { owner, networks: [domain, 'other-domain'].map(domain => ({ domain, mode: 'signed' })) } as never
    const selected = (params as { domain: string }).domain
    return { owner, domain: selected, network: {
      identity: { peerId: own }, records: [], membership: { members: [peerId, own] },
      routes: [selected === domain ? route : { ...route, path: [own, 'relay', peerId], hops: 2 }],
      publishedNodes: [{ displayName: selected === domain ? 'Main studio' : 'Field station', peerId, runtimeId }]
    } } as never
  })
  const mount = vi.spyOn(api.spaceMounts, 'call')
    .mockRejectedValue(Object.assign(new Error('Receiver refused'), { code: 'CONTROL_PERMISSION_DENIED' }))
  await dom.render(<WorkspaceSidebar />)
  await dom.click('.mesh-trigger')
  async function expand() {
    const details = dom.container.querySelector<HTMLDetailsElement>('.mesh-space-notice > details')!
    await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  }
  await expand()
  const details = () => dom.container.querySelector('.mesh-space-notice')!.textContent
  expect(details()).toContain('owner of Main studio')
  const alternate = [...dom.container.querySelectorAll<HTMLButtonElement>('.mesh-space-paths button')].find(b => b.textContent === 'other-domain')!
  await act(async () => alternate.click())
  await expand()
  expect(details()).toContain('owner of Field station')
  expect(details()).toContain('other-domain')
  expect(details()).not.toContain('Main studio')
  expect(details()).toContain('Settings → Node → Gateway → Device access to this Core')
  expect(details()).toContain('access fingerprint')
  expect(details()).toContain('Cannot read')
  expect(mount.mock.calls.map(([method, input]) => [method, input])).toEqual([
    ['meshFolders', { hostId }], ['meshAccessFingerprint', {}], ['meshFolders', { hostId: approvedHostId }], ['meshAccessFingerprint', {}]
  ])
})

it.each([true, false])('reads the native fingerprint only on expanded denial and targets a matching SSH binding (%s)', async bound => {
  const ssh = { id: 'station', kind: 'ssh' as const, label: 'Office', hostname: 'station.invalid', runtimeId: bound ? runtimeId : 'different-runtime' }
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, ssh], workspaces: [] } })
  observeSelectedMesh(() => true)
  const fingerprint = 'sha256:' + 'e'.repeat(64)
  const open = vi.fn()
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const read = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async method => {
    if (method === 'meshAccessFingerprint') return fingerprint as never
    throw Object.assign(new Error('Refused'), { code: 'CONTROL_PERMISSION_DENIED' })
  })
  await dom.render(<SettingsNavigation.Provider value={{ open } as never}><WorkspaceSidebar /></SettingsNavigation.Provider>)
  await dom.click('.mesh-trigger')
  expect(read.mock.calls.map(([method]) => method)).toEqual(['meshFolders'])
  const details = dom.container.querySelector<HTMLDetailsElement>('.mesh-space-notice > details')!
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  expect(read.mock.calls.map(([method]) => method)).toEqual(['meshFolders', 'meshAccessFingerprint'])
  const buttons = [...details.querySelectorAll('button')]
  expect(copy).not.toHaveBeenCalled()
  await act(async () => buttons.find(b => b.textContent === 'Copy access fingerprint')!.click())
  expect(copy).toHaveBeenCalledExactlyOnceWith(fingerprint)
  const review = buttons.find(b => b.textContent?.includes('Review via SSH'))
  expect(Boolean(review)).toBe(bound)
  if (review) {
    await act(async () => review.click())
    expect(open).toHaveBeenCalledExactlyOnceWith('network-node', undefined, expect.any(String), ssh.id)
    expect(meshDomainSettingsTarget(open.mock.calls[0]![2])).toEqual({ domain, review: { runtimeId, hostId: ssh.id, fingerprint } })
  }
  expect(read).toHaveBeenCalledTimes(2)
})

it('withdraws a stale SSH shortcut without losing the native fingerprint when a saved Host changes', async () => {
  const host = { id: 'office', kind: 'ssh' as const, hostname: 'office.invalid', label: 'Office', runtimeId }
  const fingerprint = 'sha256:' + 'd'.repeat(64)
  const read = vi.spyOn(api.spaceMounts, 'call').mockResolvedValue(fingerprint as never)
  const open = vi.fn()
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, host] } })
  await dom.render(<SettingsNavigation.Provider value={{ open } as never}>
    <MeshAccessHelp deviceLabel={host.label} domain={domain} hostId={host.id} runtimeId={runtimeId} />
  </SettingsNavigation.Provider>)
  expect(dom.container.textContent).toContain('Review via SSH')
  await act(async () => {
    useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, { ...host, runtimeId: 'replacement' }] } })
  })
  expect(dom.container.textContent).not.toContain('Review via SSH')
  expect(dom.container.textContent).toContain(fingerprint)
  expect(open).not.toHaveBeenCalled()
  expect(read).toHaveBeenCalledTimes(1)
})

it('offers SSH and Mesh once per exact directory without transferring a destination or permission', async () => {
  const ssh = { id:'saved', label:'Studio', kind:'ssh' as const, runtimeId, hostname:'studio.invalid' }
  const workspace = { id:'ssh-folder', name:'My project', kind:'folder' as const, hostId:ssh.id, path:resource.path }
  const selectWorkspace = vi.fn().mockResolvedValue(undefined)
  useAppStore.setState({config:{...composerConfig,hosts:[...composerConfig.hosts,ssh],workspaces:[workspace]},selectWorkspace})
  vi.spyOn(api.mesh,'call').mockImplementation(async method => method==='mesh.networks'
    ? {owner,networks:[{domain,mode:'signed'}]} as never
    : {owner,domain,network:{identity:{peerId:own},membership:{members:[own,peerId]},records:[],routes:[route],
        publishedNodes:[{peerId,runtimeId,displayName:'Studio'}]}} as never)
  const bound = {...target,hostId}
  let refused = true
  const mount = vi.spyOn(api.spaceMounts,'call').mockImplementation(async method=>{
    if (method==='pathStyle') return {runtimeId,home:fixturePath('workspace/example')} as never
    if (method==='meshFolders') return [{target:bound,resource}] as never
    if (method==='snapshot') {
      if (refused) throw Error('Permission missing')
      return snapshot as never
    }
    throw Error('No other requests expected')
  })
  await dom.render(<WorkspaceSidebar/>)
  const host = '[data-folder-host="saved"] '
  const rows = () => dom.container.querySelectorAll(host+'.project-rail-row-shell')
  const action = (via:string) => host+'.project-access button[aria-label$="via '+via+'"]'
  expect(rows()).toHaveLength(1)
  await dom.click(host+'.mesh-trigger')
  expect(rows()).toHaveLength(1)
  await dom.click(action('Mesh'))
  expect(selectWorkspace).not.toHaveBeenCalled()
  expect(mount.mock.calls.filter(([m])=>m==='snapshot')).toHaveLength(1)
  await dom.click(action('SSH'))
  expect(selectWorkspace).toHaveBeenLastCalledWith(workspace.id)
  refused=false
  await dom.click(action('Mesh'))
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({sourceRuntimeId:runtimeId,spaceId:reference.spaceId,zoneId})
  expect(rows()).toHaveLength(1)
  expect(dom.container.querySelector(action('Mesh'))?.getAttribute('aria-pressed')).toBe('true')
  await dom.click(action('SSH'))
  expect(selectWorkspace.mock.calls).toEqual([[workspace.id],[workspace.id]])
})

it.each([0,512])('joins only unique original folders and never reads other devices (%i unrelated routes)',extra=>{
  const ssh={id:'ssh',name:'Editor',hostId:'saved',path:resource.path,kind:'folder' as const}
  const folder={...ssh,preferredWorkspaceId:ssh.id,repoPath:ssh.path,workspaces:[ssh]}
  const project={...folder,folder}
  const entry={target,resource}
  const catalog={entries:[entry],selected:undefined,choose:vi.fn()}
  const byHost=new Map(Array.from({length:extra},(_,i)=>['other-'+i,new Map()] as const))
  const reads=vi.spyOn(byHost,'get')
  const plan=(runtime:string)=>deviceProjects(byHost,ssh.hostId,[project],catalog,[],runtime)
  expect(plan(runtimeId)).toMatchObject([{id:ssh.id,mesh:{entry}}])
  expect(reads).toHaveBeenCalledExactlyOnceWith(ssh.hostId)
  expect(plan('a-different-owner')).toHaveLength(2)
  expect(deviceProjects(byHost,ssh.hostId,[project,{...project,id:'other'}],catalog,[],runtimeId)).toHaveLength(3)
  expect(deviceProjects(byHost,ssh.hostId,[project],{...catalog,entries:[{target:{hostId,reference},resource}]},[],runtimeId)).toHaveLength(2)
  expect(deviceProjects(byHost,ssh.hostId,[project],{...catalog,entries:[{target,resource:{...resource,hostId:'nested'}}]},[],runtimeId)).toHaveLength(2)
  catalog.entries.push({...entry,target:{...target,zoneId:'secondary'}})
  expect(plan(runtimeId)).toHaveLength(3)
  expect(catalog.choose).not.toHaveBeenCalled()
})
