// @vitest-environment happy-dom
import { chooseField } from './helpers/selection-field'
import { prepareFocusTopicLauncher } from '../src/renderer/src/lib/focus-group-launcher'
import { focusTaskTopics, topicTaskConfirmed } from '../src/renderer/src/lib/focus-task-topics'
import { focusScanAction } from './fixtures/focus-scan-actions'
import { act, useRef } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'
import type { AgentMuxSpaceCatalog, TopicCategory } from '@agentmux/core/control'
import type { AppConfig, ScratchTopicSnapshot, SessionSnapshot } from '../src/shared/contracts'
import { directoryIdentity, homeZoneId, type SpaceZoneBindings } from '../src/shared/space-addresses'
import { UNCLASSIFIED_TOPIC_CATEGORY_ID } from '@agentmux/host/topic-categories'
import { createClientUiRoot } from './helpers/client-ui-render'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { moteTopic, scratchWorkspace } from './fixtures/mote-workface'
import { chooseFocusFilter, openFocusFilters } from './fixtures/focus-filter-menu'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { deriveFocusProjectLanes, focusProjectKey, type FocusProjectLane } from '../src/renderer/src/lib/focus-project-lanes'
import { deriveFocusCollectionLanes, filterFocusScanLanes, focusScanOrderKey, focusScanPreferenceKey, type FocusScanLane } from '../src/renderer/src/lib/focus-collection-lanes'
import { focusGroupTaskReference } from '../src/renderer/src/lib/focus-group-reference'
import { focusVisitTimes } from '../src/renderer/src/lib/focus-attention'
import { useFocusOrderChoice, useFocusProjectOrder } from '../src/renderer/src/lib/use-focus-project-order'
import { spatialCatalog } from '../src/renderer/src/lib/space-agent-control'
import { formatSessionAddress } from '../src/renderer/src/lib/agent-address'
import type { WorkbenchProjectionSelection } from '../src/renderer/src/lib/workbench-projection'
import { focusCollectionPreferenceKey, parseFocusProjects } from '../src/shared/focus-project-preferences'
import { applyConfigEdit } from '../src/shared/config-edit'

// Only adjacent history-timeline and PTY painting are outside this board proof.
// Global, the actual Store/source joins, grouping, shared cards and menus stay real.
vi.mock('../src/renderer/src/components/RecentFocusTimeline', () => ({ RecentFocusTimeline: () => null }))
vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))

const initial = useAppStore.getState(), select = vi.fn()
let root: Root, host: HTMLDivElement, later: HTMLInputElement
let topics: ScratchTopicSnapshot[], categories: TopicCategory[], bindings: SpaceZoneBindings, config: AppConfig
const topic = (suffix: string, title: string) => ({ ...moteTopic(`launcher:collection-${suffix}`, title, false), kind: 'topic' as const })
const source = (value: ScratchTopicSnapshot, hostId = 'local') => {
  const spaceId = directoryIdentity(hostId, value.identityDirectoryPath ?? value.directoryPath)
  return { spaceId, zoneId: homeZoneId(spaceId) }
}
const category = (id: string, title: string, hostId = 'local'): TopicCategory => {
  const directoryPath = fixturePath(`topics/category--${id}`)
  return { categoryId: id, hostId, directoryPath, title, revision: 'original-category-revision', spaceId: directoryIdentity(hostId, directoryPath) }
}
const topicBy = (suffix: string) => topics.find(value => value.id === `launcher:collection-${suffix}`)!
const topicIdentity = (suffix: string) => JSON.stringify(['local', scratchWorkspace.id, topicBy(suffix).id])
function agent(id: string, value: ScratchTopicSnapshot | null, entered: number, attention = false) {
  const state = attention ? 'waiting' as const : 'working' as const
  const observedAt = Date.now(), status = { state, source: 'native-hook' as const, observedAt }
  return { ...composerSession(id), label: `Task ${id}`, workspacePath: value?.directoryPath ?? composerConfig.workspaces[0]!.path,
    status, semanticStatus: { ...status, stateEnteredAt: entered },
    control: { ...composerSession(id).control, agentSessionId: `canonical-${id}` },
    ...(attention ? { pendingInteraction: { id: `permission-${id}`, kind: 'permission' as const, title: 'Allow editing original file?', operation: 'edit',
      agentSessionId: `canonical-${id}`, options: [{ id: 'once', label: 'Allow once', kind: 'allow-once' as const }],
      evidence: { source: 'native-hook' as const, observedAt, run: composerSession(id).control.run, hookReceiptId: `request-receipt-${id}` } } } : {}) }
}
function topicSnapshot(values = topics) {
  return { [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), revision: 1, topics: values, error: null, reading: false } }
}
const card = (id: string) => host.querySelector<HTMLButtonElement>(`button.focus-context[data-session-id="${id}"]`)!
const rows = () => [...host.querySelectorAll<HTMLElement>('.focus-project-lanes__row[data-lane-id]')]
const laneFor = (id: string) => card(id)?.closest<HTMLElement>('.focus-project-lanes__row')!
const cardsIn = (element: Element) => [...element.querySelectorAll<HTMLElement>('button.focus-context[data-session-id]')].map(element => element.dataset.sessionId)
const mainCards = () => [...host.querySelectorAll<HTMLElement>('.focus-project-lanes__rows button.focus-context[data-session-id]')].map(element => element.dataset.sessionId)
const workingCards = (element: Element) => [...element.querySelectorAll<HTMLElement>('.focus-context-group[data-bucket="working"] button.focus-context')].map(element => element.dataset.sessionId)
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
async function render(reference: WorkbenchProjectionSelection | null = null, visible = true) {
  await act(async () => root.render(<GlobalFocusSurface currentReference={reference} visible={visible} workspaceOpen={false} onSelectContext={select} />))
}
async function mode(value: 'cards' | 'sections') {
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, focus: { ...state.config!.focus!, topicPresentation: value } } })))
}
async function search(value: string) {
  const input = host.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
  expect(input).toBeTruthy()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) })
}
async function menu(id: string) {
  const original = card(id); expect(original).toBeTruthy()
  await act(async () => { original.focus(); original.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 40 })) }); await settle()
  const menu = document.querySelector<HTMLElement>('.focus-context-menu')!
  expect(menu).toBeTruthy(); expect(menu.dataset.agentSessionId).toBe(id)
  return menu
}
function readCollectionLanes() {
  const state = useAppStore.getState(), projection = createFocusProjectionSelector()(state)
  const lanes = deriveFocusProjectLanes(projection.laneContexts, config, undefined, undefined, Date.now(), state.scratchTopicSnapshots)
  return { state, lanes, catalog: spatialCatalog(state, topics), scan: deriveFocusCollectionLanes(lanes, spatialCatalog(state, topics), { bindings: state.spaceZoneBindings, categories: state.topicCategories }) }
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); select.mockClear()
  const base = Date.now() - 10_000
  topics = [topic('a', 'Alpha Topic — original source'), topic('b', 'Beta Topic — original source'), topic('c', 'Multiple C'), topic('d', 'Multiple D'), topic('unknown', 'Unknown classification Topic'), topic('unclassified', 'Confirmed unclassified Topic')]
  categories = [category('11111111-1111-4111-8111-111111111111', 'Research'), category('22222222-2222-4222-8222-222222222222', 'Engineering'), category(UNCLASSIFIED_TOPIC_CATEGORY_ID, '未分类')]
  bindings = {}
  for (const [index, value] of topics.entries()) {
    const original = source(value)
    const members = index < 2 ? [categories[0]!] : index === 2 ? [categories[0]!, categories[1]!] : index === 3 ? [categories[1]!, categories[0]!] : index === 5 ? [categories[2]!] : []
    bindings[original.zoneId] = { spaceId: original.spaceId, workspaceId: scratchWorkspace.id, topicId: value.id, directoryPath: value.directoryPath, contentKind: 'topic',
      relations: Object.fromEntries(members.map(member => [member.spaceId, true])),
      resource: { kind: 'home', hostId: 'local', directoryPath: value.directoryPath, branch: null } }
  }
  const project = composerConfig.workspaces[0]!
  config = { ...composerConfig, workspaces: [scratchWorkspace, project], focus: { recentActivityHours: 48, topicPresentation: 'cards' } }
  const sessions = [agent('a1', topics[0]!, base + 3000), agent('b1', topics[1]!, base + 2000), agent('a2', topics[0]!, base + 1000),
    agent('needs-you', topics[1]!, base + 500, true), agent('c1', topics[2]!, base), agent('d1', topics[3]!, base), agent('unknown', topics[4]!, base), agent('unclassified', topics[5]!, base), agent('project', null, base)]
  const tab = { ...createWorkbenchTab('original-topic-tab', { kind: 'agent', phase: 'attached', regionId: 'original-topic-region', workspaceId: scratchWorkspace.id, sessionId: 'a1' }),
    topicId: topics[0]!.id, space: source(topics[0]!) }
  const projectTab = createWorkbenchTab('original-project-tab', { kind: 'agent', phase: 'attached', regionId: 'project-region', workspaceId: project.id, sessionId: 'project' })
  useAppStore.setState({ ...initial, loading: false, config, sessions, tabs: { [tab.id]: tab, [projectTab.id]: projectTab },
    layouts: { [scratchWorkspace.id]: createWorkspaceLayout('original-topic-group', [tab.id]), [project.id]: createWorkspaceLayout('project-group', [projectTab.id]) },
    scratchTopicSnapshots: topicSnapshot(), spaceZoneBindings: bindings, topicCategories: categories,
    mainSurface: 'agents', activeWorkspaceId: project.id, timelines: {}, agentNames: Object.fromEntries(sessions.map(session => [session.id, session.label])),
    agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } }, agentComposerDrafts: { a1: 'Original unsent input', a2: 'Second original draft' } }, true)
  vi.spyOn(api.workspaces, 'listBranches').mockImplementation(async id => ({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: config.workspaces.find(workspace => workspace.id === id)?.path ?? fixturePath('unknown') }))
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'repository', icon: null })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(topics)
  vi.spyOn(api.spatial, 'read').mockResolvedValue({ schemaVersion: 1, revision: 1, graph: desktopSpatialGraph(useAppStore.getState(), topics) })
  await initializeSpatialControlFixture(topics)
  host = document.createElement('div'); later = document.createElement('input'); later.value = 'Original input and selection'; document.body.append(host, later)
  root = createClientUiRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); later.remove(); document.getElementById('agentmux-window-overlay-host')?.remove()
  useAppStore.setState(initial, true); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals()
})

it('shows one project heading and launch entry for a folder with its own managed Topics', async () => {
  const project = composerConfig.workspaces[0]!
  const spaceId = directoryIdentity(project.hostId, project.repoPath ?? project.path)
  const { zoneId } = source(topicBy('a'))
  useAppStore.setState({ spaceZoneBindings: { ...bindings, [zoneId]: { ...bindings[zoneId]!, relations: { [spaceId]: true } } } })
  await render()
  const frame = laneFor('project').closest<HTMLElement>('[data-project-group-key]')!
  expect(frame.contains(laneFor('a1'))).toBe(true)
  expect(frame.contains(laneFor('b1'))).toBe(false)
  expect(frame.querySelectorAll('.focus-project-launcher-button')).toHaveLength(1)
  expect(laneFor('a1').querySelector('.focus-project-lanes__label strong')?.textContent).toBe('Topics')
  expect(mainCards().filter(id => id === 'a1')).toHaveLength(1)
  expect(laneFor('a1').closest('[data-focus-order-key]')?.getAttribute('data-focus-order-key'))
    .toBe(focusCollectionPreferenceKey(project.hostId, [spaceId]))
  expect(frame.querySelectorAll('[aria-label^="Project preferences ·"]')).toHaveLength(1)
  expect(frame.querySelectorAll('[aria-label^="Group preferences · Topics in"]')).toHaveLength(1)
  await chooseFocusFilter(host, 'project', focusProjectKey(project.hostId, project.id))
  expect(mainCards().sort()).toEqual(['a1', 'a2', 'project'])
  expect(laneFor('a1').closest('[data-project-group-key]')).toBe(frame)
})

it('keeps the folder project when the same Topic is selected outside its heading', async () => {
  const project = composerConfig.workspaces[0]!
  const spaceId = directoryIdentity(project.hostId, project.repoPath ?? project.path)
  const topic = topicBy('a'), { zoneId } = source(topic)
  useAppStore.setState({ spaceZoneBindings: { ...bindings, [zoneId]: { ...bindings[zoneId]!, relations: { [spaceId]: true } } } })
  const target = focusTaskTopics(useAppStore.getState(), [{ hostId: project.hostId, workspacePath: topic.directoryPath }])
  expect(target?.categories.map(parent => parent.spaceId)).toEqual([spaceId])
  expect(topicTaskConfirmed(useAppStore.getState(), target!, target!.categories[0])).toBe(true)
  useAppStore.setState({ spaceZoneBindings: bindings })
  expect(topicTaskConfirmed(useAppStore.getState(), target!, target!.categories[0])).toBe(false)
})

