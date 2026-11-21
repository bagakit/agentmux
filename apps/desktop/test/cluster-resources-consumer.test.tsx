import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { NodeResources } from '@agentmux/core/node-publishing'
import type { HostRouteEdge } from '@agentmux/core/host-route'
import { connectionOfferUrl } from '@agentmux/relay/offer'
import { api } from '../src/renderer/src/lib/api.js'
import { ClusterMachinesPane } from '../src/renderer/src/components/settings/ClusterMachinesPane.js'
import { HostRuntimePanel } from '../src/renderer/src/components/settings/HostRuntimePanel.js'
import { DevicesSettingsPane } from '../src/renderer/src/components/settings/DevicesSettingsPane.js'
import { nodeTrendPoints } from '../src/renderer/src/components/settings/node-resource-view.js'
import type { AppConfig } from '../src/shared/contracts.js'
import { meshDeviceMapId } from '../src/shared/mesh-device-link.js'
import { useAppStore } from '../src/renderer/src/store.js'
import { clusterResourceFixture } from './helpers/cluster-resource-fixture.js'

const directory = resolve(process.env.AGENTMUX_CLUSTER_RESOURCE_EVIDENCE ?? '.local/state/mesh-cluster-overview/resources-proof')
const cleanup: Array<() => void | Promise<void>> = [], roots: string[] = [], pids: number[] = [], facts: unknown[] = []
let container: HTMLDivElement, root: Root
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; throw error } }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async ({ task }) => {
  const errors: unknown[] = []
  try { await act(async () => root.unmount()) } catch (error) { errors.push(error) }
  container.remove()
  for (const close of cleanup.splice(0).reverse()) try { await close() } catch (error) { errors.push(error) }
  vi.restoreAllMocks(); vi.unstubAllGlobals()
  const rootFacts = await Promise.all(roots.splice(0).map(async path => ({ path, absent: await access(path).then(() => false, () => true) })))
  const processes = pids.splice(0).map(pid => ({ pid, exited: !alive(pid) }))
  if (rootFacts.some(root => !root.absent) || processes.some(process => !process.exited)) errors.push(Error('Private Cluster resource processes remain'))
  await mkdir(directory, { recursive: true })
  const receipt = task.name.startsWith('Paired Relay') ? 'paired-resource-consumer.json'
    : task.name.startsWith('Devices verifies') ? 'device-identity-consumer.json'
    : task.name.startsWith('shows') ? 'opening-diagnostics-consumer.json' : task.name.startsWith('rejects')
    ? 'foreign-consumer.json' : task.name.startsWith('Relay') ? 'relay-consumer.json' : 'resources-consumer.json'
  await writeFile(join(directory, receipt), JSON.stringify({ test: task.name, facts: facts.splice(0), cleanup: { roots: rootFacts, processes, errors: errors.map(String) } }, null, 2) + '\n')
  if (errors.length) throw new AggregateError(errors, 'Private Cluster resource cleanup')
})
async function fixture() {
  const f = await clusterResourceFixture(); cleanup.push(f.close)
  roots.push(...f.originals.map(original => original.root)); pids.push(...f.originals.flatMap(original => [original.ownerProcess.pid!, original.nativeProcessId!]))
  // Only the transport leaf is borrowed. Every response comes from the actual
  // Renderer adapter, registered Main handlers and original Core OS sampler.
  vi.spyOn(api.nodePublishing, 'call').mockImplementation(f.renderer.call)
  vi.spyOn(api.nodePublishing, 'owner').mockImplementation(f.renderer.owner)
  return f
}
const card = (id: string) => container.querySelector<HTMLElement>(`[data-cluster-host="${id}"]`)!
const state = (id: string) => card(id)?.querySelector('.cluster-machine-state')?.textContent
const render = async (f: Awaited<ReturnType<typeof fixture>>, active = true, relayEdges?: HostRouteEdge[]) => {
  await act(async () => root.render(createElement(ClusterMachinesPane, { hosts: f.hosts, active, ...(relayEdges ? { relayEdges } : {}) })))
}
const settled = async () => {
  await vi.waitFor(() => expect([...container.querySelectorAll<HTMLButtonElement>('.cluster-machines-actions button')]
    .find(button => /Refresh resources|Reading resources/.test(button.textContent ?? ''))?.disabled).toBe(false), { timeout: 20000, interval: 40 })
}
const expand = async (id: string) => {
  if (card(id).dataset.expanded !== 'true')
    await act(async () => card(id).querySelector<HTMLButtonElement>('.cluster-machine-disclosure')!.click())
}
const refresh = async (id: string) => {
  await expand(id)
  await act(async () => card(id).querySelector<HTMLButtonElement>('section[aria-label="Resources"] button[aria-label^="Refresh "]')!.click())
  await settled()
}
function measurements(f: Awaited<ReturnType<typeof fixture>>, hostId: string, method: string): Array<Extract<NodeResources, { status: 'available' }>> {
  return f.calls.filter(call => call.hostId === hostId && call.method === method).flatMap(call => {
    const value = call.result as NodeResources | undefined
    return value?.status === 'available' ? [value] : []
  })
}
function cliResult(value: { code: number | null; stdout: string; stderr: string }): NodeResources {
  expect(value.code, value.stderr || value.stdout).toBe(0); return JSON.parse(value.stdout).result as NodeResources
}

