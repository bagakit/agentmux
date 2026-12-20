// @vitest-environment happy-dom
import { createRequire } from 'node:module'
import { act, useMemo } from 'react'
import type { StateCreator } from 'zustand'
import type { Editor } from '@tiptap/core'
import { createWorkspaceLayout } from '@agentmux/layout'
import { WorkspaceWorkbench } from '../src/renderer/src/components/WorkspaceWorkbench'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { conversationRevision } from '@agentmux/core/conversation'
import { applyAgentTimelineMutation } from '@agentmux/core/timeline'
import { questionReplyKey } from '@agentmux/client-ui/conversation-question-reply'
import { expect, it, vi } from 'vitest'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { DesktopClientUiProvider } from '../src/renderer/src/components/DesktopClientUiProvider'
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import type { DesktopQuestionReplyAttempt } from '../src/renderer/src/lib/conversation-question-intent'
import { api } from '../src/renderer/src/lib/api'
import { rendererPerformance } from '../src/renderer/src/lib/renderer-performance'
import { useMoteConversationOwner } from '../src/renderer/src/lib/mote-conversation-identity'
import { useObservedAppStore } from '../src/renderer/src/lib/use-observed-app-store'
import { useAppStore } from '../src/renderer/src/store'
import type { SessionSnapshot } from '../src/shared/contracts'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { questionRefusalEvent } from './helpers/question-refusal-fixture'
import { promptCarrierUnknown } from './helpers/prompt-carrier-receipt'
import { defaultTab, installNativePopover, scratchWorkspace, seedMoteWorkface } from './fixtures/mote-workface'

// Observe the Store API before Zustand binds its hook. The actual initializer,
// middleware, subscriptions and React snapshot comparison all stay in place.
const publications = vi.hoisted(() => ({ callbacks: 0, reads: 0 }))
vi.mock('zustand', async importOriginal => {
  const actual = await importOriginal<typeof import('zustand')>()
  function observed<T>(initialize: StateCreator<T>) {
    return actual.create<T>((set, get, store) => {
      const initial = initialize(set, get, store)
      if (initial && typeof initial === 'object' && 'agentComposerDrafts' in initial) {
        const { subscribe, getState } = store
        store.subscribe = listener => subscribe((...args) => { publications.callbacks++; listener(...args) })
        store.getState = () => { publications.reads++; return getState() }
      }
      return initial
    })
  }
  return { ...actual, create: <T,>(initialize?: StateCreator<T>) => initialize ? observed(initialize) : observed }
})

vi.mock('react-resizable-panels', () => createRequire(import.meta.url)('../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.cjs.js'))
// Only replace the platform terminal. Pane, mailbox and rich editor use the production components.
vi.mock('../src/renderer/src/components/TerminalView', () => ({
  TerminalView: ({ session }: { session: SessionSnapshot }) => <div data-run={session.control.run.runId} data-active-at={session.updatedAt} />
}))

const dom = composerDOM({ agentInformation: true }), session = composerSession(), origin = { workspaceId: 'workspace' }
const other = composerSession('other-agent')
const show = (visible: boolean, revision = 0) => dom.render(<div data-parent-revision={revision}>
  <SessionPane sessionId={session.id} surfaceKind="agent" visible={visible} linkOrigin={origin} interactiveResize={false} />
</div>)

function TimelineRevision({ id }: { id: string }) {
  const scope = useMemo(() => ({ sessionIds: [id], navigation: false, timeline: true }), [id])
  const revision = useObservedAppStore('composer', true, scope, state => state.timelines[id]?.revision)
  return <span data-session-timeline={id}>{revision}</span>
}

function coreSnapshot() {
  return { kind: 'agent' as const, agentSessionId: session.id, hostId: session.hostId,
    workspacePath: session.workspacePath, run: session.control.run, providerId: session.providerId, executorId: session.executorId,
    retiredRuns: [], createdAt: session.createdAt, updatedAt: session.updatedAt,
    nativeHandle: { kind: 'provider' as const, providerId: session.providerId, sessionId: 'original-native' } }
}

function observe(target: typeof session, observedAt: number, state: 'working' | 'done' = 'working') {
  useAppStore.getState().applyEvent({ type: 'core', hostId: target.hostId, event: {
    type: 'agent-status', agentSessionId: target.id, state,
    evidence: { source: 'native-hook', observedAt, run: target.control.run }
  } })
}

