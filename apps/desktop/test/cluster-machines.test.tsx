// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NodeResourceSample, NodeResources } from '@agentmux/core/node-publishing'
import type { HostConfig } from '../src/shared/contracts'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig } from './helpers/composer-dom-fixture'
import { ClusterMachinesPane } from '../src/renderer/src/components/settings/ClusterMachinesPane'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'
const dom = composerDOM()
beforeEach(() => {
 vi.stubGlobal('IntersectionObserver', class {
   constructor(private readonly notify: (entries: { isIntersecting: boolean }[]) => void) {}
   observe() { this.notify([{ isIntersecting: true }]) }
   disconnect() {}
 })
})
afterEach(() => vi.unstubAllGlobals())
const hosts: HostConfig[] = [{ id: 'local', kind: 'local', label: 'This device' }, { id: 'farm', kind: 'ssh', label: 'Farm original', hostname: 'farm.internal', runtimeId: 'farm-runtime' }]
const node = (id: string, generation = 'process-1') => ({ runtimeId: id === 'farm' ? 'farm-runtime' : 'local-runtime', ownerInstanceId: generation, alias: id })
function reply(id: string, step: number, generation = 'process-1'): NodeResources {
 const sample: NodeResourceSample = { node: node(id, generation), policyRevision: 'policy-original', processId: 234, observedAt: 1000 + 1000 * step, system: {state:'available',value:{platform:'darwin',architecture:'arm64',uptimeSeconds:90000}},cpu:{state:'available',value:{logicalCpus:8,userMs:100*step,niceMs:0,systemMs:20*step,idleMs:880*step,irqMs:0,loadAverage:[1,2,3]}},memory:{state:'available',value:{totalBytes:16*1024**3,freeBytes:6*1024**3}},filesystem:{state:'available',value:{root:null,totalBytes:1000*1024**3,availableBytes:400*1024**3}},process:{state:'available',value:{cpuUserMicros:1000*step,cpuSystemMicros:50*step,rssBytes:100*1024**2,heapUsedBytes:1,heapTotalBytes:2,externalBytes:1,uptimeSeconds:100}} }
 return { node:sample.node,policyRevision:sample.policyRevision,status:'available',sample }
}
async function settle(predicate:()=>boolean) { await vi.waitFor(() => expect(predicate()).toBe(true), { timeout: 5000 }) }
async function reveal(id: string, technical = false) {
 const row = `[data-cluster-host="${id}"]`
 await dom.click(`${row} .cluster-machine-disclosure`)
 if (technical) await dom.click(`${row} .cluster-machine-diagnostics summary`)
}
function instrument() {
 const count:Record<string,number>={}
 const owner=vi.spyOn(api.nodePublishing,'owner').mockImplementation(async(target)=>reply(target.hostId,count[target.hostId]=(count[target.hostId]??0)+1) as never)
 const call=vi.spyOn(api.nodePublishing,'call').mockImplementation(async(_method,input)=>({node:node((input as {hostId:string}).hostId),policyRevision:'policy-original',resourcesShared:false,roots:[],landing:null}) as never)
 return {owner,call,count}
}
it('visible Machines consumes two compatible samples per original Host and exposes their physical measures, never fake totals',async()=>{
 const f=instrument();await dom.render(<ClusterMachinesPane hosts={hosts} active={false}/>);expect(f.owner).not.toHaveBeenCalled()
 await dom.render(<ClusterMachinesPane hosts={hosts} active/>);await settle(()=>Object.values(f.count).every(n=>n===2)&&Object.keys(f.count).length===2)
 await settle(()=>dom.container.textContent?.includes('2 / 2 sampled')??false)
 await reveal('farm', true)
 const row=dom.container.querySelector('[data-cluster-host="farm"]')!
 expect(row.textContent).toContain('12.0%');expect(row.textContent).toContain('10.0 GiB of 16.0 GiB used');expect(row.textContent).toContain('400.0 GiB available of 1000.0 GiB');expect(row.textContent).toContain('Private owner view')
 expect(row.textContent).toContain('farm-runtime');expect(f.owner.mock.calls.filter(c=>c[0].hostId==='farm').every(c=>c[0].expectedRuntimeId==='farm-runtime')).toBe(true)
 expect(f.call.mock.calls.filter(c=>c[0]==='node.resources')).toHaveLength(0)
})
it('denied private read retains independent published and withheld is distinct from zero or down',async()=>{
 const f=instrument();f.owner.mockRejectedValue(Error('Private owner not permitted'))
 f.call.mockImplementation(async(method,input)=>method==='node.resources'?{node:node((input as {hostId:string}).hostId),policyRevision:'policy-original',status:'withheld'} as never:{node:node('local'),policyRevision:'policy-original',resourcesShared:false,roots:[],landing:null} as never)
 await dom.render(<ClusterMachinesPane hosts={hosts} active/>);await settle(()=>dom.container.textContent?.includes('Not shared')??false)
 expect(f.call.mock.calls.some(c=>c[0]==='node.resources')).toBe(true);expect(dom.container.textContent).toContain('0 / 2 sampled');expect(dom.container.textContent).not.toContain('0.0%')
 await reveal('farm', true)
 expect(dom.container.textContent).toContain('Published resources');expect(dom.container.textContent).toContain('Private owner not permitted')
})
it('wrong Runtime on a refresh preserves last confirmed sample and does not contaminate healthy neighboring Hosts',async()=>{
 const f=instrument();await dom.render(<ClusterMachinesPane hosts={hosts} active/>);await settle(()=>dom.container.textContent?.includes('2 / 2 sampled')??false)
 f.owner.mockImplementation(async target=>reply(target.hostId==='farm'?'wrong-runtime':target.hostId,3) as never)
 await reveal('farm', true)
 await dom.click('[aria-label="Refresh Farm original"]');await settle(()=>dom.container.textContent?.includes('another original Runtime')??false)
 const row=dom.container.querySelector('[data-cluster-host="farm"]')!;expect(row.textContent).toContain('Last confirmed');expect(row.textContent).toContain('farm-runtime');expect(row.textContent).not.toContain('wrong-runtime')
 expect(dom.container.querySelector('[data-cluster-host="local"]')?.textContent).toContain('Sampled')
})
it('refreshing one finished Host never cancels a slow independent read; hiding cancels only this consumer and rejects late rows',async()=>{
 const f=instrument();let finish!:(v:unknown)=>void,slowSignal:AbortSignal|undefined
 f.owner.mockImplementation(async(target,_method,_params,signal)=>{
  if(target.hostId==='farm'){slowSignal=signal;return await new Promise(done=>{finish=done}) as never}
  return reply(target.hostId,f.count[target.hostId]=(f.count[target.hostId]??0)+1) as never
 })
 await dom.render(<ClusterMachinesPane hosts={hosts} active/>);await settle(()=>f.count.local===2)
 await reveal('local')
 await dom.click('[aria-label="Refresh This device"]');expect(slowSignal?.aborted).toBe(false)
 await dom.render(<ClusterMachinesPane hosts={hosts} active={false}/>);expect(slowSignal?.aborted).toBe(true)
 await act(async()=>finish(reply('farm',2)));expect(dom.container.querySelector('[data-cluster-host="farm"]')?.textContent).not.toContain('farm-runtime')
})

