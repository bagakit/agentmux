// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import type { MoteHandsonOpen, MoteHandsonThread } from '@agentmux/core/mote-dialogue'
import { createMoteApp, moteClick, selectMoteThreadCategory, settleMoteApp, type MoteAppFixture } from './fixtures/mote-app'
import { defaultAgent, defaultTab, executionAgent, moteConfig, moteTopics, scratchWorkspace } from './fixtures/mote-workface'
import { agentCardConversationFixture } from './helpers/agent-card-conversation-fixture'
import { api } from '../src/renderer/src/lib/api'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { handsonEvent, handsonProjectChoices } from '../src/renderer/src/lib/mote-handson'
import { requestPmoTeamsTopicFloatingOpen } from '../src/renderer/src/lib/pmo-teams-topic-floating'
import { spatialCatalog } from '../src/renderer/src/lib/space-agent-control'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { WorkspaceAgentRow } from '../src/renderer/src/components/WorkspaceAgentRow'
import { useAppStore } from '../src/renderer/src/store'

const projectTab = createWorkbenchTab('handson-project-tab', { kind: 'agent', phase: 'attached', workspaceId: 'project',
  regionId: 'handson-project-region', sessionId: executionAgent.id }, 'Work in Project')
const reference = { displayWorkspaceId: 'project', groupId: 'project-group', tabId: projectTab.id, regionId: projectTab.layout.activeRegionId }
const agent = { hostId: executionAgent.hostId, agentSessionId: executionAgent.id }
const prompt = '  Compare the original build receipts.\nKeep both candidate logs.\n'
const title = 'Compare release receipts'
const operationId = 'original-handson-operation'
const current = { hostId: 'local', sessionId: defaultAgent.id, displayWorkspaceId: scratchWorkspace.id, groupId: 'mote-group',
  tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId }
const topics = moteTopics.map((topic, index) => index !== 0 ? topic : { ...topic, quickMode: { status: 'saved' as const, version: 'original-mote-doc', defaults: { conversation: current } } })
let app: MoteAppFixture
let record: MoteHandsonThread

const button = (parent: ParentNode, name: string) => {
  const element = [...parent.querySelectorAll<HTMLButtonElement>('button')].find(item => item.getAttribute('aria-label') === name || item.textContent?.trim() === name)
  expect(element, name).toBeDefined()
  return element!
}
const modal = () => document.querySelector<HTMLElement>('.mote-handson-create')!
const detail = () => document.querySelector<HTMLElement>('[data-mote-work-thread="' + handsonEvent(record.operationId) + '"]')!

beforeEach(async () => {
  app = createMoteApp()
  useLauncherState.setState({ drafts: {} })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 780))
  vi.stubGlobal('IntersectionObserver', class {
    constructor(readonly cb: IntersectionObserverCallback) {}
    observe(target: Element) { this.cb([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
    disconnect() {}
    unobserve() {}
  })
  const start = useAppStore.getState()
  useAppStore.setState({ workbenchSpaceSelection: null, moteDiscussionEntry: null,
    tabs: { ...start.tabs, [projectTab.id]: projectTab }, layouts: { ...start.layouts, project: createWorkspaceLayout('project-group', [projectTab.id]) },
    scratchTopicSnapshots: { [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), topics, revision: 0, error: null, reading: false } },
    refreshSpatialState: vi.fn(async () => {}) })
  vi.mocked(api.scratch.listTopics).mockResolvedValue(topics)
  vi.mocked(api.scratch.readTopic).mockImplementation(async (_workspace, id) => topics.find(topic => topic.id === id) ?? null)
  const state = useAppStore.getState()
  const mote = spatialCatalog(state, moteTopics).spaces.find(space => space.kind === 'mote' && space.topicId === moteTopics[0]!.id)!
  vi.spyOn(api.moteDialogue, 'inspectRecovery').mockResolvedValue({ operation: null } as never)
  vi.spyOn(api.moteDialogue, 'read').mockImplementation(async input => ({ main: { target: input.target, identity: { hostId: 'local', moteId: topics[0]!.id },
    status: 'ready', resource: null, documentRevision: 'original-mote-doc', roleRevision: 'original-mote-role', current, issue: null },
    links: [], incarnation: 'original-sources', throughSequence: 1, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null }))
  vi.spyOn(api.moteDialogue, 'ensureRecovery').mockRejectedValue(Error('Independent recovery fixture'))
  vi.spyOn(api.files, 'readDirectory').mockResolvedValue([])
  await agentCardConversationFixture(() => ({ providerId: 'codex', nativeSessionId: 'original-project-native' }))
  const project = handsonProjectChoices(state).find(choice => choice.value.displayWorkspaceId === 'project')!.value
  const target = { spaceId: mote.spaceId, zoneId: 'original-resource-zone',
    expectedResource: { hostId: 'local', workspaceId: moteConfig.workspaces[0]!.id, workspacePath: moteConfig.workspaces[0]!.path } }
  record = { sequence: 1, operationId, title, target, project, state: 'ready', issue: null, agent,
    address: { ...reference, spaceId: project.spaceId, zoneId: project.zoneId, workspaceId: reference.displayWorkspaceId } }
  vi.spyOn(api.moteDialogue.handson, 'list').mockImplementation(async query => {
    const found = !query.operationId || query.operationId === record.operationId
    if (found) record = { ...record, target: query.target }
    return { threads: found ? [record] : [], next: null }
  })
  vi.spyOn(api.moteDialogue.handson, 'open').mockImplementation(async input => ({ ...record, target: input.target }))
  vi.spyOn(api.moteDialogue.handson, 'origins').mockImplementation(async () => ({ threads: [record], next: null }))
})
afterEach(async () => { await app.dispose(); vi.unstubAllGlobals() })

