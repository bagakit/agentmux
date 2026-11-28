// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PMO_TEAMS_TOPIC_ID, scratchTopicDirectoryName } from '@agentmux/host/mote-model'
import { api } from '../src/renderer/src/lib/api'
import { DEFAULT_MOTE_BEHAVIOR, serializeMoteBehaviorDocument } from '../src/renderer/src/lib/mote-behavior'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../src/renderer/src/store'
import { createMoteApp, moteClick, type MoteAppFixture } from './fixtures/mote-app'
import { defaultAgent, defaultTab, moteDirectoryListing, moteTopics, neighborAgent, neighborTab, scratchWorkspace } from './fixtures/mote-workface'

vi.mock('../src/renderer/src/components/EditorPane', () => ({ EditorPane: () => createElement('div', { 'data-original-editor': true }) }))

const rootPath = scratchTopicDirectoryName(PMO_TEAMS_TOPIC_ID)
const savedName = 'Launch research and decision review'
const revision = 'sha256:' + 'a'.repeat(64)
const main = { hostId: 'local', sessionId: defaultAgent.id, displayWorkspaceId: scratchWorkspace.id, groupId: 'mote-group',
  tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId }
let app: MoteAppFixture
let behavior: string | null

function button(root: ParentNode, name: string) {
  const entry = [...root.querySelectorAll<HTMLButtonElement>('button')].find(node => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === name)
  expect(entry, name).toBeDefined()
  return entry!
}

async function profile() {
  await moteClick(button(app.container, 'Profile'))
  const panel = app.container.querySelector<HTMLElement>('[role="tabpanel"][aria-label="Mote profile"]')
  expect(panel?.closest('[hidden], [inert]')).toBeNull()
  return panel!
}

function visibleRegion(regionId: string) {
  return [...app.container.querySelectorAll(`[data-workbench-region-id="${regionId}"]`)].find(node => !node.closest('[hidden], [inert], [aria-hidden="true"]'))
}

beforeEach(() => {
  app = createMoteApp()
  behavior = DEFAULT_MOTE_BEHAVIOR
  const topics = moteTopics.map(topic => topic.id === PMO_TEAMS_TOPIC_ID ? { ...topic, title: savedName, summary: 'I keep the research tied to the original sources.' } : topic)
  vi.mocked(api.scratch.listTopics).mockResolvedValue(topics)
  vi.mocked(api.scratch.readTopic).mockImplementation(async (_workspace, id) => topics.find(topic => topic.id === id) ?? null)
  useAppStore.setState(state => ({ projectRailOpen: true, toolsOpen: true, explorerCollapsed: { [scratchWorkspace.id]: false },
    scratchTopicSnapshots: { ...state.scratchTopicSnapshots, [scratchWorkspace.id]: { ...state.scratchTopicSnapshots[scratchWorkspace.id]!, topics } },
    agentComposerDrafts: { ...state.agentComposerDrafts, [neighborAgent.id]: 'Keep the original research question.' } }))
  vi.spyOn(api.moteDialogue, 'read').mockImplementation(async ({ target }) => ({
    main: { target, identity: { hostId: main.hostId, moteId: PMO_TEAMS_TOPIC_ID }, status: 'ready', resource: null,
      documentRevision: revision, roleRevision: 'original-main', current: main, issue: null },
    links: [], incarnation: 'links', throughSequence: 0, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null
  }))
  vi.spyOn(api.files, 'readPublic').mockImplementation(async params => {
    const path = rootPath + '/' + params.path
    const resource = { ...params.expectedResource, zoneId: params.zoneId, zonePath: scratchWorkspace.path + '/' + rootPath, path }
    if (params.path === 'BEHAVIOR.md' && behavior === null)
      return { resource, result: { status: 'unknown', code: 'FIXTURE_BEHAVIOR_UNKNOWN', message: 'The original preferences could not be read.' } }
    const content = params.path === 'BEHAVIOR.md' ? behavior!
      : params.path === 'MEMORY.md' ? '# Memory\n\nRead the original decision first.' : '# ' + savedName + '\n\nOriginal context.'
    return { resource, result: { status: 'read', document: { path, content, revision } } }
  })
  vi.spyOn(api.files, 'listPublic').mockImplementation(async params => moteDirectoryListing(params, rootPath, []))
  vi.spyOn(api.files, 'readDirectory').mockResolvedValue([])
  vi.spyOn(api.files, 'observe').mockResolvedValue()
  vi.spyOn(api.files, 'unobserve').mockResolvedValue()
  vi.spyOn(api.files, 'write')
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
})