it('partial metric sources stay visibly unavailable rather than implying a pending CPU interval',async()=>{
 const f=instrument();f.owner.mockImplementation(async target=>{const result=reply(target.hostId,1);if(result.status==='available'){result.sample.cpu={state:'unavailable',code:'CPU_SOURCE_UNAVAILABLE',message:'Original CPU counters unavailable'};result.sample.memory={state:'unavailable',code:'MEMORY_SOURCE_UNAVAILABLE',message:'Original memory counters unavailable'}}return result as never})
 await dom.render(<ClusterMachinesPane hosts={[hosts[1]!]} active/>);await settle(()=>dom.container.textContent?.includes('Partial sample')??false)
 await reveal('farm')
 const measuredMetrics = dom.container.querySelectorAll('.cluster-machine-resource-metric:has(.cluster-machine-meter__track) dt')
 expect(Array.from(measuredMetrics, term => term.textContent)).toEqual(['Storage used'])
 expect(dom.container.textContent).toContain('CPU source unavailable');expect(dom.container.textContent).toContain('Memory source unavailable');expect(dom.container.textContent).not.toContain('Waiting for a compatible CPU interval');expect(dom.container.textContent).toContain('400.0 GiB available');await dom.click('[aria-label="Machine status filter"] button:nth-child(3)');expect(dom.container.querySelector('[data-cluster-host="farm"]')).not.toBeNull()
})