it('keeps global subscriptions constant as unrelated hidden Agent workfaces accumulate', async ({ task }) => {
  const retained = Array.from({ length: 8 }, (_, index) => composerSession(`retained-${index}`))
  useAppStore.setState({ sessions: [session, ...retained] })
  const start = Date.now()
  observe(session, start)
  // Keep history availability and the draft transition the same at every scale.
  useAppStore.getState().recordAgentComposerHistory(session.id, 'Earlier prompt')
  async function measure(count: number) {
    const showRows = (visible: boolean) => dom.render(<>
      {[session, ...retained.slice(0, count)].map(row => <DesktopClientUiProvider key={row.id} document={document}>
        <section data-workbench-region-id={row.id} inert={row !== session && !visible}>
          <SessionPane sessionId={row.id} surfaceKind="agent" visible={row === session || visible}
            linkOrigin={origin} interactiveResize={false} />
        </section>
      </DesktopClientUiProvider>)}
    </>)
    await showRows(true)
    await showRows(false)
    await act(async () => useAppStore.getState().setAgentComposerDraft(session.id, 'Draft'))
    expect(dom.container.querySelectorAll('.tiptap')).toHaveLength(count + 1)
    publications.callbacks = publications.reads = 0
    await act(async () => observe(session, start + count + 1))
    const status = { ...publications }
    expect(useAppStore.getState().sessions[0]?.status.observedAt).toBe(start + count + 1)
    publications.callbacks = publications.reads = 0
    await act(async () => useAppStore.getState().setAgentComposerDraft(session.id, `Draft ${count}`))
    expect(dom.editorText()).toBe(`Draft ${count}`)
    const draft = { ...publications }
    publications.callbacks = publications.reads = 0
    await act(async () => useAppStore.getState().recordAgentComposerHistory(session.id, `Accepted ${count}`))
    return { statusCallbacks: status.callbacks, statusReads: status.reads, draftCallbacks: draft.callbacks,
      draftReads: draft.reads, historyReads: publications.reads }
  }
  const base = await measure(0), one = await measure(1), many = await measure(retained.length)
  Object.assign(task.meta, { benchmark: { 'hidden-0': base, 'hidden-1': one, 'hidden-8': many } })
  for (const metric of Object.values(base)) expect(metric).toBeGreaterThan(0)
  expect({ one, many }).toEqual({ one: base, many: base })
})

it('keeps Store notifications bounded through the original tab strip', async ({ task }) => {
  const sessions = [session, ...Array.from({ length: 11 }, (_, index) => composerSession(`peer-${index}`))]
  const tabs = sessions.map(row => createWorkbenchTab(`tab-${row.id}`, {
    kind: 'agent', phase: 'attached', workspaceId: 'workspace', regionId: `region-${row.id}`, sessionId: row.id
  }))
  useAppStore.setState({ sessions, loading: false, activeWorkspaceId: 'workspace', mainSurface: 'workbench' })
  const start = Date.now()
  observe(session, start)
  async function measure(count: number) {
    const group = tabs.slice(0, count)
    await act(async () => useAppStore.setState({
      tabs: Object.fromEntries(group.map(tab => [tab.id, tab])),
      layouts: { workspace: createWorkspaceLayout('group', group.map(tab => tab.id)) }
    }))
    await dom.render(<WorkspaceWorkbench workspaceId="workspace" visible />)
    expect(dom.container.querySelectorAll('button[data-workbench-tab-id]')).toHaveLength(count)
    await act(async () => observe(session, start + count * 2))
    publications.callbacks = publications.reads = 0
    await act(async () => useAppStore.getState().setAgentComposerDraft(session.id, `Draft ${count}`))
    const draft = { ...publications }
    expect(dom.editorText()).toBe(`Draft ${count}`)
    publications.callbacks = publications.reads = 0
    await act(async () => observe(session, start + count * 2 + 1))
    const status = { ...publications }
    expect(useAppStore.getState().sessions[0]?.status.observedAt).toBe(start + count * 2 + 1)
    return { statusCallbacks: status.callbacks, statusReads: status.reads,
      draftCallbacks: draft.callbacks, draftReads: draft.reads }
  }
  const one = await measure(1), many = await measure(tabs.length)
  Object.assign(task.meta, { benchmark: { 'strip-1': one, 'strip-12': many } })
  for (const metric of Object.values(one)) expect(metric).toBeGreaterThan(0)
  expect(many).toEqual(one)
})

it('keeps unchanged hidden Session trees on a fresh workbench snapshot, including a concurrent Run removal', async ({ task }) => {
  const peers = Array.from({ length: 8 }, (_, index) => composerSession(`peer-${index}`))
  const sessions = [session, ...peers]
  const tabs = sessions.map(row => createWorkbenchTab(`tab-${row.id}`, {
    kind: 'agent', phase: 'attached', workspaceId: 'workspace', regionId: `region-${row.id}`, sessionId: row.id
  }))
  useAppStore.setState({ sessions, loading: false, activeWorkspaceId: 'workspace', mainSurface: 'survey',
    tabs: Object.fromEntries(tabs.map(tab => [tab.id, tab])),
    layouts: { workspace: createWorkspaceLayout('group', tabs.map(tab => tab.id)) } })
  const render = (visible: boolean) => dom.render(<WorkspaceWorkbench workspaceId="workspace" visible={visible} />)
  await render(false)
  const owner = peers[0]!
  const original = dom.container.querySelector(`[data-run="${owner.control.run.runId}"]`)
  expect(original).not.toBeNull()
  const before = rendererPerformance.snapshot().consumers
  await act(async () => {
    const run = session.control.run
    useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId,
      event: { type: 'run-removed', agentSessionId: session.id, run, evidence: { source: 'user', observedAt: Date.now(), run } } })
    useAppStore.setState(state => ({ tabs: structuredClone(state.tabs), layouts: structuredClone(state.layouts) }))
  })
  const after = rendererPerformance.snapshot().consumers
  const counts = { panels: after.sessionPane.hidden.commits - before.sessionPane.hidden.commits,
    composers: after.composer.hidden.commits - before.composer.hidden.commits }
  Object.assign(task.meta, { benchmark: { retained: peers.length, ...counts } })
  expect(useAppStore.getState().tabs[tabs[0]!.id]).toBeUndefined()
  expect(counts).toEqual({ panels: 0, composers: 0 })
  expect(dom.container.querySelector(`[data-run="${owner.control.run.runId}"]`)).toBe(original)

  // A genuine replacement at the same address must reach the retained tree.
  const replacement = composerSession('replacement')
  const tab = tabs[1]!, region = tab.regions[tab.titleRegionId]!
  if (region.kind !== 'agent') throw new Error('Expected original Agent Region')
  await act(async () => useAppStore.setState(state => ({
    sessions: [...state.sessions, replacement],
    tabs: { ...state.tabs, [tab.id]: { ...tab, regions: { [region.regionId]: { ...region, sessionId: replacement.id } } } }
  })))
  await render(true)
  expect(dom.container.querySelector(`[data-run="${replacement.control.run.runId}"]`)).not.toBeNull()
  expect(dom.container.querySelector(`[data-run="${owner.control.run.runId}"]`)).toBeNull()
})