it('matches shared Topics from either original project without moving or repeating the cards', async () => {
  await render()
  const shared = laneFor('c1')
  await chooseFocusFilter(host, 'project', focusProjectKey('local', categories[0]!.spaceId))
  expect(mainCards().sort()).toEqual(['a1', 'a2', 'b1', 'c1', 'd1', 'needs-you'])
  await chooseFocusFilter(host, 'project', focusProjectKey('local', categories[1]!.spaceId))
  expect(mainCards().sort()).toEqual(['c1', 'd1'])
  expect(laneFor('c1')).toBe(shared)
})

it('actual Global Focus combines two Topics in one Collection without replacing Agent titles, states or independent Project rows', async () => {
  await render()
  const research = laneFor('a1')
  expect(research).toBeTruthy(); expect(laneFor('b1')).toBe(research); expect(laneFor('a2')).toBe(research)
  const heading = research.querySelector('.focus-project-lanes__axis')!
  expect(heading.textContent).toContain('Research')
  expect(heading.querySelector('[data-host-id]')).toBeNull()
  expect(workingCards(research)).toEqual(['a1', 'b1', 'a2'])
  for (const [id, suffix] of [['a1', 'a'], ['b1', 'b'], ['a2', 'a']] as const) {
    expect(card(id).querySelector('.focus-context__identity strong')?.textContent).toBe(`Task ${id}`)
    expect(card(id).querySelector('[data-focus-topic-id]')).toBeNull()
    expect(card(id).closest('[data-focus-card-key]')!.querySelector('[data-focus-zone-footer] [data-focus-topic-id]')?.textContent).toBe(topicBy(suffix).title)
    expect(card(id).closest('[data-focus-card-key]')!.querySelector('[data-focus-zone-footer] [data-focus-topic-id]')?.getAttribute('data-focus-topic-id')).toBe(topicIdentity(suffix))
    expect(card(id).closest('[data-focus-card-key]')!.querySelector('[data-focus-zone-footer] [data-focus-topic-id]')?.getAttribute('title')).toContain(topicBy(suffix).title)
  }
  expect(card('needs-you').textContent).toContain('Allow editing original file?')
  expect(card('needs-you').dataset.bucket).toBe('attention')
  expect(laneFor('project')).not.toBe(research); expect(card('project').querySelector('[data-focus-topic-id]')).toBeNull()
  expect(research.querySelector('[data-focus-topic-section]')).toBeNull()
  expect(mainCards()).toHaveLength(9); expect(new Set(mainCards()).size).toBe(9)
})

it('sections uses original state order, first-appearance Topic order and stable card owners through mode changes', async () => {
  await render(); const original = new Map(['a1', 'b1', 'a2'].map(id => [id, card(id)]))
  const before = useAppStore.getState(); later.focus(); later.setSelectionRange(2, 8)
  await mode('sections')
  const research = laneFor('a1'), working = research.querySelector('.focus-context-group[data-bucket="working"]')!
  expect(workingCards(research)).toEqual(['a1', 'a2', 'b1'])
  expect([...working.querySelectorAll<HTMLElement>('[data-focus-topic-section]')].map(section => section.dataset.focusTopicSection)).toEqual([topicIdentity('a'), topicIdentity('b')])
  for (const [id, element] of original) expect(card(id)).toBe(element)
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => ({ ...session, latestOutputBytes: session.latestOutputBytes + 50, status: { ...session.status, observedAt: Date.now() } })) })))
  expect(workingCards(research)).toEqual(['a1', 'a2', 'b1'])
  await mode('cards'); expect(workingCards(laneFor('a1'))).toEqual(['a1', 'b1', 'a2'])
  for (const key of ['sessions', 'tabs', 'layouts', 'agentFocus', 'agentComposerDrafts'] as const) if (key !== 'sessions') expect(useAppStore.getState()[key]).toBe(before[key])
  expect(document.activeElement).toBe(later); expect([later.selectionStart, later.selectionEnd]).toEqual([2, 8])
})

it('keeps the actual rename input and original semantic menu target across presentation changes', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  await render(); const targetMenu = await menu('a2')
  const rename = [...targetMenu.querySelectorAll<HTMLElement>('[role=menuitem]')].find(item => item.textContent === 'Rename Agent')!
  expect(rename).toBeTruthy(); await act(async () => rename.click()); await settle()
  const input = host.querySelector<HTMLInputElement>('[aria-label="Rename Agent Task a2"]')!
  expect(input).toBeTruthy()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Unsent rename'); input.dispatchEvent(new Event('input', { bubbles: true })) })
  await mode('sections'); expect(host.querySelector('[aria-label="Rename Agent Task a2"]')).toBe(input); expect(input.value).toBe('Unsent rename')
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }))); await settle()
  await menu('a2'); await mode('cards')
  const keptMenu = document.querySelector<HTMLElement>('.focus-context-menu')!
  expect(keptMenu.dataset.agentSessionId).toBe('a2')
  await act(async () => keptMenu.querySelector<HTMLElement>('[aria-label="Copy Agent Link"]')!.click()); await settle()
  expect(copy).toHaveBeenCalledExactlyOnceWith(formatSessionAddress('canonical-a2'))
  expect(useAppStore.getState().agentComposerDrafts.a2).toBe('Second original draft')
})

it('maps the current exact Topic Region to its Collection while original filtering, Agent selection and Project keys retain their scope', async () => {
  const reference = { displayWorkspaceId: scratchWorkspace.id, groupId: 'original-topic-group', tabId: 'original-topic-tab', regionId: 'original-topic-region' }
  await render(reference)
  const current = rows().filter(row => row.dataset.focusCurrent === 'true')
  expect(current).toHaveLength(1); expect(current[0]).toBe(laneFor('a1'))
  const heading = laneFor('a1').querySelector<HTMLElement>('.focus-project-lanes__axis')!
  expect(heading).toBeTruthy(); await act(async () => heading.click())
  expect(host.querySelector('[aria-label="Remove Project filter"]')).toBeNull(); expect(mainCards()).toHaveLength(9)
  await act(async () => card('b1').click()); expect(select).toHaveBeenLastCalledWith('b1', undefined)
  await search('Task b1'); expect(mainCards()).toEqual(['b1']); await search('')
  await chooseFocusFilter(host, 'state', 'working'); expect(card('needs-you')).toBeNull(); expect(card('a1')).toBeTruthy()
  await chooseFocusFilter(host, 'state', 'all')
  await chooseFocusFilter(host, 'project', focusProjectKey('local', composerConfig.workspaces[0]!.id))
  expect(mainCards()).toEqual(['project']); expect(rows().filter(row => row.dataset.focusCurrent === 'true')).toHaveLength(0)
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBeNull()
})

it('canonicalizes all Category membership without copying cards, and keeps confirmed unclassified distinct from unknown', async () => {
  await render()
  const multiple = laneFor('c1')
  expect(laneFor('d1')).toBe(multiple); expect(multiple.textContent).toContain('Research'); expect(multiple.textContent).toContain('Engineering')
  expect(cardsIn(multiple)).toHaveLength(2); expect(laneFor('unknown')).not.toBe(laneFor('unclassified'))
  expect(laneFor('unclassified').textContent).toContain('未分类')
  const before = useAppStore.getState()
  await act(async () => useAppStore.setState({ topicCategories: [...categories].reverse(), spaceZoneBindings: Object.fromEntries(Object.entries(bindings).map(([zone, binding]) => [zone,
    { ...binding, relations: Object.fromEntries(Object.entries(binding.relations ?? {}).reverse()) }])) }))
  expect(laneFor('c1')).toBe(multiple); expect(laneFor('d1')).toBe(multiple); expect(mainCards()).toHaveLength(9)
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})

it('late Category metadata can resolve unknown presentation without losing original cards, drafts or precise workface identity', async () => {
  useAppStore.setState({ topicCategories: [] })
  await render(); expect(card('a1')).toBeTruthy(); expect(card('a2')).toBeTruthy()
  const before = useAppStore.getState()
  await act(async () => useAppStore.setState({ topicCategories: categories }))
  expect(laneFor('a1')).toBe(laneFor('b1')); expect(laneFor('a1').textContent).toContain('Research')
  for (const key of ['sessions', 'tabs', 'layouts', 'agentFocus', 'agentComposerDrafts'] as const) expect(useAppStore.getState()[key]).toBe(before[key])
})

it('Collection header counts only original Topic members that passed the active filters', async () => {
  await render(); await chooseFocusFilter(host, 'state', 'attention')
  expect(mainCards()).toEqual(['needs-you'])
  const research = laneFor('needs-you')
  expect(research.querySelector('.focus-project-lanes__collection-count')?.textContent).toBe('1 Topic · 1 Agent')
  expect(research.querySelector('.focus-project-lanes__collection')?.getAttribute('aria-label')).toBe('Research · 1 Topic · 1 Agent')
  expect(research.querySelectorAll('[data-focus-topic-id]')).toHaveLength(1)
})

it('counts one exact Topic across its confirmed directory lanes while keeping every original Agent', async () => {
  const alias = fixturePath('confirmed-topic-execution/alpha')
  topics[0] = { ...topics[0]!, confirmedDirectoryPaths: [topics[0]!.directoryPath, alias] }
  useAppStore.setState(state => ({ scratchTopicSnapshots: topicSnapshot(), sessions: state.sessions.map(session => session.id === 'a2' ? { ...session, workspacePath: alias } : session) }))
  await render()
  const research = laneFor('a1')
  expect(laneFor('a2')).toBe(research); expect(laneFor('b1')).toBe(research)
  expect(research.querySelector('.focus-project-lanes__collection-count')?.textContent).toBe('2 Topics · 4 Agents')
  expect(cardsIn(research)).toHaveLength(4); expect(new Set(mainCards()).size).toBe(9)
  expect(card('a2').closest('[data-focus-card-key]')!.querySelector('[data-focus-zone-footer] [data-focus-topic-id]')?.getAttribute('data-focus-topic-id')).toBe(topicIdentity('a'))
  await mode('sections')
  expect(workingCards(laneFor('a1'))).toEqual(['a1', 'a2', 'b1'])
})

it('keeps confirmed membership usable and exposes the original Collection read failure in its real header and tooltip', async () => {
  const issue = 'Original Collection document could not be read'
  categories[0] = { ...categories[0]!, readError: issue }
  useAppStore.setState({ topicCategories: categories })
  await render()
  const research = laneFor('a1'), heading = research.querySelector<HTMLElement>('.focus-project-lanes__heading')!
  expect(laneFor('b1')).toBe(research); expect(cardsIn(research)).toHaveLength(4)
  const service = [...research.querySelectorAll<HTMLElement>('[role=status]')].find(element => element.textContent === 'Details unconfirmed')
  expect(service).toBeTruthy(); expect(service!.title).toContain(issue)
  await act(async () => heading.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))); await settle()
  expect(document.querySelector('.workbench-tab-name-tooltip')?.textContent).toContain(issue)
  expect(document.querySelector('.workbench-tab-name-tooltip')?.textContent).toContain('Research')
  await act(async () => card('a1').click()); expect(select).toHaveBeenLastCalledWith('a1', undefined)
  expect(mainCards()).toHaveLength(9)
})

it('late classification preserves an active Rename and regroups only after the original interaction safely ends', async () => {
  useAppStore.setState({ topicCategories: [] }); await render()
  const unknown = laneFor('a2'), before = useAppStore.getState(), targetMenu = await menu('a2')
  const rename = [...targetMenu.querySelectorAll<HTMLElement>('[role=menuitem]')].find(item => item.textContent === 'Rename Agent')!
  await act(async () => rename.click()); await settle()
  const input = host.querySelector<HTMLInputElement>('[aria-label="Rename Agent Task a2"]')!
  expect(input).toBeTruthy()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Original unfinished rename'); input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); input.setSelectionRange(3, 12) })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await act(async () => useAppStore.setState({ topicCategories: categories }))
  await act(async () => vi.advanceTimersByTime(3100))
  expect(host.querySelector('[aria-label="Rename Agent Task a2"]')).toBe(input)
  expect(input.closest('.focus-project-lanes__row')).toBe(unknown)
  expect(input.value).toBe('Original unfinished rename'); expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd]).toEqual([3, 12])
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  await act(async () => later.focus())
  await act(async () => vi.advanceTimersByTime(3100))
  expect(host.querySelector('[aria-label="Rename Agent Task a2"]')).toBeNull()
  expect(laneFor('a2')).toBe(laneFor('b1')); expect(laneFor('a2').textContent).toContain('Research')
  expect(laneFor('a2')).not.toBe(laneFor('unknown')); expect(card('a2').textContent).toContain('Task a2')
  expect(document.activeElement).toBe(later)
  for (const key of ['sessions', 'tabs', 'layouts', 'agentFocus', 'agentComposerDrafts'] as const) expect(useAppStore.getState()[key]).toBe(before[key])
})

