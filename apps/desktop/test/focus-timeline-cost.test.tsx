// @vitest-environment happy-dom
import { observeRulerWidth } from './helpers/focus-ruler-width'
import { deferred } from './helpers/deferred'
import { act, Profiler } from 'react'
import { msUntilSemanticStatusStale } from '@agentmux/core/agent-status'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FocusTimelineOrderSubject, FocusTimelineTrack } from '../src/renderer/src/lib/focus-history-timeline'
import { groupFocusTimeline, replaceFocusTimelineContext, type FocusInputTrack } from '../src/renderer/src/lib/focus-history-timeline'
import { projectActivity } from '../src/renderer/src/lib/focus-project-activity'
import { createFocusVisitWindow, projectFocusVisit, focusTimeSegments, focusTimeWindow, HOUR_MS } from '../src/renderer/src/lib/focus-time-window'
import { RecentFocusTimeline } from '../src/renderer/src/components/RecentFocusTimeline'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { createClientUiRoot } from './helpers/client-ui-render'
import { observeFocusCardCommits } from './helpers/focus-card-commits'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { createWorkspaceLayout } from '@agentmux/layout'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'
import { fixtureTime } from '../scripts/lib/fixture-values.mjs'

const initial = useAppStore.getState()
let host: HTMLDivElement, root: ReturnType<typeof createClientUiRoot>, renders: Record<string, number>, commits: number
let tracks: Map<string, FocusTimelineTrack>, renderedTracks: string[], orderSubjects: readonly FocusTimelineOrderSubject[]
const selected = vi.fn(), reset = () => { renders = {}; commits = 0; renderedTracks = []; orderSubjects = [] }
const observer = () => { commits++ }
async function render(visible = true, onSelect = selected) { await act(async () => root.render(<Profiler id="actual-focus-subtree" onRender={observer}><GlobalFocusSurface visible={visible} workspaceOpen={false} onSelectContext={onSelect}/></Profiler>)) }
async function scene(size: number) {
  const now = Date.now(), workspace = composerConfig.workspaces[0]!
  const sessions = Array.from({ length: size }, (_, i) => ({ ...composerSession('focus-' + i), label: 'Focus task ' + i,
    status: { state: 'working' as const, source: 'native-hook' as const, observedAt: now },
    semanticStatus: { state: 'working' as const, source: 'native-hook' as const, observedAt: now, stateEnteredAt: now - 1000 } }))
  const tabs = Object.fromEntries(sessions.map((session,i) => { const tab = createWorkbenchTab('focus-tab-'+i, { kind:'agent', phase:'attached', regionId:'focus-region-'+i, workspaceId:workspace.id, sessionId:session.id }); return [tab.id, tab] }))
  const browser = await api.browser.create('focus-cost-browser','https://example.test',workspace.id)
  tabs.noise = createWorkbenchTab('noise', {...browser, kind:'browser', browserId:browser.id, regionId:'noise-region',workspaceId:workspace.id})
  useAppStore.setState({ ...initial, loading:false, config:composerConfig, mainSurface:'agents', focusView:'list', activeWorkspaceId:workspace.id,
    sessions, tabs, layouts:{[workspace.id]:createWorkspaceLayout('focus-group',Object.keys(tabs))},
    timelines:Object.fromEntries(sessions.map(session=>[session.id,{agentSessionId:session.id,revision:1,items:[]}])),
    agentNames:{},agentFocus:{execution:{sessionId:null,history:sessions.map((session,i)=>({sessionId:session.id,focusedAt:now-10_000-i*1000,identity:{name:session.label,kind:'agent' as const,providerId:'codex',hostId:'local',workspacePath:workspace.path,project:{id:workspace.id,name:workspace.name}}}))},pmo:{sessionId:null}},
    workbenchSpaceSelection:null,agentComposerDrafts:{'focus-0':'Original unsent draft'},scratchTopicSnapshots:{}},true)
  vi.spyOn(api.spatial,'read').mockResolvedValue({schemaVersion:1,revision:1,graph:desktopSpatialGraph(useAppStore.getState(),[])})
  await initializeSpatialControlFixture()
  await render()
  expect(host.querySelectorAll('[data-focus-card-key]')).toHaveLength(size)
  expect(host.querySelectorAll('[data-focus-timeline-id]')).toHaveLength(size)
  expect([...tracks.values()].filter(track=>!!track.current)).toHaveLength(size)
}
async function updates(update:(index:number)=>void,count=10,check?:(index:number)=>void) { reset();for(let i=0;i<count;i++) {await act(async()=>update(i));check?.(i)} }
beforeEach(()=>{
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout','setInterval','clearInterval']});vi.setSystemTime(fixtureTime())
  tracks=new Map();reset();selected.mockClear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.stubGlobal('__agentmuxFocusTimelineCostRender',(name:string,props:{track?:FocusTimelineTrack}={})=>{
    renders[name]=(renders[name]??0)+1
    if(name === 'focusTimelineOrderCandidates' && Array.isArray(props)) orderSubjects = props
    if (name === 'FocusTimeTrack' && props.track) {
      tracks.set(props.track.key, props.track)
      renderedTracks.push(props.track.sessionId)
    }
  })
  host=document.createElement('div');document.body.append(host);root=createClientUiRoot(host)
  vi.spyOn(api.workspaces,'appearance').mockResolvedValue({kind:'repository',icon:null})
  vi.spyOn(api.workspaces,'listBranches').mockResolvedValue({kind:'not-a-git-repository',hostId:'local',workspacePath:composerConfig.workspaces[0]!.path})
})
afterEach(async()=>{await act(async()=>root.unmount());host.remove();useAppStore.setState(initial,true);vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals()})

it('keeps a changed original input route fresh while sharing the unchanged retained track',()=>{
  const input:FocusInputTrack={key:'original-input-track',sessionId:'original-agent',identity:{name:'Original Agent',kind:'agent',providerId:'codex',hostId:'original-host',workspacePath:composerConfig.workspaces[0]!.path,project:{id:'original-project',name:'Original project'}},reference:{hostId:'first-route',agentSessionId:'original-agent'}}
  const first=groupFocusTimeline([],[],new Map(),[input])
  const unchanged=groupFocusTimeline([],[],new Map(),[input],first)
  expect(unchanged[0]!.tracks[0]).toBe(first[0]!.tracks[0])
  const current=groupFocusTimeline([],[],new Map(),[{...input,reference:{hostId:'current-route',agentSessionId:'original-agent'}}],unchanged)
  expect(current[0]!.tracks[0]!.key).toBe(first[0]!.tracks[0]!.key)
  expect(current[0]!.tracks[0]).not.toBe(first[0]!.tracks[0])
  expect(current[0]!.tracks[0]!.inputReference).toEqual({hostId:'current-route',agentSessionId:'original-agent'})
})

