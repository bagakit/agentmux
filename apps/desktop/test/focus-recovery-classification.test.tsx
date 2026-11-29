const { fixtureEpoch: _reshape_fixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { webcrypto } from 'node:crypto'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionRecoveryCandidate, RuntimeEvent, SessionSnapshot } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { reduceAgentMembershipSnapshot } from '../src/renderer/src/lib/session-state'
import { recoveryCandidateSession, useAppStore } from '../src/renderer/src/store'
import { FocusNavigationPreview } from '../src/renderer/src/components/FocusNavigationPreview'
import { WorkspaceAgentsTool } from '../src/renderer/src/components/SurfaceToolDock'
import { readAgentPresentation } from '../src/renderer/src/lib/mobile-presentation'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { createWorkspaceLayout } from '@agentmux/layout'
import { focusMatchesState } from '../src/renderer/src/lib/focus-filters'
import { FocusContextRow } from '../src/renderer/src/components/FocusContextRow'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { createClientUiRoot } from './helpers/client-ui-render'
import { connectWorkbenchCloseApiOwner } from './helpers/workbench-close-api-owner'
import { providerCatalogReader } from './helpers/startup-observation-api-fixture'

// Keep the real Store projection/event owner, Focus selector, hierarchy and cards.
// Native PTY paint and the independent history reader are outside classification.
vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))
vi.mock('../src/renderer/src/components/RecentFocusTimeline', () => ({ RecentFocusTimeline: () => null }))
const initial = useAppStore.getState()
let root: Root, container: HTMLDivElement, input: HTMLInputElement
function candidate(id = 'missing'): AgentSessionRecoveryCandidate {
  const session = composerSession(id)
  return { ...session, agentSessionId: id, run: session.control.run }
}
const pending = () => recoveryCandidateSession(candidate(), { kind: 'pending', detail: 'Original Run has not been observed. Read or restore the original Session.' })
const row = (id = 'missing') => container.querySelector<HTMLButtonElement>(`.focus-context[data-session-id="${id}"]`)
const columns = () => Object.fromEntries(createFocusProjectionSelector()(useAppStore.getState()).contexts.map(context => [context.id, context.bucket]))
const render = () => act(async () => root.render(<GlobalFocusSurface workspaceOpen={false} />))
function processEvent(overrides: Partial<Extract<RuntimeEvent['event'], { type: 'process-state' }>> = {}, hostId = 'local'): RuntimeEvent {
  const run = candidate().run
  return { type: 'core', hostId, event: { type: 'process-state', agentSessionId: 'missing', run, state: 'interrupted', pid: null,
    evidence: { source: 'run-process', observedAt: Date.now() + 1000, run }, ...overrides } }
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useAppStore.setState(initial, true)
  useAppStore.setState({ loading: false, config: composerConfig, mainSurface: 'agents', sessions: [pending()], recoveryCandidates: [candidate()],
    tabs: {}, layouts: {}, timelines: {}, agentNames: { missing: 'Original retained work' }, scratchTopicSnapshots: {}, runtimeEndpointWarnings: [],
    agentComposerDrafts: { missing: 'Keep my original unsent draft' }, agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } })
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: _hygiene_fixturePath("repo") })
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'repository', icon: null })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([])
  container = document.createElement('div'); input = document.createElement('input'); input.value = 'Original text and selection'
  document.body.append(container, input); input.focus(); input.setSelectionRange(2, 8); root = createClientUiRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); input.remove(); useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
})
it('keeps the original Store recovery projection visible in Recovery instead of confirming disconnection', async () => {
  const before = useAppStore.getState(), recover = vi.spyOn(api.sessions, 'recover'), snapshot = vi.spyOn(api.sessions, 'snapshot')
  await render()
  expect(row()).not.toBeNull()
  expect(row()!.closest('[data-bucket="idle"]')).not.toBeNull()
  expect(row()!.getAttribute('aria-label')).toContain('Run not observed')
  expect(container.querySelector('[aria-label="Disconnected projects"]')).toBeNull()
  expect(row()!.disabled).toBe(false)
  expect(recover).not.toHaveBeenCalled(); expect(snapshot).not.toHaveBeenCalled()
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(document.activeElement).toBe(input); expect([input.selectionStart, input.selectionEnd]).toEqual([2, 8])
})
it('lets a same-Run authoritative interruption replace pending provenance despite the retained candidate and absent reason', async () => {
  await render(); const select = createFocusProjectionSelector(), before = select(useAppStore.getState()), candidates = useAppStore.getState().recoveryCandidates
  expect(before.contexts[0]!.stateLabel).toBe('Run not observed')
  await act(async () => useAppStore.getState().applyEvent(processEvent()))
  expect(useAppStore.getState().recoveryCandidates).toBe(candidates)
  expect(useAppStore.getState().sessions[0]!.interruptionReason).toBeUndefined()
  expect(columns()).toEqual({ missing: 'idle' })
  expect(select(useAppStore.getState()).contexts[0]).toMatchObject({ stateLabel: 'Activity not confirmed', recovery: 'unconfirmed' })
  expect(container.querySelector('[aria-label="Disconnected projects"]')).toBeNull()
  expect(row()!.getAttribute('aria-label')).toContain('Recovery unconfirmed')
  expect(container.querySelector('[data-recovery="unconfirmed"]')?.getAttribute('title')).toContain('was interrupted')
  expect(row()!.querySelector('[data-semantic-icon="status.resume-pending"]')).toBeNull()
})
it('does not let a wrong Host, old Run or older process observation clear the retained projection', async () => {
  await render(); const original = useAppStore.getState().sessions[0]
  const events = [processEvent({}, 'other-host'), processEvent({ run: { runId: 'older-run' } }),
    processEvent({ evidence: { source: 'run-process', observedAt: _reshape_fixtureEpoch(0, 0, 1), run: candidate().run } })]
  for (const event of events) {
    await act(async () => useAppStore.getState().applyEvent(event))
    expect(useAppStore.getState().sessions[0]).toBe(original)
    expect(row()!.getAttribute('aria-label')).toContain('Run not observed')
  }
})
it('uses a canonical snapshot to replace the placeholder and invalidates the original cached label', async () => {
  await render(); const select = createFocusProjectionSelector(); select(useAppStore.getState())
  const confirmed: SessionSnapshot = { ...composerSession('missing'), processState: 'interrupted',
    status: { state: 'disconnected', source: 'run-process', observedAt: Date.now() + 1000 } }
  await act(async () => useAppStore.setState(state => reduceAgentMembershipSnapshot(state, {
    sessions: [confirmed], timelines: { missing: { agentSessionId: 'missing', revision: 1, items: [] } }, recoveryCandidates: []
  })))
  expect(select(useAppStore.getState()).contexts[0]).toMatchObject({ stateLabel: 'Activity not confirmed', recovery: 'unconfirmed' })
  expect(columns()).toEqual({ missing: 'idle' })
})
it('keeps real running connection loss visible, confirmed interrupted tasks visible and recovery errors in Attention', async () => {
  const live: SessionSnapshot = { ...composerSession('healthy'), status: { state: 'disconnected', source: 'run-process', observedAt: _reshape_fixtureEpoch(0, 0, 1) } }
  const lost: SessionSnapshot = { ...composerSession('known-lost'), processState: 'interrupted', interruptionReason: 'daemon_restart',
    status: { state: 'disconnected', source: 'run-process', observedAt: _reshape_fixtureEpoch(0, 0, 1) } }
  const refusedCandidate = candidate('refused')
  const refused = recoveryCandidateSession(refusedCandidate, { kind: 'unavailable', reason: 'native-handle-unavailable',
    agentSessionId: 'refused', previousRun: refusedCandidate.run, evidence: { kind: 'run-missing', observedAt: _reshape_fixtureEpoch(0, 0, 1) } })
  await act(async () => useAppStore.setState({ sessions: [pending(), live, lost, refused] })); await render()
  expect(columns()).toEqual({ missing: 'idle', healthy: 'idle', 'known-lost': 'idle', refused: 'attention' })
  expect(row('healthy')).not.toBeNull(); expect(row('refused')).not.toBeNull()
  expect(row('refused')!.getAttribute('aria-label')).toContain('Failed')
})
it('reopening Focus and unrelated output retain the original input, draft and classification without starting or reading Runs', async () => {
  const snapshot = vi.spyOn(api.sessions, 'snapshot'), recover = vi.spyOn(api.sessions, 'recover')
  await render(); const original = useAppStore.getState(), select = createFocusProjectionSelector(), projected = select(original), card = row()
  const branchReads = vi.mocked(api.workspaces.listBranches).mock.calls.length
  await act(async () => useAppStore.setState({ sessions: original.sessions.map(session => ({ ...session, latestOutputBytes: 2048 })) }))
  expect(select(useAppStore.getState()).contexts).toBe(projected.contexts); expect(row()).toBe(card)
  expect(vi.mocked(api.workspaces.listBranches).mock.calls.length).toBe(branchReads)
  await act(async () => root.render(null)); await render()
  expect(columns()).toEqual({ missing: 'idle' }); expect(row()).not.toBeNull()
  expect(useAppStore.getState().tabs).toBe(original.tabs); expect(useAppStore.getState().layouts).toBe(original.layouts)
  expect(useAppStore.getState().agentComposerDrafts).toBe(original.agentComposerDrafts)
  expect(document.activeElement).toBe(input); expect([input.selectionStart, input.selectionEnd]).toEqual([2, 8])
  expect(snapshot).not.toHaveBeenCalled(); expect(recover).not.toHaveBeenCalled()
})