it('exact Machines field navigation wins over a Host hint, and unrelated renders do not replay a chosen connection navigation', async () => {
 const f=instrument(), config={...composerConfig,hosts}, close=vi.fn()
 let request={section:'hosts' as const,field:'mesh-machines',hostId:'farm'}
 useAppStore.setState({config})
 const render=()=>dom.render(<SettingsPanel onClose={close} initialSection="hosts" navigationRequest={request}/>)
 await render();await settle(()=>Boolean(dom.container.querySelector('[data-settings-field="mesh-machines"]')))
 expect(dom.container.querySelector('[data-settings-field="mesh-machines"]')?.closest('[hidden]')).toBeNull()
 if (dom.container.querySelector('[data-cluster-host="farm"] .cluster-machine-disclosure')?.getAttribute('aria-expanded') !== 'true') await reveal('farm')
 await dom.click('[data-manage-connection="farm"]')
 await settle(()=>Boolean(dom.container.querySelector('[data-resource-editor="farm"] [data-host-panel="projects"]')))
 await dom.click('[data-resource-editor="farm"] [data-host-panel="projects"]')
 expect(dom.container.querySelector('[data-resource-editor="farm"] [data-host-panel="projects"]')?.getAttribute('aria-current')).toBe('page')
 await act(async () => useAppStore.setState({config:{...config,hosts:hosts.map(h=>({...h,label:h.label+' updated'}))}}))
 expect(dom.container.querySelector('[data-resource-editor="farm"] [data-host-panel="projects"]')?.getAttribute('aria-current')).toBe('page')
 await dom.click('.settings-sidebar [data-settings-target="hosts"]')
 await settle(() => dom.container.querySelector('[data-settings-field="mesh-paths"]')?.closest('[hidden]') === null)
 request = { ...request }
 await render()
 expect(dom.container.querySelector('[data-settings-field="mesh-machines"]')?.closest('[hidden]')).toBeNull()
 if (dom.container.querySelector('[data-cluster-host="farm"] .cluster-machine-disclosure')?.getAttribute('aria-expanded') !== 'true') await reveal('farm')
 await dom.click('[data-manage-connection="farm"]')
 expect(dom.container.querySelector('[data-resource-editor="farm"] [data-host-panel="connection"]')?.getAttribute('aria-current')).toBe('page')
 expect(dom.container.querySelector('[data-resource-editor]')?.getAttribute('data-resource-editor')).toBe('farm')
 expect(f.owner.mock.calls.every(call=>call[1]==='settings.node.resources')).toBe(true)
})

it('the production SettingsPanel reveals and focuses the actual Machines discovery target',async()=>{
 instrument(); useAppStore.setState({config:{...composerConfig,hosts}})
 await dom.render(<SettingsPanel onClose={vi.fn()} initialSection="hosts" navigationRequest={{section:'hosts',field:'mesh-machines'}} />)
 await settle(()=>Boolean(dom.container.querySelector('[data-settings-field="mesh-machines"]')))
 expect(dom.container.querySelector('.settings-sidebar [data-settings-target="devices"]')?.getAttribute('aria-current')).toBe('page')
 expect(dom.container.textContent).not.toContain('This setting is not shown')
 expect(dom.container.querySelector('[data-settings-field="mesh-machines"]')?.closest('[hidden]')).toBeNull()
})

