// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { installFileTreeGeometry } from './helpers/file-tree-geometry'
import { ProjectFilesTool } from '../src/renderer/src/components/ProjectFilesTool'
import { originalSpaceWorkspace } from '../src/renderer/src/lib/original-space-navigation'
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
const resource = { id: workspaceId, hostId: 'local', path: '/workspace/example/work', name: 'Original project' }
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
    if (method === 'pathStyle') return { runtimeId, home: '/workspace/example' } as never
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
  await click('Studio Node')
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
  const discovered = dom.container.querySelector<HTMLButtonElement>('.mesh-space-folders .project-rail-row')!
  expect(discovered.title).toBe('~/work')
  expect(discovered.querySelector('small')?.textContent).toBe('~/work')
  await click('Original project')
  expect(dom.container.querySelector('.mesh-opened-projects .project-rail-row small')?.textContent).toBe('~/work')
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
  const opened = dom.container.querySelector('[aria-label="Opened Mesh Spaces"]')!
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
  const device = () => [...dom.container.querySelectorAll('.mesh-space-device')].find(row => row.textContent?.includes('Studio Node'))
  expect(dom.container.querySelectorAll('.mesh-space-device')).toHaveLength(33)
  expect(device()?.textContent).toContain('No path')
  await act(async () => device()!.querySelector<HTMLButtonElement>('.space-section-label')!.click())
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
  expect(dom.container.querySelectorAll('.device-qualifier')).toHaveLength(3)
  expect(dom.container.querySelector('[data-device-runtime="mesh-only"]')?.textContent).toContain('New device')
  expect(dom.container.querySelector('[data-device-runtime="mesh-only"] .space-section-add')).toBeNull()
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

function observeSelectedMesh(hasPath: () => boolean) {
  return vi.spyOn(api.mesh, 'call').mockImplementation(async method => method === 'mesh.networks'
    ? { owner, networks: [{ domain, mode: 'signed' }] } as never
    : { owner, domain, observedAt: Date.now(), network: { identity: { peerId: own }, membership: { members: [peerId, own] },
      routes: hasPath() ? [route] : [], publishedNodes: [{ peerId, runtimeId, displayName: 'Office' }],
      records: [{ originPeerId: peerId, neighbors: [], advertisedIngress: [], publishers: [{ serverId: route.serverId, endpoint }] }]
    } } as never)
}

it('rechecks topology once after a lost relay and reopens only the original path on explicit retry', async () => {
  let path = true
  const mesh = observeSelectedMesh(() => path)
  const mount = vi.spyOn(api.spaceMounts, 'call').mockImplementationOnce(async () => {
    path = false
    throw Object.assign(new Error('Original transport interrupted'), { code: 'CONTROL_UNAVAILABLE' })
  }).mockResolvedValue([] as never)
  await dom.render(<WorkspaceSidebar />)
  await dom.click('.mesh-space-device .space-section-label')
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
  await dom.click('.mesh-space-device .space-section-label')
  expect(dom.container.textContent).toContain('Directory field not accepted')
  expect(dom.container.textContent).not.toContain('Read failed')
  expect(dom.container.querySelector('.mesh-space-folders .mesh-space-status summary')?.textContent).toBe('Space list details')
  const folder = '.mesh-space-folders .project-rail-row'
  expect(mount.mock.calls.map(([method, input]) => [method, input])).toEqual([['meshFolders', { hostId }], ['meshSpaceIndex', { hostId }], ['pathStyle', { hostId, expectedRuntimeId: runtimeId }]])
  expect(dom.container.querySelector(folder)?.textContent).toContain(resource.name)
  await dom.click(folder)
  expect(dom.container.textContent).toContain('No matching folder is bound')
  bindings = true
  await dom.click(folder)
  expect(dom.container.querySelectorAll(folder)).toHaveLength(2)
  expect(useAppStore.getState().workbenchSpaceSelection).toBe(before)
  await dom.click(folder + '[title="/second"]')
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ sourceRuntimeId: runtimeId, spaceId: reference.spaceId, zoneId: 'second-zone' })
  expect(mount).toHaveBeenCalledTimes(6)
  expect(mesh).toHaveBeenCalledTimes(2)
})

