import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Root } from 'react-dom/client'
import type { MeshNetworkInspection } from '@agentmux/core/mesh-network'
import { createClientUiRoot } from './helpers/client-ui-render'
import { ReactFlowProvider, useReactFlow, useStoreApi, type ReactFlowInstance, type ReactFlowProps } from '@xyflow/react'
import { MeshNetworkMap } from '../src/renderer/src/components/settings/MeshNetworkMap'
import { meshTopologyModel } from '../src/renderer/src/components/settings/mesh-topology'
import type { MeshDeviceLocation } from '../src/shared/mesh-map-locations'
const flowTrace = vi.hoisted(() => ({ instances: [] as ReactFlowInstance[] }))
// Keep the installed production graph and its actual onInit instance; observe, never replace fitView.
vi.mock('@xyflow/react', async original => {
  const loaded = await original<typeof import('@xyflow/react') & { default?: typeof import('@xyflow/react') }>(), React = await import('react')
  const actual = loaded.ReactFlowProvider ? loaded : loaded.default!
  return { ...actual, ReactFlowProvider: actual.ReactFlowProvider, useReactFlow: actual.useReactFlow, useStoreApi: actual.useStoreApi,
    useViewport: actual.useViewport, useStore: actual.useStore,
    ViewportPortal: actual.ViewportPortal, getViewportForBounds: actual.getViewportForBounds,
    Handle: actual.Handle, Position: actual.Position, useNodesState: actual.useNodesState,
    ReactFlow: (props: ReactFlowProps) => React.createElement(actual.ReactFlow, { ...props, onInit: instance => { flowTrace.instances.push(instance); props.onInit?.(instance) } }) }
})
const ids = ['peer-original', 'peer-gateway', 'peer-destination']
function observation(): MeshNetworkInspection {
  const record = (index: number, peers: number[]) => ({ version: 1 as const, networkId: 'work-machines', originPeerId: ids[index]!, epoch: 7, revision: 5, signature: 'fixture-signed', advertisedIngress: index === 1 ? [{ endpoint: 'gateway.internal:8444', useTls: false }] : [], neighbors: peers.map(n => ({ peerId: ids[n]!, peerEpoch: 7, connectionId: [index,n].sort().join('-'), rttMs: 11 })), publishers: index === 2 ? [{ serverId: 'original-endpoint', generation: 'publisher-original' }] : [] })
  return { owner: { runtimeId: 'original-runtime', ownerInstanceId: 'original-process' }, identity: { peerId: ids[0]!, publicKey: 'public-peer', epoch: 7 }, source: 'managed', activeRevision: 'r1', desiredRevision: 'r1', apply: { state: 'active' }, gateway: { state: 'disabled' }, endpoint: { state: 'not-provided' }, coverage: { configuredOrigins: 3, observedOrigins: 3, complete: true }, observedAt: 1000,
    network: { protocol: 1, state: 'active', networkId: 'work-machines', identity: { peerId: ids[0]!, publicKey: 'public-peer', epoch: 7 }, peers: [{ peerId: ids[1]!, state: 'connected', connectionId: '0-1', rttMs: 11 }], records: [record(0,[1,2]),record(1,[0,2]),record(2,[0,1])], routes: [{ serverId: 'original-endpoint', originPeerId: ids[2]!, publisherGeneration: 'publisher-original', path: [ids[0]!,ids[2]!], hops: 1, rttMs: 14, advertisedIngress: [] }], circuits: [{ circuitId: 'circuit-original', serverId: 'original-endpoint', path: ids }] } }
}
class LayoutWorker {
  static instances: LayoutWorker[] = []
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  terminated = false
  input: { id: string; input: { nodes: { id: string }[]; edges: { source: string; target: string }[] } } | undefined
  constructor() { LayoutWorker.instances.push(this) }
  postMessage(input: LayoutWorker['input']) { this.input = input }
  terminate() { this.terminated = true }
  reply() { this.onmessage?.({ data: { id: this.input!.id, positions: Object.fromEntries(this.input!.input.nodes.map((n,i) => [n.id,{x:i*240,y:40}])) } }) }
}
let container: HTMLDivElement, root: Root
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('Worker', LayoutWorker); LayoutWorker.instances = []; flowTrace.instances = []; container = document.createElement('div'); document.body.append(container); root = createClientUiRoot(container) })
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function render(snapshot = observation(), active = true) { await act(async () => root.render(<MeshNetworkMap snapshot={snapshot} active={active} />)) }
async function click(selector: string) { await act(async () => { const element = container.querySelector<HTMLElement>(selector); expect(element, selector).not.toBeNull(); element!.click() }) }
async function search(value: string) { await act(async () => { const input = container.querySelector<HTMLInputElement>('input')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true})) }) }