async function floatingThreads() {
  await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: moteTopics[0]!.id }))
  await settleMoteApp()
  await selectMoteThreadCategory(app.panel(), 'handson')
}
async function fill(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function forceClick(element: HTMLElement) {
  await act(async () => element.click()); await settleMoteApp()
}

it('opens Handson inside the single floating Threads tab and reads its list only when selected', async () => {
  await app.mount()
  await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: moteTopics[0]!.id }))
  await settleMoteApp()
  const tab = button(app.panel(), '讨论串')
  expect(tab.getAttribute('role')).toBe('tab')
  expect(tab.getAttribute('aria-selected')).toBe('false')
  await selectMoteThreadCategory(app.panel(), 'work')
  expect(api.moteDialogue.handson.list).not.toHaveBeenCalled()
  expect(app.panel().querySelector('.mote-threads-panel__handson')).toBeNull()
  await selectMoteThreadCategory(app.panel(), 'handson')
  expect(tab.getAttribute('aria-selected')).toBe('true')
  expect(app.panel().querySelector('[data-thread-category="handson"]')?.getAttribute('aria-current')).toBe('page')
  expect(button(app.panel(), '新建 Handson Thread')).toBeTruthy()
  expect(api.moteDialogue.handson.list).toHaveBeenCalledWith(expect.objectContaining({ limit: 12 }))
})

it('Handson distinguishes the initial read, confirmed empty state, and read failure', async () => {
  const list = vi.mocked(api.moteDialogue.handson.list)
  let finish!: (result: Awaited<ReturnType<typeof list>>) => void
  list.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await app.mount(); await floatingThreads()
  expect(app.panel().textContent).toContain('正在读取项目会话')
  expect(app.panel().textContent).not.toContain('还没有项目会话')
  await act(async () => finish({ threads: [], next: null }))
  expect(app.panel().textContent).toContain('还没有项目会话')
  await selectMoteThreadCategory(app.panel(), 'work')
  list.mockRejectedValueOnce(new Error('Original journal not reachable'))
  await selectMoteThreadCategory(app.panel(), 'handson')
  expect(app.panel().textContent).toContain('Original journal not reachable')
  expect(app.panel().textContent).not.toContain('还没有项目会话')
})