it('re-reads the original Mote on reveal and follows later icon changes', async () => {
  seedMoteWorkface()
  function Owner({ visible }: { visible: boolean }) {
    const owner = useMoteConversationOwner(scratchWorkspace.id, defaultTab.id, visible)
    return <output data-key={owner?.objectKey}>{owner?.name} {typeof owner?.icon === 'string' && owner.icon}</output>
  }
  await dom.render(<Owner visible />)
  const output = dom.container.querySelector('output')!
  const key = output.dataset.key!
  expect(key).toBeTruthy()
  await dom.render(<Owner visible={false} />)
  await act(async () => useAppStore.setState({ spaceObjectIcons: { [key]: 'brain' } }))
  expect(output.textContent?.trim()).toBe('')
  await dom.render(<Owner visible />)
  expect(output.textContent).toContain('Mote brain')
  await act(async () => useAppStore.setState({ spaceObjectIcons: {} }))
  expect(output.textContent?.trim()).toBe('Mote')
})

function capture(sequence: number, observedAt: number) {
  const item = {
    id: `capture-${sequence}`, agentSessionId: session.id,
    kind: sequence === 1 ? 'user_message' as const : 'assistant_message' as const,
    source: 'native-hook' as const, status: 'complete' as const, title: 'Captured input',
    content: sequence === 1 ? 'Plan weekend trip' : 'A recorded reply', createdAt: sequence + 1, updatedAt: sequence + 1
  }
  const mutation = { type: 'append' as const, agentSessionId: session.id, item }
  const [normalized] = applyAgentTimelineMutation([], mutation)
  useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: {
    type: 'agent-timeline', agentSessionId: session.id, sourceHostId: session.hostId, revision: sequence, mutation,
    stream: { epoch: 'presentation-source', origin: 'beginning', sequence, revision: sequence, gaps: [] },
    position: { id: item.id, firstSequence: sequence, sequence, revision: conversationRevision(normalized) },
    evidence: { source: 'native-hook', observedAt, run: session.control.run }
  } })
}

it.each(['unchanged', 'advancing'] as const)('the mounted hidden pane and composer skip captured presentation on an %s activity clock', async clock => {
  useAppStore.setState({ timelines: {}, viewModes: { [session.id]: 'terminal' } })
  await show(true)
  const element = dom.container.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!
  const terminal = dom.container.querySelector<HTMLElement>('[data-run]')!
  expect(element.editor).toBeDefined()
  await act(async () => { element.editor.commands.setTextSelection({ from: 3, to: 6 }) })
  await show(false)
  const before = rendererPerformance.snapshot().consumers
  for (let sequence = 1; sequence <= 10; sequence++) {
    await act(async () => capture(sequence, clock === 'advancing' ? sequence + 1 : session.updatedAt))
  }
  const after = rendererPerformance.snapshot().consumers
  expect(useAppStore.getState().timelines[session.id]?.items).toHaveLength(10)
  const observedAt = clock === 'advancing' ? 11 : session.updatedAt
  expect(useAppStore.getState().sessions[0]?.updatedAt).toBe(observedAt)
  const counts = {
    paneChecks: after.sessionPane.hidden.checks - before.sessionPane.hidden.checks,
    paneCommits: after.sessionPane.hidden.commits - before.sessionPane.hidden.commits,
    composerChecks: after.composer.hidden.checks - before.composer.hidden.checks,
    composerCommits: after.composer.hidden.commits - before.composer.hidden.commits
  }
  console.log(JSON.stringify({ clock, events: 10, ...counts }))
  expect(counts).toEqual({ paneChecks: 0, paneCommits: 0, composerChecks: 0, composerCommits: 0 })
  await show(true)
  expect(dom.container.querySelector('.tiptap')).toBe(element)
  expect(dom.container.querySelector('[data-run]')).toBe(terminal)
  expect(terminal.dataset).toMatchObject({ run: session.control.run.runId, activeAt: String(observedAt) })
  expect(element.editor.state.selection).toMatchObject({ from: 3, to: 6 })
  expect(element.textContent).toBe('Keep my draft')
  expect(dom.container.textContent).toContain('Plan weekend trip')
  await act(async () => capture(11, 12))
  expect(terminal.dataset.activeAt).toBe('12')
})