it('never treats stale starting, working or done facts and an old complete response as current work after interruption', async () => {
  const sessions = (['starting', 'working', 'done'] as const).flatMap(state => [false, true].map(unobserved => ({
    ...composerSession(state + '-' + unobserved), processState: 'interrupted' as const,
    ...(unobserved ? {runUnobserved: true as const} : {}),
    status: {state, source:'native-hook' as const, observedAt:Date.now()},
    semanticStatus: {state:'working' as const,source:'native-hook' as const,observedAt:Date.now(),stateEnteredAt:Date.now()-1000}
  })))
  await act(async () => useAppStore.setState({sessions, timelines:Object.fromEntries(sessions.map(session => [session.id,{
    agentSessionId:session.id,revision:1,items:[{id:'old-answer',agentSessionId:session.id,kind:'assistant_message' as const,status:'complete' as const,source:'native-hook' as const,title:'Old reply',content:'Finished before interruption',createdAt:_reshape_fixtureEpoch(0, 0, 1),updatedAt:_reshape_fixtureEpoch(0, 0, 1)}]
  }]))})); await render()
  for (const session of sessions) {
    expect(columns()[session.id]).toBe('idle')
    const card=row(session.id)!
    expect(card.getAttribute('aria-label')).toContain(session.runUnobserved ? 'Run not observed' : 'Activity not confirmed')
    expect(card.getAttribute('aria-label')).toContain('Recovery unconfirmed')
    expect(card.querySelector('.focus-context__recap')).toBeNull()
  }
})
it('shares retained recovery facts across the board, Focus preview, Space Agents and Mobile without treating execution MRU as Current', async () => {
  const lost:SessionSnapshot={...composerSession('lost'),processState:'interrupted',status:{state:'disconnected',source:'run-process',observedAt:_reshape_fixtureEpoch(0, 0, 1)}}
  await act(async()=>useAppStore.setState({sessions:[pending(),lost],agentFocus:{execution:{sessionId:'lost',history:[]},pmo:{sessionId:null}}}))
  const workspace=composerConfig.workspaces[0]!,snapshot=vi.spyOn(api.sessions,'snapshot'),recover=vi.spyOn(api.sessions,'recover')
  await act(async()=>root.render(<><GlobalFocusSurface workspaceOpen={false}/><FocusNavigationPreview/><WorkspaceAgentsTool workspace={workspace} sessions={useAppStore.getState().sessions} onOpen={()=>{}}/></>))
  const boardCard = container.querySelector('.global-focus-surface button[data-session-id="lost"]')
  expect(boardCard?.getAttribute('aria-label')).toContain('Activity not confirmed · Recovery unconfirmed')
  expect(boardCard?.getAttribute('data-bucket')).toBe('idle')
  const preview = container.querySelector('[data-preview-session="lost"]')
  expect(preview?.textContent).not.toContain('Focused')
  expect(preview?.getAttribute('aria-label')).toContain('Project · Activity not confirmed')
  expect(preview?.textContent).toContain('Recovery unconfirmed')
  expect(preview?.textContent).toContain('Run interrupted · Cause unknown')
  expect(container.querySelector('[data-preview-session="missing"]')?.getAttribute('aria-label')).toContain('Run not observed')
  expect(container.querySelector('[data-preview-count="idle"] b')?.textContent).toBe('2')
  expect(container.querySelector('[data-preview-count="idle"]')?.getAttribute('title')).toContain('Recovery 2')
  const space = container.querySelector('[data-agent-list-workspace="workspace"]')!
  const spaceCard = space.querySelector('button[data-session-id="lost"]')
  expect(spaceCard?.getAttribute('aria-label')).toContain('Activity not confirmed · Recovery unconfirmed')
  expect(spaceCard?.getAttribute('aria-description')).toContain('Run interrupted · Cause unknown')
  expect(space.querySelector('[role="group"][aria-label="Filter Agents by state"]')).not.toBeNull()
  expect(spaceCard?.getAttribute('data-bucket')).toBe('idle')
  const publicRows=readAgentPresentation(useAppStore.getState())
  expect(publicRows.map(r=>[r.agentSessionId,r.group,r.state])).toEqual([['missing','idle','disconnected'],['lost','idle','disconnected']])
  expect(publicRows.find(r=>r.agentSessionId==='lost')!.detail).toContain('Run interrupted')
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBe('lost')
  expect(document.activeElement).toBe(input); expect([input.selectionStart, input.selectionEnd]).toEqual([2, 8])
  expect(snapshot).not.toHaveBeenCalled();expect(recover).not.toHaveBeenCalled()
})
it('closing the original Tab with Keep Session and then stopping its Run does not remove the task or current attention', async () => {
  const session=composerSession('missing'),tab=createWorkbenchTab('original-tab',{kind:'agent',phase:'attached',workspaceId:'workspace',regionId:'original-region',sessionId:session.id})
  vi.stubGlobal('crypto', webcrypto)
  vi.spyOn(api.config, 'get').mockResolvedValue(composerConfig)
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [], recoveryCandidates: [] })
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
  const dispose = await initial.initialize()
  const owner = await connectWorkbenchCloseApiOwner()
  const stop = vi.spyOn(api.sessions, 'stop')
  try {
    useAppStore.setState({ mainSurface: 'agents', activeWorkspaceId: 'workspace', sessions: [session], recoveryCandidates: [],
      tabs: { [tab.id]: tab }, layouts: { workspace: createWorkspaceLayout('original-group', [tab.id]) },
      agentComposerDrafts: { missing: 'Keep my original unsent draft' },
      agentFocus: { execution: { sessionId: session.id, history: [] }, pmo: { sessionId: null } } })
    await useAppStore.getState().retryWorkbenchSave()
    expect((await api.spatial.read())?.graph.tabs.map(item => item.tabId)).toContain(tab.id)
    await render()
    await act(async () => {
      const target = { kind: 'tab-occurrence' as const, displayWorkspaceId: 'workspace', groupId: 'original-group', tabId: tab.id }
      const prepare = vi.spyOn(useAppStore.getState(), 'prepareWorkbenchClose')
      const closed = await useAppStore.getState().closeTab('workspace', 'original-group', tab.id, { keepAgentSessions: true })
      expect(prepare).toHaveBeenCalledExactlyOnceWith({ target, keepAgentSessions: true })
      const approved = await prepare.mock.results[0]!.value
      // Browser preview can apply the exact topology but cannot acknowledge a durable Desktop user document.
      const receipt = await api.workbenchClose.call('space.close.inspect', { operationId: approved.operationId })
      expect(receipt).toMatchObject({ operation: {
        phase: 'settled', diskDurability: 'confirmed', outcome: __AGENTMUX_WEB_PREVIEW__ ? 'unknown' : 'applied',
        clientProjection: { applied: true, removedRegions: ['original-region'], retainedRegions: [],
          save: { layoutApplied: true, clientStateWritten: true, storageFlushRequested: true, diskDurability: __AGENTMUX_WEB_PREVIEW__ ? 'unconfirmed' : 'confirmed' } },
        spatialContribution: { save: { layoutApplied: true, diskDurability: 'confirmed' } }
      } })
      expect(closed).toBe(!__AGENTMUX_WEB_PREVIEW__)
    })
    expect((await api.spatial.read())!.graph.tabs.map(item => item.tabId)).not.toContain(tab.id)
    expect(stop).not.toHaveBeenCalled()
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
    expect(useAppStore.getState().sessions).toMatchObject([{ id: session.id, control: session.control, processState: 'running' }])
    expect(row()).not.toBeNull()
    await act(async () => useAppStore.getState().applyEvent(processEvent({ state: 'exited' })))
    expect(useAppStore.getState().sessions).toMatchObject([{ id: session.id, control: session.control, processState: 'exited' }])
    expect(columns()).toEqual({ missing: 'idle' }); expect(row()).not.toBeNull()
    expect(useAppStore.getState().agentFocus.execution.sessionId).toBe('missing')
    expect(useAppStore.getState().agentComposerDrafts.missing).toBe('Keep my original unsent draft')
  } finally {
    await owner.dispose()
    dispose()
  }
})