it('keeps original Survey membership and independent Mote coordination before Collection aggregation', async () => {
  const mote = { ...moteTopic('launcher:collection-mote', 'Original Mote coordination', true), kind: 'mote' as const }
  topics.push(mote)
  const home = source(mote), alpha = source(topicBy('a'))
  useAppStore.setState(state => ({ sessions: [...state.sessions, agent('mote', mote, Date.now())],
    scratchTopicSnapshots: topicSnapshot(), spaceZoneBindings: { ...state.spaceZoneBindings,
      [home.zoneId]: { spaceId: home.spaceId, workspaceId: scratchWorkspace.id, topicId: mote.id, directoryPath: mote.directoryPath,
        contentKind: 'mote', relations: { [categories[0]!.spaceId]: true } } },
    surveyCollectedZones: { [alpha.zoneId]: true, [home.zoneId]: true }, surveyOrganization: { ungrouped: [alpha.zoneId, home.zoneId], groups: [] } }))
  await render()
  expect(card('mote')).toBeNull(); expect(mainCards()).toHaveLength(9)
  const chooseType = async (value: string) => {
    const menu = await openFocusFilters(host)
    await act(async () => menu.querySelector<HTMLElement>('[data-focus-type="all"]')!.click())
    const item = menu.querySelector<HTMLElement>(`[data-focus-type="${value}"]`)
    expect(item).toBeTruthy(); await act(async () => item!.click())
    await act(async () => menu.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  }
  await chooseType('survey')
  expect(mainCards()).toEqual(['mote', 'a1', 'a2']); expect(laneFor('a1').textContent).toContain('Research')
  expect(card('b1')).toBeNull(); expect(card('mote').closest('.focus-coordination-results')).toBeTruthy()
  expect(card('mote').querySelector('[data-focus-topic-id]')).toBeNull()
  await chooseType('mote')
  expect(mainCards()).toEqual(['mote']); expect(card('mote').closest('.focus-coordination-results')).toBeTruthy()
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBeNull()
})

it('the typed source join isolates same-name Hosts and rejects a display Zone masquerading as the original Topic home', () => {
  const { lanes, catalog } = readCollectionLanes(), alpha = lanes.find(lane => lane.topicId === topicBy('a').id)!
  const remote = category('33333333-3333-4333-8333-333333333333', categories[0]!.title, 'remote')
  const remotePath = fixturePath('remote-topics/original'), remoteContent = directoryIdentity('remote', remotePath), remoteZone = homeZoneId(remoteContent)
  const remoteLane: FocusProjectLane = { ...alpha, id: 'exact-remote-topic-lane', hostId: 'remote',  workspaceId: 'remote-topics', projectId: 'remote-project', path: remotePath, topicId: 'remote-topic', contextRefs: (['remote-agent']).map(id => ({ hostId: 'remote', id })), activeAgentRefs: (['remote-agent']).map(id => ({ hostId: 'remote', id })) }
  const otherCatalog: AgentMuxSpaceCatalog = { ...catalog, spaces: [...catalog.spaces, { spaceId: remote.spaceId, hostId: 'remote', kind: 'container', name: remote.title, directoryPath: remote.directoryPath, projectId: null }],
    zones: [...catalog.zones, { zoneId: remoteZone, workspaceId: remoteLane.workspaceId, hostId: 'remote', kind: 'home', directoryPath: remotePath, branch: null }],
    bindings: [...catalog.bindings, { zoneId: remoteZone, spaceId: remote.spaceId }] }
  const all = deriveFocusCollectionLanes([alpha, remoteLane], otherCatalog, { categories: [...categories, remote], bindings: { ...bindings,
    [remoteZone]: { spaceId: remoteContent, workspaceId: remoteLane.workspaceId, topicId: remoteLane.topicId!, directoryPath: remotePath, contentKind: 'topic', relations: { [remote.spaceId]: true } } } })
  expect(all).toHaveLength(2); expect(all.every(lane => lane.collection?.confirmed)).toBe(true)
  expect(all.map(lane => lane.contextRefs)).toEqual([alpha.contextRefs, [{ hostId: 'remote', id: 'remote-agent' }]])
  const original = source(topicBy('a')), decoyZone = JSON.stringify([original.spaceId, 'display-only'])
  const badBindings = { [decoyZone]: bindings[original.zoneId]! }
  const displayCatalog = { ...catalog, zones: [...catalog.zones, { ...catalog.zones.find(zone => zone.zoneId === original.zoneId)!, zoneId: decoyZone }],
    bindings: catalog.bindings.filter(binding => binding.zoneId !== original.zoneId).concat({ zoneId: decoyZone, spaceId: categories[0]!.spaceId }) }
  const unknown = deriveFocusCollectionLanes([alpha], displayCatalog, { categories, bindings: badBindings })
  expect(unknown).toHaveLength(1); expect(unknown[0]!.collection?.confirmed).toBe(false); expect(unknown[0]!.contextRefs).toEqual(alpha.contextRefs)
})

it('closed or unrelated updates add no history/native/terminal reads and retain real card identity', async () => {
  const reads = [vi.spyOn(api.sessions, 'historyPage'), vi.spyOn(api.sessions, 'timeline'), vi.spyOn(api.sessions, 'historySources'), vi.spyOn(api.conversation, 'readAgentConversation')]
  const controls = [vi.spyOn(api.sessions, 'stop'), vi.spyOn(api.sessions, 'launchAgent'), vi.spyOn(api.sessions, 'write')]
  await render(); const original = card('a1'), seen = reads.map(read => read.mock.calls.length)
  const unrelated: SessionSnapshot = { ...composerSession('unrelated-shell'), kind: 'terminal', providerId: null,
    control: { kind: 'terminal', hostId: 'local', runId: 'private-unrelated-shell', run: { runId: 'private-unrelated-shell' } } }
  await act(async () => {
    for (let index = 0; index < 30; index++) useAppStore.setState(state => ({ sessions: [...state.sessions.filter(session => session.id !== unrelated.id), { ...unrelated, latestOutputBytes: index + 1 }] }))
  })
  expect(card('a1')).toBe(original); expect(reads.map(read => read.mock.calls.length)).toEqual(seen)
  await render(null, false)
  const closed = reads.map(read => read.mock.calls.length)
  await mode('sections'); await act(async () => useAppStore.setState({ errorDismissed: true }))
  expect(reads.map(read => read.mock.calls.length)).toEqual(closed); expect(controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0])
})

it('offscreen original pending cards still show their exact Topic without mounting a Reader', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, this.classList.contains('focus-context-group__cards') || this.hasAttribute('data-focus-card-body') ? 5000 : 0, 800, 500)
  })
  const read = vi.spyOn(api.conversation, 'readAgentConversation')
  await render()
  const pending = host.querySelector<HTMLElement>('[data-focus-presentation-session="a1"]')!
  expect(pending).toBeTruthy(); expect(pending.dataset.focusCardBody).toBe('pending')
  expect(pending.querySelector('[data-focus-topic-id]')?.textContent).toBe(topicBy('a').title)
  expect(pending.querySelector('strong')?.textContent).toBe('Task a1'); expect(read).not.toHaveBeenCalled()
})

it('keeps the original Collection instruction preview while portaled focus defers a confirmed regroup', async () => {
  await render()
  const research = laneFor('a1'), originalCard = card('a1'), before = useAppStore.getState()
  const trigger = research.querySelector<HTMLButtonElement>('[aria-label="Project preferences · Research"]')!
  expect(trigger).toBeTruthy(); await act(async () => trigger.click()); await settle()
  const panel = document.querySelector<HTMLElement>('[data-focus-project-preferences]')!
  const action = panel.querySelector<HTMLButtonElement>('[data-mote-task-action-id="analyze"]')!
  expect(action).toBeTruthy()
  await act(async () => { action.focus(); action.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
  const preview = panel.querySelector<HTMLElement>('[data-derive-preview-focus]')!
  expect(preview).toBeTruthy()
  expect(document.activeElement).toBe(preview)
  expect(host.contains(preview)).toBe(false) // Both original menu surfaces remain outside the board.
  const next = Object.fromEntries(Object.entries(bindings).map(([zone, binding]) => [zone,
    binding.topicId === topicBy('a').id || binding.topicId === topicBy('b').id
      ? { ...binding, relations: { [categories[1]!.spaceId]: true } } : binding]))
  await act(async () => useAppStore.setState({ spaceZoneBindings: next }))
  expect(document.querySelector('[data-focus-project-preferences]')).toBe(panel)
  expect(panel.querySelector('[data-mote-task-action-id="analyze"]')).toBe(action)
  expect(preview.isConnected).toBe(true)
  expect(document.activeElement).toBe(preview); expect(card('a1')).toBe(originalCard); expect(laneFor('a1')).toBe(research)
  expect(research.textContent).toContain('Update pending')
  for (const key of ['sessions', 'tabs', 'layouts', 'agentFocus', 'agentComposerDrafts'] as const) expect(useAppStore.getState()[key]).toBe(before[key])
  await act(async () => trigger.click()); await act(async () => { later.focus(); later.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })) }); await settle()
  expect(laneFor('a1')).not.toBe(research); expect(laneFor('a1').textContent).toContain('Engineering')
})

async function independentContainerScene(visible = true, initialIds?: readonly string[], rootless = false) {
  const at = Date.now() - 20_000, firstProject = composerConfig.workspaces[0]!
  const secondProject = { ...firstProject, id: 'second-project', name: 'Second project', path: fixturePath('second-project') }
  const checkout = { ...firstProject, id: 'project-checkout', kind: 'worktree' as const, path: fixturePath('project-checkout'), repoPath: firstProject.path, branch: 'review' }
  config = { ...config, workspaces: [scratchWorkspace, ...(rootless ? [] : [firstProject]), secondProject, checkout], focus: { recentActivityHours: 48 } }
  const originalB = source(topicBy('b')).zoneId
  bindings[originalB] = { ...bindings[originalB]!, relations: { [categories[1]!.spaceId]: true } }
  const sessions = [agent('hot-topic', topicBy('a'), at + 4000), agent('project', null, at + 3000),
    { ...agent('second-project', null, at + 2000), workspacePath: secondProject.path },
    { ...agent('checkout', null, at + 1000), workspacePath: checkout.path }, agent('cold-topic', topicBy('b'), at)]
  const tabs = Object.fromEntries(sessions.map(session => {
    const value = session.id === 'hot-topic' ? topicBy('a') : session.id === 'cold-topic' ? topicBy('b') : null
    const workspace = value ? scratchWorkspace : session.id === 'second-project' ? secondProject : session.id === 'checkout' ? checkout : firstProject
    const tab = { ...createWorkbenchTab('tab-' + session.id, { kind: 'agent', phase: 'attached', regionId: 'region-' + session.id,
      workspaceId: workspace.id, sessionId: session.id }), ...(value ? { topicId: value.id, space: source(value) } : {}) }
    return [tab.id, tab]
  }))
  useAppStore.setState({ config, sessions, tabs, spaceZoneBindings: bindings,
    layouts: Object.fromEntries(config.workspaces.map(workspace => [workspace.id, createWorkspaceLayout('group-' + workspace.id,
      Object.values(tabs).filter(tab => tab.workspaceId === workspace.id).map(tab => tab.id))])),
    agentNames: Object.fromEntries(sessions.map(session => [session.id, session.label])),
    agentComposerDrafts: { 'hot-topic': 'Original Topic draft', project: 'Original project draft' },
    agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } })
  vi.mocked(api.spatial.read).mockResolvedValue({ schemaVersion: 1, revision: 1, graph: desktopSpatialGraph(useAppStore.getState(), topics) })
  await initializeSpatialControlFixture(topics)
  // Core still owns every registered Session/Region; only this client's loaded snapshot arrives in parts.
  if (initialIds) useAppStore.setState({ sessions: sessions.filter(session => initialIds.includes(session.id)) })
  await render(null, visible)
  return { at, firstProject, sessions, before: useAppStore.getState() }
}
function containerOrder() {
  return [...host.querySelectorAll<HTMLElement>('.focus-project-lanes__rows > div')].map(frame => {
    const row = frame.querySelector<HTMLElement>('[data-lane-id]')!
    return row.dataset.focusSource === 'collection' ? row.querySelector('.focus-project-lanes__collection strong')!.textContent : row.dataset.projectId
  })
}
async function arrange() {
  await focusScanAction(host, 'Task priority')
  await vi.waitFor(() => expect(document.activeElement).toBe(host.querySelector('[aria-label="Focus actions"]')))
}