it('Relay keeps the same Machines row readable when SSH fails and respects the original resource policy', async () => {
  const f = await fixture()
  const edges = await f.saveRelayEdge()
  const target = f.originals[1]!.owner
  await f.setupPublication(true)
  f.disconnectSavedHost()
  await render(f, true, edges)
  await settled()
  expect(container.querySelectorAll('article.cluster-machine')).toHaveLength(2)
  expect(state('local')).toBe('Sampled')
  expect(state('published-device')).toBe('Sampled')
  await expand('published-device')
  expect(card('published-device').textContent).toContain('Relay connected')
  expect(card('published-device').textContent).toContain(String(target.processId))
  const reads = measurements(f, 'local', 'node.resources')
  expect(reads).toHaveLength(2)
  for (const reply of reads) expect(reply).toMatchObject({ node: { runtimeId: target.runtimeId }, sample: { processId: target.processId } })
  expect(f.calls.filter(call => call.hostId === 'published-device' && call.method === 'node.resources')).toMatchObject([{ code: 'CONTROL_UNAVAILABLE' }])
  const localSamples = measurements(f, 'local', 'settings.node.resources').length
  await f.setupPublication(false)
  await refresh('published-device')
  expect(state('published-device')).toBe('Not shared')
  expect(card('published-device').textContent).toContain('Relay connected')
  expect(card('published-device').textContent).not.toContain(String(target.processId))
  expect(measurements(f, 'local', 'settings.node.resources')).toHaveLength(localSamples)
  facts.push({ target, reads, desktopSocket: f.desktop.path, sharingWithdrawn: true })
}, 90000)