it.each(['card', 'list'] as const)('keeps the original Result and a separate pending-resume mark in the %s', async layout => {
  const target = composerSession('result-pending'), observedAt = Date.now() - 60_000
  const continuation = {
    operationId: 'startup-pending', agentSessionId: target.control.agentSessionId, previousRun: target.control.run,
    kind: 'pending', reason: 'idle-window-expired',
    trigger: 'startup', admittedAt: observedAt, observedAt, rechecks: 0,
    evidence: { kind: 'run-ended', state: 'interrupted', observedAt },
    policy: { retryMaxAttempts: 0 }
  } as unknown as NonNullable<typeof target.continuity>
  const session = { ...target, processState: 'interrupted' as const,
    status: { state: 'disconnected' as const, source: 'run-process' as const, observedAt, detail: 'The Runtime restarted and interrupted this Run.' },
    semanticStatus: { state: 'done' as const, source: 'native-transcript' as const, observedAt }, continuity: continuation }
  const timeline = {
    agentSessionId: target.control.agentSessionId, sourceHostId: target.control.hostId, updatedAt: observedAt, revision: 1,
    items: [{ id: 'result', agentSessionId: target.id, kind: 'assistant_message', status: 'complete', source: 'native-hook',
      title: 'Original result', content: 'The original result is still here.', createdAt: observedAt, updatedAt: observedAt }]
  } as const
  const state = { ...useAppStore.getState(), sessions: [session], timelines: { [target.id]: timeline } }
  const project = createFocusProjectionSelector()
  const choose = vi.fn()
  const context = project(state).contexts[0]!
  expect(context).toMatchObject({ bucket: 'results', stateLabel: 'Result', recovery: 'pending' })
  expect(focusMatchesState(context, ['recovery'])).toBe(true)
  await act(async () => root.render(<FocusContextRow context={context} selected={false} onSelect={choose} list={layout === 'list'} />))
  expect(container.querySelector('[data-focus-state-icon="results"]')).not.toBeNull()
  const mark = container.querySelector('[data-recovery="pending"]')!
  const route = container.querySelector<HTMLButtonElement>(layout === 'list' ? 'button[data-session-id]' : '.focus-context__recovery-route')!
  const glyph = mark.querySelector('[data-semantic-icon="status.resume-pending"]')
  expect(glyph).not.toBeNull()
  expect(glyph?.closest('[data-icon-animation]')).toBeNull()
  expect(mark.textContent).toBe('')
  expect(route.getAttribute('aria-label')).toContain('Pending resume')
  expect(route.getAttribute('aria-description')).toContain('confirmed idle window has expired')
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
  await act(async () => {
    mark.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 325))
  })
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('Pending resume')
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('confirmed idle window has expired')
  await act(async () => route.click())
  expect(choose).toHaveBeenCalledWith(target.id, expect.anything())
  const updated = project({ ...state, sessions: [{ ...session, continuity: { ...continuation, kind: 'starting' } }] }).contexts[0]!
  expect(updated).toMatchObject({ bucket: 'results', stateLabel: 'Result', recovery: 'restoring' })
  await act(async () => root.render(<FocusContextRow context={updated} selected={false} onSelect={choose} list={layout === 'list'} />))
  expect(container.querySelector('[data-recovery="restoring"]')).not.toBeNull()
  expect(container.querySelector('[data-semantic-icon="status.resume-pending"]')).toBeNull()
})