function OriginalFocusRoute({ lanes, visible }: { lanes: readonly FocusScanLane[]; visible: boolean }) {
  const rows = useRef<HTMLOListElement>(null), { ordered } = useFocusProjectOrder({ choice: useFocusOrderChoice().choice, lanes, visible, layout: rows, pointer: useRef({}) })
  return <ol ref={rows}>{ordered.map(lane => <li key={lane.id} data-original-route-key={focusScanOrderKey(lane)}>{lane.name}</li>)}</ol>
}
const renderedRouteKeys = () => [...new Set([...host.querySelectorAll<HTMLElement>('[data-original-route-key]')].map(element => element.dataset.originalRouteKey))]

it.each(['new', 'unknown'])('inserts new evidence using live clocks while holding the reading order (%s)', async initial => {
  const original = readCollectionLanes().scan.find(lane => !lane.topicId && !lane.collection)!
  const project = (id: string, lastActivityAt: number | null) => ({ ...original, id, name: id, locationUnconfirmed: true, lastActivityAt })
  const show = async (lanes: FocusScanLane[]) => act(async () => root.render(<OriginalFocusRoute lanes={lanes} visible />))
  const baseline = [project('first', 10), project('last', 5)]
  // Open between the initial task events (5, 10) and the live advances (20..90).
  const opening = vi.spyOn(Date, 'now').mockReturnValue(19)
  try { await show(initial === 'new' ? baseline : [...baseline, project('incoming', null)]) }
  finally { opening.mockRestore() }
  for (let index = 0; index < 24; index++) {
    const existing = [project('first', 30 + index), project('last', 5 + index % 2)]
    await show([...existing, project('incoming', 20)])
    expect(renderedRouteKeys()).toEqual(['first', 'incoming', 'last'])
  }
  await show([project('last', 90), project('incoming', 20), project('first', 53)])
  expect(renderedRouteKeys()).toEqual(['first', 'incoming', 'last'])
  // A task first seen after opening has no position in the earlier history.
  const first = { ...project('first', 53), openingActivityAt: 15 }
  await show([first, project('incoming', 20), project('last', 90)])
  expect(renderedRouteKeys()).toEqual(['first', 'incoming', 'last'])
  await show([first, project('incoming', 20), { ...project('last', 90), openingActivityAt: 18 }])
  expect(renderedRouteKeys()).toEqual(['last', 'incoming', 'first'])
})

it('places a restored directory member with its checkout after the occupied row is released', async () => {
  const { firstProject, sessions } = await independentContainerScene(true, ['checkout', 'second-project'])
  const original = card('checkout')
  const held = laneFor('checkout')
  expect(containerOrder()).toEqual(['second-project', firstProject.id])
  await act(async () => held.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
  await act(async () => useAppStore.setState({ sessions: sessions.filter(row => ['project', 'checkout', 'second-project'].includes(row.id)) }))
  expect(containerOrder()).toEqual(['second-project', firstProject.id])
  expect(card('checkout')).toBe(original)
  await act(async () => held.dispatchEvent(new MouseEvent('pointerout', { bubbles: true })))
  await vi.waitFor(() => expect(containerOrder()).toEqual([firstProject.id, 'second-project']))
  expect(card('checkout')).toBe(original)
})

it.each([false, true])('keeps a confirmed folder rank when its first directory Agent joins its Topic (rootless %s)', async rootless => {
  const { firstProject, sessions, at } = await independentContainerScene(true, ['cold-topic', 'second-project'], rootless)
  const spaceId = directoryIdentity(firstProject.hostId, firstProject.path)
  const projectId = rootless ? spaceId : firstProject.id
  const { zoneId } = source(topicBy('b'))
  await act(async () => useAppStore.setState({ spaceZoneBindings: {
    ...bindings, [zoneId]: { ...bindings[zoneId]!, relations: { [spaceId]: true } }
  } }))
  await focusScanAction(host, 'Recent activity')
  const original = card('cold-topic')
  expect(containerOrder()[0]).toBe('second-project')
  const arrival = rootless ? 'checkout' : 'project'
  await act(async () => useAppStore.setState({ sessions: sessions.filter(row => [arrival, 'cold-topic', 'second-project'].includes(row.id))
    .map(row => row.id === 'checkout' ? { ...row, semanticStatus: { ...row.semanticStatus!, stateEnteredAt: at + 3000 } } : row) }))
  expect(containerOrder()).toEqual(['second-project', projectId])
  expect(card('cold-topic')).toBe(original)
  await focusScanAction(host, 'Update project order')
  expect(containerOrder()).toEqual([projectId, 'second-project'])
})

it('keeps an exact Source visit when that identity folds into the ordinary project card', () => {
  const source = { runtimeId: 'original', agentSessionId: 'same' }
  const entry = { sessionId: 'presentation', focusedAt: 12, identity: { source, name: 'Topic', kind: 'agent' as const,
    providerId: null, hostId: 'source', workspacePath: '' } }
  const aliases = new Map([
    ['ordinary', { identity: source }],
    ['another', { identity: { ...source, runtimeId: 'other' } }],
    ['unknown', { identity: { ...source, runtimeId: null } }]
  ])
  const visits = focusVisitTimes([entry], 13, aliases)
  expect(visits.get('ordinary')).toBe(12)
  expect(visits.has('another')).toBe(false)
  expect(visits.has('unknown')).toBe(false)
})

async function togglePinnedFirst() {
  const toggle = host.querySelector<HTMLButtonElement>('[aria-label="Pinned first"]')
  expect(toggle).not.toBeNull()
  await act(async () => toggle!.click())
}

it('orders all projects by time by default and restores saved pins without writing preferences', async () => {
  const { firstProject } = await independentContainerScene()
  const pin = { key: focusProjectKey('local', 'second-project'), pinned: true, note: '', color: 'default' as const, collapsed: null }
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, focus: { ...state.config!.focus!, projects: [pin] } } })))
  const original = useAppStore.getState().config
  const body = card('project')
  expect(containerOrder()).toEqual(['Research', firstProject.id, 'second-project', 'Engineering'])
  expect(host.querySelector('[aria-label="Pinned first"]')?.getAttribute('aria-pressed')).toBe('false')
  expect(host.querySelector('[aria-label^="Reorder pinned"]')).toBeNull()
  await togglePinnedFirst()
  expect(containerOrder()).toEqual(['second-project', 'Research', firstProject.id, 'Engineering'])
  expect(host.querySelector('[aria-label="Pinned first"]')?.getAttribute('aria-pressed')).toBe('true')
  await togglePinnedFirst()
  expect(containerOrder()).toEqual(['Research', firstProject.id, 'second-project', 'Engineering'])
  expect(card('project')).toBe(body)
  expect(useAppStore.getState().config).toBe(original)
})

it('distinguishes recent deliveries from activity and updates the original project on completion-only evidence', async () => {
  const { at, before } = await independentContainerScene()
  const metadata = (hostId: string, id: string, retainedTaskCompletedAt: number) => {
    const agentSessionId = 'canonical-' + id
    return { [JSON.stringify([hostId, agentSessionId])]: { hostId, agentSessionId, providerId: 'codex', executorId: 'codex',
      workspacePath: topicBy('a').directoryPath, label: id, state: 'active' as const, retainedTaskActivityAt: at + 6000, retainedTaskCompletedAt } }
  }
  const facts = (delivery: number) => ({ ...metadata('local', 'cold-topic', at + 4000), ...metadata('local', 'hot-topic', delivery),
    ...metadata('other', 'hot-topic', at + 9500), ...metadata('local', 'project', Date.now() + 500000) })
  const sessions = before.sessions.map(row => row.kind === 'agent' ? { ...row, semanticStatus: { ...row.semanticStatus!, state: 'working' as const } } : row)
  await act(async () => useAppStore.setState({ sessions, timelines: {}, sessionNameMetadata: facts(at + 2000) }))
  await focusScanAction(host, 'Recent deliveries')
  expect(containerOrder().slice(0, 2)).toEqual(['Engineering', 'Research'])
  const header = () => laneFor('hot-topic').querySelector<HTMLTimeElement>('time[title^="Last delivery"]')
  expect(header()?.dateTime).toBe(new Date(at + 2000).toISOString())
  const unknown = laneFor('project').querySelector('[aria-label="Last delivery time unknown"]')
  expect(unknown?.textContent).toBe('—')
  expect(unknown?.querySelector('svg')).toBeNull()
  await act(async () => useAppStore.setState({ sessionNameMetadata: facts(at + 5000) }))
  expect(header()?.dateTime).toBe(new Date(at + 5000).toISOString())
  expect(containerOrder().slice(0, 2)).toEqual(['Engineering', 'Research'])
  await focusScanAction(host, 'Update project order')
  expect(containerOrder().slice(0, 2)).toEqual(['Research', 'Engineering'])
  await vi.waitFor(() => expect(document.activeElement).toBe(host.querySelector('[aria-label="Focus actions"]')))
  await focusScanAction(host, 'Recent activity')
  expect(header()).toBeNull()
  expect(useAppStore.getState().sessions).toBe(sessions)
})

