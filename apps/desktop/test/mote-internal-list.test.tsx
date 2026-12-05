// @vitest-environment happy-dom
import { act } from 'react'
import { addTab, removeTab } from '@agentmux/layout'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMoteApp, moteClick, selectMoteThreadCategory, settleMoteApp } from './fixtures/mote-app'
import { defaultAgent, defaultTab, moteAgent, moteTopics, neighborAgent, scratchWorkspace } from './fixtures/mote-workface'
import { installMotePlacement, moteRuntimeId, moteScope } from './fixtures/mote-internal-list'
import { api } from '../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { currentCoreSpatialGraph, useAppStore } from '../src/renderer/src/store'
import type { AgentTakeoverProvenance } from '@agentmux/core/agent-takeover'
import * as focusContext from '../src/renderer/src/lib/focus-context'

type Agent = ReturnType<typeof moteAgent>
let app: ReturnType<typeof createMoteApp>
let target: ReturnType<typeof installMotePlacement>
const groupId = 'mote-group', projectName = '设计系统 原项目档案'
const listName = '对话列表', backName = '返回对话列表', queryName = '查找空间成员'
const promotedLabel = '晋升接手', otherLabel = '其他会话'

function thread(id: string, name: string, creation?: Agent['creation']) {
  const agent = { ...moteAgent(id, moteScope.topic.id), ...(creation ? { creation } : {}) }
  const tab = { ...createWorkbenchTab('tab-' + id, { kind: 'agent', phase: 'attached', workspaceId: scratchWorkspace.id,
    regionId: 'region-' + id, sessionId: id }, name), topicId: moteScope.topic.id }
  return { agent, tab, name }
}

function create(id: string, takeover?: AgentTakeoverProvenance): NonNullable<Agent['creation']> {
  return { createOperationId: 'created-' + id, initialPrompt: 'not-requested', ...(takeover ? { takeover } : {}) }
}

function promotion(id: string, from?: Agent): AgentTakeoverProvenance {
  const runtimeId = from ? moteRuntimeId : 'original-project-runtime'
  return {
    nature: 'promotion',
    source: { hostId: from?.hostId ?? 'project-owner', runtimeId, agentSessionId: from?.id ?? 'project-original', run: from?.control.run ?? null,
      organization: { kind: 'project', reference: { runtimeId, spaceId: 'original-project-space' }, organizationId: 'original-project-id', title: projectName } },
    destination: { owner: { runtimeId: moteRuntimeId }, address: { spaceId: target.spaceId, zoneId: target.zoneId,
      workspaceId: scratchWorkspace.id, displayWorkspaceId: scratchWorkspace.id, groupId, tabId: 'tab-' + id, regionId: 'region-' + id },
      organization: { kind: 'mote', reference: { runtimeId: moteRuntimeId, spaceId: target.spaceId }, organizationId: moteScope.topic.id, title: moteScope.topic.title } },
  }
}

function seedThreads(threads: readonly ReturnType<typeof thread>[]) {
  useAppStore.setState(state => ({
    sessions: [...state.sessions, ...threads.map(item => item.agent)],
    tabs: { ...state.tabs, ...Object.fromEntries(threads.map(item => [item.tab.id, item.tab])) },
    layouts: { ...state.layouts, [scratchWorkspace.id]: threads.reduce((layout, item) => addTab(layout, groupId, item.tab.id), state.layouts[scratchWorkspace.id]!) },
    agentNames: { ...state.agentNames, ...Object.fromEntries(threads.map(item => [item.agent.id, item.name])) },
  }))
}

function threadsWithPromotion() {
  const parent = thread('promotion-parent', '接手对话', create('promotion-parent', promotion('promotion-parent')))
  const child = thread('promotion-child', '同组后续', create('promotion-child', promotion('promotion-child', parent.agent)))
  const crossGroup = thread('nonpromoted-child', '跨组讨论', { ...create('nonpromoted-child'),
    createdBy: { agentSessionId: parent.agent.id, owner: { kind: 'local' }, run: parent.agent.control.run } })
  return { parent, child, crossGroup }
}