it('opens the same project conversation and original Region from the Mote thread without changing Session, Run or draft', async () => {
  await app.mount(); await floatingThreads()
  await moteClick(document.querySelector<HTMLButtonElement>('.mote-handson-thread-row')!)
  await vi.waitFor(() => expect(detail()).toBeTruthy())
  expect(detail().querySelector('[data-mote-session-conversation]')?.getAttribute('data-mote-session-conversation')).toBe(JSON.stringify(agent))
  const management = detail().querySelector<HTMLButtonElement>('.mote-handson-thread__header .agent-automation-entry')
  expect(management?.getAttribute('aria-label')).toMatch(/^Automation for .+/)
  expect(detail().querySelector('.composer .agent-automation-entry')).toBeNull()
  const before = useAppStore.getState()
  await moteClick(button(detail(), '在项目中打开'))
  await vi.waitFor(() => expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ workspaceId: reference.displayWorkspaceId,
    groupId: reference.groupId, tabId: reference.tabId, regionId: reference.regionId }))
  const after = useAppStore.getState()
  expect(after.sessions).toBe(before.sessions)
  expect(after.agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(after.mainSurface).toBe('workbench')
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it('keeps the same Composer and project navigation after moving the original Agent to another Tab', async () => {
  await app.mount(); await floatingThreads()
  await moteClick(document.querySelector<HTMLButtonElement>('.mote-handson-thread-row')!)
  const moved = createWorkbenchTab('moved-project-tab', { kind: 'agent', phase: 'attached', workspaceId: 'project',
    regionId: 'moved-agent-region', sessionId: executionAgent.id }, 'Moved project work')
  await act(async () => useAppStore.setState(state => {
    const { [projectTab.id]: _old, ...tabs } = state.tabs
    return { tabs: { ...tabs, [moved.id]: moved }, layouts: { ...state.layouts, project: createWorkspaceLayout('project-group', [moved.id]) } }
  }))
  await vi.waitFor(() => expect(detail().querySelector('[contenteditable]')?.textContent).toContain('Execution unsent'))
  expect(detail().querySelector('[data-mote-session-conversation]')?.getAttribute('data-mote-session-conversation')).toBe(JSON.stringify(agent))
  await moteClick(button(detail(), '在项目中打开'))
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ workspaceId: 'project', tabId: moved.id, regionId: 'moved-agent-region' })
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled()
})

it('keeps the original Project name and never substitutes another execution Zone of the same Project', async () => {
  const root = moteConfig.workspaces.find(workspace => workspace.id === 'project')!
  const checkout = { ...root, id: 'release-checkout', name: 'Release checkout', kind: 'worktree' as const,
    repoPath: root.path, path: root.path + '/release-checkout', branch: 'release' }
  useAppStore.setState(state => ({ config: { ...state.config!, workspaces: [...state.config!.workspaces, checkout] },
    layouts: { ...state.layouts, [checkout.id]: createWorkspaceLayout('release-group') } }))
  const project = handsonProjectChoices(useAppStore.getState()).find(choice => choice.value.displayWorkspaceId === checkout.id)!.value
  expect(project.spaceId).toBe(record.project.spaceId)
  expect(project.zoneId).not.toBe(record.project.zoneId)
  const previous = { ...project, groupId: 'release-group', workspaceId: checkout.id, tabId: 'removed-release-tab', regionId: 'removed-release-agent' }
  record = { ...record, project, address: previous }
  await app.mount(); await floatingThreads()
  const row = document.querySelector<HTMLButtonElement>('.mote-handson-thread-row')!
  expect(row.textContent).toContain('Project ·')
  expect(row.textContent).not.toContain(checkout.name)
  await moteClick(row)
  expect(detail().querySelector('[data-mote-session-conversation]')?.getAttribute('data-mote-session-conversation')).toBe(JSON.stringify(agent))
  const management = detail().querySelector<HTMLButtonElement>('.mote-handson-thread__header .agent-automation-entry')
  expect(management?.getAttribute('aria-label')).toMatch(/^Automation for .+/)
  expect(detail().querySelector('.composer .agent-automation-entry')).toBeNull()
  const before = useAppStore.getState()
  await moteClick(button(detail(), '在项目中打开'))
  expect(useAppStore.getState().workbenchSpaceSelection, 'the other execution Zone must not become the navigation target').toEqual(before.workbenchSpaceSelection)
  expect(detail().textContent).toContain('Handson · Project')
  expect(detail().textContent).toContain('原项目位置尚未确认')
  expect(detail().querySelector('[contenteditable]')).toBeNull()
  expect(useAppStore.getState().sessions).toBe(before.sessions)
})

it('offers the original default Group for an existing Project with an unopened layout', () => {
  const state = useAppStore.getState()
  const { project: _old, ...layouts } = state.layouts
  expect(handsonProjectChoices({ ...state, layouts }).map(choice => choice.value)).toContainEqual({ ...record.project, groupId: null })
})

async function fillHandsonCreation() {
  await app.mount(); await floatingThreads(); await moteClick(button(app.panel(), '新建 Handson Thread'))
  await vi.waitFor(() => expect(modal()).toBeTruthy())
  expect(modal().querySelector('[aria-label="关闭"] svg')?.getAttribute('data-semantic-icon')).toBe('action.close')
  await fill(modal().querySelector('input')!, title)
  await forceClick(button(modal(), '项目位置'))
  await vi.waitFor(() => expect(document.querySelector('[role="option"]')).toBeTruthy())
  await forceClick(document.querySelector<HTMLElement>('[role="option"]')!)
  await fill(modal().querySelector('textarea')!, prompt)
}