it('the Devices page reads saved Relay edges and keeps the original Host row after a direct read fails', async () => {
  useAppStore.setState({ config: { ...composerConfig, hosts } })
  const f = instrument()
  f.owner.mockImplementation(async target => {
    if (target.hostId === 'farm') throw Error('Saved Host unavailable')
    return reply(target.hostId, 1) as never
  })
  const relayResources = { node: node('farm'), policyRevision: 'policy-original', status: 'withheld' } as const
  f.call.mockImplementation(async (method, input) => {
    if (method === 'node.resources' && 'relayEdgeId' in input) return relayResources as never
    if ('hostId' in input && input.hostId === 'farm') throw Error('Saved Host unavailable')
    return relayResources as never
  })
  const identity = { runtimeId: 'local-runtime', publicKey: 'local-key', fingerprint: 'local-fingerprint' }
  const edges = vi.spyOn(api.hostRoutes, 'call').mockResolvedValue({
    identity, actor: { source: identity, kind: 'user', id: 'owner' }, observedAt: 1,
    edges: [{ edgeId: 'farm-relay', kind: 'relay', label: 'Same farm over Relay', runtimeId: 'farm-runtime' }]
  })
  await dom.render(<SettingsPanel onClose={vi.fn()} initialSection="devices" />)
  await settle(() => dom.container.querySelector('[data-cluster-host="farm"]')?.textContent?.includes('Not shared') ?? false)
  await reveal('farm')
  expect(dom.container.querySelector('[data-cluster-host="farm"]')?.textContent).toContain('Relay connected')
  expect(edges).toHaveBeenCalledWith({ hostId: 'local' }, 'route.edges', {}, expect.any(AbortSignal))
  expect(f.call).toHaveBeenCalledWith('node.resources', { relayEdgeId: 'farm-relay', expectedRuntimeId: 'farm-runtime' }, expect.any(AbortSignal))
  expect(dom.container.querySelector('[data-cluster-host="farm"]')?.textContent).toContain('Not shared')
  expect(dom.container.querySelectorAll('article.cluster-machine')).toHaveLength(2)
})

it('an unbound same-name Host stays separate from a saved Relay route', async () => {
  const f = instrument()
  f.call.mockImplementation(async (method, input) => {
    if (method === 'node.inspect') throw Error('No original Host Runtime')
    if (method === 'node.resources' && 'relayEdgeId' in input) return { node: node('farm'), policyRevision: 'policy-original', status: 'withheld' } as never
    throw Error('Unexpected Machine resource read')
  })
  await dom.render(<ClusterMachinesPane active hosts={[{ id: 'farm', kind: 'ssh', label: 'Same name', hostname: 'farm.internal' }]}
    relayEdges={[{ kind: 'relay', edgeId: 'saved-relay', runtimeId: 'farm-runtime', label: 'Same name' }]} />)
  await settle(() => dom.container.textContent?.includes('Not shared') ?? false)
  expect(dom.container.querySelectorAll('article.cluster-machine')).toHaveLength(2)
  expect(dom.container.querySelector('[data-cluster-host="farm"]')?.textContent).toContain('Resources unavailable')
  expect(f.call).toHaveBeenCalledWith('node.resources', { relayEdgeId: 'saved-relay', expectedRuntimeId: 'farm-runtime' }, expect.any(AbortSignal))
})