it.each([1, 64])('routes one captured Timeline update past %i unrelated mounted subscribers', async count => {
  let unrelatedReads = 0
  useAppStore.setState({ timelines: new Proxy({}, {
    get(target, key, receiver) {
      if (typeof key === 'string' && key.startsWith('unrelated-')) unrelatedReads++
      return Reflect.get(target, key, receiver)
    }
  }) })
  await dom.render(<>
    <TimelineRevision id={session.id} />
    {Array.from({ length: count }, (_, index) => <TimelineRevision key={index} id={`unrelated-${index}`} />)}
  </>)
  const original = dom.container.querySelector(`[data-session-timeline="${session.id}"]`)
  unrelatedReads = 0
  await act(async () => capture(1, session.updatedAt))
  expect(original?.textContent).toBe('1')
  expect(unrelatedReads).toBe(0)

  // A full authority update has no exact patch and must still notify the affected readers.
  const timeline = useAppStore.getState().timelines[session.id]!
  await act(async () => useAppStore.setState({ timelines: { 'unrelated-0': { ...timeline, agentSessionId: 'unrelated-0' } } }))
  expect(original?.textContent).toBe('')
  expect(dom.container.querySelector('[data-session-timeline="unrelated-0"]')?.textContent).toBe('1')
})

it('keeps the original hidden workface through full Core snapshots whose only change is freshness', async () => {
  const snapshot = { ...coreSnapshot(),
    contextWindowUsage: { usedTokens: 100, capacityTokens: 1000, observedAt: 1 } }
  const apply = (observed: Omit<typeof snapshot, 'contextWindowUsage'> & { contextWindowUsage?: typeof snapshot.contextWindowUsage }) =>
    useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId,
      event: { type: 'agent-session', session: structuredClone(observed) } })
  await act(async () => apply({ ...snapshot, updatedAt: 2 }))
  await show(true)
  const editor = dom.container.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!
  const terminal = dom.container.querySelector<HTMLElement>('[data-run]')!
  await act(async () => { editor.editor.commands.setTextSelection({ from: 3, to: 6 }) })
  await show(false)
  const current = useAppStore.getState().sessions.find(row => row.id === session.id)!
  const before = rendererPerformance.snapshot().consumers
  for (let updatedAt = 3; updatedAt <= 16; updatedAt++) await act(async () => apply({ ...snapshot, updatedAt }))
  const after = rendererPerformance.snapshot().consumers
  expect(after.sessionPane.hidden).toEqual(before.sessionPane.hidden)
  expect(after.composer.hidden).toEqual(before.composer.hidden)
  const retained = () => useAppStore.getState().sessions.find(row => row.id === session.id)
  expect(retained()).toMatchObject({ agentSessionUpdatedAt: 16, updatedAt: 16 })
  expect(retained()?.control).toBe(current.control)
  await show(true)
  expect(dom.container.querySelector('.tiptap')).toBe(editor)
  expect(dom.container.querySelector('[data-run]')).toBe(terminal)
  expect(terminal.dataset).toMatchObject({ run: session.control.run.runId, activeAt: '16' })
  expect(editor.editor.state.selection).toMatchObject({ from: 3, to: 6 })
  expect(dom.draft()).toBe('Keep my draft')
  const contextUsed = () => dom.container.querySelector('.composer__context')?.textContent
  expect(contextUsed()).toContain('10%')

  await act(async () => apply({ ...snapshot, updatedAt: 16, contextWindowUsage: { ...snapshot.contextWindowUsage, usedTokens: 200 } }))
  expect(retained()).toMatchObject({ contextWindowUsage: { usedTokens: 200 } })
  expect(contextUsed()).toContain('20%')
  const { contextWindowUsage: _removed, ...withoutUsage } = snapshot
  await act(async () => apply({ ...withoutUsage, updatedAt: 16 }))
  expect(retained()).not.toHaveProperty('contextWindowUsage')
  expect(contextUsed()).toContain('—')
  expect(retained()?.control).toBe(current.control)
  await act(async () => apply({ ...snapshot, updatedAt: 15 }))
  expect(retained()).not.toHaveProperty('contextWindowUsage')
  expect(contextUsed()).toContain('—')
  expect(dom.draft()).toBe('Keep my draft')
})

