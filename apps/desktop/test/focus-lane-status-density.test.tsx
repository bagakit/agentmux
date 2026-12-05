import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SessionSnapshot } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'

// Keep the actual Store, classification, lane, count entry and retained directory.
// PTY painting and the separate timeline are outside this presentation refinement.
vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))
vi.mock('../src/renderer/src/components/RecentFocusTimeline', () => ({ RecentFocusTimeline: () => null }))

const initial = useAppStore.getState()
let root: Root, container: HTMLDivElement, base: Extract<SessionSnapshot, { kind: 'agent' }>
const agent = (id: string, offline = false) => ({ ...base, id, workspacePath: _hygiene_fixturePath("repo"),
  processState: offline ? 'interrupted' as const : 'running' as const,
  status: { ...base.status, state: offline ? 'disconnected' as const : 'working' as const },
  control: { ...base.control, agentSessionId: id, run: { runId: 'original-' + id } } })

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(Element.prototype, 'scrollIntoView', { value: vi.fn(), configurable: true })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  const config = await api.config.get(), snapshot = await api.sessions.snapshot()
  const found = snapshot.sessions.find((session): session is typeof base => session.kind === 'agent')
  expect(found).toBeDefined(); base = found!
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: _hygiene_fixturePath("repo") })
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'repository', icon: null })
  useAppStore.setState({ config: { ...config, workspaces: [{ id: 'repo', name: 'Product', hostId: 'local', path: _hygiene_fixturePath("repo"), kind: 'folder' }] },
    mainSurface: 'agents', sessions: [agent('working')], timelines: {}, tabs: {}, providerCatalog: [], agentNames: {},
    spaceObjectIcons: {}, workspaceFileRevisions: {}, scratchTopicSnapshots: {},
    agentComposerDrafts: { working: 'Original unsent draft' }, agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } })
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const mount = () => act(async () => root.render(createElement(GlobalFocusSurface)))
const groups = () => container.querySelector<HTMLElement>('.focus-project-board__live > .focus-project-lanes .focus-project-lanes__groups')!
const section = (state: string) => groups().querySelector<HTMLElement>(`[data-bucket="${state}"]`)!
const titleState = (state: string) => container.querySelector<HTMLElement>(`.focus-project-board__live .focus-project-lanes__status-rail [data-bucket="${state}"]`)!

it('only nonempty states occupy the group header and keep exact counts as the grid grows', async () => {
  await mount()
  expect(groups(), container.innerHTML).not.toBeNull()
  expect([...groups().children].map(node => (node as HTMLElement).dataset.bucket)).toEqual(['working'])
  for (const state of ['attention', 'results', 'idle']) {
    expect(section(state)).toBeNull()
    expect(titleState(state)).toBeNull()
  }
  const working = section('working'), header = titleState('working')
  expect(header.querySelector('.focus-context-group__count')?.textContent).toBe('1')
  expect(header.title).toBe('Working · 1')
  const original = working.querySelector('[data-session-id="working"]')
  expect(original).not.toBeNull()
  await act(async () => useAppStore.setState({ sessions: [agent('working'), ...Array.from({ length: 100 }, (_, i) => agent('work-' + i))] }))
  const expandedHeader = titleState('working')
  expect(expandedHeader).toBe(header)
  expect(working.querySelector('header .focus-context-group__count')).toBeNull()
  expect(expandedHeader.querySelector('.focus-context-group__count')?.textContent).toBe('99+')
  expect(expandedHeader.title).toBe('Working · 101'); expect(expandedHeader.getAttribute('aria-label')).toBe('Working · 101')
  expect(working.querySelector('[data-session-id="working"]')).toBe(original)
  expect(working.querySelectorAll('.focus-context')).toHaveLength(101)
  expect(useAppStore.getState().agentComposerDrafts.working).toBe('Original unsent draft')
})

it('Recovery badges stay bounded while every interrupted task remains in its original project',async()=>{
  await act(async()=>useAppStore.setState({sessions:[agent('working'),...Array.from({length:105},(_,i)=>agent('offline-'+i,true))]}));await mount()
  const state=useAppStore.getState(),group=section('idle'),header=titleState('idle')
  expect(header.querySelector('.focus-context-group__count')?.textContent).toBe('99+');expect(header.getAttribute('aria-label')).toContain('Recovery 105')
  expect(group.querySelectorAll('.focus-context')).toHaveLength(105)
  const original = group.querySelector('[data-session-id="offline-0"]')
  expect(original?.getAttribute('aria-label')).toContain('Run interrupted')
  expect(original?.getAttribute('aria-label')).toContain('Recovery unconfirmed')
  expect(original?.getAttribute('data-state')).toBe('disconnected')
  expect(container.querySelector('[aria-label="Disconnected projects"]')).toBeNull();expect(useAppStore.getState().sessions).toBe(state.sessions);expect(useAppStore.getState().agentFocus).toBe(state.agentFocus);expect(useAppStore.getState().agentComposerDrafts).toBe(state.agentComposerDrafts)
})

it('opens only matching members from a state and all states from the total without navigating or reading a task', async () => {
  const tasks = [agent('running'), agent('unconfirmed', true)]
  await act(async () => useAppStore.setState({ sessions: tasks, agentNames: { running: 'Check results', unconfirmed: 'Recover notes' } }))
  await mount()
  const before = useAppStore.getState()
  const total = container.querySelector<HTMLButtonElement>('.focus-group-total')!
  const details = () => document.querySelector<HTMLElement>('[data-focus-group-details]')!
  const close = async () => act(async () => details().querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click())
  expect(total.textContent).toBe('2')
  expect(details()).toBeNull()
  await act(async () => titleState('working').click())
  expect(details().textContent).toContain('Check results')
  expect(details().textContent).not.toContain('Recover notes')
  await close()
  expect(details()).toBeNull()
  await act(async () => total.click())
  expect(details().textContent).toContain('Attention · 0')
  expect(details().textContent).toContain('Check results')
  expect(details().textContent).toContain('Recover notes')
  await act(async () => useAppStore.setState({ sessions: [tasks[0]!] }))
  expect(details().textContent).not.toContain('Recover notes')
  await close()
  await vi.waitFor(() => expect(document.activeElement === total).toBe(true))
  expect(useAppStore.getState().agentFocus).toBe(before.agentFocus)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})