it('never treats a permission denial or an error string as a rejected directory parameter', async () => {
  const mesh = observeSelectedMesh(() => true)
  const mount = vi.spyOn(api.spaceMounts, 'call').mockRejectedValue(Object.assign(new Error('INVALID_CONTROL_REQUEST'), { code: 'CONTROL_PERMISSION_DENIED' }))
  await dom.render(<WorkspaceSidebar />)
  await dom.click('.mesh-space-device .space-section-label')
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
  await dom.click('.mesh-space-device .space-section-label')
  await dom.click('.mesh-space-notice button')
  expect(mount.mock.calls.map(([method]) => method)).toEqual(['meshFolders', 'meshFolders', 'meshSpaceIndex', 'pathStyle'])
  expect(dom.container.textContent).not.toContain('Read failed')
  await dom.click('.mesh-space-folders .project-rail-row')
  await dom.click('.mesh-space-folders .project-rail-row[title="/workspace/example/work"]')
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
  await dom.click('.mesh-space-device .space-section-label')
  const row = '.mesh-space-device .project-rail-row'
  expect(dom.container.querySelectorAll(row)).toHaveLength(1)
  expect(mounts.mock.calls.filter(([m]) => m === 'resources')).toHaveLength(0)
  await dom.click(row)
  const state = useAppStore.getState()
  expect(state.workbenchSpaceSelection).toMatchObject({ zoneId, sourceRuntimeId: runtimeId })
  expect(mounts.mock.calls.filter(([m]) => m === 'resources')).toHaveLength(1)
  expect(dom.container.querySelectorAll('[data-device-runtime] .project-rail-row')).toHaveLength(1)
  expect(dom.container.querySelector('[aria-label="Opened Mesh Spaces"] [aria-current="page"] strong')?.textContent).toBe(resource.name)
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
  await dom.click('[aria-label="Opened Mesh Spaces"] .project-rail-row')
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
  await dom.click('.mesh-space-device .space-section-label')
  await dom.click('.mesh-space-device .project-rail-row')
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
  const root = '[aria-label="Opened Mesh Spaces"]'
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
  const original = dom.container.querySelector<HTMLButtonElement>('[aria-label="Opened Mesh Spaces"] .project-rail-row')!
  const configured = dom.container.querySelector<HTMLButtonElement>('[data-folder-host="local"] .project-rail-row')!
  const reads = mesh.mock.calls.length
  const actions = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  const choose = async (name: string) => {
    await act(async () => actions().find(item => item.textContent === name)!.click())
    await act(async () => new Promise(resolve => setTimeout(resolve, 10)))
    expect(document.querySelector('[role="menu"]')).toBeNull()
  }
  const pointer = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
  await act(async () => original.querySelector('small')!.dispatchEvent(pointer))
  expect(pointer.defaultPrevented).toBe(true)
  expect(actions().map(item => item.textContent)).toEqual(['Change icon…', 'Group across devices...', 'Copy Path', 'Copy Branch Name', 'Remove from Project Rail'])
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
    'Change icon…', 'Group across devices...', 'Copy Path', 'Open in Terminal', 'Remove from Project Rail'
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
    expect(row.querySelector('small')?.textContent).toBe(record.path)
    expect(row.querySelector('[data-monogram]')?.textContent).toBe('S')
    expect(row.title).toContain(record.path)
  }
  expect(appearance).toHaveBeenCalledTimes(1)
  expect(appearance).toHaveBeenCalledWith(record.id)
  expect(mount).not.toHaveBeenCalled()
})

const openedRow = '.mesh-opened-projects .project-rail-row'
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
    workspaces: ['local', 'station'].map(id => ({ id, name: 'Parent', kind: 'folder' as const, path: '/workspace/example', hostId: id })) }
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

it.each(['member', 'heading', 'row'])('selects the same verified workspace via %s when an old binding still has Tabs', async source => {
  const reads = observeTwins(false, () => ({ hostId, runtimeId, workspaces: [listed] }))
  showGroup({ ...previous, drafts: {} })
  await dom.render(<WorkspaceSidebar />)
  if (source === 'member') await act(async () => member().click())
  else await dom.click(source === 'row' ? openedRow : '.project-group__heading .project-rail-row')
  await vi.waitFor(() => expect(useAppStore.getState().workbenchSpaceSelection?.zoneId).toBe(zoneId))
  expect(reads.mock.calls.map(([method]) => method)).toEqual(['pathStyle', 'snapshot', 'resources'])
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