it('refreshes only the addressed current identity and keeps the recorded visit on its original Host', () => {
  const session = composerSession('shared')
  const local = createFocusProjectionSelector()({ ...initial, config: composerConfig, sessions: [session] }).contexts[0]!
  const remote = { ...local, hostId: 'remote' }
  const contexts = [local, remote]
  const now = Date.now()
  const visits = focusTimeSegments([{ sessionId: local.id, focusedAt: now - 1000, identity: {
    name: 'Recorded', hostId: local.hostId, kind: local.kind, providerId: local.providerId, workspacePath: local.workspacePath
  } }], focusTimeWindow(now, 1), now)
  const original = groupFocusTimeline(contexts, [], visits)
  for (const subject of contexts) {
    const next = contexts.map(row => row === subject ? { ...row, name: 'Updated', topicId: 'new-topic' } : row)
    const updated = replaceFocusTimelineContext(original, contexts, next)
    expect(updated).toEqual(groupFocusTimeline(next, [], visits))
    expect(updated?.find(project => project.tracks[0]?.current === subject)).toBeUndefined()
    expect(updated?.[0]?.tracks[0]?.identity?.name).toBe('Recorded')
  }
  expect(replaceFocusTimelineContext(original, contexts, [local, { ...remote, hostId: 'another' }])).toBeUndefined()
  expect(replaceFocusTimelineContext(original, contexts, [local])).toBeUndefined()
})

it.each([4,40])('isolates actual Focus timeline consumers with %i confirmed current tracks',async size=>{
  await scene(size)
  const draft=useAppStore.getState().agentComposerDrafts
  const browserSurface=useAppStore.getState().tabs.noise!.regions['noise-region']!
  for(const visible of [true,false]) {
    await render(visible)
    for(const noise of ['file','browser'] as const) {
      await updates(index=>useAppStore.setState(state=>({tabs:{...state.tabs,noise:noise==='file'
        ?createWorkbenchTab('noise',{kind:'file',regionId:'noise-region',workspaceId:composerConfig.workspaces[0]!.id,path:'unrelated-'+index+'.txt'})
        :{...state.tabs.noise!,regions:{'noise-region':{...browserSurface,url:'https://example.test/'+index,title:'Other page '+index}}}}})))
      expect(renderedTracks,`${visible}/${noise}`).toEqual([])
      expect(renders.RecentFocusTimeline??0,`${visible}/${noise}`).toBe(0)
      expect(renders.deriveFocusProjectLanes ?? 0, `${visible}/${noise}`).toBe(0)
    }
  }
  await render()
  await updates(index=>useAppStore.setState(state=>({sessions:state.sessions.map(session=>session.id==='focus-0'?{...session,status:{state:index%2?'working':'waiting',source:'native-hook',observedAt:Date.now()+index},semanticStatus:{state:index%2?'working':'waiting',source:'native-hook',observedAt:Date.now()+index,stateEnteredAt:Date.now()+index}}:session)})),10,index=>expect(host.querySelector('[data-focus-timeline-id="focus-0"] .recent-focus__live')?.classList.contains('is-working')).toBe(Boolean(index%2)))
  expect(renderedTracks).toEqual(Array(10).fill('focus-0'))
  expect(renders.FocusContextCardBody).toBe(10)
  await updates(index=>useAppStore.setState(state=>({timelines:{...state.timelines,'focus-0':{agentSessionId:'focus-0',revision:index+2,items:[{id:'message-'+index,agentSessionId:'focus-0',kind:'user_message',source:'user',status:'complete',createdAt:Date.now()-1000,updatedAt:Date.now(),title:'Prompt',content:'Original prompt '+index}]}}})))
  expect(renderedTracks).toEqual(Array(10).fill('focus-0'))
  expect(renders.FocusContextCardBody).toBe(10)
  const timeline=host.querySelector('.recent-focus')!
  await updates(()=>vi.advanceTimersByTime(1000),5);expect(commits).toBe(0)
  await updates(()=>vi.advanceTimersByTime(30_000),2);expect(renderedTracks).toHaveLength(size*2)
  await render(false);await updates(()=>vi.advanceTimersByTime(30_000),2);expect(commits).toBe(0)
  await render();expect(host.querySelector('.recent-focus')).toBe(timeline)
  expect(useAppStore.getState().agentComposerDrafts).toBe(draft)
})

it.each([4, 40])('moves every live marker without revisiting %i unchanged Session sources', async size => {
  let reads = 0
  const sessions = Array.from({ length: size }, (_, index) => {
    const session = composerSession('pan-' + index)
    return { ...session, get capabilities() { reads++; return session.capabilities } }
  })
  useAppStore.setState({ ...initial, loading: false, config: composerConfig, sessions }, true)
  const contexts = createFocusProjectionSelector()(useAppStore.getState()).contexts
  reads = 0
  await act(async () => root.render(<RecentFocusTimeline entries={[]} contexts={contexts} currentSessionId={null} onSelect={selected} />))
  expect(reads).toBeGreaterThanOrEqual(size)
  expect(new Set(renderedTracks)).toEqual(new Set(sessions.map(session => session.id)))
  const ruler = host.querySelector<HTMLElement>('.recent-focus__time-scale')!
  vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 24))
  const panel = host.querySelector<HTMLElement>('.recent-focus')!
  reads = 0
  await updates(index => {
    if (index < 4) ruler.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: -4 }))
    else host.querySelector<HTMLButtonElement>(`[aria-label="Zoom ${index % 2 ? 'in' : 'out'} Focus timeline"]`)!.click()
  }, 8, index => {
    const start = Number(panel.dataset.windowStart), end = Number(panel.dataset.windowEnd)
    const hours = index < 4 || index % 2 ? 4 : 6
    // Four 4 px steps across an 800 px ruler, then zoom around the panned anchor.
    const anchor = Date.now() - Math.min(index + 1, 4) * 4 / 800 * 4 * HOUR_MS
    expect({ start, end }).toEqual(focusTimeWindow(anchor, hours))
    const x = (Date.now() - start) / (end - start) * 100
    const markers = host.querySelectorAll<HTMLElement>('.recent-focus__live')
    expect(markers).toHaveLength(size)
    for (const marker of markers) expect(parseFloat(marker.style.left)).toBeCloseTo(x)
  })
  expect(renderedTracks).toHaveLength(0)
  expect(reads).toBe(0)
  await act(async () => useAppStore.setState({ agentNames: { 'pan-0': 'New name' } }))
  expect(renderedTracks).toEqual(['pan-0'])
  expect(host.querySelector('[data-focus-timeline-id="pan-0"] .recent-focus__live')?.getAttribute('aria-label')).toContain('New name')
})