it('keeps the first Handson task editable when its checkpoint fails before dispatch', async () => {
  await fillHandsonCreation()
  const open = vi.mocked(api.moteDialogue.handson.open)
  vi.spyOn(api.ui, 'requestStorageFlush').mockRejectedValueOnce(new Error('Launcher checkpoint failed'))
  await forceClick(button(modal(), '启动 Agent'))
  expect(open).not.toHaveBeenCalled()
  expect(modal().textContent).toContain('本次请求尚未发出')
  expect(modal().textContent).toContain('Launcher checkpoint failed')
  expect(modal().querySelector('input')?.value).toBe(title)
  expect(modal().querySelector('textarea')?.value).toBe(prompt)
  expect(modal().querySelector('textarea')?.readOnly).toBe(false)
  expect(button(modal(), '项目位置').disabled).toBe(false)
  expect(button(modal(), 'Executor').disabled).toBe(false)
  const changedPrompt = prompt + 'Keep the revised task.'
  await fill(modal().querySelector('textarea')!, changedPrompt)
  await forceClick(button(modal(), '启动 Agent'))
  expect(open).toHaveBeenCalledOnce()
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ title, project: record.project, executorId: 'fixture', prompt: changedPrompt }))
})

it('holds a reopened Handson submission at the same first checkpoint until dispatch is safe', async () => {
  await fillHandsonCreation()
  const pending = Promise.withResolvers<void>()
  const flush = vi.spyOn(api.ui, 'requestStorageFlush').mockImplementationOnce(() => pending.promise)
  await forceClick(button(modal(), '启动 Agent'))
  await app.remount(); await floatingThreads(); await moteClick(button(app.panel(), '查看原 Handson 请求'))
  await forceClick(button(modal(), '继续提交'))
  expect(flush).toHaveBeenCalledTimes(1)
  expect(api.moteDialogue.handson.open).not.toHaveBeenCalled()
  await act(async () => pending.reject(new Error('Original checkpoint failed')))
  expect(api.moteDialogue.handson.open).not.toHaveBeenCalled()
  expect(modal().textContent).toContain('本次请求尚未发出')
  expect(modal().querySelector('textarea')?.value).toBe(prompt)
  expect(modal().querySelector('textarea')?.readOnly).toBe(false)
})

it('keeps a submitted initial task across remount and retries the exact request after the receipt is lost', async () => {
  const open = vi.mocked(api.moteDialogue.handson.open)
  let first: Extract<MoteHandsonOpen, { kind: 'create' }>
  open.mockImplementation(async input => {
    expect(input.kind).toBe('create')
    if (input.kind !== 'create') throw Error('Wrong action')
    if (!first) { first = input; throw Error('Original acknowledgement unavailable') }
    record = { ...record, operationId: first.operationId, target: first.target }
    return record
  })
  await fillHandsonCreation()
  await forceClick(button(modal(), '启动 Agent'))
  await vi.waitFor(() => expect(modal().textContent).toContain('Original acknowledgement unavailable'))
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ kind: 'create', title, prompt, project: record.project, executorId: 'fixture' }))
  await app.remount(); await floatingThreads(); await moteClick(button(app.panel(), '查看原 Handson 请求'))
  expect(modal().querySelector('textarea')?.value).toBe(prompt)
  await forceClick(button(modal(), '检查状态'))
  expect(api.moteDialogue.handson.list).toHaveBeenCalledWith(expect.objectContaining({ operationId: first!.operationId }))
  expect(open).toHaveBeenCalledTimes(1)
  vi.spyOn(api.ui, 'requestStorageFlush').mockRejectedValueOnce(new Error('Retry checkpoint failed'))
  await forceClick(button(modal(), '继续提交'))
  expect(modal().textContent).toContain('Retry checkpoint failed')
  expect(modal().querySelector('textarea')?.readOnly).toBe(true)
  expect(open).toHaveBeenCalledTimes(1)
  await forceClick(button(modal(), '继续提交'))
  await vi.waitFor(() => expect(detail()).toBeTruthy())
  expect(open).toHaveBeenCalledTimes(2)
  expect(open.mock.calls[1]?.[0]).toEqual(open.mock.calls[0]?.[0])
})

