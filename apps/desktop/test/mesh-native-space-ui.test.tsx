// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { MeshSpaceNavigation } from '../src/renderer/src/components/MeshSpaceNavigation'
import { useSourceFolderNavigation } from '../src/renderer/src/components/SourceFolderNavigation'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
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
  const mesh = vi.spyOn(api.mesh, 'call').mockImplementation(async (method, params) => {
    if (offline) throw new Error('Original Mesh observation is unavailable.')
    if (method === 'mesh.networks') return { owner, networks: [domain, 'other-domain'].map(domain => ({ domain, mode: 'signed', apply: { state: 'active' } })) } as never
    const selected = (params as { domain: string }).domain
    return { owner, domain: selected, apply: { state: selected === domain ? 'active' : 'unavailable' }, network: {
      identity: { peerId: own, epoch: 1 }, records: [], peers: [], circuits: [], membership: { members: [peerId, own] },
      routes: [selected === domain ? route : { ...route, path: [own, 'another-relay', peerId] }], publishedNodes: [{ displayName: 'Studio Node', peerId }]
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
  await act(async () => useAppStore.setState({ workbenchSpaceSelection: before, activeWorkspaceId: 'this-mac' }))
  await click('Mesh devices')
  offline = true
  await click('Mesh devices')
  const opened = dom.container.querySelector('[aria-label="Opened Mesh Spaces"]')!
  await click('Original project', opened)
  expect(mount).toHaveBeenCalledTimes(3)
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ sourceRuntimeId: runtimeId, spaceId: reference.spaceId, zoneId })
})