it('Machines consume real private and published Core OS samples through Renderer Main and the saved original carriers; CLI and withdrawal agree', async () => {
  const f = await fixture(); await f.setupPublication(true)
  await render(f, false)
  expect(f.calls.some(call => call.method === 'settings.node.resources' || call.method === 'node.resources')).toBe(false)
  await render(f); await settled()
  expect(state('local')).toBe('Sampled'); expect(state('published-device')).toBe('Sampled')
  await expand('local')
  expect(card('local').textContent).toContain('Private owner view')
  await expand('published-device')
  expect(card('published-device').textContent).toContain('Published resources')
  const privateSamples = measurements(f, 'local', 'settings.node.resources'), publicSamples = measurements(f, 'published-device', 'node.resources')
  expect(privateSamples).toHaveLength(2); expect(publicSamples).toHaveLength(2)
  expect(f.calls.filter(call => call.hostId === 'published-device' && call.method === 'settings.node.resources')).toMatchObject([{ code: 'CONTROL_PERMISSION_DENIED' }])
  for (const [index, samples] of [privateSamples, publicSamples].entries()) {
    const owner = f.originals[index]!.owner
    for (const reply of samples) {
      expect(reply.node.runtimeId).toBe(owner.runtimeId); expect(reply.sample.node).toEqual(reply.node)
      expect(reply.sample.policyRevision).toBe(reply.policyRevision)
      expect(reply.sample.processId).toBe(owner.processId); expect(reply.sample.processId).not.toBe(process.pid)
      expect(reply.sample.cpu.state).toBe('available'); expect(reply.sample.memory.state).toBe('available'); expect(reply.sample.filesystem.state).toBe('available')
    }
    expect(samples[1]!.sample.observedAt - samples[0]!.sample.observedAt).toBeGreaterThanOrEqual(550)
    const expected = nodeTrendPoints(samples.map(reply => ({ at: reply.sample.observedAt, sample: reply.sample }))).at(-1)!
    expect(expected.hostCpu).not.toBeNull()
    const hostId = f.hosts[index]!.id, cpu = [...card(hostId).querySelectorAll('.cluster-machine-meter')].find(node => node.querySelector('span')?.textContent === 'CPU')!
    expect(cpu.querySelector('strong')?.textContent).toBe(expected.hostCpu!.toFixed(1) + '%')
    await expand(hostId)
    expect(card(hostId).querySelector('.cluster-machine-details')?.textContent).toContain(String(owner.processId))
  }
  const ownCli = cliResult(await f.cli(0, ['settings', 'node', 'resources']))
  const publicCli = cliResult(await f.cli(1, ['node', 'resources', '--expected-runtime', f.originals[1]!.owner.runtimeId]))
  expect(ownCli).toMatchObject({ status: 'available', node: { runtimeId: f.originals[0]!.owner.runtimeId }, sample: { processId: f.originals[0]!.owner.processId } })
  expect(publicCli).toMatchObject({ status: 'available', policyRevision: publicSamples[1]!.policyRevision, node: { runtimeId: f.originals[1]!.owner.runtimeId }, sample: { processId: f.originals[1]!.owner.processId } })
  const privateCount = privateSamples.length
  await f.setupPublication(false); await refresh('published-device')
  expect(state('published-device')).toBe('Not shared'); expect(state('local')).toBe('Sampled')
  expect(card('published-device').textContent).not.toContain(String(f.originals[1]!.owner.processId))
  expect(measurements(f, 'local', 'settings.node.resources')).toHaveLength(privateCount)
  const withheld = cliResult(await f.cli(1, ['node', 'resources', '--expected-runtime', f.originals[1]!.owner.runtimeId]))
  expect(withheld.status).toBe('withheld'); expect(withheld).not.toHaveProperty('sample')
  // A device cannot turn a published-read fallback into private owner access.
  await expect(f.renderer.owner({ hostId: 'published-device', expectedRuntimeId: f.originals[1]!.owner.runtimeId }, 'settings.node.resources', {})).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(f.renderer.call('node.resources', { hostId: 'published-device', expectedRuntimeId: f.originals[0]!.owner.runtimeId })).rejects.toMatchObject({ code: 'NODE_RUNTIME_MISMATCH' })
  facts.push({ originalOwners: f.originals.map(original => original.owner), actualLoadedOwners: await f.loadedOriginalOwners(), desktopSocket: f.desktop.path, privateSamples, publicSamples, ownCli, publicCli, withheld, actualIntervalMs: privateSamples[1]!.sample.observedAt - privateSamples[0]!.sample.observedAt, devicePrivateDenied: true, cliSameOriginalProcess: true, unrelatedPrivateReadCountRetained: privateCount })
}, 90000)