it.each(['list', 'cards'] as const)('opens the exact %s delivery from a filtered folder and lists tied Topic owners once', async focusTaskLayout => {
  const { at, firstProject } = await independentContainerScene()
  const space = directoryIdentity(firstProject.hostId, firstProject.path)
  const { zoneId } = source(topicBy('a'))
  const metadata = (id: string, completed: number) => {
    const agentSessionId = `canonical-${id}`
    return [JSON.stringify(['local', agentSessionId]), { hostId: 'local', agentSessionId, providerId: 'codex', executorId: 'codex',
      workspacePath: id === 'hot-topic' ? topicBy('a').directoryPath : firstProject.path, label: id,
      state: 'active', retainedTaskActivityAt: at + 9000, retainedTaskCompletedAt: completed }]
  }
  await act(async () => useAppStore.setState({ focusTaskLayout, spaceZoneBindings: {
    ...bindings, [zoneId]: { ...bindings[zoneId]!, relations: { [space]: true } }
  }, sessionNameMetadata: Object.fromEntries([metadata('hot-topic', at + 5000), metadata('project', at + 5000),
    metadata('checkout', at + 1000), metadata('second-project', at + 4000)]) }))
  await focusScanAction(host, 'Recent deliveries')
  await search('Task project')
  const trigger = laneFor('project').querySelector<HTMLButtonElement>('.focus-group-delivery')!
  expect(trigger.querySelector('time')?.dateTime).toBe(new Date(at + 5000).toISOString())
  await act(async () => trigger.click())
  const entries = [...document.querySelectorAll<HTMLButtonElement>('.focus-delivery-member')]
  expect(entries).toHaveLength(2)
  const original = entries.find(entry => entry.textContent?.includes('Task hot-topic'))!
  expect(original.textContent).toContain('Alpha Topic')
  expect(original.textContent).toContain('Outside current filters')
  expect(select).not.toHaveBeenCalled()
  await act(async () => useAppStore.setState({ sessionNameMetadata: Object.fromEntries([metadata('project', at + 7000)]) }))
  expect(trigger.querySelector('time')?.dateTime).toBe(new Date(at + 7000).toISOString())
  expect(original.isConnected).toBe(true)
  await act(async () => original.click())
  expect(select).toHaveBeenCalledWith('hot-topic', undefined)
  expect(card('hot-topic')).toBeNull()
  expect(host.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')?.value).toBe('Task project')
})

it.each(['changed', 'ambiguous'] as const)('does not promote a delivery when the native source is %s', async state => {
  const { at, before } = await independentContainerScene()
  const sessions = before.sessions.map(row => row.kind === 'agent' && row.id === 'hot-topic'
    ? { ...row, semanticStatus: { ...row.semanticStatus!, state: 'done' as const, stateEnteredAt: at + 3000 } } : row)
  const agentSessionId = 'canonical-hot-topic'
  const metadata = { hostId: 'local', agentSessionId, providerId: 'codex', executorId: 'codex', workspacePath: topicBy('a').directoryPath,
    label: 'Task hot-topic', state: 'active' as const, retainedTaskActivityAt: at + 2000, retainedTaskCompletedAt: at + 2000 }
  await act(async () => useAppStore.setState({ sessions, sessionNameMetadata: { [JSON.stringify(['local', agentSessionId])]: metadata } }))
  await focusScanAction(host, 'Recent deliveries')
  const stamp = () => laneFor('hot-topic').querySelector<HTMLTimeElement>('time[title^="Last delivery"]')?.dateTime
  expect(stamp()).toBe(new Date(at + 3000).toISOString())
  const { createAgentDirectorySelector } = await import('../src/renderer/src/lib/agent-directory')
  const directory = createAgentDirectorySelector()
  const activity = () => directory(useAppStore.getState()).find(item => item.agentSessionId === agentSessionId)?.lastActivityAt
  expect(activity()).toBe(at + 3000)
  const observe = (source: typeof state | 'unknown') => act(async () => useAppStore.setState({
    sessions: sessions.map(row => row.kind === 'agent' && row.id === 'hot-topic'
      ? { ...row, nativeSourceObservation: { state: source, run: row.control.run, observedAt: at + 4000, reason: 'Source observation' } } : row)
  }))
  await observe(state)
  expect(stamp()).toBeUndefined()
  expect(activity()).toBeNull()
  await act(async () => useAppStore.setState({ sessionNameMetadata: { [JSON.stringify(['local', agentSessionId])]: { ...metadata,
    retainedTaskActivityAt: at + 2500, retainedTaskCompletedAt: at + 2500 } } }))
  expect(stamp()).toBeUndefined()
  expect(activity()).toBeNull()
  expect(card('hot-topic')).toBeTruthy()
  await observe('unknown')
  expect(activity()).toBe(at + 3000)
  expect(stamp()).toBe(new Date(at + 3000).toISOString())
})

it('explains a folded project kept first by its pinned Topics without creating a project pin', async () => {
  const { before, at, firstProject } = await independentContainerScene()
  const spaceId = directoryIdentity(firstProject.hostId, firstProject.repoPath ?? firstProject.path)
  const { zoneId } = source(topicBy('a'))
  const topics = { key: focusCollectionPreferenceKey('local', [spaceId]), pinned: true, note: '', color: 'default' as const, collapsed: null }
  const folder = { ...topics, key: focusProjectKey('local', firstProject.id), pinned: false, collapsed: true }
  const show = (pinned: boolean) => act(async () => useAppStore.setState({
    config: { ...config, focus: { ...config.focus!, projects: [{ ...topics, pinned }, folder] } },
    spaceZoneBindings: { ...bindings, [zoneId]: { ...bindings[zoneId]!, relations: { [spaceId]: true } } },
    sessions: before.sessions.map(row => row.kind === 'agent' && row.id === 'cold-topic'
      ? { ...row, semanticStatus: { ...row.semanticStatus!, stateEnteredAt: at + 7000 } } : row)
  }))
  await show(true)
  await focusScanAction(host, 'Recent activity')
  expect(containerOrder()[0]).toBe('Engineering')
  await togglePinnedFirst()
  const marker = () => host.querySelector<HTMLElement>('[aria-label="Pinned via Topics"]')
  expect(containerOrder()[0]).toBe(firstProject.id)
  expect(host.querySelector('[data-focus-project-topics]')?.hasAttribute('hidden')).toBe(true)
  expect(marker()?.closest('[hidden]')).toBeNull()
  expect(marker()?.closest('button, [draggable="true"]')).toBeNull()
  await search('Task project')
  expect(card('hot-topic')).toBeNull()
  expect(marker()).toBeTruthy()
  await search('')
  await show(false)
  expect(containerOrder()[0]).toBe('Engineering')
  expect(marker()).toBeNull()
})

it('ranks the whole folder and shows the same clock when a managed Topic leads it', async () => {
  const { firstProject, at, before } = await independentContainerScene()
  const spaceId = directoryIdentity(firstProject.hostId, firstProject.repoPath ?? firstProject.path)
  const { zoneId } = source(topicBy('a'))
  await act(async () => useAppStore.setState({
    spaceZoneBindings: { ...bindings, [zoneId]: { ...bindings[zoneId]!, relations: { [spaceId]: true } } },
    sessions: before.sessions.map(row => row.id === 'second-project' && row.kind === 'agent'
      ? { ...row, semanticStatus: { ...row.semanticStatus!, stateEnteredAt: at + 3500 } } : row)
  }))
  await focusScanAction(host, 'Recent activity')
  const stamp = () => laneFor('project').querySelector('time')!
  expect(containerOrder()).toEqual([firstProject.id, 'second-project', 'Engineering'])
  expect(stamp().dateTime).toBe(new Date(at + 4000).toISOString())
  await search('Task project')
  expect(card('hot-topic')).toBeNull()
  expect(stamp().dateTime).toBe(new Date(at + 4000).toISOString())
  await search('')
  await act(async () => useAppStore.setState(state => ({ agentFocus: { ...state.agentFocus, execution: {
    sessionId: null, history: [{ sessionId: 'hot-topic', focusedAt: at + 8000, identity: {
      name: 'Task hot-topic', hostId: 'local', providerId: 'codex', kind: 'agent' as const, workspacePath: topicBy('a').directoryPath } }]
  } } })))
  await focusScanAction(host, 'Recent interaction')
  expect(stamp().getAttribute('aria-label')).toContain('Last interaction')
  expect(stamp().dateTime).toBe(new Date(at + 8000).toISOString())
  await act(async () => useAppStore.setState({ sessions: before.sessions.map(row =>
    row.kind === 'agent' && row.id === 'project' ? { ...row, semanticStatus: { ...row.semanticStatus!, stateEnteredAt: at + 9000 } } : row) }))
  const topicStamp = () => laneFor('hot-topic').querySelector('time')!.dateTime
  expect(topicStamp()).toBe(new Date(at + 8000).toISOString())
  await search('Task hot-topic')
  expect(card('project')).toBeNull()
  expect(topicStamp()).toBe(new Date(at + 9000).toISOString())
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})

it('holds the merged project in one slot while its nested Topic is being read', async () => {
  const { firstProject, at, before } = await independentContainerScene()
  const spaceId = directoryIdentity(firstProject.hostId, firstProject.repoPath ?? firstProject.path)
  const { zoneId } = source(topicBy('a'))
  await act(async () => useAppStore.setState({ spaceZoneBindings: {
    ...bindings, [zoneId]: { ...bindings[zoneId]!, relations: { [spaceId]: true } }
  } }))
  await arrange()
  const topic = card('hot-topic')
  await act(async () => topic.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
  await requireAttention(before.sessions, { 'second-project': at + 6000, 'cold-topic': at + 7000 })
  expect(containerOrder()).toEqual([firstProject.id, 'Engineering', 'second-project'])
  await act(async () => topic.dispatchEvent(new MouseEvent('pointerout', { bubbles: true })))
  expect(containerOrder()).toEqual(['Engineering', 'second-project', firstProject.id])
  expect(card('hot-topic')).toBe(topic)
})

it('preserves distinct unresolved lanes when their project cannot be confirmed', async () => {
  const { scan } = readCollectionLanes()
  const project = scan.find(lane => !lane.topicId && !lane.collection)!
  const lanes = ['one', 'two'].map(id => ({ ...project, id, name: id, locationUnconfirmed: true }))
  await act(async () => root.render(<OriginalFocusRoute lanes={lanes} visible />))
  expect(renderedRouteKeys()).toEqual(['one', 'two'])
})

it('recovers the project rank from its exact original task time when the resumed Run has no current activity', async () => {
  const { at, firstProject, before } = await independentContainerScene()
  const sessions = before.sessions.map(row => {
    if (row.kind !== 'agent' || row.id !== 'hot-topic') return row
    const { semanticStatus: _prior, ...rest } = row
    return { ...rest, status: { state: 'running' as const, source: 'run-process' as const, observedAt: at + 9500 } }
  })
  const metadata = (hostId: string, agentSessionId: string, retainedTaskActivityAt: number) => ({
    [JSON.stringify([hostId, agentSessionId])]: { hostId, agentSessionId, providerId: 'codex', executorId: 'codex',
      workspacePath: topicBy('a').directoryPath, label: 'Task hot-topic', state: 'active' as const, retainedTaskActivityAt }
  })
  const sid = 'canonical-hot-topic'
  await act(async () => useAppStore.setState({ sessions, timelines: {}, sessionNameMetadata: {
    ...metadata('remote', sid, at + 9000), ...metadata('local', 'hot-topic', at + 9000),
    ...metadata('local', sid, Date.now() + 60000) } }))
  expect(containerOrder()[0]).toBe(firstProject.id)
  const status = card('hot-topic').getAttribute('data-state')
  const original = useAppStore.getState()
  const stamp = () => laneFor('hot-topic').querySelector('time')!.dateTime
  await act(async () => useAppStore.setState({ sessionNameMetadata: metadata('local', sid, at + 7000) }))
  expect(containerOrder()[0]).toBe('Research')
  expect(stamp()).toBe(new Date(at + 7000).toISOString())
  expect(card('hot-topic').getAttribute('data-state')).toBe(status)
  for (const field of ['sessions', 'timelines', 'agentComposerDrafts', 'agentFocus'] as const)
    expect(useAppStore.getState()[field]).toBe(original[field])
  await act(async () => useAppStore.setState({ sessions: before.sessions }))
  expect(stamp()).toBe(new Date(at + 7000).toISOString())
  await act(async () => useAppStore.setState({ sessionNameMetadata: metadata('local', sid, at + 1000) }))
  expect(stamp()).toBe(new Date(at + 4000).toISOString())
})

it('releases pointer focus on a Derive checkbox and resumes holding it for the keyboard', async () => {
  const { firstProject, at, before } = await independentContainerScene()
  await arrange()
  const box = host.querySelector<HTMLInputElement>('[aria-label="Select Task project"]')!
  const pointer = (type: string) => box.dispatchEvent(new PointerEvent(type, { bubbles: true }))
  await act(async () => { pointer('pointerover'); pointer('pointerdown'); box.focus(); pointer('pointerup'); box.click() })
  expect(box.checked).toBe(true)
  await requireAttention(before.sessions, { project: at + 7000 })
  expect(containerOrder()[0]).toBe('Research')
  await act(async () => { pointer('pointerout') })
  expect(containerOrder()[0]).toBe(firstProject.id)
  expect(document.activeElement).toBe(box)
  await act(async () => box.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })))
  await requireAttention(before.sessions, { 'hot-topic': at + 9000 })
  expect(containerOrder()[0]).toBe(firstProject.id)
  await act(async () => later.focus())
  expect(containerOrder()[0]).toBe('Research')
})

it('applies a confirmed Topic move after a mouse click leaves focus on the old project heading', async () => {
  const { before } = await independentContainerScene()
  const heading = laneFor('project').querySelector<HTMLButtonElement>('[data-focus-project-scope-control]')!
  const pointer = (type: string) => heading.dispatchEvent(new PointerEvent(type, { bubbles: true }))
  await act(async () => { pointer('pointerdown'); heading.focus(); pointer('pointerup'); pointer('pointerout') })
  const { zoneId } = source(topicBy('a'))
  await act(async () => useAppStore.setState({ spaceZoneBindings: {
    ...bindings, [zoneId]: { ...bindings[zoneId]!, relations: { [categories[1]!.spaceId]: true } }
  } }))
  expect(laneFor('hot-topic')).toBe(laneFor('cold-topic'))
  expect(laneFor('hot-topic').textContent).toContain('Engineering')
  expect(document.activeElement).toBe(heading)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})

async function clickAndLeave(button: HTMLButtonElement) {
  const pointer = (type: string) => button.dispatchEvent(new PointerEvent(type, { bubbles: true }))
  await act(async () => {
    pointer('pointerover'); pointer('pointerdown'); button.focus(); pointer('pointerup'); button.click(); pointer('pointerout')
  })
}

async function requireAttention(sessions: readonly SessionSnapshot[], requests: Record<string, number>) {
  await act(async () => useAppStore.setState({ sessions: sessions.map(row => {
    const entered = requests[row.id]
    if (row.kind !== 'agent' || !entered) return row
    const { status, semanticStatus, pendingInteraction } = agent(row.id, null, entered, true)
    if (!pendingInteraction) throw Error('Attention fixture requires an original request')
    return { ...row, status, semanticStatus, pendingInteraction }
  }) }))
}

it.each(['pointer', 'keyboard'])('restores focus after closing group details by mouse without locking the project (opened by %s)', async mode => {
  const { firstProject, at, sessions } = await independentContainerScene()
  await arrange()
  const trigger = laneFor('project').querySelector<HTMLButtonElement>('.focus-group-total')!
  if (mode === 'pointer') await clickAndLeave(trigger)
  else await act(async () => { trigger.focus(); trigger.click() })
  const close = document.querySelector<HTMLButtonElement>('[data-focus-group-details] [aria-label="Close"]')!
  expect(close).toBeTruthy()
  await clickAndLeave(close)
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger))
  await requireAttention(sessions, { project: at + 7000 })
  expect(containerOrder()[0]).toBe(firstProject.id)
  expect(document.activeElement).toBe(trigger)
})