const pane = () => app.container.querySelector<HTMLElement>('.mote-cooperation--threads:not([hidden])')!
const memberPage = () => pane().querySelector('[data-member-thread-page]:not([hidden])') ?? pane()
const list = () => memberPage().querySelector<HTMLElement>(`[role="region"][aria-label="${listName}"]`)!
const labels = () => [...list().querySelectorAll('h3')].map(node => node.textContent!.trim())
const group = (label: string) => [...list().querySelectorAll('h3')].find(node => node.textContent!.startsWith(label))?.closest('section') ?? null
const memberIds = (root: ParentNode = list()) => [...root.querySelectorAll<HTMLElement>('[data-mote-member]')].map(row => row.dataset.moteMember)
const readRow = (id: string) => list().querySelector<HTMLElement>(`[data-mote-member="${id}"]`)?.closest<HTMLButtonElement>('button[aria-label^="阅读 "]') ?? null
const button = (label: string) => memberPage().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
const activeReader = () => memberPage().querySelector<HTMLElement>('.mote-conversation-browser__detail:not([hidden]) .mote-conversation-browser__pane:not([hidden])')

async function openThreads() {
  await app.mount()
  await act(async () => { void useAppStore.getState().executeControl({ schemaVersion: 5, operation: 'focus', requestId: 'show-mote-internal',
    inputPolicy: 'preserve', target: { kind: 'mote', spaceId: target.spaceId } }) })
  await vi.waitFor(() => expect(app.container.querySelector('[data-mote-space-id]')).toBeTruthy())
  const tab = app.container.querySelector<HTMLButtonElement>('[role="tab"][data-surface-mode="threads"]')!
  await moteClick(tab)
  await vi.waitFor(() => expect(list()).toBeTruthy())
}

async function search(value: string) {
  const input = pane().querySelector<HTMLInputElement>(`input[aria-label="${queryName}"]`)!
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  app = createMoteApp()
  target = installMotePlacement()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 700))
  vi.spyOn(api.files, 'readDirectory').mockResolvedValue([])
  const current = { hostId: 'local', sessionId: defaultAgent.id, displayWorkspaceId: scratchWorkspace.id, groupId,
    tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId }
  vi.spyOn(api.moteDialogue, 'read').mockImplementation(async input => ({ main: { target: input.target, identity: { hostId: 'local', moteId: moteScope.topic.id },
    status: 'ready', current, resource: null, documentRevision: 'original-document', roleRevision: 'original-role', issue: null },
    links: [], incarnation: 'original-work-links', throughSequence: 0, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null }))
  vi.spyOn(api.moteDialogue, 'inspectRecovery').mockResolvedValue({ operation: null })
})

afterEach(async () => {
  await app.dispose()
  vi.unstubAllGlobals()
})