it('applies one device status filter and uses arrow keys to return to the full directory', async () => {
 const f = instrument()
 f.owner.mockImplementation(async target => target.hostId === 'farm'
   ? { node: node('farm'), policyRevision: 'policy-original', status: 'withheld' } as never
   : reply('local', f.count.local = (f.count.local ?? 0) + 1) as never)
 await dom.render(<SettingsPanel onClose={vi.fn()} initialSection="devices" />)
 await act(async () => useAppStore.setState({ config: { ...composerConfig, hosts } }))
 await settle(() => dom.container.textContent?.includes('1 / 2 sampled') ?? false)
 const group = dom.container.querySelector<HTMLElement>('[role="radiogroup"][aria-label="Machine status filter"]')!
 const option = (value: string) => group.querySelector<HTMLButtonElement>(`[data-option="${value}"]`)!
 const selected = () => [...group.querySelectorAll('[aria-checked="true"]')].map(item => item.getAttribute('data-option'))
 const devices = () => [...dom.container.querySelectorAll('[data-cluster-host]')].map(item => item.getAttribute('data-cluster-host'))
 expect(selected()).toEqual(['all'])
 expect(devices()).toEqual(['local', 'farm'])
 await dom.click('[data-option="attention"]')
 expect(selected()).toEqual(['attention'])
 expect(devices()).toEqual(['farm'])
 await act(async () => {
   option('attention').focus()
   option('attention').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
 })
 expect(selected()).toEqual(['observed'])
 expect(devices()).toEqual(['local'])
 expect(document.activeElement).toBe(option('observed'))
 await dom.click('[data-option="all"]')
 expect(devices()).toEqual(['local', 'farm'])
})

it('an empty device directory explains the missing connections without starting reads', async () => {
  const f = instrument()
  await dom.render(<ClusterMachinesPane hosts={[]} active />)
  expect(dom.container.textContent).toContain('No saved connections yet.')
  expect(f.call).not.toHaveBeenCalled()
  expect(f.owner).not.toHaveBeenCalled()
})

it('adopting a Relay edge cancels only that machine read and leaves the local sample in flight', async () => {
  const f = instrument()
  let localSignal: AbortSignal | undefined, oldFarmSignal: AbortSignal | undefined
  let release!: () => void
  const hold = new Promise<void>(done => { release = done })
  f.owner.mockImplementation(async (target, _method, _params, signal) => {
    const count = f.count[target.hostId] = (f.count[target.hostId] ?? 0) + 1
    if (target.hostId === 'local') {
      if (count === 1) { localSignal = signal; await hold }
      return reply('local', count) as never
    }
    if (count === 1) { oldFarmSignal = signal; await hold }
    throw Error('Saved direct route unavailable')
  })
  f.call.mockImplementation(async (method, input) => {
    if (method === 'node.resources' && 'relayEdgeId' in input) return { node: node('farm'), policyRevision: 'relay-policy', status: 'withheld' } as never
    if (method === 'node.inspect') return { node: node('local') } as never
    throw Error('Saved direct route unavailable')
  })
  try {
    await dom.render(<ClusterMachinesPane hosts={hosts} active />)
    expect(localSignal?.aborted).toBe(false)
    expect(oldFarmSignal?.aborted).toBe(false)
    await dom.render(<ClusterMachinesPane hosts={hosts} active relayEdges={[{ edgeId: 'farm-relay', label: 'Same farm', kind: 'relay', runtimeId: 'farm-runtime' }]} />)
    expect(oldFarmSignal?.aborted).toBe(true)
    expect(localSignal?.aborted).toBe(false)
    expect(f.count.local).toBe(1)
    await settle(() => dom.container.querySelector('[data-cluster-host="farm"]')?.textContent?.includes('Not shared') ?? false)
  } finally { release() }
})

it('waits for the device directory to enter the viewport before sampling', async () => {
  const reads = instrument()
  let visible: (() => void) | undefined
  const disconnect = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
      visible = () => notify([{ isIntersecting: true }])
    }
    observe() {}
    disconnect = disconnect
  })
  try {
    await dom.render(<ClusterMachinesPane hosts={hosts} active />)
    expect(reads.owner).not.toHaveBeenCalled()
    expect(visible).toBeDefined()
    await act(async () => visible!())
    await settle(() => reads.count.local === 2 && reads.count.farm === 2)
    expect(disconnect).toHaveBeenCalled()
  } finally { vi.unstubAllGlobals() }
})