it('shows the observed opening on its original saved Devices row without probing', async () => {
  const primary = 'http://direct.example/', standby = 'https://gateway.example/'
  const device = { id: 'saved-device', serverId: 'original-device', runtimeId: 'original-runtime', alias: 'Paired device',
    routes: [{ url: primary, gateway: 'Direct LAN' }, { url: standby, gateway: 'Gateway' }] }
  const open = vi.spyOn(api.ui, 'openMeshDevice').mockResolvedValue({ runtimeId: device.runtimeId, link: standby,
    failures: [{ candidate: 0, phase: 'subscription', outcome: 'unconfirmed' }] })
  const read = vi.spyOn(api.nodePublishing, 'call')
  const show = (routes = device.routes) => act(async () => root.render(createElement(ClusterMachinesPane, {
    hosts: [], active: false, devices: [{ ...device, routes }],
  })))
  await show([device.routes[0]!, device.routes[0]!, device.routes[1]!])
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Remote View for Paired device"]')!.click())
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Details for Paired device"]')!.click())
  const diagnostics = () => container.querySelector('[aria-label="Remote View opening"]')
  expect(diagnostics()?.textContent).toContain('Remote View used')
  expect(diagnostics()?.textContent).toContain('Gateway')
  expect(diagnostics()?.textContent).toContain('Direct LAN')
  expect(diagnostics()?.textContent).toContain('Workface subscription unconfirmed')
  expect(open).toHaveBeenCalledExactlyOnceWith({ expectedRuntimeId: device.runtimeId, deviceLinks: [primary, standby] })
  expect(read).not.toHaveBeenCalled()
  const openGateway = () => act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Remote View via Gateway"]')!.click())
  open.mockResolvedValueOnce({ unavailable: 'Gateway workface unavailable', failures: [{ candidate: 0, phase: 'subscription', outcome: 'unconfirmed' }] })
  await openGateway()
  expect(open).toHaveBeenLastCalledWith({ expectedRuntimeId: device.runtimeId, deviceLinks: [standby] })
  const failure = container.querySelector('[aria-label="Remote View connection stages"]')
  expect(failure && [...failure.children].map(node => node.textContent)).toEqual(['Gateway', 'Workface subscription unconfirmed'])
  expect(failure?.closest('[role="status"]')?.textContent).toContain('Gateway workface unavailable')

  open.mockResolvedValueOnce({ runtimeId: device.runtimeId, link: standby })
  await openGateway()
  expect(diagnostics()?.textContent).toContain('Remote View used')
  expect(diagnostics()?.textContent).toContain('Gateway')
  expect(diagnostics()?.textContent).not.toContain('unconfirmed')
  await show([...device.routes].reverse())
  expect(diagnostics()).toBeNull()
  facts.push({ adopted: 'Gateway', failedCandidate: 'Direct LAN', phase: 'subscription', outcome: 'unconfirmed',
    resourceRequests: read.mock.calls.length, reorderedOpeningCleared: true })
})

it('confirms the original Runtime from a single saved device link without probing', async () => {
  const offer = { v: 2 as const, serverId: 'original-device', daemonPublicKeyB64: 'Hx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8=',
    relay: { endpoint: 'gateway.example', useTls: true } }
  const link = connectionOfferUrl('https://gateway.example', offer)
  const state = useAppStore.getState().meshDeviceLinks
  cleanup.push(() => useAppStore.setState({ meshDeviceLinks: state }))
  useAppStore.setState({ meshDeviceLinks: { draft: '', saved: [link] } })
  const device = { id: 'saved-device', serverId: 'original-device', alias: 'Paired device',
    routes: [{ url: link, gateway: 'Gateway' }] }
  const open = vi.spyOn(api.ui, 'openMeshDevice').mockResolvedValue({ runtimeId: 'original-runtime', link })
  const read = vi.spyOn(api.nodePublishing, 'call')
  await act(async () => root.render(createElement(ClusterMachinesPane, { hosts: [], active: false, devices: [device] })))
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Remote View for Paired device"]')!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith({ deviceLinks: [link] })
  expect(Object.values(useAppStore.getState().meshDeviceLinks.bindings ?? {})).toEqual([{ runtimeId: 'original-runtime', alias: '' }])
  expect(read).not.toHaveBeenCalled()
})