it.each([4, 40])('isolates track subscriptions across %i original Sessions and their accepted timelines', async size => {
  const now = Date.now(), id = 'track-0'
  const started = now - msUntilSemanticStatusStale({ state: 'working', observedAt: now }, now)
  let peerReads = 0
  const sessions = Array.from({ length: size }, (_, index) => {
    const row = composerSession('track-' + index)
    // The original fact expires between playhead ticks, before the next heartbeat.
    const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: started + 1000, stateEnteredAt: started }
    return { ...row, status, semanticStatus: status, get capabilities() {
      if (index) peerReads++
      return row.capabilities
    } }
  })
  const timelines = Object.fromEntries(sessions.map(row => [row.id, { agentSessionId: row.id, revision: 1, items: [] }]))
  useAppStore.setState({ ...initial, loading: false, config: composerConfig, sessions, timelines, agentNames: {} }, true)
  const contexts = createFocusProjectionSelector()(useAppStore.getState()).contexts
  peerReads = 0
  // Hold parent props fixed to measure the Track's own Store subscriptions.
  await act(async () => root.render(<RecentFocusTimeline entries={[]} contexts={contexts} currentSessionId={null} onSelect={selected} />))
  expect(host.querySelectorAll('[data-focus-timeline-id]')).toHaveLength(size)
  expect(peerReads).toBeGreaterThanOrEqual(size - 1)
  const track = host.querySelector<HTMLElement>('[data-focus-timeline-id="track-0"]')!
  const original = sessions[0]!, run = original.control.run
  const live = () => track.querySelector('.recent-focus__live')
  expect(live()?.classList.contains('is-working')).toBe(true)
  peerReads = 0
  await act(async () => { vi.advanceTimersByTime(2000) })
  expect(track.querySelector('.recent-focus__playhead')?.getAttribute('data-now')).toBe(String(now))
  const refreshed = Date.now()
  await updates(index => useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: {
    type: 'agent-status', agentSessionId: id, state: 'working', evidence: { run, source: 'native-hook', observedAt: refreshed + index + 1 }
  } }), 3)
  expect(useAppStore.getState().sessions[0]!.status.observedAt).toBe(refreshed + 3)
  expect.soft(renderedTracks, 'working clock').toEqual([])
  await updates(index => useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: {
    type: 'agent-session', session: { kind: 'agent', agentSessionId: id, hostId: 'local', providerId: original.providerId,
      executorId: original.executorId, workspacePath: original.workspacePath, run, retiredRuns: [], createdAt: original.createdAt,
      updatedAt: refreshed + 4 + index, semanticStatus: { ...original.semanticStatus, observedAt: refreshed + 4 + index } }
  } }), 3)
  expect(useAppStore.getState().sessions[0]).toMatchObject({ semanticStatus: { observedAt: refreshed + 6 } })
  expect.soft(renderedTracks, 'same semantic interval').toEqual([])
  const current = useAppStore.getState().sessions
  const item = { id: 'record', agentSessionId: id, source: 'native-hook' as const, status: 'complete' as const,
    title: 'Observation', createdAt: started, updatedAt: now, kind: 'assistant_message' as const }
  await updates(index => useAppStore.setState(state => ({ timelines: { ...state.timelines,
    [id]: { agentSessionId: id, revision: index + 2, items: [{ ...item, content: 'Reply ' + index }] } } })), 3)
  expect(useAppStore.getState().timelines[id]?.revision).toBe(4)
  expect.soft(renderedTracks, 'ordinary replies').toEqual([])
  expect(peerReads).toBe(0)

  const prompt = { ...item, id: 'prompt', kind: 'user_message' as const, content: 'Original track name' }
  const observation = { ...item, kind: 'lifecycle' as const, activityState: { run, state: 'working' as const, stateEnteredAt: started } }
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines,
    [id]: { agentSessionId: id, revision: 4, items: [prompt] } } })))
  expect(live()?.getAttribute('aria-label')).toContain(prompt.content)
  expect(track.querySelector('[data-work-end]')).toBeNull()
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines,
    [id]: { agentSessionId: id, revision: 4, items: [prompt, observation] } } })))
  expect(track.querySelector('[data-work-end="current"]'), 'fresh heartbeat before the next playhead tick').not.toBeNull()
  await act(async () => { vi.advanceTimersByTime(30_000) })
  expect(track.querySelector('[data-work-end="current"]')).not.toBeNull()
  await act(async () => useAppStore.setState({ sessions: [{ ...original, status: { ...original.status, observedAt: refreshed },
    semanticStatus: { ...original.semanticStatus, observedAt: started } }, ...sessions.slice(1)] }))
  expect(track.querySelector('[data-work-end="current"]')).toBeNull()
  await act(async () => useAppStore.setState({ sessions: current }))
  expect(track.querySelector('[data-work-end="current"]')).not.toBeNull()
  await act(async () => useAppStore.setState({ agentNames: { [id]: 'Renamed track' } }))
  expect(live()?.getAttribute('aria-label')).toContain('Renamed track')
  await act(async () => useAppStore.setState({ sessions: [{ ...original,
    status: { ...original.status, state: 'disconnected' } }, ...sessions.slice(1)] }))
  expect(track.querySelector('[data-work-end="current"]')).toBeNull()
  await act(async () => useAppStore.setState({ sessions: current, agentNames: {} }))
  expect(track.querySelector('[data-work-end="current"]')).not.toBeNull()
  expect(live()?.getAttribute('aria-label')).toContain(prompt.content)
  await act(async () => useAppStore.setState({ sessions: [{ ...original, hostId: 'remote',
    control: { ...original.control, hostId: 'remote' } }, ...sessions.slice(1)], agentNames: { [id]: 'Foreign owner' } }))
  expect(live()?.getAttribute('aria-label')).not.toContain('Foreign owner')
  expect(live()?.getAttribute('aria-label')).not.toContain(prompt.content)
  await act(async () => useAppStore.setState({ sessions, agentNames: {}, timelines: { ...timelines,
    [id]: { agentSessionId: 'other-agent', revision: 4, items: [{ ...prompt, agentSessionId: 'other-agent' }] } } }))
  expect(live()?.getAttribute('aria-label')).not.toContain(prompt.content)
  expect(host.querySelector('[data-focus-timeline-id="track-0"]')).toBe(track)
})