it('groups only confirmed receipts for the current Mote and keeps every original member once', async () => {
  const { parent, child, crossGroup } = threadsWithPromotion()
  const withoutProject = promotion('promotion-no-project')
  withoutProject.source.organization = null
  const noProject = thread('promotion-no-project', '已确认接手，来源项目未知', create('promotion-no-project', withoutProject))
  const transfer = promotion('transfer')
  transfer.nature = 'transfer'
  transfer.source.organization = { ...transfer.source.organization!, kind: 'mote' }
  const unknown = promotion('unknown-target')
  unknown.destination.organization = null
  const otherSpace = promotion('other-mote')
  otherSpace.destination.organization!.reference.spaceId = 'another-mote-space'
  otherSpace.destination.address.spaceId = 'another-mote-space'
  const otherRuntime = promotion('other-runtime')
  otherRuntime.destination.owner.runtimeId = 'other-mote-runtime'
  otherRuntime.destination.organization!.reference.runtimeId = 'other-mote-runtime'
  const otherDomain = promotion('other-domain')
  otherDomain.destination.organization!.kind = 'project'
  const wrongTopic = promotion('other-topic')
  wrongTopic.destination.organization!.organizationId = moteTopics[1]!.id
  const cases = [thread('transfer', '普通转交', create('transfer', transfer)),
    thread('unknown-target', '原目标未知', create('unknown-target', unknown)),
    thread('other-mote', '另一个搭档的接手', create('other-mote', otherSpace)),
    thread('other-runtime', '另一个运行域的接手', create('other-runtime', otherRuntime)),
    thread('other-domain', '属于项目的接手', create('other-domain', otherDomain)),
    thread('other-topic', '归属不同话题', create('other-topic', wrongTopic)),
    thread('unconfirmed', '创建回执待核对', { ...create('unconfirmed', promotion('unconfirmed')), persistence: 'unconfirmed' })]
  seedThreads([parent, child, crossGroup, noProject, ...cases])
  await openThreads()

  expect(labels()).toEqual([expect.stringMatching(/^晋升接手\s*3$/), expect.stringMatching(/^其他会话\s*9$/)])
  expect(memberIds(group(promotedLabel)!)).toEqual(expect.arrayContaining([parent.agent.id, child.agent.id, noProject.agent.id]))
  expect(memberIds(group(otherLabel)!)).toEqual(expect.arrayContaining([crossGroup.agent.id, neighborAgent.id, ...cases.map(item => item.agent.id)]))
  expect(memberIds()).toHaveLength(12)
  expect(new Set(memberIds()).size).toBe(12)
  expect(readRow(parent.agent.id)?.textContent).toContain('原项目 ' + projectName)
  expect(readRow(noProject.agent.id)?.textContent).not.toContain('原项目 ')
  for (const item of cases) expect(readRow(item.agent.id)?.textContent).not.toContain(projectName)
  expect(readRow(parent.agent.id)?.textContent).not.toContain(promotedLabel)

  await search('原项目档案')
  expect(memberIds()).toEqual([parent.agent.id, child.agent.id])
  expect(labels()).toEqual([expect.stringMatching(/^晋升接手\s*2$/)])
  await search(crossGroup.name)
  expect(labels()).toEqual([expect.stringMatching(/^其他会话\s*1$/)])
  expect(memberIds()).toEqual([crossGroup.agent.id])
})

