// @vitest-environment happy-dom
import { act } from 'react'
import { createWorkspaceLayout, moveTabToNewGroup, splitWorkbenchRegion } from '@agentmux/layout'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMoteApp, moteClick, selectMoteThreadCategory, settleMoteApp, type MoteAppFixture } from './fixtures/mote-app'
import { customAgent, customTab, defaultAgent, defaultTab, moteTopics, scratchWorkspace } from './fixtures/mote-workface'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { readPmoTeamsTopicFloatingState, requestPmoTeamsTopicFloatingOpen } from '../src/renderer/src/lib/pmo-teams-topic-floating'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import type { MoteDialoguePage } from '@agentmux/core/mote-dialogue'

let app: MoteAppFixture
const main = { hostId: 'local', sessionId: defaultAgent.id, displayWorkspaceId: scratchWorkspace.id,
  groupId: 'mote-group', tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId }
const source: Extract<MoteDialoguePage['links'][number], { kind: 'work' }> = {
  kind: 'work', identity: { hostId: 'local', moteId: moteTopics[0]!.id }, sequence: 1, eventId: 'original-work', operationId: 'link-original', associatedAt: 1,
  mainRoleRevision: 'original-main', main: { hostId: 'local', agentSessionId: defaultAgent.id },
  origin: { hostId: 'local', messageId: 'original-source', threadId: 'original-wire-thread', senderSessionId: defaultAgent.id,
    recipientSessionId: customAgent.id, createdAt: 1 }
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll<HTMLButtonElement>('button')]
  .find(node => node.textContent?.trim() === name || node.getAttribute('aria-label') === name)!
const workPanel = () => app.panel().querySelector<HTMLElement>('.mote-threads-panel:not([hidden])')!

beforeEach(() => {
  app = createMoteApp()
  const topics = moteTopics.map((topic, index) => index ? topic : { ...topic, quickMode: {
    status: 'saved' as const, version: 'original-doc', defaults: { conversation: main }
  } })
  useAppStore.setState({ scratchTopicSnapshots: { [scratchWorkspace.id]: {
    scope: scratchTopicsScope(scratchWorkspace), topics, revision: 0, error: null, reading: false
  } } })
  vi.mocked(api.scratch.listTopics).mockResolvedValue(topics)
  vi.mocked(api.scratch.readTopic).mockImplementation(async (_workspace, id) => topics.find(topic => topic.id === id) ?? null)
  vi.spyOn(api.moteDialogue, 'read').mockImplementation(async ({ target }) => ({ main: { target,
    identity: source.identity, status: 'ready', resource: null, documentRevision: 'original-doc', roleRevision: 'original-main', current: main, issue: null },
    links: [source], incarnation: 'original-links', throughSequence: 1, next: null,
    coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null }))
  vi.spyOn(api.motePreferences, 'read').mockResolvedValue({ status: 'unconfirmed', issue: 'Read-only settings fixture', source: null,
    choices: { executors: [], conversations: [], destinations: [] }, defaults: {}, maintenance: { status: 'unconfirmed', schedule: null, issue: null } } as never)
  vi.spyOn(api.moteDialogue, 'inspectRecovery').mockResolvedValue({ operation: null })
  vi.spyOn(api.files, 'readDirectory').mockResolvedValue([])
  vi.spyOn(api.sessions, 'dispatch').mockResolvedValue({ hostId: 'local', source: { envelope: { ...source.origin, body: 'Keep the original scoped result' } },
    dispatch: { sourceMessageId: source.origin.messageId, threadId: source.origin.threadId, ownerAgentSessionId: defaultAgent.id,
      workerAgentSessionId: customAgent.id, openedAt: 1, originAwaits: false, events: [] }, replies: [], identityDiagnostics: [] } as never)
})
afterEach(async () => { await app.dispose() })

async function openOriginalWork() {
  await app.mount()
  expect(app.container.querySelector('aside[aria-label="Focus workspace"]')).toBeNull()
  await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: moteTopics[0]!.id }))
  await settleMoteApp()
  await selectMoteThreadCategory(app.panel(), 'work')
  await vi.waitFor(() => expect(workPanel()?.querySelector('.mote-work-event > button[aria-expanded]')).not.toBeNull())
  await moteClick(workPanel().querySelector<HTMLButtonElement>('.mote-work-event > button[aria-expanded]')!)
  await vi.waitFor(() => expect(workPanel().querySelector('[data-focus-creation-tree] [aria-label^="继续原工作"]')).not.toBeNull())
}

it('the actual Club workface opens an original worker occurrence after that Thread belongs to another Club', async () => {
  const identities = () => useAppStore.getState().sessions.map(session => ({ id: session.id, control: session.control, workspacePath: session.workspacePath }))
  const sessions = identities(), drafts = useAppStore.getState().agentComposerDrafts
  await openOriginalWork()
  await moteClick(workPanel().querySelector<HTMLButtonElement>('[aria-label^="继续原工作"]')!)
  const state = useAppStore.getState()
  expect(state.workbenchSpaceSelection).toMatchObject({ workspaceId: scratchWorkspace.id, groupId: 'mote-group',
    tabId: customTab.id, regionId: customTab.layout.activeRegionId })
  expect(state.mainSurface).toBe('agents')
  expect(readPmoTeamsTopicFloatingState().open).toBe(false)
  await vi.waitFor(() => {
    expect(app.container.querySelector('.global-focus-surface:not([hidden]) aside[aria-label="Focus workspace"]')).not.toBeNull()
    expect(app.container.querySelector('.global-focus-surface:not([hidden]) [data-activity-session="' + customAgent.id + '"]')).not.toBeNull()
  })
  expect(identities()).toEqual(sessions); expect(state.agentComposerDrafts).toEqual(drafts)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it('an equal worker SID on a foreign Host does not become an original work occurrence', async () => {
  useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === customAgent.id && session.kind === 'agent'
    ? { ...session, control: { ...session.control, hostId: 'foreign-host' } } : session) }))
  const before = useAppStore.getState().workbenchSpaceSelection
  await openOriginalWork()
  await moteClick(workPanel().querySelector<HTMLButtonElement>('[aria-label^="继续原工作"]')!)
  expect(readPmoTeamsTopicFloatingState().open).toBe(true)
  expect(workPanel().textContent).toContain('原执行成员的位置暂未确认')
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(before)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled()
})

