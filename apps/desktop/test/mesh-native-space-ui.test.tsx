// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { MeshSpaceNavigation } from '../src/renderer/src/components/MeshSpaceNavigation'
import { useSourceFolderNavigation } from '../src/renderer/src/components/SourceFolderNavigation'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { meshDeviceMapId } from '../src/shared/mesh-device-link'
import { meshSpaceSourceId } from '../src/shared/mesh-space-source'
import { mountedSpaceTarget } from '../src/renderer/src/lib/space-mount-view'
import { spaceMountKey } from '../src/shared/space-mount'
import { composerDOM } from './helpers/composer-dom-fixture'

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

function Rail() {
  const retained = useSourceFolderNavigation('')
  return <MeshSpaceNavigation visible query="" retained={retained} />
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
    if (method === 'meshFolders') {
      if (input.hostId !== approvedHostId) throw new Error('The original device did not authorize this reader.')
      return [{ target, resource }] as never
    }
    if (method === 'snapshot') return snapshot as never
    throw new Error('Opening an existing Space must not register or write anything.')
  })
  const before = useAppStore.getState().workbenchSpaceSelection
  await dom.render(<Rail />)
  const click = async (label: string, container: ParentNode = dom.container) => {
    const button = [...container.querySelectorAll('button')].find(value => value.textContent?.includes(label))!
    expect(button, `Visible Space entry ${label}`).toBeDefined()
    await act(async () => button.click())
  }
  expect(mesh).not.toHaveBeenCalled()
  await click('Mesh devices')
  expect(dom.container.querySelectorAll('.mesh-space-device')).toHaveLength(1)
  expect(mount).not.toHaveBeenCalled()
  await click('Studio Node')
  expect(dom.container.textContent).toContain('did not authorize')
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(before)
  await click('other-domain')
  await click('Original project')
  const state = useAppStore.getState()
  expect(mount.mock.calls.map(([method, input]) => [method, input])).toEqual([
    ['meshFolders', { hostId }], ['meshFolders', { hostId: approvedHostId }], ['snapshot', { hostId: approvedHostId, reference }]
  ])
  expect(mountedSpaceTarget(state.mountedSpaceInputs, spaceMountKey(reference))).toEqual(target)
  expect(state.workbenchSpaceSelection).toMatchObject({ sourceRuntimeId: runtimeId, spaceId: reference.spaceId, zoneId })
  expect(Object.values(state.tabs)).toContainEqual(expect.objectContaining({ name: 'Retained Studio Node Tab', source: expect.objectContaining({ reference, tabId: 'held-tab' }) }))
  networks = [domain]
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[aria-label="Refresh Mesh devices"]')!.click())
  expect(mount).toHaveBeenCalledTimes(3)
  const refreshed = useAppStore.getState()
  expect(refreshed.workbenchSpaceSelection).toBe(state.workbenchSpaceSelection)
  expect(refreshed.agentComposerDrafts['agent-1']).toBe('Keep my draft')
  expect(refreshed.tabs).toBe(state.tabs)
  expect(refreshed.mountedSpaceInputs).toBe(state.mountedSpaceInputs)
  await act(async () => useAppStore.setState({ workbenchSpaceSelection: before, activeWorkspaceId: 'this-mac' }))
  await click('Mesh devices')
  offline = true
  await click('Mesh devices')
  const opened = dom.container.querySelector('[aria-label="Opened Mesh Spaces"]')!
  await click('Original project', opened)
  expect(mount).toHaveBeenCalledTimes(3)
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
  await dom.render(<Rail />)
  const press = async (selector: string) => {
    const button = dom.container.querySelector<HTMLButtonElement>(selector)
    expect(button, selector).toBeTruthy()
    await act(async () => button!.click())
  }
  await press('[data-space-nav="space:mesh-devices"]')
  const device = () => [...dom.container.querySelectorAll('.mesh-space-device')].find(row => row.textContent?.includes('Studio Node'))
  expect(dom.container.querySelectorAll('.mesh-space-device')).toHaveLength(33)
  expect(device()?.textContent).toContain('No path')
  await act(async () => device()!.querySelector<HTMLButtonElement>('.space-section-label')!.click())
  expect(device()?.textContent).toContain('Last reported neighbor')
  expect(device()?.textContent).toContain('CN1')
  expect(mount).not.toHaveBeenCalled()
  const checkAgain = () => act(async () => device()!.querySelector<HTMLButtonElement>('.mesh-space-status button')!.click())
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