it('explicit path actions fit the resized viewport once while subsequent observations preserve that viewport and every node position', async () => {
  let flow: ReturnType<typeof useReactFlow> | undefined, store: ReturnType<typeof useStoreApi> | undefined
  function ReadOriginalFlow() { flow = useReactFlow(); store = useStoreApi(); return null }
  const snapshot = observation()
  const show = async (value: MeshNetworkInspection) => { await act(async () => root.render(<ReactFlowProvider><ReadOriginalFlow /><MeshNetworkMap snapshot={value} /></ReactFlowProvider>)) }
  const frames = async () => { await act(async () => { await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))) }) }
  await show(snapshot); await act(async () => LayoutWorker.instances[0]!.reply()); await frames(); await frames()
  await act(async () => { await new Promise(done => setTimeout(done, 10)) })
  expect(flow!.viewportInitialized).toBe(true)
  expect(store!.getState().nodes).toHaveLength(3)
  expect(flowTrace.instances).toHaveLength(1)
  await act(async () => { await flow!.setViewport({ x: 81, y: 42, zoom: .75 }) })
  const viewportWrites = vi.spyOn(flowTrace.instances[0]!, 'fitView')
  const fits = () => viewportWrites.mock.calls.length
  const positions = store!.getState().nodes.map(node => ({ id: node.id, position: node.position }))
  await click('[data-mesh-object="route"]'); await frames()
  expect(fits()).toBe(1)
  const held = flow!.getViewport()
  await show({ ...snapshot, observedAt: 2000 }); await frames()
  expect(fits()).toBe(1); expect(flow!.getViewport()).toEqual(held)
  expect(store!.getState().nodes.map(node => ({ id: node.id, position: node.position }))).toEqual(positions)
  await click('[aria-label="Network scope"] button:nth-child(2)'); await frames(); expect(fits()).toBe(2)
  await click('[aria-label="Network scope"] button:nth-child(2)'); await frames(); expect(fits()).toBe(3)
  const focused = flow!.getViewport()
  await show({ ...snapshot, observedAt: 3000 }); await frames()
  expect(fits()).toBe(3); expect(flow!.getViewport()).toEqual(focused)
  expect(store!.getState().nodes.every(node => positions.some(before => before.id === node.id && JSON.stringify(before.position) === JSON.stringify(node.position)))).toBe(true)
})

it('actual map consumer draws only reciprocal generation-matched links, retaining one-sided peers without declaring them healthy', async () => {
  const snapshot = observation(); snapshot.network!.records[1]!.neighbors[0]!.connectionId = 'other-generation'
  await render(snapshot)
  expect(container.querySelector('.mesh-explorer__header')?.textContent).toContain('2 confirmed links')
  expect(meshTopologyModel(snapshot).edges.some(edge => edge.source === ids[0] && edge.target === ids[1])).toBe(false)
  await click('[data-mesh-object="route"]')
  expect(container.querySelector('[aria-label="Selected endpoint network path"]')?.textContent).toContain('peer-destination')
  expect(container.querySelector('[aria-label="Selected network object"]')?.textContent).toContain('Available route RTT')
})

it('a newly observed geographic location preserves the adjusted viewport until an explicit Fit', async () => {
  let flow: ReturnType<typeof useReactFlow> | undefined
  function ReadOriginalFlow() { flow = useReactFlow(); return null }
  const snapshot = observation()
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!.get!
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('react-flow__renderer') ? 980 : width.call(this)
  })
  const bounds = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('mesh-explorer__canvas') ? new DOMRect(0, 0, 980, 540) : bounds.call(this)
  })
  const frames = async () => {
    await act(async () => { await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))) })
  }
  const show = async (observedLocations?: Map<string, MeshDeviceLocation>) => {
    await act(async () => root.render(<ReactFlowProvider><ReadOriginalFlow /><MeshNetworkMap snapshot={snapshot} localClient observedLocations={observedLocations} /></ReactFlowProvider>))
    await frames()
  }
  await show()
  await vi.waitFor(() => expect(flowTrace.instances).toHaveLength(1))
  await frames()
  const adjusted = { x: 81, y: 42, zoom: .75 }
  await act(async () => { await flow!.setViewport(adjusted) })
  expect(flow!.getViewport()).toEqual(adjusted)
  await show(new Map([['relay:peer-destination', { latitude: 80, longitude: 179, source: 'node', label: 'Edge device' }]]))
  expect(container.querySelector('[data-geographic-point="relay:peer-destination"]')).not.toBeNull()
  expect(flow!.getViewport(), 'viewport after the new point has been rendered').toEqual(adjusted)
  await click('[aria-label="Fit observed topology"]')
  await frames()
  expect(flow!.getViewport()).not.toEqual(adjusted)
})