it('Devices verifies saved pairing before grouping with its unreachable SSH Host and preserves the binding offline', async () => {
  const offer = { v: 2 as const, serverId: 'unlabeled-endpoint', daemonPublicKeyB64: 'Hx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8=',
    relay: { endpoint: 'gateway.example', useTls: true } }
  const link = connectionOfferUrl('https://gateway.example', offer)
  const node = { runtimeId: 'original-runtime', ownerInstanceId: 'original-instance', alias: 'paired-device' }
  const saved = useAppStore.getState().meshDeviceLinks
  cleanup.push(() => useAppStore.setState({ meshDeviceLinks: saved }))
  useAppStore.setState({ meshDeviceLinks: { draft: '', saved: [link] } })
  const config = { hosts: [{ id: 'ssh-device', kind: 'ssh', label: 'Saved Mac mini', hostname: 'mini.local', runtimeId: node.runtimeId }] } as AppConfig
  vi.spyOn(api.hostRoutes, 'call').mockResolvedValue({ edges: [] } as never)
  vi.spyOn(api.nodePublishing, 'owner').mockRejectedValue(Error('SSH unavailable'))
  vi.spyOn(api.nodePublishing, 'call').mockRejectedValue(Error('SSH unavailable'))
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const inspect = vi.spyOn(api.nodePublishing, 'readDevice').mockImplementation(async request => {
    if (request.method !== 'node.inspect') return null
    await pending
    return { node } as never
  })
  const location = vi.spyOn(api.nodePublishing, 'deviceLocation')
  const open = vi.spyOn(api.ui, 'openMeshDevice').mockResolvedValue({ runtimeId: node.runtimeId, link, candidate: 1 })
  const show = (active: boolean) => act(async () => root.render(createElement(DevicesSettingsPane, {
    config, active, onClose: vi.fn(), onNavigate: vi.fn(),
  })))
  await show(false)
  expect(inspect).not.toHaveBeenCalled()
  await show(true)
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ link, method: 'node.inspect' }, expect.any(AbortSignal))
  expect(location).not.toHaveBeenCalled()
  expect(container.querySelectorAll('article.cluster-machine')).toHaveLength(2)
  expect(container.textContent).toContain('Identity unconfirmed')
  expect(container.querySelector('.cluster-machines-hero__content strong')?.textContent).toBe('1 device · 1 unconfirmed link')
  expect(container.querySelector('.cluster-machines-coverage')?.textContent).toBe('0 / 1 sampled')
  expect(container.textContent).not.toContain(offer.serverId)
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Details for Relay access link"]')!.click())
  await act(async () => release())
  expect(container.querySelectorAll('article.cluster-machine')).toHaveLength(1)
  expect(card('ssh-device').querySelector('.cluster-machine-disclosure')?.getAttribute('aria-expanded')).toBe('true')
  expect(container.querySelector('.cluster-machines-hero__content strong')?.textContent).toBe('1 device')
  expect(card('ssh-device').textContent).toContain('Relay verified')
  expect(card('ssh-device').textContent).toContain('Resources unavailable')
  await act(async () => card('ssh-device').querySelector<HTMLButtonElement>('[aria-label="Remote View for Saved Mac mini"]')!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith({ expectedRuntimeId: node.runtimeId, candidates: [{ hostId: 'ssh-device' }, { deviceLinks: [link] }] })
  const binding = useAppStore.getState().meshDeviceLinks.bindings
  expect(Object.values(binding ?? {})).toEqual([{ runtimeId: node.runtimeId, alias: node.alias }])
  const refreshAll = () => act(async () => [...container.querySelectorAll<HTMLButtonElement>('.cluster-machines-actions button')]
    .find(button => button.textContent === 'Refresh resources')!.click())
  inspect.mockImplementation(async request => request.method === 'node.inspect' ? { node: { ...node, runtimeId: 'different-runtime' } } as never : null)
  await refreshAll()
  expect(card('ssh-device').textContent).not.toContain('Relay verified')
  expect(useAppStore.getState().meshDeviceLinks.bindings).toEqual(binding)
  inspect.mockResolvedValue(null)
  await refreshAll()
  expect(inspect.mock.calls.filter(([request]) => request.method === 'node.inspect')).toHaveLength(3)
  expect(container.querySelectorAll('article.cluster-machine')).toHaveLength(1)
  expect(card('ssh-device').textContent).not.toContain('Relay verified')
  expect(useAppStore.getState().meshDeviceLinks.bindings).toEqual(binding)
  facts.push({ openedOriginal: node.runtimeId, foreignIdentityIgnored: true, savedBindingRetainedOffline: true })
})