it('holds a project while reading its details and after Escape returns keyboard focus', async () => {
  const { firstProject, at, sessions } = await independentContainerScene()
  await arrange()
  const trigger = laneFor('project').querySelector<HTMLButtonElement>('.focus-group-total')!
  await clickAndLeave(trigger)
  const details = document.querySelector<HTMLElement>('[data-focus-group-details]')!
  await vi.waitFor(() => expect(details.contains(document.activeElement)).toBe(true))
  await requireAttention(sessions, { project: at + 7000 })
  expect(containerOrder()[0]).toBe('Research')
  await act(async () => details.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger))
  expect(containerOrder()[0]).toBe('Research')
  await act(async () => later.focus())
  expect(containerOrder()[0]).toBe(firstProject.id)
})

it('ignores a standalone modifier on a pointer-focused heading but keeps real keyboard focus', async () => {
  const { firstProject, at, sessions } = await independentContainerScene()
  await arrange()
  const trigger = laneFor('hot-topic').querySelector<HTMLButtonElement>('.focus-project-lanes__collection')!
  await clickAndLeave(trigger)
  const key = (key: string) => act(async () => {
    for (const type of ['keydown', 'keyup']) trigger.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true }))
  })
  await key('Shift')
  await requireAttention(sessions, { project: at + 7000 })
  expect(containerOrder()[0]).toBe(firstProject.id)
  await key('ArrowDown')
  await requireAttention(sessions, { 'hot-topic': at + 8000 })
  expect(containerOrder()[0]).toBe(firstProject.id)
  await act(async () => later.focus())
  expect(containerOrder()[0]).toBe('Research')
})

it.each(['pointer', 'keyboard'])('keeps the visible %s slot after a pinned search result stops matching', async input => {
  const { at, firstProject, sessions } = await independentContainerScene()
  const pin = { key: focusProjectKey('local', 'second-project'), pinned: true, note: '', color: 'default' as const, collapsed: null }
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, focus: { ...state.config!.focus!, projects: [pin] } },
    agentNames: { project: 'matching folder', 'hot-topic': 'matching research', 'cold-topic': 'matching engineering', 'second-project': 'matching temporary' } })))
  await arrange()
  await togglePinnedFirst()
  await search('matching')
  const trigger = laneFor('project').querySelector<HTMLButtonElement>('[data-focus-project-scope-control]')!
  await act(async () => {
    if (input === 'pointer') trigger.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    else trigger.focus()
  })
  await requireAttention(sessions, { project: at + 8000 })
  expect(containerOrder()).toEqual(['second-project', 'Research', firstProject.id, 'Engineering'])
  await act(async () => useAppStore.setState(state => ({ agentNames: { ...state.agentNames, 'second-project': 'retitled' } })))
  expect(containerOrder()).toEqual(['Research', 'Engineering', firstProject.id])
  if (input === 'keyboard') expect(document.activeElement).toBe(trigger)
  await act(async () => {
    if (input === 'pointer') trigger.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }))
    else trigger.blur()
  })
  expect(containerOrder()).toEqual([firstProject.id, 'Research', 'Engineering'])
})

it('restores the same unknown delivery order after clearing a filter', async () => {
  await independentContainerScene()
  await focusScanAction(host, 'Recent deliveries')
  const before = containerOrder()
  expect(before).toHaveLength(4)
  await search('Task project')
  expect(containerOrder()).toHaveLength(1)
  await search('')
  expect(containerOrder()).toEqual(before)
})

it('removes a hovered project when a filter hides it before pointerout', async () => {
  const { firstProject } = await independentContainerScene()
  await act(async () => useAppStore.setState({ agentNames: { project: 'visible-tag folder' } }))
  const hovered = card('hot-topic')
  await act(async () => hovered.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })))
  await search('visible-tag')
  expect(containerOrder()).toEqual([firstProject.id])
})

it('holds a visible project slot when a filtered-out project moves across it', async () => {
  const { firstProject, at, sessions } = await independentContainerScene()
  await arrange()
  await act(async () => useAppStore.setState({ agentNames: {
    'hot-topic': 'visible-tag research', project: 'visible-tag folder', 'second-project': 'visible-tag second' } }))
  await search('visible-tag')
  const initial = ['Research', firstProject.id, 'second-project']
  expect(containerOrder()).toEqual(initial)
  const hovered = laneFor('project').querySelector<HTMLButtonElement>('[data-focus-project-scope-control]')!
  await act(async () => hovered.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })))
  await requireAttention(sessions, { 'cold-topic': at + 7000 })
  expect(containerOrder()).toEqual(initial)
  await requireAttention(sessions, { 'cold-topic': at + 7000, project: at + 8000 })
  expect(containerOrder()).toEqual(initial)
  await act(async () => hovered.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })))
  expect(containerOrder()).toEqual([firstProject.id, 'Research', 'second-project'])
  await search('')
  expect(containerOrder()).toEqual([firstProject.id, 'Engineering', 'Research', 'second-project'])
})

it('releases a clicked project when the pointer leaves without blurring its button', async () => {
  const { firstProject, at, before } = await independentContainerScene()
  await arrange()
  const button = laneFor('project').querySelector<HTMLButtonElement>('[data-focus-project-scope-control]')!
  const pointer = (type: string) => button.dispatchEvent(new MouseEvent(type, { bubbles: true }))
  await act(async () => later.focus())
  await act(async () => { pointer('pointerover'); pointer('pointerdown'); button.focus(); pointer('pointerup') })
  await requireAttention(before.sessions, { project: at + 7000 })
  expect(containerOrder()[0]).toBe('Research')
  await act(async () => { pointer('pointerout') })
  expect(containerOrder()[0]).toBe(firstProject.id)
  expect(document.activeElement).toBe(button)
})

it('keeps project activity order and header clocks independent of a finite card interaction filter', async () => {
  const { firstProject, at } = await independentContainerScene()
  const visit = (sessionId: string, focusedAt: number) => ({ sessionId, focusedAt,
    identity: { name: sessionId, hostId: 'local', providerId: 'codex', kind: 'agent' as const, workspacePath: firstProject.path } })
  await act(async () => useAppStore.setState(state => ({ agentFocus: { ...state.agentFocus, execution: {
    sessionId: null, history: [visit('project', at + 9000), visit('hot-topic', at + 1000)]
  } } })))
  const menu = await openFocusFilters(host)
  const slider = menu.querySelector<HTMLInputElement>('input[type="range"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '0')
    slider.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(containerOrder()).toEqual(['Research', firstProject.id])
  expect(laneFor('hot-topic').querySelector('time')!.dateTime).toBe(new Date(at + 4000).toISOString())
  expect(laneFor('project').querySelector('time')!.dateTime).toBe(new Date(at + 3000).toISOString())
  expect(card('project').querySelector('time')!.dateTime).toBe(new Date(at + 9000).toISOString())
})

it('lets an exact visit lift its group without inventing task activity or mixing Hosts', async () => {
  const { firstProject, at } = await independentContainerScene()
  const visit = (sessionId: string, hostId: string, focusedAt: number) => ({ sessionId, focusedAt,
    identity: { name: sessionId, hostId, providerId: 'codex', kind: 'agent' as const, workspacePath: firstProject.path } })
  await act(async () => useAppStore.setState(state => ({ agentFocus: { ...state.agentFocus, execution: {
    sessionId: null, history: [visit('second-project', 'other', at + 9000), visit('cold-topic', 'local', at + 8000),
      visit('checkout', 'local', at + 7000), visit('hot-topic', 'local', at + 1000)]
  } } })))
  const prior = ['Research', firstProject.id, 'second-project', 'Engineering']
  expect(containerOrder()).toEqual(prior)
  const original = card('cold-topic')
  await focusScanAction(host, 'Recent interaction')
  expect(containerOrder()).toEqual(['Engineering', firstProject.id, 'Research', 'second-project'])
  const stamp = (id: string) => laneFor(id).querySelector('time')
  expect(stamp('cold-topic')?.getAttribute('aria-label')).toContain('Last interaction')
  expect(stamp('cold-topic')?.dateTime).toBe(new Date(at + 8000).toISOString())
  expect(stamp('hot-topic')?.getAttribute('aria-label')).toContain('Last activity')
  expect(stamp('hot-topic')?.dateTime).toBe(new Date(at + 4000).toISOString())
  await vi.waitFor(() => expect(document.activeElement).toBe(host.querySelector('[aria-label="Focus actions"]')))
  await focusScanAction(host, 'Recent activity')
  expect(containerOrder()).toEqual(prior)
  expect(stamp('cold-topic')?.dateTime).toBe(new Date(at).toISOString())
  expect(card('cold-topic')).toBe(original)
})

it('shows live activity without moving the Collection until the next visit', async () => {
  const { firstProject, before } = await independentContainerScene()
  const expected = ['Research', firstProject.id, 'second-project', 'Engineering']
  expect(containerOrder(), JSON.stringify({ order: containerOrder(), lanes: readCollectionLanes().lanes.map(lane => ({name:lane.name, projectId:lane.projectId, refs:lane.contextRefs})) })).toEqual(expected)
  expect(laneFor('checkout')).toBe(laneFor('project'))
  const bodies = new Map(['hot-topic', 'cold-topic', 'project', 'second-project', 'checkout'].map(id => [id, card(id)]))
  expect([...bodies.values()].every(Boolean)).toBe(true)
  const newer = Date.now() - 1
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === 'cold-topic' && session.kind === 'agent'
    ? { ...session, semanticStatus: { ...session.semanticStatus!, stateEnteredAt: newer } } : session) })))
  expect(containerOrder()).toEqual(expected)
  expect(laneFor('cold-topic').querySelector('time')?.dateTime).toBe(new Date(newer).toISOString())
  await render(null, false); await render(null, true)
  expect(containerOrder()).toEqual(expected)
  await act(async () => useAppStore.setState({ mainSurface: 'workbench' }))
  await act(async () => useAppStore.setState({ mainSurface: 'agents' }))
  expect(containerOrder()).toEqual(['Engineering', 'Research', firstProject.id, 'second-project'])
  await arrange()
  expect(containerOrder()).toEqual(['Engineering', 'Research', firstProject.id, 'second-project'])
  for (const [id, body] of bodies) expect(card(id)).toBe(body)
  for (const field of ['tabs', 'layouts', 'agentComposerDrafts', 'agentFocus'] as const) expect(useAppStore.getState()[field]).toBe(before[field])
  expect(useAppStore.getState().sessions.map(session => session.control)).toEqual(before.sessions.map(session => session.control))
})

it('actual Global pins keep their authored Project order without lending that rank to Topics in the same workspace', async () => {
  const { firstProject, before } = await independentContainerScene()
  const pin = (id: string) => ({ key: focusProjectKey('local', id), pinned: true, note: '', color: 'default' as const, collapsed: null })
  // A retained preference for the Topic storage Project must not promote its Collections.
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, focus: { ...state.config!.focus!,
    projects: [pin(scratchWorkspace.id), pin('second-project'), pin(firstProject.id)] } } })))
  await togglePinnedFirst()
  expect(containerOrder(), JSON.stringify(containerOrder())).toEqual(['second-project', firstProject.id, 'Research', 'Engineering'])
  await arrange()
  expect(containerOrder()).toEqual(['second-project', firstProject.id, 'Research', 'Engineering'])
  expect(laneFor('checkout')).toBe(laneFor('project'))
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(useAppStore.getState().sessions).toBe(before.sessions)
})

it('actual Global shares Collection and Project pin order and keyboard movement without replacing cards', async () => {
  const { firstProject, before } = await independentContainerScene()
  const key = focusCollectionPreferenceKey('local', [categories[0]!.spaceId])
  const projectPin = { key: focusProjectKey('local', firstProject.id), pinned: true, note: 'Original note', color: 'violet' as const, collapsed: null }
  const collectionPin = { key, pinned: true, note: '', color: 'default' as const, collapsed: null }
  const body = card('hot-topic')
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, focus: { ...state.config!.focus!, projects: [projectPin, collectionPin] } } })))
  await togglePinnedFirst()
  expect(containerOrder()).toEqual([firstProject.id, 'Research', 'second-project', 'Engineering'])
  vi.spyOn(api.config, 'save').mockImplementation(async (next, expected) => applyConfigEdit(useAppStore.getState().config!, expected!, next))
  const handle = document.querySelector<HTMLButtonElement>('[aria-label="Reorder pinned project · Research"]')!
  expect(handle).not.toBeNull()
  await act(async () => handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true })))
  expect(containerOrder()).toEqual(['Research', firstProject.id, 'second-project', 'Engineering'])
  expect(useAppStore.getState().config?.focus?.projects).toEqual([collectionPin, projectPin])
  await arrange()
  expect(containerOrder()).toEqual(['Research', firstProject.id, 'second-project', 'Engineering'])
  const destination = laneFor('project').parentElement!
  vi.spyOn(destination, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 100, width: 300, height: 100, top: 100, left: 0, right: 300, bottom: 200, toJSON() {} })
  const dataTransfer = new DataTransfer()
  const drag = (type: string) => { const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: 175 }); Object.defineProperty(event, 'dataTransfer', { value: dataTransfer }); return event }
  await act(async () => handle.dispatchEvent(drag('dragstart')))
  await act(async () => destination.dispatchEvent(drag('dragover')))
  expect(destination.dataset.projectDropTarget).toBe('after')
  await act(async () => destination.dispatchEvent(drag('drop')))
  expect(containerOrder()).toEqual([firstProject.id, 'Research', 'second-project', 'Engineering'])
  expect(useAppStore.getState().config?.focus?.projects).toEqual([projectPin, collectionPin])
  expect(card('hot-topic')).toBe(body)
  for (const field of ['tabs', 'layouts', 'sessions', 'agentComposerDrafts', 'agentFocus'] as const) expect(useAppStore.getState()[field]).toBe(before[field])
})