afterEach(async () => { await app.dispose() })

describe('Mote profile journey', () => {
  it('introduces the original Mote, offers one editable empty behavior summary and keeps memory reads on demand', async () => {
    await app.mount()
    const panel = await profile()
    const identity = panel.querySelector('[aria-label="Mote identity"]')!
    const summary = identity.querySelector('.mote-behavior-summary')!
    expect(identity.querySelector('h2')?.textContent).toBe(savedName)
    expect(app.container.querySelector('.mote-space-frame__header .mote-conversation-identity__name')?.textContent).toBe(savedName)
    expect(identity.querySelector('.mote-details__introduction p')?.textContent).toBe('I keep the research tied to the original sources.')
    expect(identity.querySelectorAll('[aria-label="Rename Mote"]')).toHaveLength(1)
    expect(identity.querySelector('[aria-label="Profile actions"]')).toBeNull()
    expect(summary.querySelector('h3')?.textContent).toBe('How we work together')
    expect(summary.querySelector('.mote-behavior-summary__choices')).toBeNull()
    expect(summary.querySelector('.mote-behavior-summary__empty')?.textContent).toBe('No preferences set yet.')

    const read = vi.mocked(api.files.readPublic)
    expect(read.mock.calls.some(([request]) => request.path === 'MEMORY.md' || request.path === 'SOUL.md')).toBe(false)
    const details = summary.querySelector<HTMLDetailsElement>('.mote-behavior-summary__details')!
    const readsBeforeDisclosure = read.mock.calls.length
    expect(details.open).toBe(false)
    await moteClick(details.querySelector('summary')!)
    expect(details.open).toBe(true)
    expect([...details.querySelectorAll('dt')].map(node => node.textContent)).toEqual(['Conversation', 'Understanding', 'Recommendations', 'Moving forward'])
    expect(read).toHaveBeenCalledTimes(readsBeforeDisclosure)

    const memory = panel.querySelector<HTMLDetailsElement>('.mote-memory')!
    await moteClick(memory.querySelector('summary')!)
    await vi.waitFor(() => expect(memory.textContent).toContain('Read the original decision first.'))
    expect(read.mock.calls.filter(([request]) => request.path === 'MEMORY.md')).toHaveLength(1)

    const before = useAppStore.getState()
    for (const [entry, dialogTitle] of [
      ['Rename Mote', 'Rename Mote'], ['Edit profile', 'Edit profile'], ['Edit behavior settings', 'Behavior settings'], ['Mote settings', 'Mote settings']
    ] as const) {
      const invoker = button(identity, entry)
      await moteClick(invoker)
      const dialog = [...document.querySelectorAll('[role="dialog"]')].find(item => item.querySelector('h2')?.textContent === dialogTitle)
      expect(dialog, dialogTitle).toBeDefined()
      await moteClick(button(dialog!, 'Cancel'))
      await vi.waitFor(() => expect(document.activeElement).toBe(invoker))
    }
    expect(useAppStore.getState().tabs).toBe(before.tabs)
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(api.files.write).not.toHaveBeenCalled()
    expect(app.launch).not.toHaveBeenCalled()
    expect(app.send).not.toHaveBeenCalled()
  })

  it('shows only saved choices at a glance and distinguishes an unconfirmed read from empty preferences', async () => {
    behavior = serializeMoteBehaviorDocument(DEFAULT_MOTE_BEHAVIOR, { engagement: 'I', custom: 'Start with the sources.' })
    await app.mount()
    const panel = await profile()
    const summary = panel.querySelector('.mote-behavior-summary')!
    const choices = () => [...summary.querySelectorAll('[data-behavior-axis]')]
    expect(choices().map(row => row.getAttribute('data-behavior-axis'))).toEqual(['engagement'])
    expect(summary.querySelector('.mote-behavior-summary__tag')).toBeNull()
    expect(summary.querySelector('.mote-behavior-summary__empty')).toBeNull()
    await moteClick(summary.querySelector<HTMLElement>('.mote-behavior-summary__details > summary')!)
    expect(summary.querySelector('.mote-behavior-summary__custom')?.textContent).toContain('Start with the sources.')

    behavior = null
    await act(async () => useAppStore.setState({ workspaceFileRevisions: { [scratchWorkspace.id]: 1 } }))
    await vi.waitFor(() => expect(summary.textContent).toContain('Saved behavior is unconfirmed'))
    expect(choices()).toHaveLength(0)
    expect(summary.querySelector('.mote-behavior-summary__empty')).toBeNull()
    expect(button(summary, 'Edit behavior settings').disabled).toBe(false)
    expect(api.files.write).not.toHaveBeenCalled()
  })

  it('reopens the exact original member and returns to the original main conversation with both drafts', async () => {
    await app.mount()
    const panel = await profile(), before = useAppStore.getState()
    const discussions = panel.querySelector('[data-mote-discussions="recent"]')!
    expect(discussions.querySelector('[aria-current]')).toBeNull()
    const member = discussions.querySelector<HTMLButtonElement>(`[data-mote-discussion="${neighborTab.id}"]`)!
    await moteClick(member)
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ tabId: neighborTab.id, groupId: main.groupId, regionId: neighborTab.layout.activeRegionId })
    expect(visibleRegion(neighborTab.layout.activeRegionId)).toBeDefined()
    expect(visibleRegion(neighborTab.layout.activeRegionId)!.querySelector(`[data-activity-session="${neighborAgent.id}"]`)).not.toBeNull()
    expect(app.container.querySelector('[data-mote-space]')?.getAttribute('data-mote-page')).toBe('threads')

    const again = await profile()
    const openMain = button(again, 'Open main conversation')
    await moteClick(openMain)
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ tabId: main.tabId, groupId: main.groupId, regionId: main.regionId })
    expect(visibleRegion(main.regionId)).toBeDefined()
    expect(useAppStore.getState().tabs).toBe(before.tabs)
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(app.launch).not.toHaveBeenCalled()
    expect(app.stop).not.toHaveBeenCalled()
    expect(app.send).not.toHaveBeenCalled()
  })

  it('keeps the original launcher accessible when a saved tab has no Agent conversation', async () => {
    const draftTab = { ...createWorkbenchTab('retained-launcher-tab', { kind: 'launcher', workspaceId: scratchWorkspace.id, regionId: 'retained-launcher-region' },
      'Unsent original work'), topicId: PMO_TEAMS_TOPIC_ID }
    useAppStore.setState(state => {
      const layout = state.layouts[scratchWorkspace.id]!
      return { tabs: { ...state.tabs, [draftTab.id]: draftTab },
        layouts: { ...state.layouts, [scratchWorkspace.id]: { ...layout, groups: layout.groups.map(group => ({ ...group, tabOrder: [...group.tabOrder, draftTab.id] })) } },
        agentComposerDrafts: { ...state.agentComposerDrafts, [draftTab.layout.activeRegionId]: 'An original unsent launcher question.' } }
    })
    await app.mount()
    const panel = await profile(), before = useAppStore.getState()
    const row = panel.querySelector<HTMLButtonElement>(`[data-mote-discussions="recent"] [data-mote-discussion="${draftTab.id}"]`)!
    expect(row).not.toBeNull()
    await moteClick(row)
    expect(visibleRegion(draftTab.layout.activeRegionId)).toBeDefined()
    expect(app.container.querySelector('[data-mote-workface]')?.getAttribute('data-mote-workface-presentation')).toBe('workface')
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(app.launch).not.toHaveBeenCalled()
  })
})