it('the first network observation preserves the adjusted geographic viewport', async () => {
  const bounds = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('mesh-explorer__canvas') ? new DOMRect(0, 0, 980, 540) : bounds.call(this)
  })
  const show = async (snapshot?: MeshNetworkInspection) => {
    await act(async () => root.render(<MeshNetworkMap localClient snapshot={snapshot} />))
    await act(async () => { await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))) })
  }
  await show()
  await vi.waitFor(() => expect(flowTrace.instances).toHaveLength(1))
  const adjusted = { x: 81, y: 42, zoom: .75 }
  await act(async () => { await flowTrace.instances[0]!.setViewport(adjusted) })
  expect(flowTrace.instances[0]!.getViewport()).toEqual(adjusted)
  await show(observation())
  expect(container.querySelector('.mesh-explorer__header')?.textContent).toContain('3 confirmed links')
  expect(flowTrace.instances.at(-1)?.getViewport(), 'viewport after the first network receipt').toEqual(adjusted)
  expect(flowTrace.instances).toHaveLength(1)
})

it('positions geographic markers at the new viewport and only scrolls the exact directory row', async () => {
  const bounds = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('mesh-explorer__canvas')) return new DOMRect(0, 0, 980, 540)
    return bounds.call(this)
  })
  const id = 'relay:peer-destination'
  const locations = new Map<string, MeshDeviceLocation>([[id, { latitude: 60, longitude: -108, source: 'node', label: 'North workshop' }]])
  await act(async () => root.render(<MeshNetworkMap localClient snapshot={observation()} observedLocations={locations} />))
  await vi.waitFor(() => expect(flowTrace.instances).toHaveLength(1))
  await act(async () => { await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))) })
  const flow = flowTrace.instances[0]!
  const at = (zoom: number) => act(async () => { await flow.setViewport({ x: 40, y: 20, zoom }) })
  await at(0.5)
  const marker = container.querySelector<HTMLButtonElement>(`[data-geographic-point="${id}"]`)!
  const width = marker.style.width
  expect(marker.style.left).toBe('127px')
  await at(1)
  expect(marker.style.left).toBe('227px')
  expect(marker.style.width).toBe(width)
  expect(marker.closest('.react-flow__viewport')).toBeNull()
  expect(container.querySelector('[data-geographic-point="relay:peer-gateway"]')).toBeNull()
  const row = container.querySelector<HTMLElement>(`[data-geography-row="${id}"]`)!
  const list = container.querySelector<HTMLElement>('.mesh-geography__scroll')!
  vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(980, 0, 245, 200))
  vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(980, 300, 245, 42))
  const scroll = vi.spyOn(list, 'scrollBy').mockImplementation(() => {})
  marker.focus()
  await click(`[data-geographic-point="${id}"]`)
  expect(scroll).toHaveBeenCalledOnce()
  expect(scroll).toHaveBeenCalledWith({ top: 146, behavior: 'smooth' })
  expect(row.getAttribute('aria-pressed')).toBe('true')
  expect(marker.getAttribute('aria-pressed')).toBe('true')
  expect(document.activeElement).toBe(marker)
  expect(flow.getViewport()).toEqual({ x: 40, y: 20, zoom: 1 })
})