it('keeps the original name and activity paired after a same-size Session reorder', async () => {
  await scene(4)
  const id = 'focus-0', name = 'Renamed after reorder', at = Date.now() - 100
  await act(async () => useAppStore.setState(state => ({ sessions: [...state.sessions].reverse() })))
  await updates(() => useAppStore.setState({ agentNames: { [id]: name } }), 1)
  expect(orderSubjects.find(row => row.id === id)?.name).toBe(name)
  expect(host.querySelector('[data-focus-timeline-id="focus-0"] .recent-focus__live')?.getAttribute('aria-label')).toContain(name)
  await updates(() => useAppStore.setState(state => ({ timelines: { ...state.timelines, [id]: {
    agentSessionId: id, revision: 2, items: [{ id: 'reply', kind: 'assistant_message', source: 'native-hook',
      agentSessionId: id, title: 'Reading files', status: 'complete', createdAt: at, updatedAt: at }]
  } } })), 1)
  expect(orderSubjects.find(row => row.id === id)).toMatchObject({ name, lastActivityAt: at })
  expect(orderSubjects.filter(row => row.lastActivityAt === at)).toHaveLength(1)
})

it.each([4, 40])('updates a working detail without rebuilding directories for %i mounted Focus rows', async size => {
  const history = deferred<Awaited<ReturnType<typeof api.sessions.historySources>>>()
  vi.spyOn(api.sessions, 'historySources').mockReturnValue(history.promise)
  await scene(size)
  await act(async () => useAppStore.setState({ focusTaskLayout: 'list' }))
  expect(renders.focusTimelineOrderCandidates).toBeGreaterThan(0)
  expect(renders.focusCreationDirectory).toBeGreaterThan(0)
  expect(renders.filterFocusScanLanes).toBeGreaterThan(0)
  const { id, control } = useAppStore.getState().sessions[0]!
  const row = host.querySelector(`[data-session-id="${id}"].focus-context`)!
  const detail = (index: number) => 'Reading local files ' + index
  await updates(index => useAppStore.getState().applyEvent({ type: 'core', hostId: control.hostId, event: {
    type: 'agent-status', agentSessionId: id, state: 'working', detail: detail(index),
    evidence: { run: control.run, source: 'native-hook', observedAt: Date.now() + index + 1 }
  } }), 3, index => expect(row.querySelector('.focus-task-list__summary')?.textContent).toBe(detail(index)))
  expect.soft(renders.FocusContextCardBody).toBe(3)
  expect(renderedTracks).toEqual([id, id, id])
  expect([...tracks.values()].find(track => track.current?.id === id)?.current?.detail).toBe(detail(2))
  expect.soft(renders.groupFocusTimeline ?? 0).toBe(0)
  expect.soft(renders.focusTimelineOrderCandidates ?? 0).toBe(0)
  expect.soft(renders.focusCreationDirectory ?? 0).toBe(0)
  expect.soft(renders.filterFocusScanLanes ?? 0).toBe(0)

  const child = composerSession('new-child')
  await updates(() => useAppStore.setState(state => ({ sessions: [...state.sessions, child] })), 1)
  expect(renders.groupFocusTimeline).toBeGreaterThan(0)
  expect(renders.focusTimelineOrderCandidates).toBeGreaterThan(0)
  expect(renders.filterFocusScanLanes).toBeGreaterThan(0)
  expect(host.querySelector('[data-focus-timeline-id="new-child"]')).not.toBeNull()
  reset()
  await act(async () => history.resolve({ warnings: [], sources: [{
    hostId: child.hostId, agentSessionId: child.id, state: 'active', history: { providerId: child.providerId,
      executorId: child.executorId, workspacePath: child.workspacePath, createdAt: child.createdAt,
      creation: { createOperationId: 'spawn-child', initialPrompt: 'not-requested',
        createdBy: { agentSessionId: id, owner: { kind: 'local' }, run: control.run } } }
  }] }))
  expect(renders.focusCreationDirectory).toBeGreaterThan(0)
  expect(host.querySelector('[data-session-id="new-child"].focus-context')?.getAttribute('aria-description')).toContain('Created by Focus task 0')
})

it.each([4, 40])('keeps %i retained root cards quiet while the creator updates and folds its child', async count => {
  const placements: string[] = []
  observeFocusCardCommits(key => placements.push(JSON.parse(key)[1]))
  // Visit the list, then leave only the creator and its child in view.
  const slots = new Set<Element>()
  let notify!: IntersectionObserverCallback
  vi.stubGlobal('IntersectionObserver', class extends IntersectionObserver {
    constructor(private readonly callback: IntersectionObserverCallback, options?: IntersectionObserverInit) { super(callback, options) }
    override observe(element: Element) {
      if (element.hasAttribute('data-focus-card-key')) {
        slots.add(element)
        notify = this.callback
      }
    }
    override unobserve(element: Element) { slots.delete(element) }
  })
  const parent = composerSession('focus-0'), child = composerSession('focus-1')
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ warnings: [], sources: [{
    hostId: child.hostId, agentSessionId: child.id, state: 'active', history: { providerId: child.providerId,
      executorId: child.executorId, workspacePath: child.workspacePath, createdAt: child.createdAt,
      creation: { createOperationId: 'create-child', initialPrompt: 'not-requested',
        createdBy: { agentSessionId: parent.id, owner: { kind: 'local' }, run: parent.control.run } } }
  }] })
  await scene(count + 2)
  await act(async () => useAppStore.setState({ focusTaskLayout: 'list' }))
  const inBranch = (id: string) => id === parent.id || id === child.id
  const visit = (all: boolean) => act(async () => notify([...slots].map(target => ({
    target, time: window.performance.now(), isIntersecting: all || inBranch(target.getAttribute('data-focus-presentation-session')!)
  } as IntersectionObserverEntry)), {} as IntersectionObserver))
  expect(slots.size).toBe(count + 2)
  await visit(true)
  placements.length = 0
  await visit(false)
  expect(new Set(placements).size).toBe(count)
  const card = (id: string) => host.querySelector<HTMLButtonElement>(`button.focus-context[data-session-id="${id}"]`)
  const original = card(parent.id)!, peer = card('focus-2')!
  expect(peer).not.toBeNull()
  const toggle = original.closest('[data-focus-card-key]')!.querySelector<HTMLButtonElement>('.focus-creation-disclosure')!
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(card(child.id)?.closest('[data-focus-card-key]')?.getAttribute('data-focus-creation-depth')).toBe('1')
  placements.length = 0
  const detail = (index: number) => 'Inspecting changes ' + index
  await updates(index => useAppStore.getState().applyEvent({ type: 'core', hostId: parent.hostId, event: {
    type: 'agent-status', agentSessionId: parent.id, state: 'working', detail: detail(index),
    evidence: { run: parent.control.run, source: 'native-hook', observedAt: Date.now() + index + 1 }
  } }), 3, index => expect(original.querySelector('.focus-task-list__summary')?.textContent).toBe(detail(index)))
  expect(placements.filter(id => id === parent.id)).toHaveLength(3)
  expect.soft(placements.filter(id => !inBranch(id))).toHaveLength(0)
  await act(async () => toggle.click())
  expect(card(child.id)).toBeNull()
  expect(card('focus-2')).toBe(peer)
  await act(async () => toggle.click())
  expect(card(child.id)?.getAttribute('aria-description')).toContain('Created by Focus task 0')
  expect(card(parent.id)).toBe(original)
  expect(useAppStore.getState().agentComposerDrafts[parent.id]).toBe('Original unsent draft')
})