it('opens each Self source directly and gives the narrow picker the same destinations', async () => {
  const { parent, child, crossGroup } = threadsWithPromotion()
  const originalCreator = { agentSessionId: defaultAgent.id, owner: { kind: 'local' as const }, run: defaultAgent.control.run }
  const fromMain = thread('from-main', '原主对话创建', { ...create('from-main'), createdBy: originalCreator })
  const unconfirmed = thread('pending', '创建者待确认', {
    ...create('pending'), createdBy: originalCreator, persistence: 'unconfirmed'
  })
  const elsewhere = thread('wrong-creator', '外部创建者', {
    ...create('wrong-creator'), createdBy: { ...originalCreator, owner: { kind: 'runtime', runtimeId: 'another-runtime' } }
  })
  const unnamed = thread('unknown-creator', '未知来源', create('unknown-creator'))
  const wrongPromotion = promotion('wrong-promotion')
  wrongPromotion.destination.organization!.reference.spaceId = 'another-mote-space'
  wrongPromotion.destination.address.spaceId = 'another-mote-space'
  const foreign = thread('wrong-promotion', '其他搭档接手', create('wrong-promotion', wrongPromotion))
  seedThreads([parent, child, crossGroup, fromMain, unconfirmed, elsewhere, unnamed, foreign])
  await openThreads()

  const directories = [
    ['自我', [['members', '全部成员'], ['promotion', '晋升'], ['rotation', '轮转'], ['initiated', '自行发起'],
      ['group', '参与 Club'], ['handson', 'Hands-on']]],
    ['外部交互', [['external-group', '外部群聊'], ['external-direct', '连接器私聊']]],
    ['记录', [['work', '委派记录']]]
  ] as const
  const nav = app.container.querySelector('[aria-label="Thread 分类"]')!
  const rows = [...nav.querySelectorAll<HTMLButtonElement>('button[data-thread-category]')]
  expect(rows.map(row => [row.dataset.threadCategory, row.querySelector('span')?.textContent]))
    .toEqual(directories.flatMap(([, entries]) => [...entries]))
  expect([...nav.querySelectorAll('.mote-thread-directory__label span')].map(label => label.textContent))
    .toEqual(directories.map(([label]) => label))
  expect(rows.find(button => button.getAttribute('aria-current') === 'page')?.dataset.threadCategory).toBe('members')
  expect(memberIds()).toEqual(expect.arrayContaining([fromMain.agent.id, unconfirmed.agent.id, elsewhere.agent.id, unnamed.agent.id, foreign.agent.id]))

  const trigger = memberPage().querySelector<HTMLButtonElement>('button[aria-label="选择 Thread 分类"]')!
  await moteClick(trigger)
  const picker = await vi.waitFor(() => {
    const field = document.querySelector('[role="listbox"][aria-label="选择 Thread 分类"]')
    expect(field).toBeTruthy()
    return field!
  })
  const options = [...picker.querySelectorAll<HTMLButtonElement>('button[role="option"]')]
  expect(options.map(option => [option.dataset.value, option.getAttribute('aria-label')])).toEqual(
    directories.flatMap(([label, entries]) => entries.map(([id, title]) => [id, label + ' · ' + title]))
  )
  await moteClick(options.find(option => option.dataset.value === 'initiated')!)
  await vi.waitFor(() => expect(memberIds().sort()).toEqual([crossGroup.agent.id, fromMain.agent.id].sort()))
  expect(rows.find(row => row.dataset.threadCategory === 'initiated')?.getAttribute('aria-current')).toBe('page')
  expect(labels()).toEqual([])

  await selectMoteThreadCategory(app.container, 'promotion')
  await vi.waitFor(() => expect(memberIds().sort()).toEqual([parent.agent.id, child.agent.id].sort()))
  expect(labels()).toEqual([])
  expect(readRow(parent.agent.id)?.textContent).toContain(projectName)
  expect(readRow(foreign.agent.id)).toBeNull()
  await selectMoteThreadCategory(app.container, 'members')
  await vi.waitFor(() => expect(readRow(foreign.agent.id)).toBeTruthy())
  expect(readRow(unnamed.agent.id)).toBeTruthy()
  expect(activeReader()).toBeNull()
  expect(app.send).not.toHaveBeenCalled()
  expect(app.launch).not.toHaveBeenCalled()
})