it('the production graph and list distinguish a direct route from an adopted path through a named relay', async () => {
  const snapshot = observation()
  snapshot.network!.publishedNodes = [{ peerId: ids[1]!, viaPeerId: ids[1]!, runtimeId: 'relay-original-runtime', displayName: 'Relay North', location: null }]
  await act(async () => root.render(<MeshNetworkMap snapshot={snapshot} onGateway={() => {}} />))
  await click('[aria-label="Advertised gateways"] button')
  expect(container.querySelector('[aria-label="Selected network object"]')?.textContent).toContain('gateway.internal:8444')
  await click('.mesh-explorer__categories button:nth-child(2)'); await click('[data-mesh-object="route"]')
  expect(container.querySelector('[aria-label="Selected endpoint network path"]')!.children).toHaveLength(2)
  expect(container.querySelector('.mesh-explorer__path h5')?.textContent).toBe('Mesh direct · work-machines')
  expect(container.querySelector('.mesh-explorer__map-key')?.textContent).toContain('Available · Mesh direct')
  expect(container.querySelector('[aria-label="Selected endpoint network path"]')?.textContent).not.toContain('Relay North')
  await click('.mesh-explorer__categories button:nth-child(3)'); await click('[data-mesh-object="circuit"]')
  expect(container.querySelector('[aria-label="Selected endpoint network path"]')!.children).toHaveLength(3)
  expect(container.querySelector('[aria-label="Selected network object"]')?.textContent).toContain('ADOPTED CIRCUIT')
  expect(container.querySelector('.mesh-explorer__path h5')?.textContent).toBe('Mesh via Relay · work-machines')
  expect(container.querySelector('.mesh-explorer__map-key')?.textContent).toContain('Adopted · Mesh via Relay')
  expect(container.querySelector('[aria-label="Selected endpoint network path"] li:nth-child(2) strong')?.textContent).toBe('Relay · Relay North')
  const relayCard = [...container.querySelectorAll('.mesh-explorer-node[data-on-path]')].find(card => card.querySelector('strong')?.textContent === 'Relay North')
  expect(relayCard?.querySelector('.mesh-explorer-node__kind')?.textContent).toBe('RELAY · ADOPTED')
  await click('[aria-label="Network view"] button:last-child')
  expect(container.querySelector('[data-mesh-object="circuit"]')?.getAttribute('aria-pressed')).toBe('true')
  expect(container.querySelectorAll('.mesh-explorer__directory')).toHaveLength(1)
  expect(container.querySelector('.mesh-explorer__workspace .mesh-explorer__directory [data-mesh-object="circuit"]')).not.toBeNull()
  expect(container.querySelector<HTMLElement>('.mesh-explorer__graph')?.hidden).toBe(true)
  expect(container.querySelector('.mesh-explorer__workspace [aria-label="Selected network object"]')).not.toBeNull()
  expect(container.querySelector('.mesh-explorer__companion > [aria-label="Selected network object"]')).toBeNull()
  await click('[aria-label="Network scope"] button:nth-child(2)')
  expect(container.querySelector('[aria-label="Selected endpoint network path"]')!.children).toHaveLength(3)
})

it('search absence is explicit and keeps the selected identity; peer directory remains keyboard-operable with exact observations', async () => {
  await render(); await click('[data-mesh-object="route"]'); await search('no-such-network-object')
  expect(container.textContent).toContain('No matching objects in this category')
  expect(container.querySelector('[aria-label="Selected network object"]')?.textContent).toContain('original-endpoint')
  await click('.mesh-explorer__search-result button'); await click('.mesh-explorer__categories button:first-child')
  const button = container.querySelector<HTMLButtonElement>('[data-mesh-object="peer"]')!;button.focus();expect(document.activeElement).toBe(button)
  await click('[data-mesh-object="peer"]')
  const selected = container.querySelector('.mesh-explorer-node[aria-pressed="true"]')
  expect(selected?.querySelector('[data-semantic-icon="status.selected"]')).toBeTruthy()
  expect(container.querySelector('.mesh-explorer-node[aria-pressed="false"] [data-semantic-icon="status.selected"]')).toBeNull()
  expect(container.querySelector('[aria-label="Selected network object"]')?.textContent).toContain('Peer identity')
})

it('status polling preserves geometry and selection; hiding stops only its layout worker; an original owner change isolates selection', async () => {
  const snapshot = observation(); await render(snapshot); expect(LayoutWorker.instances).toHaveLength(1)
  await act(async () => LayoutWorker.instances[0]!.reply())
  await click('[data-mesh-object="route"]')
  await render({ ...snapshot, observedAt: 2000, network: { ...snapshot.network!, peers: snapshot.network!.peers.map(peer => ({ ...peer, rttMs: 27 })) } })
  expect(LayoutWorker.instances).toHaveLength(1)
  expect(container.querySelector('[data-mesh-object="route"]')?.getAttribute('aria-pressed')).toBe('true')
  await render(snapshot, false); expect(LayoutWorker.instances.every(worker => worker.terminated)).toBe(true)
  await render({ ...snapshot, owner: { ...snapshot.owner, ownerInstanceId: 'restarted-original-owner' } })
  expect(container.querySelector('[data-mesh-object="route"]')?.getAttribute('aria-pressed')).toBe('false')
  expect(container.querySelector('[aria-label="Selected network object"]')).toBeNull()
})

