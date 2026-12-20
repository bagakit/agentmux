// @vitest-environment happy-dom
import { act, startTransition, Suspense, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { AgentMuxSpaceCatalog, TopicCategory } from '@agentmux/core/control'
import { directoryIdentity, homeZoneId, type SpaceZoneBindings } from '../src/shared/space-addresses'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { focusScanOrderKey, focusScanProjectFilters, focusTopicContextKey } from '../src/renderer/src/lib/focus-collection-lanes'
import type { FocusContext } from '../src/renderer/src/lib/focus-context'
import { EMPTY_FOCUS_FILTERS } from '../src/renderer/src/lib/focus-filters'
import { deriveFocusProjectLanes, focusLanesByContext, focusProjectKey, type FocusProjectLane } from '../src/renderer/src/lib/focus-project-lanes'
import { useFocusCollectionLanes } from '../src/renderer/src/lib/use-focus-collection-lanes'
import { useFocusOrderChoice, useFocusProjectOrder } from '../src/renderer/src/lib/use-focus-project-order'
import { useFocusTaskFilter } from '../src/renderer/src/lib/use-focus-task-filter'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { createClientUiRoot } from './helpers/client-ui-render'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'
import { chooseFocusFilter, focusFilterOptions } from './fixtures/focus-filter-menu'
import { executionAgent, moteConfig, moteTopics, ordinaryAgent, ordinaryTopicId, scratchWorkspace, seedMoteWorkface } from './fixtures/mote-workface'

vi.mock('../src/renderer/src/components/RecentFocusTimeline', () => ({ RecentFocusTimeline: () => null }))
vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))