it.for(['nativeInformation', 'nativeTurnModel'] as const)('defers %s only for the hidden presentation of a shared Agent', async (field, { task }) => {
  const snapshot = coreSnapshot(), nativeSessionId = snapshot.nativeHandle.sessionId
  const publish = (updatedAt: number, id?: string, inputEpoch?: string) => act(async () => {
    const observation = !id ? {} : field === 'nativeTurnModel'
      ? { nativeTurnModel: { nativeSessionId, nativeTurnId: 'original-turn', id } }
      : { nativeInformation: { nativeSessionId, sourceId: 'original-source', observedAt: updatedAt,
        model: { id, scope: 'session' as const }, issues: [] } }
    useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: {
      type: 'agent-session', session: { ...snapshot, updatedAt, ...observation, ...(inputEpoch ? { inputEpoch } : {}) }
    } })
  })
  const scene = (visible: boolean) => dom.render(<>
    <section hidden={!visible}><SessionPane sessionId={session.id} surfaceKind="agent" visible={visible}
      linkOrigin={origin} interactiveResize={false} /></section>
    <aside><AgentSessionComposer sessionId={session.id} /></aside>
  </>)
  const model = (surface: string) => dom.container.querySelector(`${surface} .composer-model-picker`)?.textContent
  await publish(2, 'first-model')
  await scene(true)
  const editor = dom.container.querySelector<HTMLElement & { editor: Editor }>('section .tiptap')!
  await act(async () => { editor.editor.commands.setTextSelection({ from: 3, to: 6 }) })
  expect(model('section')).toContain('first-model')
  await scene(false)
  const before = rendererPerformance.snapshot().consumers
  await publish(3)
  expect(model('aside')).toContain('Model —')
  await publish(4, 'second-model')
  expect(model('aside')).toContain('second-model')
  await publish(5, 'latest-model')
  expect(model('aside')).toContain('latest-model')
  const after = rendererPerformance.snapshot().consumers
  expect(after.composer.visible.commits).toBeGreaterThan(before.composer.visible.commits)
  expect(after.composer.hidden).toEqual(before.composer.hidden)
  expect(after.sessionPane.hidden).toEqual(before.sessionPane.hidden)
  await scene(true)
  expect(model('section')).toContain('latest-model')
  expect(dom.container.querySelector('section .tiptap')).toBe(editor)
  expect(editor.editor.state.selection).toMatchObject({ from: 3, to: 6 })
  expect(dom.draft()).toBe('Keep my draft')
  await scene(false)
  const hidden = rendererPerformance.snapshot().consumers.composer.hidden
  await publish(6, undefined, 'fresh-epoch')
  expect(useAppStore.getState().sessions[0]).toMatchObject({ inputEpoch: 'fresh-epoch' })
  expect(rendererPerformance.snapshot().consumers.composer.hidden.commits).toBeGreaterThan(hidden.commits)
  await scene(true)
  expect(model('section')).toContain('Model —')
  Object.assign(task.meta, { benchmark: { [field]: { updates: 3, checks: after.composer.hidden.checks - before.composer.hidden.checks,
    commits: after.composer.hidden.commits - before.composer.hidden.commits } } })
})

it('delivers a new input epoch when an empty activity field disappears in the same update', async () => {
  const publish = (updatedAt: number, inputEpoch?: string) => act(async () =>
    useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: {
      type: 'agent-session', session: { ...coreSnapshot(), updatedAt, ...(inputEpoch ? { inputEpoch } : {}) }
    } }))
  await publish(2)
  const original = useAppStore.getState().sessions[0]!
  if (original.kind !== 'agent') throw new Error('Expected an Agent')
  useAppStore.setState({ sessions: [{ ...original, currentActivity: undefined }] })
  await show(false)
  const before = rendererPerformance.snapshot().consumers
  await publish(3, 'next-input')
  expect(useAppStore.getState().sessions[0]).toMatchObject({ inputEpoch: 'next-input' })
  expect(useAppStore.getState().sessions[0]).not.toHaveProperty('currentActivity')
  const after = rendererPerformance.snapshot().consumers
  expect(after.composer.hidden.commits).toBeGreaterThan(before.composer.hidden.commits)
  expect(after.sessionPane.hidden.commits).toBeGreaterThan(before.sessionPane.hidden.commits)
})

it('checks local name metadata only when the retained Session Pane and Composer can present it', async () => {
  await show(true)
  const editor = dom.container.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!
  const terminal = dom.container.querySelector('[data-run]')
  await act(async () => { editor.editor.commands.setTextSelection({ from: 3, to: 6 }) })
  await show(false)
  const before = rendererPerformance.snapshot().consumers
  await act(async () => useAppStore.setState(state => ({ agentNames: { ...state.agentNames, [session.id]: 'Current original name' } })))
  const after = rendererPerformance.snapshot().consumers
  expect(after.sessionPane.hidden).toEqual(before.sessionPane.hidden)
  expect(after.composer.hidden).toEqual(before.composer.hidden)
  await show(true)
  expect(dom.container.textContent).toContain('Current original name')
  expect(dom.container.querySelector('.tiptap')).toBe(editor)
  expect(dom.container.querySelector('[data-run]')).toBe(terminal)
  expect(editor.editor.state.selection).toMatchObject({ from: 3, to: 6 })
  expect(dom.draft()).toBe('Keep my draft')
})