it('Paired Relay reaches the same original resource policy after earlier saved paths fail', async () => {
  const runtimeId = 'original-remote', node = { runtimeId, ownerInstanceId: 'original-process', alias: 'published-node' }
  const offer = { v: 2 as const, serverId: 'saved-device', daemonPublicKeyB64: 'Hx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8=',
    relay: { endpoint: 'direct.example', useTls: true } }
  const direct = connectionOfferUrl('https://direct.example', offer)
  const gateway = connectionOfferUrl('https://gateway.example', { ...offer, relay: { ...offer.relay, endpoint: 'gateway.example' } })
  const saved = useAppStore.getState().meshDeviceLinks
  cleanup.push(() => useAppStore.setState({ meshDeviceLinks: saved }))
  useAppStore.setState({ meshDeviceLinks: { draft: '', saved: [direct, gateway], bindings: { [meshDeviceMapId(offer)]: { runtimeId, alias: node.alias } } } })
  const config = { hosts: [{ id: 'original-host', kind: 'ssh', label: 'Original device', hostname: 'mini.local', runtimeId }] } as AppConfig
  const edge = { kind: 'relay', edgeId: 'saved-edge', label: 'Signed path', runtimeId }
  vi.spyOn(api.hostRoutes, 'call').mockResolvedValue({ edges: [edge] } as never)
  vi.spyOn(api.nodePublishing, 'owner').mockRejectedValue(Error('SSH unavailable'))
  const call = vi.spyOn(api.nodePublishing, 'call').mockImplementation(async (_method, input) => {
    if ('relayEdgeId' in input) throw Error('Signed path unavailable')
    throw Error('SSH unavailable')
  })
  const read = vi.spyOn(api.nodePublishing, 'readDevice').mockImplementation(async request => {
    if (request.method === 'node.inspect' || request.link === direct) throw Error('Direct path unavailable')
    return { node, policyRevision: 'publication', status: 'withheld' } as never
  })
  await act(async () => root.render(createElement(DevicesSettingsPane, { config, active: true, onClose: vi.fn(), onNavigate: vi.fn() })))
  await settled()
  expect(container.querySelectorAll('article.cluster-machine')).toHaveLength(1)
  expect(state('original-host')).toBe('Not shared')
  expect(card('original-host').querySelector('[aria-label="Remote View for Original device"]')).not.toBeNull()
  await expand('original-host')
  expect(card('original-host').textContent).toContain('gateway.example · Resources checked')
  expect(call).toHaveBeenCalledWith('node.resources', { relayEdgeId: edge.edgeId, expectedRuntimeId: runtimeId }, expect.any(AbortSignal))
  expect(read.mock.calls.filter(([request]) => request.method === 'node.resources').slice(-2).map(([request]) => request)).toEqual([
    { link: direct, method: 'node.resources', expectedRuntimeId: runtimeId },
    { link: gateway, method: 'node.resources', expectedRuntimeId: runtimeId },
  ])
})