it.each([4, 40])('keeps unrelated timeline and name publications out of %i mounted Focus projections', async size => {
  await scene(size)
  expect(renders.FocusProjectionSubject).toBeGreaterThan(0)
  expect(renders.FocusCardRankAssignment).toBeGreaterThan(0)
  expect(renders.deriveFocusProjectLanes).toBeGreaterThan(0)
  expect(renders.groupFocusTimeline).toBeGreaterThan(0)
  expect(renders.focusTimelineOrderCandidates).toBeGreaterThan(0)
  const original = useAppStore.getState()
  const cards = () => [...host.querySelectorAll<HTMLElement>('[data-focus-card-key]')]
  const cardOrder = () => cards().map(card => JSON.parse(card.dataset.focusCardKey!)[1])
  const originalOrder = cardOrder()
  const tracks = [...host.querySelectorAll('[data-focus-timeline-id]')]
  for (const count of [1, 40]) {
    await updates(revision => useAppStore.setState(state => {
      const timelines = { ...state.timelines }, agentNames = { ...state.agentNames }
      for (let index = 0; index < count; index++) {
        const id = 'background-only-' + index
        timelines[id] = { agentSessionId: id, revision, items: [] }
        agentNames[id] = 'Background task ' + revision
      }
      return { timelines, agentNames }
    }))
    expect(renders.FocusProjectionSubject ?? 0, `${count} unrelated subjects`).toBe(0)
    expect(renders.FocusCardRankAssignment ?? 0).toBe(0)
    expect(renders.deriveFocusProjectLanes ?? 0).toBe(0)
    expect(renders.groupFocusTimeline ?? 0).toBe(0)
    expect(renders.focusTimelineOrderCandidates ?? 0).toBe(0)
    expect(renderedTracks).toEqual([])
    expect(cardOrder()).toEqual(originalOrder)
    expect([...host.querySelectorAll('[data-focus-timeline-id]')]).toEqual(tracks)
  }

  const id = originalOrder.at(-1) as string
  const card = host.querySelector<HTMLButtonElement>(`[data-session-id="${id}"].focus-context`)!
  expect(card).not.toBeNull()
  await updates(() => useAppStore.setState(state => ({ agentNames: { ...state.agentNames, [id]: 'Renamed original task' } })), 1)
  expect(renders.FocusProjectionSubject).toBeGreaterThan(0)
  expect(renders.FocusCardRankAssignment ?? 0).toBe(0)
  expect(cardOrder()).toEqual(originalOrder)
  expect(card.textContent).toContain('Renamed original task')
  expect(renderedTracks).toEqual([id])
  expect(useAppStore.getState().agentComposerDrafts).toBe(original.agentComposerDrafts)
  expect(useAppStore.getState().sessions).toBe(original.sessions)
  expect(useAppStore.getState().tabs).toBe(original.tabs)

  await updates(index => useAppStore.setState(state => {
    const nextState = index === 0 ? 'waiting' as const : 'working' as const
    const observedAt = Date.now() + index
    const status = { state: nextState, source: 'native-hook' as const, observedAt }
    return { sessions: state.sessions.map(session => session.id === id
      ? { ...session, status, semanticStatus: { ...status, stateEnteredAt: observedAt } } : session) }
  }), 2)
  expect(renders.FocusCardRankAssignment).toBeGreaterThan(0)
  expect(cardOrder()).toEqual([id, ...originalOrder.slice(0, -1)])
  expect(useAppStore.getState().sessions.find(session => session.id === id)?.control).toBe(original.sessions.find(session => session.id === id)?.control)
  expect(useAppStore.getState().agentFocus).toBe(original.agentFocus)
})


it('keeps the newest work rounds after a single track crosses the shared history limit and retires', async () => {
  const now = Date.now()
  const session = composerSession('work-limit')
  const { id, control } = session
  const items = Array.from({ length: 202 }, (_, i) => {
    const at = now - (202 - i) * 1000
    return { id: 'observation-' + i, agentSessionId: id, kind: 'lifecycle' as const, source: 'acp' as const,
      status: 'complete' as const, title: 'Status', createdAt: at, updatedAt: at,
      activityState: { run: control.run, state: i % 2 ? 'done' as const : 'working' as const, stateEnteredAt: at,
        ...(i && { previousObservationId: 'observation-' + (i - 1) }) } }
  })
  // Each public snapshot fits. Only merging overlapping observations
  // into the mounted history can exceed the shared work budget.
  const timelines = (end: number) => ({ [id]: { agentSessionId: id, revision: end, items: items.slice(end - 200, end) } })
  useAppStore.setState({ ...initial, sessions: [session], config: composerConfig, loading: false, timelines: timelines(200) }, true)
  const contexts = createFocusProjectionSelector()(useAppStore.getState()).contexts
  const view = (active: boolean) => <RecentFocusTimeline entries={[]} contexts={active ? contexts : []} currentSessionId={null} onSelect={selected} />
  await act(async () => root.render(view(true)))
  const timeline = () => host.querySelector<HTMLElement>('.recent-focus')!.dataset
  const starts = () => [...host.querySelectorAll<HTMLElement>('[data-work-end]')].map(node => Number(node.dataset.workingEnteredAt))
  expect(timeline().workRecordCount).toBe('200')
  expect(starts()).toHaveLength(100)
  expect(timeline().readingTrimmed).toBeUndefined()
  await act(async () => useAppStore.setState({ timelines: timelines(201) }))
  expect(timeline().workRecordCount).toBe('200')
  expect(timeline().readingTrimmed).toBe('true')
  await act(async () => useAppStore.setState({ timelines: timelines(202) }))
  expect(timeline().workRecordCount).toBe('200')
  expect(timeline().readingTrimmed).toBe('true')
  const expected = items.slice(2).filter(item => item.activityState.state === 'working').map(item => item.createdAt)
  expect(starts()).toEqual(expected)
  await act(async () => {
    useAppStore.setState({ sessions: [], timelines: {} })
    root.render(view(false))
  })
  expect(host.querySelector('[data-history-only="true"]')).not.toBeNull()
  expect(starts()).toEqual(expected)
  expect(timeline().mountedReaderCount).toBe('0')
  expect(selected).not.toHaveBeenCalled()
})