it.each(['original status clock', 'another Session status clock', 'parent refresh'] as const)('keeps the mounted Composer stable through %s updates', async source => {
  const started = Date.now()
  useAppStore.setState({ sessions: [session, other], viewModes: { [session.id]: 'terminal' }, timelines: {} })
  observe(session, started)
  observe(other, started)
  await show(true)
  const editor = dom.container.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!
  const terminal = dom.container.querySelector<HTMLElement>('[data-run]')!
  await act(async () => { editor.editor.commands.setTextSelection({ from: 3, to: 6 }) })
  const transactions = vi.fn()
  editor.editor.on('transaction', transactions)
  const update = async (visible: boolean, sequence: number) => {
    if (source === 'parent refresh') await show(visible, sequence)
    else await act(async () => observe(source === 'original status clock' ? session : other, started + sequence))
  }
  const assertWorkface = () => {
    expect(dom.container.querySelector('.tiptap')).toBe(editor)
    expect(dom.container.querySelector('[data-run]')).toBe(terminal)
    expect(terminal.dataset.run).toBe(session.control.run.runId)
    expect(editor.editor.state.selection).toMatchObject({ from: 3, to: 6 })
    expect(editor.textContent).toBe('Keep my draft')
  }
  const beforeVisible = rendererPerformance.snapshot().consumers.composer.visible.commits
  for (let sequence = 1; sequence <= 10; sequence++) await update(true, sequence)
  const visibleCommits = rendererPerformance.snapshot().consumers.composer.visible.commits - beforeVisible
  expect(transactions).not.toHaveBeenCalled()
  assertWorkface()

  await show(false)
  const before = rendererPerformance.snapshot().consumers.composer.hidden.commits
  for (let sequence = 11; sequence <= 20; sequence++) await update(false, sequence)
  const commits = rendererPerformance.snapshot().consumers.composer.hidden.commits - before
  expect(useAppStore.getState().sessions.map(item => item.status.observedAt)).toEqual([
    started + (source === 'original status clock' ? 20 : 0), started + (source === 'another Session status clock' ? 20 : 0)
  ])
  if (source === 'parent refresh') expect(dom.container.querySelector('[data-parent-revision]')?.getAttribute('data-parent-revision')).toBe('20')
  expect({ hidden: commits, visible: visibleCommits }).toEqual({ hidden: 0, visible: 0 })
  await show(true)
  assertWorkface()
})

it('updates the open Agent status details without committing the Composer', async () => {
  const now = Math.floor(Date.now() / 1000) * 1000
  const publish = (observedAt: number) => {
    useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: { type: 'agent-session', session: {
      ...coreSnapshot(), updatedAt: observedAt, semanticStatus: { state: 'working', source: 'native-hook', observedAt }
    } } })
    observe(session, observedAt)
  }
  publish(now - 1000)
  await show(true)
  const editor = dom.container.querySelector('.tiptap')
  await dom.click('.composer-agent-identity button')
  const testedDetails = () => document.querySelector('.agent-state-face__facts')
  const details = testedDetails()
  expect(details?.textContent).toContain(new Date(now - 1000).toLocaleString())
  const before = rendererPerformance.snapshot().consumers.composer.visible.commits
  await act(async () => publish(now))
  expect(testedDetails()).toBe(details)
  expect(details?.textContent).toContain(new Date(now).toLocaleString())
  expect(rendererPerformance.snapshot().consumers.composer.visible.commits).toBe(before)
  expect(dom.container.querySelector('.tiptap')).toBe(editor)
})

it.for(['agent-status', 'agent-session', 'paired Hook'] as const)('defers %s working details without a turn ID until the original Composer is revealed', async (type, { task }) => {
  const started = Date.now()
  async function publish(sequence: number, bindingSource: 'native-hook' | 'process-witness' = 'native-hook') {
    const observedAt = started + sequence, detail = `Working observation ${sequence}`
    if (type !== 'agent-session') await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: {
      type: 'agent-status', agentSessionId: session.id, state: 'working', detail,
      evidence: { source: 'native-hook', observedAt, run: session.control.run }
    } }))
    if (type !== 'agent-status') await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: {
      type: 'agent-session', session: { ...coreSnapshot(), updatedAt: observedAt,
        retainedTaskActivityAt: observedAt, taskHistoryRunId: session.control.run.runId,
        ...(type === 'paired Hook' ? { nativeBinding: { source: bindingSource, run: session.control.run, observedAt } } : {}),
        semanticStatus: { state: 'working', source: 'native-hook', observedAt, detail } }
    } }))
  }
  await publish(0)
  await show(true)
  const editor = dom.container.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!
  await act(async () => { editor.editor.commands.setTextSelection({ from: 3, to: 6 }) })
  await show(false)
  const before = rendererPerformance.snapshot().consumers
  const updates = 10
  for (let sequence = 1; sequence <= updates; sequence++) await publish(sequence)
  const after = rendererPerformance.snapshot().consumers
  const latest = `Working observation ${updates}`
  if (type !== 'agent-status') expect(useAppStore.getState().sessions[0]).toMatchObject({
    retainedTaskActivityAt: started + updates, taskHistoryRunId: session.control.run.runId
  })
  expect(useAppStore.getState().sessions[0]?.status.detail).toBe(latest)
  expect(dom.container.querySelector('[aria-label="Interrupt the current turn"]')).toBeTruthy()
  await show(true)
  expect(dom.container.querySelector('.tiptap')).toBe(editor)
  expect(editor.editor.state.selection).toMatchObject({ from: 3, to: 6 })
  expect(dom.draft()).toBe('Keep my draft')
  await dom.click('.composer-agent-identity button')
  expect(document.querySelector('.agent-state-face__facts')?.textContent).toContain(latest)
  const delta = {
    checks: after.composer.hidden.checks - before.composer.hidden.checks,
    changes: after.composer.hidden.changes - before.composer.hidden.changes,
    commits: after.composer.hidden.commits - before.composer.hidden.commits,
    paneChecks: after.sessionPane.hidden.checks - before.sessionPane.hidden.checks,
    paneCommits: after.sessionPane.hidden.commits - before.sessionPane.hidden.commits
  }
  expect(delta).toEqual({ checks: 0, changes: 0, commits: 0, paneChecks: 0, paneCommits: 0 })
  if (type === 'paired Hook') {
    expect(useAppStore.getState().sessions[0]).toMatchObject({ nativeBinding: { observedAt: started + updates } })
    await show(false)
    const hidden = rendererPerformance.snapshot().consumers.composer.hidden.commits
    await publish(updates, 'process-witness')
    expect(rendererPerformance.snapshot().consumers.composer.hidden.commits).toBeGreaterThan(hidden)
    expect(useAppStore.getState().sessions[0]).toMatchObject({ nativeBinding: { source: 'process-witness' } })
    const changedSource = rendererPerformance.snapshot().consumers.composer.hidden.commits
    const run = { runId: 'replacement-run' }, observedAt = started + updates + 1
    await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: {
      type: 'agent-session', session: { ...coreSnapshot(), run, retiredRuns: [session.control.run], updatedAt: observedAt,
        nativeBinding: { source: 'process-witness', run, observedAt },
        semanticStatus: { state: 'working', source: 'native-hook', observedAt, detail: latest } }
    } }))
    expect(rendererPerformance.snapshot().consumers.composer.hidden.commits).toBeGreaterThan(changedSource)
    expect(dom.container.querySelector('[data-run]')?.getAttribute('data-run')).toBe(run.runId)
    expect(dom.container.querySelector('.tiptap')).toBe(editor)
    expect(dom.draft()).toBe('Keep my draft')
  }
  Object.assign(task.meta, { benchmark: { [type]: { updates, ...delta } } })
})