function addOriginalOccurrence(kind: 'different tabs' | 'same-title tabs' | 'same-title groups' | 'same-tab regions') {
  const regionId = 'original-worker-second-region'
  const surface = { kind: 'agent', phase: 'attached', workspaceId: scratchWorkspace.id, regionId, sessionId: customAgent.id } as const
  const secondGroup = kind === 'same-title groups' ? 'second-mote-group' : 'mote-group'
  const secondTab = kind === 'same-tab regions' ? {
    ...customTab, layout: splitWorkbenchRegion(customTab.layout, customTab.layout.activeRegionId, 'right', regionId),
    regions: { ...customTab.regions, [regionId]: surface }
  } : { ...createWorkbenchTab('original-worker-second-tab', surface, kind === 'different tabs' ? 'Review the original evidence' : 'Analyst work'), topicId: customTab.topicId }
  useAppStore.setState(state => {
    const tabs = { ...state.tabs, [secondTab.id]: secondTab }
    const layout = createWorkspaceLayout('mote-group', Object.values(tabs).filter(tab => tab.workspaceId === scratchWorkspace.id).map(tab => tab.id))
    return { tabs, layouts: { ...state.layouts, [scratchWorkspace.id]: kind === 'same-title groups'
      ? moveTabToNewGroup(layout, secondTab.id, 'mote-group', 'mote-group', 'right', secondGroup) : layout } }
  })
  return { workspaceId: scratchWorkspace.id, groupId: secondGroup, tabId: secondTab.id, regionId }
}

async function chooseOriginalPositions() {
  await openOriginalWork()
  await moteClick(workPanel().querySelector<HTMLButtonElement>('[aria-label^="继续原工作"]')!)
  return [...workPanel().querySelectorAll<HTMLButtonElement>('[aria-label="选择原工作位置"] .mote-threads-panel__location')]
}

it.each([
  ['different tabs', ['Analyst work', 'Review the original evidence'], ['', '']],
  ['same-title tabs', ['Analyst work', 'Analyst work'], ['页签 3', '页签 6']],
  ['same-title groups', ['Analyst work', 'Analyst work'], ['组 1', '组 2']],
  ['same-tab regions', ['Analyst work', 'Analyst work'], ['分区 1', '分区 2']]
] as const)('actual Mote dispatch identifies and opens %s with its original work and drafts', async (kind, titles, details) => {
  const target = addOriginalOccurrence(kind)
  const before = useAppStore.getState()
  const choices = await chooseOriginalPositions()
  expect(choices.map(choice => choice.querySelector('strong')?.textContent)).toEqual(titles)
  expect(choices.map(choice => choice.querySelector('small')?.textContent)).toEqual(details.map(detail => detail ? `${scratchWorkspace.name} · ${detail}` : scratchWorkspace.name))
  await moteClick(choices[1]!)
  const state = useAppStore.getState()
  expect(state.workbenchSpaceSelection).toMatchObject(target)
  expect(readPmoTeamsTopicFloatingState().open).toBe(false)
  expect(state.sessions.map(({ id, control, workspacePath }) => ({ id, control, workspacePath })))
    .toEqual(before.sessions.map(({ id, control, workspacePath }) => ({ id, control, workspacePath })))
  expect(state.agentComposerDrafts).toEqual(before.agentComposerDrafts)
  expect(app.launch).not.toHaveBeenCalled()
  expect(app.send).not.toHaveBeenCalled()
  expect(app.stop).not.toHaveBeenCalled()
})

it('actual Mote dispatch retains the original record when a displayed position disappears', async () => {
  const target = addOriginalOccurrence('different tabs')
  const choices = await chooseOriginalPositions()
  expect(choices).toHaveLength(2)
  const before = useAppStore.getState()
  await act(async () => useAppStore.setState(state => {
    const { [target.tabId]: _removed, ...tabs } = state.tabs
    return { tabs, layouts: { ...state.layouts, [scratchWorkspace.id]: createWorkspaceLayout('mote-group',
      Object.values(tabs).filter(tab => tab.workspaceId === scratchWorkspace.id).map(tab => tab.id)) } }
  }))
  await moteClick(choices[1]!)
  expect(workPanel().querySelector('.mote-threads-panel__body > .mote-conversation__issue[role="status"]')?.textContent).toContain('重读原空间位置')
  const originalEvent = workPanel().querySelector('[data-mote-work-event="original-work"]')
  expect(originalEvent?.querySelector('[aria-expanded="true"]')).not.toBeNull()
  expect(workPanel().textContent).toContain('original-source / original-wire-thread')
  expect(readPmoTeamsTopicFloatingState().open).toBe(true)
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(before.workbenchSpaceSelection)
  expect(useAppStore.getState().agentComposerDrafts).toEqual(before.agentComposerDrafts)
  expect(app.launch).not.toHaveBeenCalled()
  expect(app.send).not.toHaveBeenCalled()
  expect(app.stop).not.toHaveBeenCalled()
})