async function zoomScene(allVisited = false) {
  const measure = observeRulerWidth()
  const roots: Array<Element | Document | null> = []
  const nodes = new Set<Element>()
  let notify!: IntersectionObserverCallback
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback, init: IntersectionObserverInit) {
      roots.push(init.root ?? null)
      notify = callback
    }
    observe(node: Element) { nodes.add(node) }
    unobserve(node: Element) { nodes.delete(node) }
    disconnect() { nodes.clear() }
  })
  const now = Date.now()
  const sessions = Array.from({ length: 24 }, (_, i) => composerSession('zoom-' + i))
  const timelines = Object.fromEntries(sessions.map(({ id, control }, i) => {
    const observation = (key: string, minutes: number, state: 'working' | 'done', previousObservationId?: string) => {
      const at = now - minutes * 60_000 - i * 100
      return { id: key, agentSessionId: id, kind: 'lifecycle' as const, source: 'acp' as const,
        status: 'complete' as const, title: key, createdAt: at, updatedAt: at,
        activityState: { run: control.run, state, stateEnteredAt: at, ...(previousObservationId && { previousObservationId }) } }
    }
    const reply = (key: string, minutes: number) => ({
      id: key, agentSessionId: id, kind: 'assistant_message' as const, source: 'native-hook' as const,
      authorAgentSessionId: id, status: 'complete' as const, title: 'Reply', content: 'Update the documentation ' + key,
      createdAt: now - minutes * 60_000, updatedAt: now - minutes * 60_000, publicContent: 'confirmed' as const
    })
    // Mix indexed and short histories. The extra intervals enter only in the 8h window.
    const older = i % 2 ? Array.from({ length: 32 }, (_, j) => [
      observation('start-' + j, 352 - j * 2, 'working', j ? 'end-' + (j - 1) : undefined),
      observation('end-' + j, 351 - j * 2, 'done', 'start-' + j)
    ]).flat() : []
    return [id, { agentSessionId: id, revision: 1,
      items: [...older, observation('a', 55, 'working', older.at(-1)?.id), reply('first', 48), ...(i % 2 ? [reply('last', 43)] : []), observation('b', 41, 'done', 'a')] }]
  }))
  useAppStore.setState({ ...initial, sessions, loading: false, config: composerConfig, timelines }, true)
  const contexts = createFocusProjectionSelector()(useAppStore.getState()).contexts
  const entries = (allVisited ? contexts : contexts.slice(0, 1)).map((context, i) => ({
    sessionId: context.id, focusedAt: now - (2 + i) * 60_000, identity: {
      name: context.name, hostId: context.hostId, kind: context.kind, providerId: context.providerId, workspacePath: context.workspacePath
    }
  }))
  await act(async () => root.render(<RecentFocusTimeline entries={entries} contexts={contexts} currentSessionId={null} onSelect={selected} />))
  const port = () => host.querySelector('.recent-focus__viewport')!
  const mark = (visible: number) => act(async () => notify([...nodes].map((target, i) =>
    ({ target, isIntersecting: i < visible }) as IntersectionObserverEntry), {} as IntersectionObserver))
  expect(roots.at(-1)).toBe(port())
  expect(nodes.size).toBe(24)
  await act(async () => measure(1650))
  await mark(3)
  const clips = () => [...host.querySelectorAll<HTMLButtonElement>('.recent-focus__working--history')]
  const move = (minutes: number) => act(async () => {
    useAppStore.setState({ focusTimelineWindow: { hours: 0.5, anchor: now - minutes * 60_000 } })
  })
  return { now, port, roots, measure, mark, clips, move }
}

it('keeps offscreen rows deferred when the time window returns before intersection delivery', async () => {
  const { move, mark } = await zoomScene()
  await mark(0)
  const markers = () => host.querySelectorAll('.recent-focus__message')
  await move(135)
  expect(markers()).toHaveLength(0)
  expect(host.querySelector('[data-focus-timeline-id="zoom-1"]')).toBeNull()
  reset()
  await move(36)
  expect(markers()).toHaveLength(36)
  expect(host.querySelectorAll('[data-band="messages"]')).toHaveLength(24)
  expect(renders.prepareMarker ?? 0).toBe(0)
  await mark(3)
  const visible = host.querySelectorAll('.recent-focus__message[data-record-count]')
  expect(visible.length).toBeGreaterThanOrEqual(3)
  expect(visible.length).toBeLessThanOrEqual(6)
  expect(renders.prepareMarker).toBe(visible.length)
})

it('inspects a parked message group on the first keyboard focus without moving the target', async () => {
  const { measure } = await zoomScene()
  await act(async () => measure(34))
  const group = host.querySelector<HTMLButtonElement>('[data-focus-timeline-id="zoom-23"] .recent-focus__message')!
  expect(group.hasAttribute('data-record-count')).toBe(false)
  await act(async () => group.focus())
  expect(document.activeElement).toBe(group)
  expect(group.dataset.recordCount).toBe('2')
  const list = () => document.getElementById(group.getAttribute('aria-controls')!)
  expect(list()?.getAttribute('role')).toBe('listbox')
  const press = (key: string) => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
  await press('ArrowDown')
  expect(document.activeElement).toBe(list())
  await press('Escape')
  expect(document.activeElement).toBe(group)
  expect(list()).toBeNull()
  await press('ArrowUp')
  const active = document.getElementById(list()!.getAttribute('aria-activedescendant')!)
  expect(active?.textContent).toContain('Update the documentation first')
  expect(selected).not.toHaveBeenCalled()
  await press('Enter')
  // This scene supplies local excerpts only. Opening one must first
  // select its actual recipient, never invent an original from the excerpt.
  expect(selected.mock.calls).toEqual([['zoom-23']])
})

it('updates the visible record total without rebuilding the track identity', async () => {
  const { move } = await zoomScene()
  const totals = () => [...host.querySelectorAll('.recent-focus__record-total')].map(node => node.getAttribute('aria-label'))
  await move(42)
  expect(totals().filter(label => label === '2 loaded records')).toHaveLength(12)
  reset()
  await move(53)
  expect(totals()).toEqual(Array(24).fill('1 loaded record'))
  expect(renders.FocusTrackIdentity ?? 0).toBe(0)
})