it('a Project appearance draft survives failure and reopens on its exact group beside a namesake', async () => {
  const { firstProject, before } = await independentContainerScene()
  const projectPreference = { key: focusProjectKey('local', firstProject.id), pinned: true, note: 'Keep this route', color: 'green' as const, collapsed: false }
  const siblingPreference = { key: focusCollectionPreferenceKey('local', [categories[1]!.spaceId]), pinned: false, note: 'Other team', color: 'blue' as const, collapsed: null }
  const original = [projectPreference, siblingPreference]
  await act(async () => useAppStore.setState(state => ({
    config: { ...state.config!, focus: { ...state.config!.focus!, projects: original } },
    topicCategories: categories.map(item => item.spaceId === categories[1]!.spaceId ? { ...item, title: 'Research' } : item),
  })))
  let savedConfig = useAppStore.getState().config!
  const save = vi.spyOn(api.config, 'save').mockRejectedValueOnce(Error('Original configuration disk failed'))
    .mockImplementation(async (next, expected) => (savedConfig = applyConfigEdit(savedConfig, expected!, next)))
  async function press(label: string, scope: ParentNode = document) {
    const button = scope.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)
    expect(button, label).not.toBeNull()
    await act(async () => button!.click())
  }
  async function openOriginal() {
    await press('Project preferences · Research', laneFor('hot-topic'))
    await press('Project appearance')
  }
  const noteInput = () => document.querySelector<HTMLInputElement>('[aria-label="Project note"]')!
  const pinInput = () => document.querySelector<HTMLInputElement>('[aria-label="Pin project"]')!
  const amber = () => document.querySelector('[aria-label="Project color · amber"]')
  expect(document.querySelectorAll('[aria-label="Project preferences · Research"]')).toHaveLength(2)
  await openOriginal()
  await press('Pin project')
  expect(noteInput()).not.toBeNull()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(noteInput(), 'Review every Friday')
    noteInput().dispatchEvent(new Event('input', { bubbles: true }))
  })
  await press('Project color · amber')
  await press('Save project preferences')
  expect(document.querySelector('[data-focus-project-preferences]')?.textContent).toContain('Original configuration disk failed')
  expect(pinInput().checked).toBe(true)
  expect(noteInput().value).toBe('Review every Friday')
  expect(amber()?.getAttribute('aria-pressed')).toBe('true')
  expect(useAppStore.getState().config?.focus?.projects).toEqual(original)

  await press('Save project preferences')
  expect(save).toHaveBeenCalledTimes(2)
  expect(savedConfig.focus?.projects).toEqual([...original, {
    key: focusCollectionPreferenceKey('local', [categories[0]!.spaceId]), pinned: true, note: 'Review every Friday', color: 'amber', collapsed: null,
  }])
  expect(document.querySelector('[data-focus-project-preferences]')).toBeNull()
  for (const key of ['sessions', 'tabs', 'layouts', 'agentFocus', 'agentComposerDrafts'] as const) expect(useAppStore.getState()[key]).toBe(before[key])

  await act(async () => { root.render(null) })
  useAppStore.setState({ config: structuredClone(savedConfig) })
  await render()
  for (const [task, color, note] of [['hot-topic', 'amber', 'Review every Friday'], ['cold-topic', 'blue', 'Other team'], ['project', 'green', 'Keep this route']] as const) {
    const frame = laneFor(task)?.closest<HTMLElement>('.focus-project-frame')
    expect(frame?.dataset.focusProjectColor, task).toBe(color)
    expect(frame?.querySelector('[data-focus-project-note]')?.textContent, task).toBe(note)
  }
  await openOriginal()
  expect(pinInput().checked).toBe(true)
  expect(noteInput().value).toBe('Review every Friday')
  expect(amber()?.getAttribute('aria-pressed')).toBe('true')
})

it('Collection preference identity retains complete canonical membership and legacy authored values', () => {
  const old = { key: focusProjectKey('local', 'original'), pinned: true, note: 'Original note', color: 'rose' as const, collapsed: false }
  const key = focusCollectionPreferenceKey('local', ['category-b', 'category-a', 'category-b'])
  expect(key).toBe(JSON.stringify(['collection', 'local', ['category-a', 'category-b']]))
  const saved = { ...old, key }
  expect(parseFocusProjects([old, saved])).toEqual([old, saved])
  expect(focusCollectionPreferenceKey('remote', ['category-a', 'category-b'])).not.toBe(key)
  for (const key of [JSON.stringify(['collection', 'local', []]), JSON.stringify(['collection', 'local', ['category-b', 'category-a']]),
    JSON.stringify(['collection', 'local', ['category-a', 'category-a']]), JSON.stringify(['collection', '', ['category-a']]), JSON.stringify(['collection', 'local', 'unknown'])]) {
    expect(() => parseFocusProjects([{ ...old, key }])).toThrow()
  }
  expect(() => parseFocusProjects([old, old])).toThrow()
})

it('actual Global ranks a Collection by minimum member priority and maximum trusted activity from different Topics', async () => {
  const at = Date.now() - 10_000, newer = at + 3000, firstProject = composerConfig.workspaces[0]!
  const idle = { state: 'done' as const, source: 'native-hook' as const, observedAt: Date.now(), stateEnteredAt: newer }
  const sessions = [agent('a1', topicBy('a'), at + 1000), agent('project', null, at + 2000),
    { ...agent('b1', topicBy('b'), newer), status: idle, semanticStatus: idle }]
  const preferences = [{ key: focusProjectKey('local', 'retained-project'), pinned: true, note: 'Retained route', color: 'rose' as const, collapsed: false },
    { key: focusCollectionPreferenceKey('local', [categories[0]!.spaceId]), pinned: false, note: '', color: 'default' as const, collapsed: null }]
  useAppStore.setState({ sessions, config: { ...config, focus: { ...config.focus!, projects: preferences } } })
  await render()
  expect(card('a1').dataset.bucket).toBe('working'); expect(card('b1').dataset.bucket).toBe('idle')
  expect(laneFor('a1')).toBe(laneFor('b1'))
  const scope = laneFor('a1').dataset.focusCollection
  expect(laneFor('a1').querySelector('time')?.dateTime).toBe(new Date(newer).toISOString())
  expect(containerOrder()).toEqual(['Research', firstProject.id])
  const original = [card('a1'), card('b1'), card('project')]
  await arrange()
  expect(containerOrder()).toEqual(['Research', firstProject.id])
  expect([card('a1'), card('b1'), card('project')]).toEqual(original)
  expect(useAppStore.getState().sessions).toBe(sessions)
  await chooseFocusFilter(host, 'state', 'working')
  expect(card('b1')).toBeNull()
  expect(laneFor('a1').dataset.focusCollection).toBe(scope)
  expect(useAppStore.getState().config?.focus?.projects).toBe(preferences)
  expect(laneFor('a1').querySelector('time')?.dateTime).toBe(new Date(newer).toISOString())
  expect(containerOrder()).toEqual(['Research', firstProject.id])
  await chooseFocusFilter(host, 'state', 'all')
  expect(laneFor('a1').querySelector('time')?.dateTime).toBe(new Date(newer).toISOString())
})

it('actual Global first entry ignores a hidden partial arrival route and uses current trusted group activity', async () => {
  const { firstProject, sessions } = await independentContainerScene(false, ['hot-topic'])
  const original = useAppStore.getState().sessions.find(session => session.id === 'hot-topic')!
  expect(original).toBeDefined()
  const newer = Date.now() - 1
  await act(async () => useAppStore.setState({ sessions: sessions.map(session => session.id === 'cold-topic'
    ? { ...session, semanticStatus: { ...session.semanticStatus!, stateEnteredAt: newer } } : session) }))
  const before = useAppStore.getState()
  await render(null, true)
  expect(containerOrder(), JSON.stringify({ order: containerOrder(), shown: mainCards() })).toEqual(['Engineering', 'Research', firstProject.id, 'second-project'])
  // First visibility also confirms the Collection index; that legitimate initial classification may reparent its pending slot.
  expect(card('hot-topic')).not.toBeNull()
  expect(laneFor('hot-topic').textContent).toContain('Research')
  expect(host.querySelectorAll('[data-focus-presentation-session="hot-topic"]')).toHaveLength(1)
  expect(useAppStore.getState().sessions.find(session => session.id === 'hot-topic')).toBe(original)
  for (const field of ['tabs', 'layouts', 'sessions', 'agentComposerDrafts', 'agentSteerQueues', 'agentFocus'] as const) expect(useAppStore.getState()[field]).toBe(before[field])
})

it('the actual route hook does not freeze confirmed partial group facts received while hidden', async () => {
  const { firstProject, sessions } = await independentContainerScene(false, ['hot-topic'])
  const initial = readCollectionLanes().scan
  const research = focusCollectionPreferenceKey('local', [categories[0]!.spaceId])
  expect(initial.map(focusScanOrderKey)).toEqual([research])
  await act(async () => root.render(<OriginalFocusRoute lanes={initial} visible={false} />))
  const original = host.querySelector('[data-original-route-key]')
  const newer = Date.now() - 1
  await act(async () => useAppStore.setState({ sessions: sessions.map(session => session.id === 'cold-topic'
    ? { ...session, semanticStatus: { ...session.semanticStatus!, stateEnteredAt: newer } } : session) }))
  const current = readCollectionLanes().scan
  await act(async () => root.render(<OriginalFocusRoute lanes={current} visible={false} />))
  await act(async () => root.render(<OriginalFocusRoute lanes={current} visible />))
  expect(renderedRouteKeys()).toEqual([focusCollectionPreferenceKey('local', [categories[1]!.spaceId]), research,
    focusProjectKey('local', firstProject.id), focusProjectKey('local', 'second-project')])
  expect([...host.querySelectorAll('[data-original-route-key]')].find(element => element.getAttribute('data-original-route-key') === research)).toBe(original)
})

it('the actual route hook arranges its first confirmed aggregate batch after an empty visible frame', async () => {
  const at = Date.now() - 10_000, idle = { state: 'done' as const, source: 'native-hook' as const, observedAt: Date.now(), stateEnteredAt: at + 3000 }
  useAppStore.setState({ sessions: [agent('a1', topicBy('a'), at + 1000), agent('project', null, at + 2000),
    { ...agent('b1', topicBy('b'), at + 3000), status: idle, semanticStatus: idle }] })
  const lanes = readCollectionLanes().scan, collection = lanes.find(lane => lane.collection)!, project = lanes.find(lane => !lane.collection)!
  expect(lanes).toHaveLength(2); expect(collection.orderPriority).toBe(project.orderPriority)
  expect(collection.lastActivityAt).toBeGreaterThan(project.lastActivityAt!)
  await act(async () => root.render(<OriginalFocusRoute lanes={[]} visible />))
  expect(renderedRouteKeys()).toEqual([])
  await act(async () => root.render(<OriginalFocusRoute lanes={lanes} visible />))
  expect(renderedRouteKeys()).toEqual([focusCollectionPreferenceKey('local', [categories[0]!.spaceId]), focusProjectKey('local', composerConfig.workspaces[0]!.id)])
})