it('updates the original Composer control when Agent status changes', async () => {
  const started = Date.now()
  observe(session, started)
  await show(true)
  const editor = dom.container.querySelector('.tiptap')
  const interrupt = '[aria-label="Interrupt the current turn"]'
  expect(dom.container.querySelector(interrupt)).toBeTruthy()
  await show(false)
  const before = rendererPerformance.snapshot().consumers.composer.hidden.commits
  await act(async () => observe(session, started + 1, 'done'))
  expect(rendererPerformance.snapshot().consumers.composer.hidden.commits).toBeGreaterThan(before)
  expect(dom.container.querySelector(interrupt)).toBeNull()
  await show(true)
  expect(dom.container.querySelector('.tiptap')).toBe(editor)
  expect(dom.container.querySelector('[aria-label="Send"]')).toBeTruthy()
})

it('sends through the real Store with the mounted Composer’s original pending request route', async () => {
  const original: typeof session = { ...session, inputEpoch: 'original-epoch',
    nativeHandle: { kind: 'provider', providerId: session.providerId, sessionId: 'original-native' },
    capabilities: { ...session.capabilities, nativeConversationInput: { managedRuns: true, interactionQueue: true, idleQueue: false } },
    pendingInteraction: { kind: 'permission', id: 'original-permission', agentSessionId: session.id, title: 'Original permission',
      options: [{ id: 'allow', kind: 'allow-once', label: 'Allow' }],
      evidence: { source: 'native-hook', observedAt: 1, run: session.control.run } } }
  useAppStore.setState({ sessions: [original] })
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue()
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (_control, _text, operationId, binding) => {
    if (!operationId || !binding) throw new Error('Original input binding is missing')
    return promptCarrierUnknown(original.id, binding.expectedRun.runId, operationId)
  })
  await show(true)
  await dom.click('[aria-label="Send to the Agent’s message queue"]')
  await act(async () => { await useAppStore.getState().flushAgentSteerQueue(original.id) })
  const [entry] = useAppStore.getState().agentSteerQueues[original.id] ?? []
  expect(entry).toMatchObject({ text: 'Keep my draft', inputReceipt: { status: 'unknown' } })
  expect(inspect).not.toHaveBeenCalled()
  expect(submit).toHaveBeenCalledOnce()
  expect(submit.mock.calls[0]?.slice(0, 4)).toEqual([original.control, 'Keep my draft', entry!.operationId,
    { expectedRun: original.control.run, inputEpoch: 'original-epoch', admissionIntent: { kind: 'session-conversation' } }])
  expect(useAppStore.getState().sessions[0]).toMatchObject({ pendingInteraction: { id: 'original-permission' }, control: original.control })
})