it('lays out only visible cuts when indexed history enters and leaves the window', async () => {
  const { now, clips, mark } = await zoomScene()
  const recent = clips()
  expect(recent).toHaveLength(24)
  const windowAt = (hours: number) => act(async () => {
    useAppStore.setState({ focusTimelineWindow: { hours, anchor: now } })
  })
  for (const hours of [8, 4, 8]) {
    reset()
    await windowAt(hours)
    const current = clips()
    expect(current).toHaveLength(24 + (hours === 8 ? 12 * 32 : 0))
    expect(recent.every(button => button.isConnected)).toBe(true)
    const visible = current.filter(node => !node.closest('[data-clips-deferred]'))
    expect(visible.length).toBeGreaterThan(0)
    expect(renders.clipFocusWorkInterval).toBe(visible.length)
  }
  // A row that had only native stops must project the current window on reveal.
  const target = clips().find(node => !recent.includes(node) && node.closest('[data-clips-deferred]'))!
  expect(target.style.width).toBe('')
  await mark(24)
  expect(target.isConnected).toBe(true)
  const row = target.parentElement!
  const origin = parseFloat(row.style.left)
  const span = parseFloat(row.style.width) / 100
  const start = Number(target.dataset.workingEnteredAt)
  const { start: left, end: right } = focusTimeWindow(now, 8)
  expect(origin + span * parseFloat(target.style.left)).toBeCloseTo((start - left) * 100 / (right - left), 4)
  expect(span * parseFloat(target.style.width)).toBeCloseTo(60_000 * 100 / (right - left), 4)
})

it('projects focus visits and their overview without rebuilding parked work and mail', async () => {
  const { now } = await zoomScene(true)
  const visits = () => [...host.querySelectorAll<HTMLButtonElement>('.recent-focus__segment')]
  const buttons = visits()
  expect(buttons).toHaveLength(24)
  const anchor = now - 5 * 60_000
  const hours = [4, 6, 4, 6, 4, 6]
  await updates(i => useAppStore.setState({ focusTimelineWindow: { hours: hours[i]!, anchor } }), hours.length, i => {
    const range = focusTimeWindow(anchor, hours[i]!)
    const current = visits()
    expect(current).toHaveLength(24)
    current.forEach((button, j) => {
      expect(button).toBe(buttons[j])
      const focusedAt = Number(button.dataset.focusedAt)
      const end = button.dataset.knownEnd ? Number(button.dataset.knownEnd) : undefined
      const { left, width } = projectFocusVisit({ focusedAt, end, sessionId: 'visit' }, range)
      expect(parseFloat(button.style.left)).toBeCloseTo(left, 3)
      if (width === undefined) expect(button.style.width).toBe('')
      else expect(parseFloat(button.style.width)).toBeCloseTo(width, 3)
      const band = button.closest('.recent-focus__track')!.querySelector('[data-band="visits"]')!
      expect(band.getAttribute('d')).toBe(width ? `M${left} 14h${width}` : `M${left} 12v4`)
    })
  })
  expect(renders.TrackSurface).toBe(3 * hours.length)

  // Slide the left edge inside the oldest visit. The keyboard target
  // stays mounted, but the ruler guide reads from the new clipped start.
  const oldest = now - 25 * 60_000
  const first = buttons.find(node => Number(node.dataset.focusedAt) === oldest)!
  for (const start of [oldest + 1, oldest + 59_999]) {
    await act(async () => useAppStore.setState({ focusTimelineWindow: { hours: 0.5, anchor: start + 22.5 * 60_000 } }))
    expect(first.isConnected).toBe(true)
    expect(Number(first.dataset.timelineStart)).toBe(start)
    expect(first.style.left).toBe('0%')
  }
})

it('moves live positions with an offset anchor without redrawing parked tracks', async () => {
  const { now } = await zoomScene()
  await act(async () => {
    useAppStore.setState({ focusTimelineWindow: { hours: 4, anchor: now - 10 * 60_000 } })
  })
  const live = () => [...host.querySelectorAll<HTMLButtonElement>('.recent-focus__live')]
  const controls = live()
  expect(controls).toHaveLength(24)
  const left = () => host.querySelector<HTMLElement>('.recent-focus__playhead--ruler')!.style.left
  const start = left()
  const zoom = (direction: 'in' | 'out') =>
    host.querySelector<HTMLButtonElement>(`[aria-label="Zoom ${direction} Focus timeline"]`)!.click()
  await act(async () => controls[0]!.focus())
  await updates(i => zoom(i % 2 ? 'in' : 'out'), 6, i => {
    expect(document.activeElement).toBe(controls[0])
    const expected = left()
    expect(expected === start).toBe(i % 2 === 1)
    const guides = [...host.querySelectorAll<HTMLElement>('.recent-focus__lane .recent-focus__playhead')]
    expect(guides).toHaveLength(24)
    expect(guides.every(node => node.style.left === expected)).toBe(true)
    const buttons = live()
    expect(buttons).toHaveLength(24)
    expect(buttons.every((node, index) => node === controls[index] && node.style.left === expected)).toBe(true)
  })
  expect(renders.TrackSurface).toBe(3 * 6)
})

it('updates parked running controls and the project point at both window edges', async () => {
  const { now } = await zoomScene()
  const hour = 3_600_000
  const check = async (anchor: number, expected: number | null) => {
    await act(async () => {
      useAppStore.setState({ focusTimelineWindow: { hours: 4, anchor } })
    })
    const marks = [...host.querySelectorAll<HTMLElement>('.recent-focus__playhead, .recent-focus__live')]
    expect(marks).toHaveLength(expected === null ? 0 : 49)
    if (expected !== null) expect(marks.every(node => node.style.left === `${expected}%`)).toBe(true)
    expect(host.querySelector('[data-band="online"]')?.getAttribute('d')).toBe(
      expected === null ? '' : `M${expected} 4v.01`)
  }
  // Neither the work intervals nor the messages cross either one-ms step.
  await check(now - hour, 100)
  await check(now - hour - 1, null)
  await check(now - hour, 100)
  await check(now + 3 * hour, 0)
  await check(now + 3 * hour + 1, null)
  await check(now + 3 * hour, 0)
})