it('shows observed unavailable stages on the Devices failure and keeps unobserved stages unknown', async () => {
  const primary = 'http://direct.example/', standby = 'https://gateway.example/'
  const device = { id: 'saved-device', serverId: 'original-device', alias: 'Paired device',
    routes: [{ url: primary, gateway: 'Direct LAN' }, { url: standby, gateway: 'Gateway' }] }
  const open = vi.spyOn(api.ui, 'openMeshDevice').mockResolvedValue({ unavailable: 'The original workface could not be read.',
    failures: [{ candidate: 1, phase: 'transport', outcome: 'failed' }] })
  const read = vi.spyOn(api.nodePublishing, 'call')
  const saved = useAppStore.getState().meshDeviceLinks
  const show = (routes = device.routes) => act(async () => root.render(createElement(ClusterMachinesPane, {
    hosts: [], active: false, devices: [{ ...device, routes }],
  })))
  await show()
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Remote View for Paired device"]')!.click())
  const stages = () => container.querySelector('[aria-label="Remote View connection stages"]')
  expect(stages()?.closest('[role="status"]')?.textContent).toContain('The original workface could not be read.')
  expect([...stages()!.children].map(node => node.textContent)).toEqual([
    'Direct LAN', 'Stage unconfirmed', 'Gateway', 'Connection failed',
  ])
  expect(open).toHaveBeenCalledExactlyOnceWith({ deviceLinks: [primary, standby] })
  expect(read).not.toHaveBeenCalled()
  expect(useAppStore.getState().meshDeviceLinks).toEqual(saved)
  await show([...device.routes].reverse())
  expect(stages()).toBeNull()
  expect(container.textContent).not.toContain('The original workface could not be read.')
})

it('rejects a foreign resource revision after real Main sampling and keeps the original last sample and unrelated machine', async () => {
  const f = await fixture(); await f.setupPublication(true); await render(f); await settled()
  expect(state('local')).toBe('Sampled'); expect(state('published-device')).toBe('Sampled')
  const original = measurements(f, 'published-device', 'node.resources').at(-1)!, privateCount = measurements(f, 'local', 'settings.node.resources').length
  let injected = 0
  f.transformRendererReplies((method, value) => {
    const envelope = value as { ok: boolean; value?: NodeResources }
    if (method !== 'node.resources' || !envelope.ok || envelope.value?.status !== 'available') return value
    // Corrupt only the source binding after an actual original Core sample has
    // crossed Main. Successful metric values are never manufactured by a stub.
    const changed = structuredClone(envelope)
    if (changed.value?.status !== 'available') throw Error('Real sample missing at the explicit fault boundary')
    changed.value.sample.policyRevision = 'foreign-resource-policy-revision'
    injected++
    return changed
  })
  await refresh('published-device')
  expect(state('published-device')).toBe('Resources unavailable')
  expect(injected).toBe(1)
  expect(card('published-device').textContent).toContain('Measurements belong to another original Runtime or resource revision')
  expect(card('published-device').textContent).toContain('Last confirmed')
  expect(card('published-device').textContent).toContain(String(original.sample.processId))
  expect(state('local')).toBe('Sampled')
  expect(measurements(f, 'local', 'settings.node.resources')).toHaveLength(privateCount)
  f.transformRendererReplies(undefined); await refresh('published-device')
  expect(state('published-device')).toBe('Sampled')
  const host = f.hosts.find(value => value.id === 'published-device')!
  await act(async () => root.render(createElement(HostRuntimePanel, { host, committed: host, active: true })))
  await vi.waitFor(() => expect(container.textContent).toContain('Showing the node’s published measurements.'))
  f.transformRendererReplies((method, value) => {
    const envelope = value as { ok: boolean; value?: NodeResources }
    if (method !== 'node.resources' || !envelope.ok || envelope.value?.status !== 'available') return value
    return { ...envelope, value: { ...envelope.value, sample: { ...envelope.value.sample, policyRevision: 'wrong-policy' } } }
  })
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Refresh Runtime observation"]')!.click())
  await vi.waitFor(() => expect(container.textContent).toContain('Measurements belong to another original Runtime or resource revision'))
  expect(container.textContent).toContain('Showing the node’s published measurements.')
  facts.push({ originalOwner: f.originals[1]!.owner, actualLoadedOwners: await f.loadedOriginalOwners(), originalRetainedSample: original, injectedAfterActualMainSample: injected, mismatchedField: 'sample.policyRevision', unrelatedPrivateReadCountRetained: privateCount, explicitRefreshRecovered: true })
}, 90000)