it.each(['list', 'cards'] as const)('keeps the selected folder and its Topic in %s when the last directory Agent leaves', async focusTaskLayout => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const initial = useAppStore.getState(), host = document.createElement('div')
  document.body.append(host)
  const root = createClientUiRoot(host)
  const project = moteConfig.workspaces.find(workspace => workspace.id === 'project')!
  const topic = moteTopics.find(value => value.id === ordinaryTopicId)!
  const spaceId = directoryIdentity(scratchWorkspace.hostId, topic.directoryPath)
  const projectKey = focusProjectKey(project.hostId, project.id)
  const cards = () => [...host.querySelectorAll<HTMLElement>('.focus-project-lanes__rows button[data-session-id]')]
    .map(card => card.dataset.sessionId).sort()
  try {
    seedMoteWorkface()
    useAppStore.setState({ loading: false, mainSurface: 'agents', focusTaskLayout, sessions: [ordinaryAgent, executionAgent],
      agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } },
      spaceZoneBindings: { [homeZoneId(spaceId)]: { spaceId, workspaceId: scratchWorkspace.id, topicId: topic.id,
        directoryPath: topic.directoryPath, contentKind: 'topic', relations: { [directoryIdentity(project.hostId, project.path)]: true } } } })
    vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: project.hostId, workspacePath: project.path })
    vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'repository', icon: null })
    vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(moteTopics)
    vi.spyOn(api.spatial, 'read').mockResolvedValue({ schemaVersion: 1, revision: 1, graph: desktopSpatialGraph(useAppStore.getState(), moteTopics) })
    await initializeSpatialControlFixture(moteTopics)
    await act(async () => root.render(<GlobalFocusSurface currentReference={null} visible workspaceOpen={false} onSelectContext={vi.fn()} />))
    await chooseFocusFilter(host, 'project', projectKey)
    expect(cards()).toEqual([executionAgent.id, ordinaryAgent.id].sort())
    await act(async () => useAppStore.setState({ sessions: [ordinaryAgent] }))
    expect(cards()).toEqual([ordinaryAgent.id])
    expect(await focusFilterOptions(host, 'project')).toContainEqual({ value: projectKey, text: `${project.name} · 1` })
    await act(async () => useAppStore.setState({ sessions: [executionAgent, ordinaryAgent] }))
    expect(cards()).toEqual([executionAgent.id, ordinaryAgent.id].sort())
    const original = host.querySelector<HTMLButtonElement>(`button[data-session-id="${ordinaryAgent.id}"]`)!
    await act(async () => {
      original.focus()
      original.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
    })
    const rename = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.trim() === 'Rename Agent')
    await vi.waitFor(() => expect(rename()).toBeTruthy())
    await act(async () => rename()!.click())
    const editor = () => host.querySelector<HTMLInputElement>(`.focus-context--renaming[data-session-id="${ordinaryAgent.id}"] input`)
    await vi.waitFor(() => expect(editor()).toBeTruthy())
    const input = editor()!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Unsent Topic rename')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.focus()
      input.setSelectionRange(2, 8)
    })
    for (const sessions of [[ordinaryAgent], [executionAgent, ordinaryAgent]]) {
      await act(async () => useAppStore.setState({ sessions }))
      expect(editor()).toBe(input)
      expect(input.value).toBe('Unsent Topic rename')
      expect([input.selectionStart, input.selectionEnd]).toEqual([2, 8])
      expect(document.activeElement).toBe(input)
      expect(cards()).toEqual(sessions.filter(session => session !== ordinaryAgent).map(session => session.id))
      expect(host.querySelectorAll('.focus-project-launcher-button')).toHaveLength(1)
    }
  } finally {
    await act(async () => root.unmount())
    host.remove()
    document.getElementById('agentmux-window-overlay-host')?.remove()
    useAppStore.setState(initial, true)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

it('keeps committed membership through an abandoned render and an active kind change', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host), zoneId = homeZoneId('original-topic-space')
  const categories = ['a', 'b'].map(id => ({ categoryId: id, hostId: 'local', spaceId: id,
    directoryPath: `/category/${id}`, title: id, revision: 'original' })) satisfies TopicCategory[]
  const lane: FocusProjectLane = { id: 'original-lane', workspaceId: 'workspace', projectId: 'project', projectWorkspaceId: null,
    name: 'Topic', path: '/topic', hostId: 'local',  labels: ['Topic'], topicId: 'topic', recovery: null, summary: null,
    objectKind: 'topic', activeAgentRefs: (['agent']).map(id => ({ hostId: 'local', id })), contextRefs: (['agent']).map(id => ({ hostId: 'local', id })) }
  function source(category: string) {
    const catalog: AgentMuxSpaceCatalog = { zones: [{ zoneId, workspaceId: 'workspace', hostId: 'local', kind: 'home', directoryPath: '/topic', branch: null }],
      spaces: categories.map(value => ({ spaceId: value.spaceId, hostId: value.hostId, kind: 'container', name: value.title, directoryPath: value.directoryPath, projectId: null })),
      bindings: [{ zoneId, spaceId: category }], tabs: [], regions: [], locations: [] }
    const bindings: SpaceZoneBindings = { [zoneId]: { spaceId: 'original-topic-space', workspaceId: 'workspace', topicId: 'topic',
      relations: { [category]: true } } }
    return { catalog, content: { bindings, categories } }
  }
  const a = source('a'), b = source('b'), never = new Promise<never>(() => {}), attempts: string[] = []
  function Board({ data, suspend, unknown }: { data: typeof a; suspend: boolean; unknown: boolean }) {
    const rows = useRef<HTMLDivElement>(null), pointer = useRef({})
    const result = useFocusCollectionLanes([unknown ? { ...lane, objectKind: 'unknown' } : lane], data.catalog, data.content, rows, pointer, true)
    attempts.push(data === b ? 'b' : 'a')
    if (suspend) throw never
    return <div ref={rows}><button>Saved history</button>{result.map(group => <div key={group.id} data-focus-order-key={focusScanOrderKey(group)} data-collection={group.collection?.categories[0]?.spaceId}>
      <input aria-label="Original Agent rename" defaultValue="Unsent rename" />
    </div>)}</div>
  }
  const view = (data: typeof a, suspend = false, unknown = false) => <Suspense fallback={<span>Loading</span>}><Board data={data} suspend={suspend} unknown={unknown} /></Suspense>
  try {
    await act(async () => root.render(view(a)))
    const input = host.querySelector<HTMLInputElement>('input')!
    expect(input).toBeTruthy(); expect(input.parentElement?.dataset.collection).toBe('a')
    await act(async () => { startTransition(() => root.render(view(b, true))) })
    expect(attempts).toContain('b'); expect(host.querySelector('input')).toBe(input)
    await act(async () => { input.focus(); input.setSelectionRange(2, 8) })
    await act(async () => root.render(view(a, false, true)))
    expect(host.querySelector('input')).toBe(input)
    expect(input.parentElement?.dataset.collection).toBe('a')
    expect(input.value).toBe('Unsent rename'); expect([input.selectionStart, input.selectionEnd]).toEqual([2, 8])
    expect(document.activeElement).toBe(input)
    await act(async () => { input.blur(); document.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Tab' })) })
    expect(host.querySelector('input')?.parentElement?.dataset.collection).toBeUndefined()
    await act(async () => root.render(view(a)))
    const history = host.querySelector('button')!
    await act(async () => history.focus())
    await act(async () => root.render(view(b)))
    expect(host.querySelector('input')?.parentElement?.dataset.collection).toBe('b')
    expect(document.activeElement).toBe(history)
  } finally {
    await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals()
  }
})

const hostId = 'local', workspaceId = 'topics'
const categories = ['first', 'second', 'third', 'fourth'].map(spaceId => ({
  hostId, spaceId, title: spaceId, categoryId: spaceId, directoryPath: fixturePath(spaceId), revision: null
}))
function topicBoard(moved: boolean, activity: number) {
  const assignments = { shared: moved ? 'second' : 'first', parallel: moved ? 'second' : 'first',
    neighbor: moved ? 'second' : 'third', independent: moved ? 'fourth' : 'third' }
  const bindings: SpaceZoneBindings = {}
  const catalog: AgentMuxSpaceCatalog = { spaces: categories.map(category => ({ ...category, name: category.title,
    kind: 'container', projectId: null })), zones: [], bindings: [], tabs: [], regions: [], locations: [] }
  for (const [topicId, spaceId] of Object.entries(assignments)) {
    const zoneId = homeZoneId(topicId)
    catalog.zones.push({ zoneId, workspaceId, hostId, kind: 'home', directoryPath: fixturePath(topicId), branch: null })
    catalog.bindings.push({ zoneId, spaceId })
    bindings[zoneId] = { spaceId: topicId, workspaceId, topicId, relations: { [spaceId]: true } }
  }
  const row = (id: string, lastActivityAt: number, bucket: FocusContext['bucket'] = 'working') =>
    ({ id, hostId, workspaceId, liveAgent: true, bucket, lastActivityAt } as FocusContext)
  const rows = [row('editing', activity), row('neighbor', activity + 1), row('unrelated', activity + 2)]
  if (moved) rows.unshift(row('incoming', activity + 3, 'attention'))
  const placements = new Map(rows.map(context => {
    const ids = context.id === 'editing' ? ['shared', 'parallel'] : context.id === 'unrelated' ? ['independent']
      : context.id === 'neighbor' ? ['neighbor'] : ['shared']
    const objects = ids.map(topicId => ({ id: topicId, hostId, workspaceId, topicId, path: fixturePath(topicId), kind: 'topic' as const, name: topicId }))
    return [focusTopicContextKey(hostId, context.id), { objects, occurrenceCount: 0, locations: { status: 'confirmed' as const, occurrences: [] } }]
  }))
  return { rows, lanes: deriveFocusProjectLanes(rows, null, undefined, placements), catalog, content: { bindings, categories } }
}

function TopicBoard({ data }: { data: ReturnType<typeof topicBoard> }) {
  const root = useRef<HTMLDivElement>(null), pointer = useRef({})
  const groups = useFocusCollectionLanes(data.lanes, data.catalog, data.content, root, pointer, true)
  const projects = focusScanProjectFilters(groups)
  const { filterOptions, matched } = useFocusTaskFilter({ rows: data.rows, projects, lanes: focusLanesByContext(data.lanes),
    filters: { ...EMPTY_FOCUS_FILTERS, projects: [{ id: focusProjectKey(hostId, 'second'), name: 'second' }] },
    origins: new Map(), contextKeys: undefined, retained: [], hosts: undefined, interactions: undefined, duration: undefined,
    visible: true, inspecting: true, now: Date.now() })
  const { ordered } = useFocusProjectOrder({ choice: useFocusOrderChoice().choice, lanes: groups, layout: root, pointer, visible: true })
  const count = filterOptions.projects.find(option => option.id === focusProjectKey(hostId, 'second'))?.count
  return <div ref={root} data-count={count} data-matched={matched.map(context => context.id).sort().join()}>
    {ordered.map(group => <div key={group.id} data-focus-order-key={focusScanOrderKey(group)} data-project={group.name}
      data-active={group.activeAgentRefs.length} data-members={group.contextRefs.length} data-pending={group.collection?.pending}
      data-priority={group.orderPriority} data-activity={group.orderTime?.lastActivityAt}>
      {group.contextRefs.map(ref => <input key={ref.id} data-focus-card-key={focusTopicContextKey(ref.hostId, ref.id)} name={ref.id} />)}
    </div>)}
  </div>
}

it.each(['hover', 'edit'])('holds only the occupied project during %s and ranks each segment by its own members', async interaction => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host), activity = Date.now() - 100
  const card = (name: string) => host.querySelector<HTMLInputElement>(`[name="${name}"]`)!
  const group = (name: string) => card(name).parentElement!
  try {
    await act(async () => root.render(<TopicBoard data={topicBoard(false, activity)} />))
    const original = card('editing'), first = group('editing')
    await act(async () => {
      if (interaction === 'hover') original.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
      else original.focus()
    })
    for (const current of [activity + 10, activity + 20]) {
      await act(async () => root.render(<TopicBoard data={topicBoard(true, current)} />))
      expect(card('editing')).toBe(original)
      expect(group('editing')).toBe(first)
      expect(first.dataset.activity).toBe(String(current))
      expect(first.dataset.priority).toBe('1')
      expect(first.dataset.pending).toBe('true')
      expect(first.dataset.members).toBe('1')
      expect(first.dataset.active).toBe('1')
      expect(group('unrelated').dataset.project).toBe('fourth')
      const second = group('incoming')
      expect(second.dataset.project).toBe('second')
      expect(second.dataset.activity).toBe(String(current + 3))
      expect(second.dataset.priority).toBe('0')
      expect(group('neighbor')).toBe(second)
      expect(second.dataset.members).toBe('2')
      expect(host.firstElementChild?.getAttribute('data-matched')).toBe('editing,incoming,neighbor')
      expect(host.firstElementChild?.getAttribute('data-count')).toBe('3')
    }
    await act(async () => {
      if (interaction === 'hover') original.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: card('unrelated') }))
      else card('unrelated').focus()
    })
    expect(group('editing')).toBe(group('incoming'))
    expect(group('editing').dataset.active).toBe('3')
    expect(group('editing').dataset.members).toBe('3')
    expect(host.querySelectorAll('[name="editing"]')).toHaveLength(1)
    expect(first.isConnected).toBe(false)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