it('projects only visible surfaces during zoom and reconnects the actual scrollport after expanding', async () => {
  const { now, port, roots, measure, mark, clips } = await zoomScene()
  const before = clips()
  expect(before).toHaveLength(24)
  const parked = before.at(-1)!
  expect(parked.style.width).toBe('')
  const path = () => [...host.querySelectorAll('[data-band="working"]')].map(el => el.getAttribute('d')).join('')
  expect(renders.prepareMarker).toBeGreaterThan(0)
  const ticks = () => [...host.querySelectorAll('[data-band="messages"]')].map(el => el.getAttribute('d')!.split('M').slice(1))
  const markers = () => [...host.querySelectorAll<HTMLButtonElement>('.recent-focus__message')]
  const initialTicks = ticks()
  expect(initialTicks).toHaveLength(24)
  expect(initialTicks.filter(group => group.length === 1)).toHaveLength(12)
  expect(initialTicks.filter(group => group.length === 2)).toHaveLength(12)
  const stops = markers()
  expect(stops).toHaveLength(36)
  const initialPath = path()
  expect(initialPath).toBeTruthy()
  await updates(i => host.querySelector<HTMLButtonElement>(`[aria-label="Zoom ${i % 2 ? 'in' : 'out'} Focus timeline"]`)!.click(),
    6, i => {
      expect(path() === initialPath).toBe(i % 2 === 1)
      // Every row shares its first instant. Both one- and two-message
      // tracks must follow the visible ruler while below the scrollport.
      const projected = ticks()
      expect(projected).toHaveLength(24)
      expect(projected[0]![0] === initialTicks[0]![0]).toBe(i % 2 === 1)
      expect(new Set(projected.map(group => group[0])).size).toBe(1)
      expect(new Set(projected.flatMap(group => group.slice(1))).size).toBe(1)
      const current = markers()
      expect(current).toHaveLength(stops.length)
      expect(current.every((node, index) => node === stops[index])).toBe(true)
    })
  expect(renders.groupFocusTimeline ?? 0).toBe(0)
  expect(renders.TrackSurface).toBe(3 * 6)
  expect(renders.prepareMarker ?? 0).toBe(0)
  // An actual regrouping changes Tab order even on parked rows.
  await act(async () => measure(34))
  expect(markers()).toHaveLength(24)
  expect(ticks().every(group => group.length === 1)).toBe(true)
  await act(async () => measure(1650))
  expect(markers()).toHaveLength(stops.length)
  expect(ticks()).toEqual(initialTicks)
  expect(clips().every((node, i) => node === before[i])).toBe(true)
  await act(async () => parked.focus())
  expect(document.activeElement).toBe(parked)
  expect(parked.style.width).not.toBe('')
  const stop = markers().find(node => !node.dataset.recordCount)!
  const at = stop.dataset.messageAt
  await act(async () => stop.focus())
  expect(document.activeElement).toBe(stop)
  expect(stop.dataset.messageAt).toBe(at)
  expect(stop.dataset.recordCount).toBe('1')
  // Crossing the time window removes the stops, including on parked rows.
  for (const direction of ['in', 'out']) {
    for (let i = 0; i < 3; i++) {
      await act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="Zoom ${direction} Focus timeline"]`)!.click())
    }
    expect(markers()).toHaveLength(direction === 'in' ? 0 : stops.length)
  }
  for (const [direction, hours] of [['out', '6'], ['out', '8'], ['in', '6'], ['in', '4']]) {
    await act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="Zoom ${direction} Focus timeline"]`)!.click())
    expect(host.querySelector<HTMLSelectElement>('[aria-label="Focus window size"]')!.value).toBe(hours)
    expect(clips()).toHaveLength(hours === '8' ? 24 + 12 * 32 : 24)
  }
  const old = port()
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Collapse focus history"]')!.click())
  expect(old.isConnected).toBe(false)
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Show focus history"]')!.click())
  expect(roots.at(-1)).toBe(port())
  await mark(0)
  expect(clips().every(b => !b.style.width)).toBe(true)
  // The same number of hits is insufficient when a pan swaps the oldest
  // interval, or when the same leading interval is clipped at another time.
  await act(async () => { vi.advanceTimersByTime(200) })
  const past = async (minutes: number) => {
    const start = now - minutes * 60_000
    await act(async () => useAppStore.setState({ focusTimelineWindow: { hours: 0.5, anchor: start + 22.5 * 60_000 } }))
    const row = host.querySelector<HTMLElement>('[data-focus-timeline-id="zoom-1"]')!
    expect(row.hasAttribute('data-clips-deferred')).toBe(true)
    return [...row.querySelectorAll<HTMLButtonElement>('[data-working-entered-at]')]
  }
  const firstPage = await past(352.5)
  const shifted = await past(350.5)
  expect(firstPage).toHaveLength(15)
  expect(shifted).toHaveLength(firstPage.length)
  expect(shifted[0]).toBe(firstPage[1])
  expect(firstPage[0]!.isConnected).toBe(false)
  for (const minutes of [349.75, 349.5]) {
    const [leading] = await past(minutes)
    expect(leading).toBe(shifted[0])
    expect(Number(leading!.dataset.timelineStart)).toBe(now - minutes * 60_000)
  }
  await mark(24)
  expect(clips().every(b => b.style.width)).toBe(true)
})

it('keeps visit ties and the last point when window membership changes, without retaining old coordinates', () => {
  const select = createFocusVisitWindow([10, 20, 20, 40].map((focusedAt, i) => ({ sessionId: String(i), focusedAt })))
  const first = select({ start: 20, end: 30 })
  expect([...first.keys()]).toEqual(['0', '1', '2'])
  const visit = first.get('2')![0]!
  expect(projectFocusVisit(visit, { start: 20, end: 30 })).toMatchObject({ left: 0, width: 100 })
  expect(select({ start: 10, end: 30 })).toBe(first)
  expect(projectFocusVisit(visit, { start: 10, end: 30 })).toMatchObject({ left: 50, width: 50 })
  expect([...select({ start: 21, end: 40 }).keys()]).toEqual(['2', '3'])
  expect(select({ start: 41, end: 50 }).size).toBe(0)
  expect(select({ start: 40, end: 50 }).get('3')![0]!.end).toBeUndefined()
})

it('projects one overview stroke per union, preserving unknown ends, cuts and the observed clock', () => {
  const span = (startAt: number, endAt: number | null) => ({ segment: { run: { runId: 'fixture' }, startAt, endAt,
    startKnown: true, end: endAt === null ? 'unknown' as const : 'state-change' as const } })
  const project = projectActivity([
    { work: [span(10, 40), span(70, null)], currentStart: null, running: false },
    { work: [span(20, 60), span(97, 99)], currentStart: 80, running: true }
  ], 90)
  expect(project.validAt(95)).toBe(true)
  expect(project.validAt(97)).toBe(false)
  expect(project.validAt(89)).toBe(false)
  expect(project.draw({ start: 0, end: 100 }, 95).work).toBe('M10 10h50M70 10h0M80 10h15')
  expect(project.draw({ start: 0, end: 100 }, 90)).toEqual({ work: 'M10 10h50M70 10h0M80 10h10', online: 'M90 4v.01' })
  expect(project.draw({ start: 65, end: 75 }, 90)).toEqual({ work: 'M50 10h0', online: '' })
  const closed = projectActivity([{ work: [span(40, 95)], running: false, currentStart: null }], 90)
  expect(closed.draw({ start: 0, end: 100 }, 90).work).toBe('M40 10h55')
  expect(project.draw({ start: 91, end: 100 }, 90)).toEqual({ work: '', online: '' })
})