it('reconciles a later original Core refusal while the same Pane and editor stay hidden', async () => {
  const attempt: DesktopQuestionReplyAttempt = {
    hostId: session.hostId, phase: 'unknown',
    input: { source: { providerId: 'codex', nativeSessionId: 'original-native' }, turnId: 'original-turn', recordId: 'original-question',
      operationId: 'original-reply', expectedRun: session.control.run, afterSubmissionId: null,
      answers: [{ questionId: 'original-option', answer: 'Original frozen answer' }] }
  }
  const key = questionReplyKey(session.id, attempt.input)
  useAppStore.setState({ questionReplies: { [session.id]: { [key]: attempt } } })
  await show(true)
  const editor = dom.container.querySelector('.tiptap')
  const terminal = dom.container.querySelector<HTMLElement>('[data-run]')
  expect(editor?.textContent).toBe('Keep my draft')
  expect(terminal?.dataset.run).toBe(session.control.run.runId)
  await show(false)
  const before = rendererPerformance.snapshot().consumers.sessionPane.hidden.commits
  await act(async () => useAppStore.getState().applyEvent(questionRefusalEvent(session, 'another-reply')))
  expect(useAppStore.getState().questionReplies[session.id]?.[key]).toBe(attempt)
  await act(async () => useAppStore.getState().applyEvent(questionRefusalEvent(session, attempt.input.operationId, 3)))
  expect(useAppStore.getState().questionReplies[session.id]?.[key]).toMatchObject({ phase: 'rejected', input: attempt.input })
  expect(rendererPerformance.snapshot().consumers.sessionPane.hidden.commits).toBeGreaterThan(before)
  expect(dom.container.querySelector('.tiptap')).toBe(editor)
  expect(dom.container.querySelector('[data-run]')).toBe(terminal)
  expect(dom.draft()).toBe('Keep my draft')
})

it('shows the original unsettled Core answer in the retained Composer mailbox', async () => {
  const restorePopover = installNativePopover()
  try {
    const observedAt = Date.now()
    observe(session, observedAt)
    await show(true)
    const mailbox = dom.container.querySelector<HTMLElement>('.composer-mailbox')!
    await act(async () => mailbox.showPopover())
    await dom.click('[role="tab"][id$="-system-tab"]')
    await show(false)
    const evidence = { source: 'native-hook' as const, observedAt: observedAt + 1, run: session.control.run }
    await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: {
      type: 'agent-session', session: {
        kind: 'agent', agentSessionId: session.control.agentSessionId, hostId: session.hostId, workspacePath: session.workspacePath,
        run: session.control.run, providerId: session.providerId, executorId: session.executorId, retiredRuns: [],
        createdAt: session.createdAt, updatedAt: evidence.observedAt,
        pendingInteraction: {
          request: { kind: 'permission', id: 'original-request', agentSessionId: session.id, title: 'Original permission', nativeToolCallId: 'original-tool-call',
            options: [{ id: 'allow', kind: 'allow-once', label: 'Allow' }], evidence },
          response: { value: { kind: 'permission', requestId: 'original-request', decision: { outcome: 'selected', optionId: 'allow' } },
            responseDigest: 'original-response-digest', operationId: 'original-answer', inputByteRange: { startByte: 0, endByte: 1 }, acknowledged: false },
          nativeCompleted: evidence
        }
      }
    } }))
    expect(useAppStore.getState().sessions[0]).toMatchObject({ completedInteractionResponse: {
      requestId: 'original-request', operationId: 'original-answer', acknowledged: false
    } })
    await show(true)
    expect(dom.container.querySelector('.composer-mailbox')).toBe(mailbox)
    expect(mailbox.textContent).toContain('Typed answer receipt unsettled')
    expect(mailbox.textContent).toContain('earlier typed answer receipt is unconfirmed')
  } finally {
    restorePopover()
  }
})

it('returns to the original open input reading window after hidden capture', async () => {
  const restorePopover = installNativePopover()
  try {
    useAppStore.setState({ timelines: {}, viewModes: { [session.id]: 'terminal' } })
    await act(async () => capture(1, 2))
    await show(true)
    const mailbox = dom.container.querySelector<HTMLElement>('.composer-mailbox')!
    await act(async () => mailbox.showPopover())
    await dom.click('[role="tab"][id$="-user-tab"]')
    expect(mailbox.dataset.state).toBe('open')
    expect(mailbox.querySelector('[role="tab"][id$="-user-tab"]')?.getAttribute('aria-selected')).toBe('true')
    await show(false)
    expect(mailbox.dataset.state).toBe('closed')
    await act(async () => capture(2, 3))
    await act(async () => useAppStore.getState().recordAgentComposerHistory(session.id, 'Local history while hidden', 'another-draft'))
    await show(true)
    expect(dom.container.querySelector('.composer-mailbox')).toBe(mailbox)
    expect(mailbox.dataset.state).toBe('open')
    expect(mailbox.querySelector('[role="tab"][id$="-user-tab"]')?.getAttribute('aria-selected')).toBe('true')
    expect(mailbox.textContent).toContain('Plan weekend trip')
    expect(mailbox.textContent).toContain('Local history while hidden')
    await act(async () => useAppStore.getState().recordAgentComposerHistory(session.id, 'Later local history', 'another-draft'))
    expect(mailbox.textContent).toContain('Later local history')
  } finally {
    restorePopover()
  }
})

it('a standalone Composer reads captured inputs through its own Session lookup', async () => {
  useAppStore.setState({ timelines: {} })
  const showComposer = (visible: boolean) => dom.render(<AgentSessionComposer sessionId={session.id} visible={visible} />)
  await showComposer(true)
  const editor = dom.container.querySelector('.tiptap')
  expect(editor?.textContent).toBe('Keep my draft')
  await showComposer(false)
  await act(async () => capture(1, 2))
  await showComposer(true)
  expect(dom.container.querySelector('.tiptap')).toBe(editor)
  expect(dom.container.querySelector('.composer-agent-identity [aria-label]')?.getAttribute('aria-label')).toContain('Plan weekend trip')
})