it('folds only same-group children, finds collapsed originals by name and project, and returns to the selected row', async () => {
  const { parent, child, crossGroup } = threadsWithPromotion()
  seedThreads([parent, child, crossGroup])
  await openThreads()

  const parentRow = readRow(parent.agent.id)!
  const toggle = button(`折叠 ${parent.name} 的下级会话`)
  expect(toggle).toBeTruthy()
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(parentRow.contains(toggle)).toBe(false)
  expect(readRow(child.agent.id)?.closest('li')?.getAttribute('data-focus-creation-depth')).toBe('1')
  expect(readRow(crossGroup.agent.id)?.closest('li')?.getAttribute('data-focus-creation-depth')).not.toBe('1')
  const levelLabels = [...list().querySelectorAll('span')].map(label => label.textContent?.trim())
    .filter(label => /^L\d+$/.test(label ?? ''))
  expect(levelLabels).toEqual([])
  const related = () => group(promotedLabel)?.querySelector<HTMLButtonElement>(`.focus-creation-references button[title^="打开 ${crossGroup.name}"]`)
  expect(related()?.getAttribute('aria-label')).toContain('直接创建')
  expect(readRow(child.agent.id)?.closest('li')?.querySelector('.focus-creation-path')?.getAttribute('aria-label')).toBe('直接派生')

  const tabs = useAppStore.getState().tabs, drafts = useAppStore.getState().agentComposerDrafts
  toggle.focus()
  await moteClick(toggle)
  expect(button(`展开 ${parent.name} 的下级会话`).getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(button(`展开 ${parent.name} 的下级会话`))
  expect(readRow(child.agent.id)).toBeNull()
  expect(readRow(crossGroup.agent.id)).toBeTruthy()
  expect(activeReader()).toBeNull()
  expect(labels()).toEqual([expect.stringMatching(/^晋升接手\s*2$/), expect.stringMatching(/^其他会话\s*2$/)])

  await search('原项目档案')
  expect(memberIds()).toEqual([parent.agent.id, child.agent.id])
  expect(labels()).toEqual([expect.stringMatching(/^晋升接手\s*2$/)])
  await search(child.name)
  expect(memberIds()).toContain(child.agent.id)
  expect(memberIds()).not.toContain(crossGroup.agent.id)

  const row = readRow(child.agent.id)!
  expect(row.getAttribute('aria-label')).toBe('阅读 ' + child.name)
  const position = 73
  list().scrollTop = position
  await moteClick(row)
  expect(activeReader()?.querySelector('header strong')?.textContent).toBe(child.name)
  const original = activeReader()?.querySelector<HTMLElement>('[data-mote-session-conversation]')
  expect(JSON.parse(original?.dataset.moteSessionConversation ?? 'null')).toEqual({ hostId: 'local', agentSessionId: child.agent.id })
  await vi.waitFor(() => expect(document.activeElement).toBe(button(backName)))
  await moteClick(button(backName))
  await vi.waitFor(() => expect(document.activeElement).toBe(readRow(child.agent.id)))
  expect(list().scrollTop).toBe(position)
  expect(readRow(child.agent.id)?.getAttribute('aria-current')).toBe('page')
  await moteClick(readRow(child.agent.id)!)
  expect(activeReader()?.querySelector('[data-mote-session-conversation]')).toBe(original)
  await moteClick(button(backName))
  await search('')
  expect(button(`展开 ${parent.name} 的下级会话`).getAttribute('aria-expanded')).toBe('false')
  expect(readRow(child.agent.id)).toBeNull()
  expect(readRow(crossGroup.agent.id)).toBeTruthy()
  expect(useAppStore.getState().tabs).toBe(tabs)
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
  expect(app.send).not.toHaveBeenCalled()
  expect(app.launch).not.toHaveBeenCalled()

  await moteClick(button(`展开 ${parent.name} 的下级会话`))
  expect(readRow(child.agent.id)).toBeTruthy()
  const reference = related()!
  expect(reference).toBeTruthy()
  await moteClick(reference)
  expect(activeReader()?.querySelector('header strong')?.textContent).toBe(crossGroup.name)
  expect(activeReader()?.querySelector<HTMLElement>('[data-mote-session-conversation]')?.dataset.moteSessionConversation)
    .toBe(JSON.stringify({ hostId: 'local', agentSessionId: crossGroup.agent.id }))
  await moteClick(button(backName))
  await vi.waitFor(() => expect(document.activeElement).toBe(reference))
})

it.each([
  { change: 'leaves the directory', deleted: false },
  { change: 'is deleted', deleted: true },
])('opens the original child as a root after its folded parent $change', async ({ deleted }) => {
  const grandparent = thread('grandparent', '最初接手', create('grandparent', promotion('grandparent')))
  const parent = thread('parent', '中间接手', create('parent', promotion('parent', grandparent.agent)))
  const child = thread('child', '保留对话', create('child', promotion('child', parent.agent)))
  const sibling = thread('sibling', '祖父的另一子会话', create('sibling', promotion('sibling', grandparent.agent)))
  seedThreads([grandparent, parent, child, sibling])
  await openThreads()

  expect(readRow(child.agent.id)?.closest('li')?.getAttribute('data-focus-creation-depth')).toBe('2')
  expect(readRow(sibling.agent.id)?.closest('li')?.getAttribute('data-focus-creation-depth')).toBe('1')
  await moteClick(button(`折叠 ${parent.name} 的下级会话`))
  expect(button(`展开 ${parent.name} 的下级会话`).getAttribute('aria-expanded')).toBe('false')
  expect(readRow(child.agent.id)).toBeNull()

  await act(async () => useAppStore.setState(state => {
    const { [parent.tab.id]: _parentTab, ...tabs } = state.tabs
    return {
      tabs,
      layouts: { ...state.layouts, [scratchWorkspace.id]: removeTab(state.layouts[scratchWorkspace.id]!, groupId, parent.tab.id) },
      sessions: deleted ? state.sessions.filter(session => session.id !== parent.agent.id) : state.sessions,
    }
  }))
  expect(readRow(parent.agent.id)).toBeNull()
  expect(useAppStore.getState().sessions.some(session => session.id === parent.agent.id)).toBe(!deleted)
  const restoredChild = readRow(child.agent.id)
  expect(restoredChild).toBeTruthy()
  expect(restoredChild!.closest('li')?.getAttribute('data-focus-creation-depth')).toBeNull()
  expect(memberIds(group(promotedLabel)!).filter(id => id === child.agent.id)).toEqual([child.agent.id])

  await moteClick(button(`折叠 ${grandparent.name} 的下级会话`))
  expect(readRow(sibling.agent.id)).toBeNull()
  expect(readRow(child.agent.id)).toBe(restoredChild)
  await moteClick(restoredChild!)
  expect(activeReader()?.querySelector('header strong')?.textContent).toBe(child.name)
  expect(activeReader()?.querySelector('[data-mote-session-conversation]')?.getAttribute('data-mote-session-conversation'))
    .toBe(JSON.stringify({ hostId: 'local', agentSessionId: child.agent.id }))
  await moteClick(button(backName))
  expect(document.activeElement).toBe(restoredChild)
  expect(restoredChild!.getAttribute('aria-current')).toBe('page')
  expect(app.launch).not.toHaveBeenCalled()
  expect(app.stop).not.toHaveBeenCalled()
  expect(app.send).not.toHaveBeenCalled()
})

it('uses an ungrouped list when no member has a confirmed promotion', async () => {
  const owner = vi.spyOn(api.spatial, 'owner')
  vi.mocked(currentCoreSpatialGraph).mockReturnValue(null)
  const extra = thread('plain', '独立对话', create('plain'))
  seedThreads([extra])
  await openThreads()
  expect(labels()).toEqual([])
  expect(memberIds()).toEqual(expect.arrayContaining([extra.agent.id, neighborAgent.id]))
  expect(memberIds()).toHaveLength(2)
  await moteClick(readRow(extra.agent.id)!)
  expect(activeReader()?.textContent).toContain(extra.name)
  expect(owner).not.toHaveBeenCalled()
})

it.each(['available', 'unavailable'] as const)('preserves exact reading with an %s local spatial owner and no placement evidence', async state => {
  vi.mocked(currentCoreSpatialGraph).mockReturnValue(null)
  type Owner = Awaited<ReturnType<typeof api.spatial.owner>>
  let confirmOwner!: (owner: Owner) => void
  let failOwner!: (error: Error) => void
  const response = new Promise<Owner>((resolve, reject) => { confirmOwner = resolve; failOwner = reject })
  const owner = vi.spyOn(api.spatial, 'owner').mockReturnValue(response)
  const { parent, child } = threadsWithPromotion()
  seedThreads([parent, child])
  await openThreads()
  await vi.waitFor(() => expect(owner).toHaveBeenCalledOnce())
  expect(labels()).toEqual([])
  expect(readRow(child.agent.id)?.textContent).toContain('晋升来源待确认')
  await moteClick(readRow(child.agent.id)!)
  const original = activeReader()?.querySelector('[data-mote-session-conversation]')
  expect(original?.getAttribute('data-mote-session-conversation')).toBe(JSON.stringify({ hostId: 'local', agentSessionId: child.agent.id }))
  await act(async () => {
    if (state === 'available') confirmOwner({ owner: { runtimeId: moteRuntimeId, ownerInstanceId: 'original-owner-instance',
      protocolVersion: 2, processId: process.pid, ctxmux: null, availability: 'connected' } })
    else failOwner(new Error('Original local spatial owner is unavailable'))
  })
  expect(activeReader()?.querySelector('[data-mote-session-conversation]')).toBe(original)
  await moteClick(button(backName))
  await vi.waitFor(() => expect(document.activeElement).toBe(readRow(child.agent.id)))
  expect(labels()).toEqual(state === 'available'
    ? [expect.stringMatching(/^晋升接手\s*2$/), expect.stringMatching(/^其他会话\s*1$/)] : [])
  expect(Boolean(readRow(child.agent.id)?.textContent?.includes('晋升来源待确认'))).toBe(state === 'unavailable')

  await moteClick(button(`折叠 ${parent.name} 的下级会话`))
  expect(readRow(child.agent.id)).toBeNull()
  await search(child.name)
  expect(readRow(child.agent.id)).toBeTruthy()
  await search('')
  expect(readRow(child.agent.id)).toBeNull()
  expect(owner).toHaveBeenCalledOnce()
  expect(app.launch).not.toHaveBeenCalled()
  expect(app.send).not.toHaveBeenCalled()
})

it('keeps children with exact pending authorization or questions visible when their parent is folded', async () => {
  const { parent, child: quiet } = threadsWithPromotion()
  const approval = thread('approval-child', '等待原授权', create('approval-child', promotion('approval-child', parent.agent)))
  const question = thread('question-child', '等待原回答', create('question-child', promotion('question-child', parent.agent)))
  const stale = thread('stale-request-child', '上一轮请求', create('stale-request-child', promotion('stale-request-child', parent.agent)))
  approval.agent.pendingInteraction = { kind: 'permission', id: 'approval', agentSessionId: approval.agent.id,
    title: 'Approve original edit', options: [{ id: 'once', label: 'Allow once', kind: 'allow-once' }],
    evidence: { source: 'native-hook', observedAt: 2, run: approval.agent.control.run } }
  question.agent.pendingInteraction = { kind: 'question', id: 'question', agentSessionId: question.agent.id,
    questions: [{ id: 'format', prompt: 'Choose the original export format', options: [{ id: 'text', label: 'Text' }] }],
    evidence: { source: 'native-hook', observedAt: 2, run: question.agent.control.run } }
  stale.agent.pendingInteraction = { ...approval.agent.pendingInteraction, agentSessionId: stale.agent.id,
    evidence: { source: 'native-hook', observedAt: 2, run: { runId: 'prior-run' } } }
  seedThreads([parent, quiet, approval, question, stale])
  await openThreads()

  expect(readRow(quiet.agent.id)?.closest('li')?.getAttribute('data-focus-creation-depth')).toBe('1')
  expect(readRow(stale.agent.id)).toBeTruthy()
  await moteClick(button(`折叠 ${parent.name} 的下级会话`))
  expect(readRow(quiet.agent.id)).toBeNull()
  expect(readRow(stale.agent.id)).toBeNull()
  expect(readRow(approval.agent.id)).toBeTruthy()
  expect(readRow(question.agent.id)).toBeTruthy()
})

it.each([12, 1200])('bounds the actual Threads metadata reads when searching beside %i unrelated Sessions', async size => {
  const { parent, child, crossGroup } = threadsWithPromotion()
  seedThreads([parent, child, crossGroup])
  await openThreads()
  const unrelatedMetadata = vi.fn(), enumerateMetadata = vi.fn()
  const scopedReads = <Value,>(record: Record<string, Value>) => new Proxy(record, {
    get(target, key, receiver) {
      if (typeof key === 'string' && key.startsWith('unrelated-cost-')) unrelatedMetadata(key)
      return Reflect.get(target, key, receiver)
    },
    ownKeys(target) {
      enumerateMetadata()
      return Reflect.ownKeys(target)
    },
  })
  const unrelated = Array.from({ length: size }, (_, index) => {
    const agent = moteAgent('unrelated-cost-' + index, null)
    return { ...agent, creation: create(agent.id) }
  })
  const initial = useAppStore.getState()
  const names = { ...initial.agentNames, ...Object.fromEntries(unrelated.map(agent => [agent.id, agent.label])) }
  const timelines = { ...initial.timelines, ...Object.fromEntries(unrelated.map(agent => [agent.id, {
    agentSessionId: agent.id, sourceHostId: agent.control.hostId, revision: 1, items: [],
  }])) }
  await act(async () => useAppStore.setState({ sessions: [...initial.sessions, ...unrelated], agentNames: scopedReads(names), timelines: scopedReads(timelines) }))
  await settleMoteApp()
  const resident = useAppStore.getState().sessions.filter(session => session.id.startsWith('unrelated-cost-'))
  expect(resident).toHaveLength(size)
  const probe = 'unrelated-cost-0'
  unrelatedMetadata.mockClear()
  expect(useAppStore.getState().agentNames[probe]).toBe(probe)
  expect(useAppStore.getState().timelines[probe]?.agentSessionId).toBe(probe)
  expect(unrelatedMetadata.mock.calls).toEqual([[probe], [probe]])
  const project = vi.spyOn(focusContext, 'agentContextForSession')
  const histories = vi.spyOn(api.sessions, 'historySources')
  const conversations = vi.spyOn(api.conversation, 'readAgentConversation')
  const changes = vi.spyOn(api.conversation, 'readConversationChanges')
  const observe = vi.spyOn(api.conversation, 'observeConversation')
  unrelatedMetadata.mockClear()
  enumerateMetadata.mockClear()

  await search('原项目档案')
  expect(memberIds()).toEqual([parent.agent.id, child.agent.id])
  const beforeUnrelated = project.mock.calls.length
  const changedNames = { ...names, 'unrelated-cost-0': 'Unrelated fact changed' }
  await act(async () => useAppStore.setState({ agentNames: scopedReads(changedNames) }))
  await settleMoteApp()
  expect(memberIds()).toEqual([parent.agent.id, child.agent.id])
  expect(project.mock.calls).toHaveLength(beforeUnrelated)
  const updatedName = '收到已确认更新的成员名'
  await act(async () => useAppStore.setState({ agentNames: scopedReads({ ...changedNames, [child.agent.id]: updatedName }) }))
  expect(readRow(child.agent.id)?.getAttribute('aria-label')).toBe('阅读 ' + updatedName)
  const related = new Set([defaultAgent.id, neighborAgent.id, parent.agent.id, child.agent.id, crossGroup.agent.id])
  const searchProjections = project.mock.calls.length
  expect(searchProjections).toBeLessThanOrEqual(3 * related.size)
  await selectMoteThreadCategory(app.container, 'promotion')
  expect(memberIds()).toEqual([parent.agent.id, child.agent.id])
  expect(readRow(child.agent.id)?.getAttribute('aria-label')).toBe('阅读 ' + updatedName)
  await selectMoteThreadCategory(app.container, 'members')
  expect(memberIds()).toEqual([parent.agent.id, child.agent.id])
  expect(unrelatedMetadata.mock.calls.length).toBe(0)
  expect(enumerateMetadata.mock.calls.length).toBe(0)
  expect(histories).not.toHaveBeenCalled()
  expect(conversations).not.toHaveBeenCalled()
  expect(changes).not.toHaveBeenCalled()
  expect(observe).not.toHaveBeenCalled()
  expect(project.mock.calls.some(([agent]) => agent.id === child.agent.id)).toBe(true)
  expect(project.mock.calls.every(([agent]) => related.has(agent.id))).toBe(true)
  expect(project.mock.calls.length - searchProjections).toBeLessThanOrEqual(4 * related.size)
})