it('a disappeared selected circuit remains an explicitly unobserved identity rather than silently selecting another path', async () => {
  const snapshot = observation(); await render(snapshot); await click('.mesh-explorer__categories button:nth-child(3)'); await click('[data-mesh-object="circuit"]')
  await render({ ...snapshot, network: { ...snapshot.network!, circuits: [] } })
  expect(container.querySelector('[aria-label="Selected network object"]')?.textContent).toContain('no longer in the current observation')
  expect(container.querySelector('[aria-label="Selected network object"]')?.textContent).toContain('circuit-original')
  expect(container.querySelector('[aria-label="Selected endpoint network path"]')).toBeNull()
})

it('an actual original Core mesh observation shares the local anchor with saved links and selects an authenticated peer', async () => {
  const { createRequire } = await import('node:module'), { resolve } = await import('node:path'), { writeFile, access, readFile } = await import('node:fs/promises'), { createHash } = await import('node:crypto')
  const { privateCore } = createRequire(import.meta.url)(resolve('apps/desktop/scripts/fixtures/mesh-settings/private-core.mjs'))
  const cores: any[] = [], evidence = resolve(process.env.AGENTMUX_MESH_TOPOLOGY_EVIDENCE ?? '.local/state/mesh-topology-interaction/tests')
  try {
    const a = await privateCore(); cores.push(a); const b = await privateCore(); cores.push(b)
    const savedA = await a.client.call('settings.mesh.inspect', {}), savedB = await b.client.call('settings.mesh.inspect', {})
    const members = [savedA.identity, savedB.identity].map(({peerId,publicKey}: {peerId:string;publicKey:string}) => ({peerId,publicKey}))
    const configuration = { ...savedA.configuration, networkId: 'original-topology-consumer', role: 'gateway', members, peers: [{ peerId: savedB.identity.peerId, endpoints: [] }], listen: { host: '127.0.0.1', port: 0 } }
    await a.client.call('settings.mesh.configure', { operationId: 'topology-original-gateway', expectedRevision: savedA.revision, configuration })
    const wait = async (read: () => Promise<any>, check: (v:any) => boolean) => { let value;for(let i=0;i<200;i++){value=await read();if(check(value))return value;await new Promise(done=>setTimeout(done,20))}throw Error('Original network observation did not settle: '+JSON.stringify(value)) }
    const listener = await wait(() => a.client.call('mesh.inspect', {}), value => value.gateway.state === 'listening')
    await b.client.call('settings.mesh.configure', { operationId: 'topology-original-participant', expectedRevision: savedB.revision, configuration: { ...savedB.configuration, networkId: configuration.networkId, role: 'participant', members, peers: [{ peerId: savedA.identity.peerId, endpoints: [{ endpoint: '127.0.0.1:'+listener.gateway.listener.port, useTls: false }] }] } })
    const node = await b.client.call('settings.node.inspect', {})
    const publication = await b.client.call('settings.node.configure', { operationId: 'topology-original-name',
      expectedRevision: node.policyRevision, policy: { ...node.policy, displayName: 'SampleNode', shareMeshProfile: true } })
    expect(publication.operation?.status).toBe('confirmed')
    const actual = await wait(() => a.client.call('mesh.inspect', {}), value => {
      const topology = meshTopologyModel(value)
      return topology.edges.length === 1 && topology.peers.some(peer => peer.id === savedB.identity.peerId && peer.publication?.displayName === 'SampleNode')
    })
    await act(async () => root.render(<MeshNetworkMap snapshot={actual} localClient
      hosts={[{ id: 'configured-route', kind: 'ssh', hostname: 'configured.internal', label: 'Configured device' }]} />))
    expect(container.querySelector('.mesh-explorer__header')?.textContent).toContain('original-topology-consumer')
    expect(container.querySelector('.mesh-explorer__header')?.textContent).toContain('1 confirmed link')
    expect(container.querySelector('[data-geography-row="saved:client"]')).not.toBeNull()
    await click('[aria-label="Network view"] button:nth-child(2)')
    expect(container.querySelector('[data-id="saved:client"] [data-shared-local]')).not.toBeNull()
    const layout = LayoutWorker.instances[0]?.input?.input
    expect(layout?.nodes.map(node => node.id).sort()).toEqual([`relay:${savedB.identity.peerId}`, 'saved:client', 'saved:host:configured-route'].sort())
    const localDestinations = layout?.edges.map(edge => edge.source === 'saved:client' ? edge.target : edge.target === 'saved:client' ? edge.source : null)
    expect(localDestinations?.sort()).toEqual([`relay:${savedB.identity.peerId}`, 'saved:host:configured-route'].sort())
    expect(container.querySelector(`[data-id="relay:${savedB.identity.peerId}"]`)?.textContent).toContain('SampleNode')
    await click(`[data-id="relay:${savedB.identity.peerId}"] button`)
    await click('.mesh-explorer__identity summary')
    expect(container.querySelector<HTMLDetailsElement>('.mesh-explorer__identity')?.open).toBe(true)
    expect(container.querySelector('[aria-label="Selected network object"]')?.textContent).toContain(savedB.identity.peerId)
    expect(container.querySelector('[aria-label="Selected network object"]')?.textContent).toContain('Authenticated')
    expect(container.textContent).toContain(actual.owner.runtimeId)
    const digest = async(path:string)=>createHash('sha256').update(await readFile(path)).digest('hex')
    const files = ['apps/desktop/src/renderer/src/components/settings/MeshNetworkMap.tsx','apps/desktop/src/renderer/src/components/settings/mesh-topology.ts','packages/core/dist/public-rpc-client.js','packages/core/dist/public-rpc-relay-gateway.js','packages/core/dist/headless-runtime-cli.js','packages/relay/dist/mesh-network.js']
    await writeFile(resolve(evidence,'actual-core-consumer.json'),JSON.stringify({passed:true,boundary:'Current production explorer source consumes actual original Core processes and official private Native via public Unix client; Core processes use exact existing dist recorded here, not a new build or Farm deployment.',owners:[savedA.owner,savedB.owner],peerIds:[savedA.identity.peerId,savedB.identity.peerId],networkId:actual.network.networkId,reciprocalLinks:meshTopologyModel(actual).edges.length,localDestinations,pids:cores.flatMap(c=>c.pids),directories:cores.map(c=>c.directory),hashes:Object.fromEntries(await Promise.all(files.map(async path=>[path,await digest(path)])))},null,2))
  } finally {
    await act(async () => root.render(<div />));for(const core of cores.reverse())await core.close()
    const directories=await Promise.all(cores.map(async c=>({path:c.directory,absent:await access(c.directory).then(()=>false,()=>true)}))),pids=cores.flatMap(c=>c.pids).map(pid=>{let exited=false;try{process.kill(pid,0)}catch(error){exited=(error as NodeJS.ErrnoException).code==='ESRCH'}return{pid,exited}})
    await writeFile(resolve(evidence,'actual-core-cleanup.json'),JSON.stringify({passed:directories.every(d=>d.absent)&&pids.every(p=>p.exited),directories,pids},null,2))
    expect(directories.every(d=>d.absent)&&pids.every(p=>p.exited)).toBe(true)
  }
},90000)