it('the original filtered Collection projection keeps complete Pin and task scope with only displayed presentation references', () => {
  const { state, scan } = readCollectionLanes(), complete = scan.find(lane => lane.collection?.categories.length === 2)!
  expect(complete).toBeDefined()
  const filtered = filterFocusScanLanes([complete], () => true, new Set([JSON.stringify(['local', 'c1'])]))
  expect(filtered).toHaveLength(1)
  const shown = filtered[0]!
  expect(shown.collection?.categories).toBe(complete.collection!.categories)
  expect(focusScanPreferenceKey(shown)).toBe(focusCollectionPreferenceKey('local', categories.slice(0, 2).map(category => category.spaceId)))
  expect(shown.lastActivityAt).toBe(complete.lastActivityAt); expect(shown.orderPriority).toBe(complete.orderPriority)
  const task = focusGroupTaskReference(shown, state.config!.workspaces)
  expect(task.scope).toEqual({ kind: 'collection', hostId: 'local', categorySpaceIds: categories.slice(0, 2).map(category => category.spaceId).sort() })
  expect(task.selection).toEqual({ kind: 'members', references: [{ hostId: 'local', contextId: 'c1' }] })
  expect(shown.collection?.topics.flatMap(topic => topic.contextRefs)).toEqual([{ hostId: 'local', id: 'c1' }])
})

it('keeps the reading order through filtering and uses current clocks on reentry without replacing original work', async () => {
  const { firstProject } = await independentContainerScene()
  const reference = { displayWorkspaceId: scratchWorkspace.id, groupId: 'group-' + scratchWorkspace.id, tabId: 'tab-hot-topic', regionId: 'region-hot-topic' }
  await render(reference)
  const expected = ['Research', firstProject.id, 'second-project', 'Engineering'], kept = card('hot-topic')
  const newer = Date.now() - 1
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === 'cold-topic' && session.kind === 'agent'
    ? { ...session, semanticStatus: { ...session.semanticStatus!, stateEnteredAt: newer } } : session) })))
  expect(containerOrder()).toEqual(expected)
  await search('Task hot-topic'); expect(containerOrder()).toEqual(['Research'])
  await search(''); expect(containerOrder()).toEqual(expected); expect(card('hot-topic')).toBe(kept)
  const bodies = new Map(['hot-topic', 'cold-topic', 'project', 'second-project', 'checkout'].map(id => [id, card(id)]))
  const rows = host.querySelector<HTMLElement>('.focus-project-lanes__rows')!; rows.scrollTop = 73
  const before = useAppStore.getState()
  await render(reference, false); await render(reference, true)
  expect(containerOrder()).toEqual(expected)
  await act(async () => useAppStore.setState({ mainSurface: 'workbench' }))
  await act(async () => useAppStore.setState({ mainSurface: 'agents' }))
  expect(containerOrder()).toEqual(['Engineering', 'Research', firstProject.id, 'second-project'])
  expect(rows.scrollTop).toBe(73)
  expect(laneFor('hot-topic').dataset.focusCurrent).toBe('true')
  for (const [id, body] of bodies) expect(card(id)).toBe(body)
  for (const field of ['tabs', 'layouts', 'sessions', 'agentComposerDrafts', 'agentSteerQueues', 'agentFocus'] as const) expect(useAppStore.getState()[field]).toBe(before[field])
})

async function clickDerive(selector: string) {
  const button = document.querySelector<HTMLButtonElement>(selector)
  expect(button, selector).toBeTruthy()
  await act(async () => { button!.focus(); button!.click() })
  await settle()
}
async function reviewCollectionTask() {
  await clickDerive('[aria-label="Project preferences · Research"]')
  await clickDerive('[data-mote-task-action-id="organize"]')
  if (!document.querySelector('[data-derive-target="new-agent"][aria-pressed="true"]')) await clickDerive('[data-derive-target="new-agent"]')
  expect(document.querySelector('[data-derived-page]')).toBeTruthy()
  expect(document.querySelector('[aria-label="Project for new Agent"]')).toBeNull()
  return document.querySelector('[aria-label="Launcher destination"]')?.textContent
}

it('prepares one original Collection Topic across sources, repeating the same creation after a lost response', async () => {
  const original = useAppStore.getState(), category = categories[0]!
  const start = vi.fn(), terminal = vi.fn()
  let created: ScratchTopicSnapshot
  const create = vi.spyOn(api.topics, 'call').mockRejectedValueOnce(new Error('Creation receipt unavailable'))
    .mockImplementation(async (_method, params) => {
      const { topicId } = params as { topicId: string }
      created = { ...moteTopic(topicId, 'New Topic', false), kind: 'topic' }
      return { topic: { topicId, hostId: scratchWorkspace.hostId, zoneId: source(created).zoneId,
        ownerSpaceId: category.spaceId, projectSpaceIds: [category.spaceId], categorySpaceIds: [category.spaceId], chatIds: [], spatialRevision: 2, title: created.title, summary: '', directoryPath: created.directoryPath },
        diskDurability: 'confirmed' }
    })
  vi.spyOn(api.scratch, 'readTopic').mockImplementation(async () => created)
  useAppStore.setState({ promoteWarmTerminal: terminal, launchAgent: start, refreshSpatialState: async () => {
    const address = source(created)
    useAppStore.setState({ spaceZoneBindings: { ...bindings, [address.zoneId]: { spaceId: address.spaceId, topicId: created.id,
      workspaceId: scratchWorkspace.id, directoryPath: created.directoryPath, contentKind: 'topic', relations: { [category.spaceId]: true },
      resource: { kind: 'home', hostId: 'local', directoryPath: created.directoryPath, branch: null } } } })
  } })
  await render()
  const destination = await reviewCollectionTask()
  expect(destination).toContain('Research')
  expect(destination).toContain('New Topic')
  expect(create).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs).toBe(original.tabs)
  await clickDerive('[data-task-confirm]')
  expect(create).toHaveBeenCalledWith('topic.create', { topicId: expect.any(String), title: 'New Topic', spaceId: category.spaceId })
  expect(document.querySelector('[data-derived-page]')?.textContent).toContain('Creation receipt unavailable')
  expect(useAppStore.getState().tabs).toBe(original.tabs)
  const open = vi.spyOn(useAppStore.getState(), 'openLauncher').mockReturnValueOnce(undefined)
  await clickDerive('[data-task-confirm]')
  expect(document.querySelector('[data-derived-page]')?.textContent).toContain('No Launcher was opened')
  expect(useAppStore.getState().tabs).toBe(original.tabs)
  await clickDerive('[data-task-confirm]')
  expect(open).toHaveBeenCalledTimes(2)
  expect(create).toHaveBeenCalledTimes(3)
  expect(create.mock.calls[2]).toEqual(create.mock.calls[0])
  expect(create.mock.calls[1]).toEqual(create.mock.calls[0])
  const state = useAppStore.getState(), added = Object.values(state.tabs).filter(tab => !original.tabs[tab.id])
  expect(added).toHaveLength(1)
  const tab = added[0]!, region = tab.layout.activeRegionId
  expect(tab).toMatchObject({ workspaceId: scratchWorkspace.id, topicId: created!.id, space: { zoneId: source(created!).zoneId } })
  expect(tab.regions[region]?.kind).toBe('launcher')
  expect(state.agentComposerDrafts[region]).toBeTruthy()
  expect(state.agentComposerNotes[region]).toContain('focus read --ref -')
  expect(state.agentComposerDrafts.a1).toBe('Original unsent input')
  expect(start).not.toHaveBeenCalled()
  expect(terminal).not.toHaveBeenCalled()
})

it('reuses the exact original Topic Zone for checked sources in one Topic of a larger Collection', async () => {
  const original = useAppStore.getState(), create = vi.spyOn(api.topics, 'call')
  await render()
  for (const id of ['a1', 'a2']) await clickDerive(`[aria-label="Select Task ${id}"]`)
  expect(await reviewCollectionTask()).toContain(topicBy('a').title)
  await clickDerive('[data-task-confirm]')
  expect(create).not.toHaveBeenCalled()
  const added = Object.values(useAppStore.getState().tabs).filter(tab => !original.tabs[tab.id])
  expect(added).toHaveLength(1)
  expect(added[0]).toMatchObject({ workspaceId: scratchWorkspace.id, topicId: topicBy('a').id, space: { zoneId: source(topicBy('a')).zoneId } })
})

it('does not redirect a Collection task to a same-name replacement while its review is open', async () => {
  const original = useAppStore.getState(), create = vi.spyOn(api.topics, 'call')
  await render()
  expect(await reviewCollectionTask()).toContain('Research')
  await act(async () => useAppStore.setState({ topicCategories: [category('replacement', 'Research'), ...categories.slice(1)] }))
  await clickDerive('[data-task-confirm]')
  expect(create).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs).toBe(original.tabs)
  expect(document.querySelector('[data-derived-page]')?.textContent).toContain('original Topic or project changed')
})

it('keeps every original Topic of one multi-location Agent and allows correcting the shared category', async () => {
  const { state, scan } = readCollectionLanes()
  const group = scan.find(item => item.collection?.categories.length === 2)!
  const refs = group.contextRefs.slice(0, 1)
  const both = { ...group, contextRefs: refs, collection: { ...group.collection!,
    topics: group.collection!.topics.map(lane => ({ ...lane, contextRefs: refs })) } }
  expect(focusTaskTopics(state, [], both)?.topics.map(item => item.topicId).sort()).toEqual([topicBy('c').id, topicBy('d').id].sort())
  await render()
  await clickDerive('[aria-label^="Group preferences · Multiple projects"]')
  await clickDerive('[data-mote-task-action-id="organize"]')
  if (!document.querySelector('[data-derive-target="new-agent"][aria-pressed="true"]')) await clickDerive('[data-derive-target="new-agent"]')
  const field = () => document.querySelector<HTMLButtonElement>('[aria-label="Project for new Topic"]')!
  expect(document.querySelector('[aria-label="Project for new Agent"]')).toBeNull()
  for (const category of categories.slice(0, 2)) {
    await chooseField(field(), category.spaceId)
    expect(field().textContent).toContain(category.title)
  }
  expect(useAppStore.getState().tabs).toBe(state.tabs)
})

it('never writes a draft into a different Topic when the requested Zone and Topic disagree', () => {
  const state = useAppStore.getState(), original = topicBy('a')
  useAppStore.setState({ reportError: vi.fn() })
  const id = state.openLauncher({ workspaceId: scratchWorkspace.id, zoneId: source(original).zoneId, topicId: topicBy('b').id,
    reveal: true, initialTask: { prompt: 'keep out of other work' } })
  expect(id).toBeUndefined()
  expect(useAppStore.getState().tabs).toBe(state.tabs)
  expect(useAppStore.getState().agentComposerDrafts).toBe(state.agentComposerDrafts)
})

it.each([true, false])('rechecks all original bindings of a single Topic and opens it under the selected Collection (other parent retained %s)', async otherParent => {
  const { state, scan } = readCollectionLanes()
  const group = scan.find(item => item.collection?.categories.length === 2)!
  const topic = topicBy('c'), zone = source(topic).zoneId
  const lane = group.collection!.topics.find(item => item.topicId === topic.id)!
  const selected = focusTaskTopics(state, [], { ...group, contextRefs: lane.contextRefs })!
  expect(selected.topics).toHaveLength(1)
  const create = vi.spyOn(api.topics, 'call')
  const prepare = () => prepareFocusTopicLauncher(selected, categories[1], topic.id, 'Review the original', () => true)
  const binding = bindings[zone]!
  for (const changed of [
    { ...binding, topicId: topicBy('d').id },
    { ...binding, directoryPath: topicBy('d').directoryPath },
    { ...binding, relations: { [categories[0]!.spaceId]: true } }
  ]) {
    useAppStore.setState({ spaceZoneBindings: { ...bindings, [zone]: changed } })
    await expect(prepare()).rejects.toThrow('original Topic or project changed')
    expect(useAppStore.getState().tabs).toBe(state.tabs)
  }
  useAppStore.setState({ spaceZoneBindings: bindings })
  await expect(prepareFocusTopicLauncher(selected, categories[1], topicBy('d').id, 'Review', () => true)).rejects.toThrow('original Topic')
  // Choosing the second parent does not depend on continued membership in the first.
  useAppStore.setState({ spaceZoneBindings: otherParent ? bindings : { ...bindings, [zone]: { ...binding, relations: { [categories[1]!.spaceId]: true } } },
    reportError: error => { throw error } })
  const prepared = await prepare()
  expect(prepared).toMatchObject({ topicId: topic.id })
  const tab = useAppStore.getState().tabs[prepared!.tabId]!
  expect(tab.space).toEqual(source(topic))
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: categories[1]!.spaceId, zoneId: zone, topicId: topic.id })
  const here = focusTaskTopics(useAppStore.getState(), [], { ...group, contextRefs: lane.contextRefs })
  expect(here?.displaySpaceId).toBe(categories[1]!.spaceId)
  useAppStore.setState({ workbenchSpaceSelection: null, mainSurface: 'agents' })
  prepared!.open()
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: categories[1]!.spaceId, tabId: tab.id })
  expect(useAppStore.getState().mainSurface).toBe('workbench')
  expect(create).not.toHaveBeenCalled()
})