it('Handson keeps unknown frozen, then unlocks the draft on the exact rejected receipt and creates only a new explicit request', async () => {
  const open = vi.mocked(api.moteDialogue.handson.open), list = vi.mocked(api.moteDialogue.handson.list)
  let rejection: MoteHandsonThread | undefined
  open.mockImplementationOnce(async input => {
    if (input.kind !== 'create') throw new Error('Expected first submission')
    rejection = { ...record, ...input, state: 'rejected', issue: 'Project location no longer available', agent: null, address: null }
    throw new Error('The original receipt was lost')
  }).mockImplementation(async input => { record = { ...record, ...input }; return record })
  let confirmed = false
  list.mockImplementation(async input => ({ threads: confirmed && rejection?.operationId === input.operationId ? [rejection!] : [], next: null }))
  await app.mount(); await floatingThreads(); await moteClick(button(app.panel(), '新建 Handson Thread'))
  await fill(modal().querySelector('input')!, title)
  await forceClick(button(modal(), '项目位置'))
  await forceClick(document.querySelector<HTMLElement>('[role="option"]')!)
  await fill(modal().querySelector('textarea')!, prompt)
  await forceClick(button(modal(), '启动 Agent'))
  await forceClick(button(modal(), '检查状态'))
  expect(button(modal(), '项目位置').disabled).toBe(true)
  expect(modal().querySelector('textarea')?.readOnly).toBe(true)
  confirmed = true
  await forceClick(button(modal(), '检查状态'))
  expect(modal()?.textContent).toContain('这次请求未受理')
  expect(button(modal(), '项目位置').disabled).toBe(false)
  expect(modal().querySelector('textarea')?.value).toBe(prompt)
  expect(modal().querySelector('textarea')?.readOnly).toBe(false)
  expect(open).toHaveBeenCalledTimes(1)
  await forceClick(button(modal(), '项目位置'))
  await forceClick(document.querySelector<HTMLElement>('[role="option"]')!)
  await forceClick(button(modal(), '启动 Agent'))
  expect(open).toHaveBeenCalledTimes(2)
  expect(open.mock.calls[1]![0]).toMatchObject({ kind: 'create', title, prompt })
  expect(open.mock.calls[1]![0].operationId).not.toBe(rejection?.operationId)
  expect(detail()).toBeTruthy()
})

it('queries the backlink only in the real Project Agent Source and opens the exact original Mote Thread', async () => {
  const context = agentContextForSession(executionAgent, undefined, title, moteConfig.workspaces[1])
  await app.mount(<WorkspaceAgentRow context={context} selected={false} selecting={false} disabled={false} onToggle={() => {}} onOpen={() => {}} />)
  const anchor = [...app.container.querySelectorAll<HTMLButtonElement>('.focus-context')].find(item => item.textContent?.includes(title))!
  expect(anchor).toBeTruthy()
  await act(async () => anchor.focus()); await settleMoteApp()
  const reader = () => document.querySelector<HTMLElement>('.agent-information-reader')!
  await vi.waitFor(() => expect(reader()).toBeTruthy())
  expect(api.moteDialogue.handson.origins).not.toHaveBeenCalled()
  await forceClick(reader().querySelector<HTMLButtonElement>('.agent-information-reader__facts')!)
  await forceClick(button(reader(), 'Source'))
  await vi.waitFor(() => expect(reader().textContent).toContain('Open Mote Thread'))
  expect(api.moteDialogue.handson.origins).toHaveBeenCalledWith({ agent, limit: 12 })
  await forceClick(button(reader(), 'Open Mote Thread'))
  await vi.waitFor(() => expect(document.querySelector('[data-mote-page="threads"] [data-thread-category="handson"]')?.getAttribute('aria-current')).toBe('page'))
  await vi.waitFor(() => expect(detail()).toBeTruthy())
  const fullMote = detail().closest('[data-mote-page="threads"]')!
  expect(api.moteDialogue.handson.list).toHaveBeenCalledWith(expect.objectContaining({ operationId, limit: 1 }))
  await moteClick(button(detail().parentElement!, '返回 Handson 列表'))
  expect(button(fullMote, 'Threads').getAttribute('aria-selected')).toBe('true')
  expect(fullMote.querySelector('[data-thread-category="handson"]')?.getAttribute('aria-current')).toBe('page')
  expect(button(fullMote, '新建 Handson Thread')).toBeTruthy()
  expect(useAppStore.getState().workbenchSpaceSelection?.spaceId).toBe(record.target.spaceId)
  expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled()
})