it('an unobserved network states the connection gap without an empty geography view', async () => {
  await render({ ...observation(), network: null, apply: { state: 'disabled' } })
  expect(container.querySelector('.mesh-explorer__canvas')).toBeNull()
  expect(container.querySelector('[aria-label="Fit observed topology"]')).toBeNull()
  expect(container.querySelector('[aria-label="Network objects"]')).toBeNull()
  expect(container.textContent).toContain('No connections to show')
  expect(container.querySelector('.mesh-explorer-node')).toBeNull()
  expect(container.textContent).toContain('Mesh Relay is off on this Core')
  expect(container.textContent).toContain('original-runtime')
  const original = observation()
  await render({ ...original, network: { ...original.network!, peers: [], records: [], routes: [], circuits: [] } })
  expect(container.querySelector('.mesh-explorer__canvas')).toBeNull()
  expect(container.textContent).toContain('No Relay peers observed')
})

it('a circuit search keeps its adopted path legible on the graph while unrelated peers may dim', async () => {
  await render(); await click('.mesh-explorer__categories button:nth-child(3)'); await click('[data-mesh-object="circuit"]'); await search('circuit-original')
  expect(container.querySelectorAll('.mesh-explorer-node')).toHaveLength(3)
  expect(container.querySelectorAll('.mesh-explorer-node[data-on-path]')).toHaveLength(3)
  expect(container.querySelectorAll('.mesh-explorer-node[data-dimmed]')).toHaveLength(0)
  expect(container.querySelector('[aria-label="Selected endpoint network path"]')!.children).toHaveLength(3)
})
