// @vitest-environment happy-dom
import { act } from 'react'
import { addTab } from '@agentmux/layout'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import { join } from 'node:path'
import { appendFile, readFile, rm, writeFile } from 'node:fs/promises'
import { MOTE_CHAT_DEFAULT_VALUES, parseMoteChatResult, type MoteChatGeneration } from '@agentmux/core/mote-chat'
import { AgentMuxControlServer, connectAgentMuxRpc } from '@agentmux/core'
import { createConnectionServices } from '../../../packages/connectors/src/connection-services'
import { MoteChatStore } from '../../../packages/connectors/src/mote-chat-store'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { createMoteApp, moteClick, selectMoteThreadCategory, settleMoteApp } from './fixtures/mote-app'
import { defaultAgent, defaultTab, neighborAgent, moteAgent, moteTopics, scratchWorkspace } from './fixtures/mote-workface'
import { installMotePlacement, moteRuntimeId } from './fixtures/mote-internal-list'
import { moteChatHostingKey } from '../src/renderer/src/lib/mote-chat-intent'
import { moteConnectionTarget } from '../src/renderer/src/lib/mote-connection-default'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import type { MoteDialoguePage } from '@agentmux/core/mote-dialogue'
import { moteDirectCapture } from '../../../packages/client-ui/test/fixtures/mote-direct'

const closes: Array<() => unknown | Promise<unknown>> = []
const hosting = { hostId: 'original-bot-host', runtimeId: 'original-bot-runtime' }
const application = { domain: 'signed.example', appId: 'original-private-bot' }
const actor = { application, idType: 'open_id', userId: 'original-person' }
let app: ReturnType<typeof createMoteApp>, core: Awaited<ReturnType<typeof nativeHistoryFixture>>
let target: NonNullable<ReturnType<typeof moteConnectionTarget>>, history: MoteChatStore, chat: MockInstance<typeof api.moteChat.call>
let forbidden: ReturnType<typeof vi.fn>, failRead = false
const wait = (check: () => void) => vi.waitFor(async () => { await settleMoteApp(); check() }, { timeout: 10000 })
const byText = (text: string, within: ParentNode = app.container) => [...within.querySelectorAll<HTMLButtonElement>('button')].find(b => !b.closest('[hidden]') && (b.getAttribute('aria-label') === text || b.textContent?.trim() === text))!
async function click(text: string, within?: ParentNode) { const button = byText(text, within); expect(button, text).toBeDefined(); await act(async () => button.click()); await settleMoteApp() }
function generation(id: string, sessionId = core.session.agentSessionId): MoteChatGeneration {
  return { generationId: id, target, application, actor, externalConversationId: 'original-private-room', executionHostId: 'local', agentSessionId: sessionId,
    createOperationId: 'create-' + id, phase: 'ready', createdAt: 100, lastActivityAt: 200 }
}
function seed(value: MoteChatGeneration) {
  history.insertGeneration({ sequence: 0, laneKey: value.generationId, connectionId: 'original-private-bot', configurationRevision: 1,
    authorizedBy: { kind: 'user', id: 'original-device-person' }, generation: value, prepared: null, dispatched: true, binding: null, grant: null })
}
beforeEach(async () => {
  app = createMoteApp({ readAgentConversations: true }); failRead = false
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { constructor(readonly cb: IntersectionObserverCallback) {} observe(target: Element) { this.cb([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) } disconnect() {} unobserve() {} })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 700))
  Element.prototype.scrollIntoView = vi.fn()
  core = await nativeHistoryFixture('claude', jsonl([
    { type: 'user', uuid: 'original-person-input', sessionId: 'native-main', message: { role: 'user', content: '我在飞书里的原问题' } },
    { type: 'assistant', uuid: 'original-private-answer', sessionId: 'native-main', message: { role: 'assistant', content: '小脏手的原完整回复' } }
  ])); closes.push(() => core.close((path, options) => rm(path, { ...options, maxRetries: 3, retryDelay: 30 })))
  await desktopConversationReadBridge(core, closes)
  target = moteConnectionTarget({ workspace: scratchWorkspace, topic: moteTopics[0]!, rootPath: moteTopics[0]!.directoryPath }, useAppStore.getState().spaceZoneBindings)!
  expect(target).toBeTruthy()
  forbidden = vi.fn(async () => { throw Error('Reading private history must not create or prepare an Agent') })
  const services = await createConnectionServices({ directory: join(core.root, 'original-connections'), adapters: [], moteChat: {
    agents: { prepare: forbidden, create: forbidden, inspect: forbidden, prepareInput: forbidden, activity: forbidden }, assertTarget: async original => { expect(original).toEqual(target) }
  } }); closes.push(() => services.close())
  history = new MoteChatStore(await services.openDatabase())
  history.saveConfiguration({ target, revision: 1, values: { ...MOTE_CHAT_DEFAULT_VALUES, enabled: false, connection: { connectionId: 'original-private-bot', application } }, creator: actor })
  history.savePerson({ key: 'original-person', spaceId: target.spaceId, person: { actor, creator: true, revision: 1, total: null, used: 2, remaining: null, name: '飞书里的原来用户' } })
  seed(generation('original-generation'))
  const server = new AgentMuxControlServer({ socketPath: join(core.root, 'original-chat.sock'), moteChat: services.moteChat! })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  chat = vi.spyOn(api.moteChat, 'call').mockImplementation(async (method, input, owner) => {
    expect(owner).toEqual(hosting)
    if (failRead && method === 'space.mote.chat.inspect') throw Error('Original hosting read unavailable')
    return parseMoteChatResult(method, await rpc.call(method, input), input) as never
  })
  useAppStore.setState({ moteChatHosting: { [moteChatHostingKey(target)]: hosting }, manualConnectionSelections: { lark: { hostId: 'unrelated-lark-host', runtimeId: 'unrelated-lark-runtime' } } })
  vi.spyOn(api.connections, 'hostingTarget').mockRejectedValue(Error('Do not borrow the default Host'))
  vi.spyOn(api.files, 'readDirectory').mockResolvedValue([])
  const current = { hostId: 'local', sessionId: defaultAgent.id, displayWorkspaceId: scratchWorkspace.id, groupId: 'mote-group', tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId }
  vi.spyOn(api.moteDialogue, 'read').mockImplementation(async input => ({ main: { target: input.target, identity: { hostId: 'local', moteId: moteTopics[0]!.id }, status: 'ready', current,
    resource: null, documentRevision: 'original-document', roleRevision: 'original-role', issue: null }, links: [], incarnation: 'original-work-links', throughSequence: 0, next: null,
    coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null }) as MoteDialoguePage)
  vi.spyOn(api.moteDialogue, 'inspectRecovery').mockResolvedValue({ operation: null })
  vi.spyOn(api.moteDialogue, 'ensureRecovery').mockRejectedValue(Error('No recovery from reading'))
  await app.mount()
  await act(async () => { void useAppStore.getState().executeControl({ schemaVersion: 5, operation: 'focus', requestId: 'show-original-mote', inputPolicy: 'preserve', target: { kind: 'mote', spaceId: target.spaceId } }) })
  await wait(() => expect(app.container.querySelector('[data-mote-space-id]')).toBeTruthy())
})
afterEach(async () => { await app?.dispose(); for (const close of closes.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function openPrivate() {
  await selectMoteThreadCategory(app.container, 'external-direct')
  await wait(() => expect(app.container.querySelector('[data-mote-chat-generation="original-generation"]')).toBeTruthy())
}
function unchanged() { expect(app.launch).not.toHaveBeenCalled(); expect(app.send).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled(); expect(forbidden).not.toHaveBeenCalled(); expect(core.controls.map(c => c.mock.calls.length)).toEqual([0,0,0,0,0,0]) }

it('puts source categories inside one Threads tab and retains the original selection across top-level navigation', async () => {
  await selectMoteThreadCategory(app.container, 'external-group')
  const tab = byText('Threads'), directory = app.container.querySelector('.mote-thread-directory')!
  const top = tab.closest('[role="tablist"]')!
  expect(top.querySelectorAll('[data-surface-mode="threads"]')).toHaveLength(1)
  expect(top.querySelector('[data-thread-category]')).toBeNull()
  expect(directory.querySelector('[data-thread-category="external-group"]')?.getAttribute('aria-current')).toBe('page')
  expect(directory.querySelectorAll('[data-thread-directory-group="external"] [data-thread-category]')).toHaveLength(2)
  await selectMoteThreadCategory(app.container, 'external-direct')
  await wait(() => expect(app.container.querySelector('[data-mote-chat-generation="original-generation"]')).toBeTruthy())
  await click('Discussion'); await click('Threads')
  expect(app.container.querySelector('[data-thread-category="external-direct"]')?.getAttribute('aria-current')).toBe('page')
  unchanged()
})

it('opens old private conversations from actual Threads and renders both original input and original reply through public Core', async () => {
  const drafts = useAppStore.getState().agentComposerDrafts, sessions = useAppStore.getState().sessions
  const originalMetadata = await core.store.readMetadata(core.session.agentSessionId)
  await openPrivate()
  expect(chat.mock.calls.some(([method, input]) => method === 'space.mote.chat.history' && 'target' in input && JSON.stringify(input.target) === JSON.stringify(target) && !Object.hasOwn(input, 'actor'))).toBe(true)
  const row = app.container.querySelector('[data-mote-chat-generation="original-generation"]')!
  expect(row.textContent).toContain('飞书里的原来用户')
  const browser = row.closest('.mote-conversation-browser')!
  expect(browser.getAttribute('data-layout')).toBe('stack')
  expect(browser.querySelector('.mote-conversation-browser__detail')?.hasAttribute('hidden')).toBe(true)
  expect(vi.mocked(api.conversation.readAgentConversation).mock.calls.some(([input]) => input.agentSessionId === core.session.agentSessionId)).toBe(false)
  await act(async () => row.closest('button')!.click())
  await wait(() => expect(app.container.querySelector('.mote-conversation-browser__pane:not([hidden])')?.textContent).toContain('小脏手的原完整回复'))
  expect(app.container.querySelector('.mote-conversation-browser__pane:not([hidden])')?.textContent).toContain('我在飞书里的原问题')
  await wait(() => expect(vi.mocked(api.conversation.readAgentConversation).mock.calls.some(([input]) => input.agentSessionId !== defaultAgent.id)).toBe(true))
  const privateReads = vi.mocked(api.conversation.readAgentConversation).mock.calls.filter(([input]) => input.agentSessionId !== defaultAgent.id)
  expect(privateReads.length).toBeGreaterThan(0)
  expect(privateReads.every(([input]) => input.hostId === 'local' && input.agentSessionId === core.session.agentSessionId)).toBe(true)
  const privatePanel = app.container.querySelector('[role="tabpanel"][aria-label="外部交互"]')!
  expect(privatePanel.textContent).not.toContain('Original work provenance unavailable')
  await selectMoteThreadCategory(app.container, 'work'); await selectMoteThreadCategory(app.container, 'external-direct'); await wait(() => expect(app.container.querySelector('.mote-conversation-browser__pane:not([hidden])')?.textContent).toContain('小脏手的原完整回复'))
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts); expect(useAppStore.getState().sessions).toBe(sessions)
  expect((await core.bytes()).native).toEqual(core.before.native)
  expect(await core.store.readMetadata(core.session.agentSessionId)).toEqual(originalMetadata); unchanged()
})

it('reads the original one-to-one Mote conversation from the main discussion', async () => {
  const direct = moteDirectCapture(target), thread = direct.list.threads[0]!
  const rpc = vi.spyOn(api.moteGroup, 'call').mockImplementation(async (method, input) => {
    if (method === 'space.mote.direct.list') return direct.list as never
    if (method === 'space.mote.group.list') return { groups: [], nextBeforeSequence: null } as never
    if (method === 'space.mote.direct.inspect' && 'threadId' in input) return direct.inspect(input.threadId) as never
    throw Error('Private reading does not send or create work')
  })
  await selectMoteThreadCategory(app.container, 'external-group'); await click('Discussion')
  const pane = app.container.querySelector('[data-mote-space-id]')!
  await wait(() => expect(pane.querySelector('.mote-direct-entry__summary .mote-direct-row__text strong')?.textContent).toBe('资料整理 · 历史对话'))
  const row = pane.querySelector<HTMLButtonElement>('.mote-direct-entry__summary')!
  expect(rpc.mock.calls.filter(([method]) => method === 'space.mote.direct.inspect')).toHaveLength(0)
  await act(async () => row.click())
  await wait(() => expect(document.querySelector('.mote-direct-panel [data-direct-message-id="original-private-report"]')).not.toBeNull())
  expect(rpc).toHaveBeenCalledWith('space.mote.direct.inspect', { mote: target, threadId: thread.id, limit: 30 })
  expect(document.querySelector('.mote-direct-panel [data-direct-message-id="original-private-report"]')?.textContent).toContain(thread.lastMessage?.body)
  unchanged()
})

it('keeps read originals when the hosting owner fails and ignores unrelated Lark settings', async () => {
  await openPrivate(); const row = app.container.querySelector('[data-mote-chat-generation="original-generation"]')!
  await act(async () => row.closest<HTMLButtonElement>('button')!.click()); await wait(() => expect(app.container.querySelector('.mote-conversation-browser__pane:not([hidden])')?.textContent).toContain('小脏手的原完整回复'))
  expect([...app.container.querySelectorAll('button')].filter(button => !button.closest('[hidden]') && button.textContent === '刷新私聊')).toHaveLength(1)
  failRead = true; await click('刷新私聊')
  await wait(() => expect(app.container.textContent).toContain('Original hosting read unavailable'))
  expect(app.container.querySelector('.mote-conversation-browser__pane:not([hidden])')?.textContent).toContain('小脏手的原完整回复')
  const count = chat.mock.calls.length
  const defaultOwnerReads = vi.mocked(api.connections.hostingTarget).mock.calls.length
  await act(async () => useAppStore.setState({ manualConnectionSelections: { ...useAppStore.getState().manualConnectionSelections, lark: null } }))
  await wait(() => expect(app.container.textContent).toContain('Original hosting read unavailable'))
  expect(chat.mock.calls).toHaveLength(count); expect(api.connections.hostingTarget).toHaveBeenCalledTimes(defaultOwnerReads); unchanged()
})

it('paginates only the original Mote history and does not read unopened Agent conversations', async () => {
  for (const suffix of ['a', 'b', 'c', 'd']) seed(generation('other-' + suffix, 'unopened-' + suffix))
  await selectMoteThreadCategory(app.container, 'external-direct')
  await wait(() => expect(app.container.querySelectorAll('[data-mote-chat-generation]')).toHaveLength(3))
  expect(vi.mocked(api.conversation.readAgentConversation).mock.calls.some(([input]) => input.agentSessionId !== defaultAgent.id)).toBe(false)
  await click('更早的私聊')
  await wait(() => expect(app.container.querySelectorAll('[data-mote-chat-generation]')).toHaveLength(5))
  expect(app.container.querySelector('[data-mote-chat-generation="original-generation"]')).not.toBeNull()
  const directHistories = chat.mock.calls.filter(([method, input]) => method === 'space.mote.chat.history' && 'target' in input && (!('conversationKind' in input) || input.conversationKind === undefined))
  expect(directHistories.map(([,input]) => 'target' in input ? input.target : undefined)).toEqual([target, target])
  expect(chat.mock.calls.find(([m,p]) => m === 'space.mote.chat.history' && 'cursor' in p && p.cursor)).toBeTruthy()
  unchanged()
})

it('reads retained original history even when the current chat configuration is absent', async () => {
  history.database.prepare('DELETE FROM mote_chat_configuration').run()
  await openPrivate()
  const row = app.container.querySelector('[data-mote-chat-generation="original-generation"]')!
  await act(async () => row.closest<HTMLButtonElement>('button')!.click())
  await wait(() => expect(app.container.querySelector('.mote-conversation-browser__pane:not([hidden])')?.textContent).toContain('小脏手的原完整回复'))
  expect(app.container.querySelector('.mote-conversation-browser__pane:not([hidden])')?.textContent).toContain('我在飞书里的原问题'); unchanged()
})


it('members directly read their exact original Sessions without navigating and only the selected Reader observes', async () => {
  installMotePlacement()
  const otherId = 'second-member-agent', other = moteAgent(otherId, moteTopics[0]!.id)
  const lastActivityAt = Date.now() - 120_000
  const result = '共享行保留的原工作摘要'
  other.status = { state: 'done', source: 'native-hook', observedAt: lastActivityAt }
  const projectOrigin = { runtimeId: 'original-project-runtime', spaceId: 'original-project-space' }
  const destination = { runtimeId: moteRuntimeId, spaceId: target.spaceId }
  other.creation = { createOperationId: 'promoted-original-member', initialPrompt: 'not-requested', takeover: {
    nature: 'promotion',
    source: { hostId: 'original-project-host', runtimeId: projectOrigin.runtimeId, agentSessionId: 'original-project-agent', run: null,
      organization: { kind: 'project', reference: projectOrigin, organizationId: 'project', title: '设计系统' } },
    destination: { owner: { runtimeId: destination.runtimeId },
      address: { spaceId: target.spaceId, zoneId: target.zoneId, workspaceId: scratchWorkspace.id, displayWorkspaceId: scratchWorkspace.id,
        groupId: 'mote-group', tabId: 'second-member-tab', regionId: 'second-member-region' },
      organization: { kind: 'mote', reference: destination, organizationId: moteTopics[0]!.id, title: moteTopics[0]!.title } }
  } }
  for (const id of [defaultAgent.id, neighborAgent.id, otherId]) {
    const transcriptPath = join(core.root, id + '.jsonl'), nativeId = 'native-' + id
    await writeFile(transcriptPath, jsonl([
      { type: 'user', uuid: id + '-input', sessionId: nativeId, message: { role: 'user', content: '我在飞书里的原问题' } },
      { type: 'assistant', uuid: id + '-answer', sessionId: nativeId, message: { role: 'assistant', content: '小脏手的原完整回复' } }
    ]))
    await core.store.compareAndSwap(null, { ...core.session, agentSessionId: id, run: { runId: 'original-run-' + id }, nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: nativeId, transcriptPath } })
  }
  const otherTab = { ...createWorkbenchTab('second-member-tab', { kind: 'agent', phase: 'attached', workspaceId: scratchWorkspace.id, regionId: 'second-member-region', sessionId: otherId }, 'Other goal'), topicId: moteTopics[0]!.id }
  await act(async () => useAppStore.setState(state => ({
    sessions: [...state.sessions, other], tabs: { ...state.tabs, [otherTab.id]: otherTab },
    layouts: { ...state.layouts, [scratchWorkspace.id]: addTab(state.layouts[scratchWorkspace.id]!, 'mote-group', otherTab.id) },
    agentNames: { ...state.agentNames, [otherId]: '原成员真实名称' },
    timelines: { ...state.timelines, [otherId]: { agentSessionId: otherId, sourceHostId: 'local', revision: 1, items: [
      { id: 'compact-original-result', agentSessionId: otherId, kind: 'assistant_message', source: 'native-hook', status: 'complete',
        title: '原结果', content: result, createdAt: lastActivityAt, updatedAt: lastActivityAt }
    ] } }
  })))
  const tabs = useAppStore.getState().tabs, drafts = useAppStore.getState().agentComposerDrafts
  await selectMoteThreadCategory(app.container, 'work')
  const readsBefore = vi.mocked(api.conversation.readAgentConversation).mock.calls.length
  await settleMoteApp()
  expect(vi.mocked(api.conversation.readAgentConversation).mock.calls.slice(readsBefore).some(([input]) => input.agentSessionId === neighborAgent.id)).toBe(false)
  await selectMoteThreadCategory(app.container, 'members')
  const internalRow = (id: string) => app.container.querySelector(`.mote-cooperation--threads [data-mote-member="${id}"]`)!
  expect(internalRow(otherId).querySelector('.focus-task-list__title')?.textContent).toBe('原成员真实名称')
  expect(internalRow(otherId).querySelector('.focus-card-age')?.getAttribute('datetime')).toBe(new Date(lastActivityAt).toISOString())
  expect(internalRow(otherId).querySelector('.focus-task-list__summary--excerpt')?.textContent).toContain(result)
  expect(internalRow(neighborAgent.id).textContent).not.toContain(result)
  const internalGroup = (id: string) => internalRow(id).closest('ol')?.closest('section')?.querySelector('h3')
  expect(internalGroup(otherId)?.textContent).toContain('晋升接手')
  expect(internalGroup(neighborAgent.id)?.textContent).toContain('其他会话')
  expect(internalRow(otherId).textContent).toContain('原项目 设计系统')
  expect(internalRow(otherId).textContent).not.toContain('执行项目')
  expect(internalRow(neighborAgent.id).textContent).not.toContain('晋升接手')
  const creation = other.creation!
  const takeover = creation.takeover!
  await act(async () => useAppStore.setState(state => ({
    sessions: state.sessions.map(session => session.id === otherId
      ? { ...session, creation: { ...creation, takeover: { ...takeover, source: { ...takeover.source, organization: null } } } }
      : session),
  })))
  expect(internalGroup(otherId)?.textContent).toContain('晋升接手')
  expect(internalRow(otherId).textContent).not.toContain('原项目')
  await act(async () => app.container.querySelector<HTMLElement>(`.mote-cooperation--threads [data-mote-member="${neighborAgent.id}"]`)?.closest('button')?.click())
  await wait(() => expect(app.container.querySelector('.mote-cooperation--threads .mote-session-conversation')?.textContent).toContain('小脏手的原完整回复'))
  expect(useAppStore.getState().tabs).toBe(tabs)
  const observe = vi.mocked(api.conversation.observeConversation)
  await wait(() => expect(observe.mock.calls.some(([input]) => input.agentSessionId === neighborAgent.id)).toBe(true))
  const originalReader = app.container.querySelector('.mote-cooperation--threads .mote-session-conversation')
  await act(async () => useAppStore.setState({ tabs: Object.fromEntries(Object.entries(tabs).filter(([id]) => id !== 'second-member-tab' && id !== 'neighbor-tab')) }))
  await wait(() => expect(app.container.querySelectorAll('.mote-cooperation--threads [data-mote-member]')).toHaveLength(0))
  expect(app.container.querySelector('.mote-cooperation--threads .mote-session-conversation')).toBe(originalReader)
  expect(originalReader?.textContent).toContain('小脏手的原完整回复')
  expect(app.container.querySelector('.mote-cooperation--threads')?.textContent).toContain('原列表来源暂未确认')
  await act(async () => useAppStore.setState({ tabs }))
  const selected = app.container.querySelector('.mote-cooperation--threads button[aria-current="page"] [data-mote-member]')!
  expect(selected.getAttribute('data-mote-member')).toBe(neighborAgent.id)
  await click('返回对话列表')
  const next = app.container.querySelector(`[data-mote-member="${otherId}"]`)!
  await act(async () => next.closest<HTMLButtonElement>('button')!.click())
  await wait(() => expect(app.container.querySelector('.mote-cooperation--threads .mote-conversation-browser__pane:not([hidden]) [data-mote-session-conversation]')?.getAttribute('data-mote-session-conversation')).toBe(JSON.stringify({ hostId: 'local', agentSessionId: otherId })))
  await wait(() => expect(app.container.querySelector('.mote-cooperation--threads .mote-conversation-browser__pane:not([hidden])')?.textContent).toContain('小脏手的原完整回复'))
  await wait(() => expect(observe.mock.calls.some(([input]) => input.agentSessionId === otherId)).toBe(true))
  const observations = await Promise.all(observe.mock.results.filter(result => result.type === 'return')
    .map(result => Promise.resolve(result.value).catch(() => null)))
  expect(observations.filter(handle => handle?.agentSessionId === neighborAgent.id).length).toBeGreaterThan(0)
  expect(observations.filter(handle => handle?.agentSessionId === neighborAgent.id).every(handle => handle!.closed.aborted)).toBe(true)
  expect(observations.some(handle => handle?.agentSessionId === otherId && !handle.closed.aborted)).toBe(true)
  await selectMoteThreadCategory(app.container, 'work')
  expect(observations.filter(handle => handle?.agentSessionId === otherId).every(handle => handle!.closed.aborted)).toBe(true)
  expect(useAppStore.getState().tabs).toBe(tabs); expect(useAppStore.getState().agentComposerDrafts).toBe(drafts); unchanged()
})

it('wide member reading keeps the directory and exact focus while observing only the chosen original', async () => {
  installMotePlacement()
  const secondId = 'other-visible-member'
  const second = moteAgent(secondId, moteTopics[0]!.id)
  const secondTab = {
    ...createWorkbenchTab('other-visible-tab', { kind: 'agent', phase: 'attached', workspaceId: scratchWorkspace.id,
      regionId: 'other-visible-region', sessionId: secondId }, '复核原计划'),
    topicId: moteTopics[0]!.id
  }
  const originalBodies = new Map([[neighborAgent.id, '第一位成员的原答复'], [secondId, '第二位成员的原答复']])
  for (const [id, body] of originalBodies) {
    const transcriptPath = join(core.root, id + '.jsonl'), nativeId = 'native-' + id
    await writeFile(transcriptPath, jsonl([{ type: 'assistant', uuid: id + '-reply', sessionId: nativeId,
      message: { role: 'assistant', content: body } }]))
    await core.store.compareAndSwap(null, { ...core.session, agentSessionId: id, run: { runId: 'original-run-' + id },
      nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: nativeId, transcriptPath } })
  }
  await act(async () => useAppStore.setState(state => ({
    sessions: [...state.sessions, second],
    tabs: { ...state.tabs, [secondTab.id]: secondTab },
    layouts: { ...state.layouts, [scratchWorkspace.id]: addTab(state.layouts[scratchWorkspace.id]!, 'mote-group', secondTab.id) },
    agentComposerDrafts: { ...state.agentComposerDrafts, [neighborAgent.id]: '原成员未发送草稿' }
  })))
  const { tabs, sessions, layouts, agentComposerDrafts } = useAppStore.getState()
  expect(agentComposerDrafts[defaultAgent.id]).toBe('Default unsent')
  expect(agentComposerDrafts[neighborAgent.id]).toBe('原成员未发送草稿')
  const metadata = await core.store.readMetadata(neighborAgent.id)
  const transcriptPath = join(core.root, neighborAgent.id + '.jsonl')
  const originalTranscript = await readFile(transcriptPath, 'utf8')

  let width = 1060
  const observers = new Map<Element, ResizeObserverCallback>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(node: Element) { if (node.classList.contains('mote-conversation-browser')) observers.set(node, this.callback) }
    unobserve(node: Element) { observers.delete(node) }
    disconnect() {
      for (const [node, callback] of observers) if (callback === this.callback) observers.delete(node)
    }
  })
  vi.mocked(HTMLElement.prototype.getBoundingClientRect)
    .mockImplementation(function (this: HTMLElement) { return new DOMRect(0, 0, this.classList.contains('mote-conversation-browser') ? width : 1060, 700) })
  const reads = vi.mocked(api.conversation.readAgentConversation)
  const watch = vi.mocked(api.conversation.observeConversation)
  const recordedReads = () => reads.mock.calls.filter(([input]) => originalBodies.has(input.agentSessionId))
  const watches = async () => (await Promise.all(watch.mock.results.filter(result => result.type === 'return')
    .map(result => Promise.resolve(result.value).catch(() => null)))).flatMap(handle => handle && originalBodies.has(handle.agentSessionId) ? [handle] : [])
  const visiblePane = () => app.container.querySelector<HTMLElement>('.mote-cooperation--threads:not([hidden]) .mote-conversation-browser__pane:not([hidden])')
  await selectMoteThreadCategory(app.container, 'members')
  const browser = app.container.querySelector<HTMLElement>('.mote-cooperation--threads:not([hidden]) .mote-conversation-browser')!
  const list = browser.querySelector<HTMLElement>('[aria-label="对话列表"]')!
  const row = (id: string) => list.querySelector<HTMLElement>(`[data-mote-member="${id}"]`)!.closest<HTMLButtonElement>('button')!
  const back = () => browser.querySelector<HTMLButtonElement>('[data-mote-reader-back]:not([hidden])')
  expect(browser.dataset.layout).toBe('split')
  expect(list.hidden).toBe(false)
  expect(browser.textContent).toContain('选择一条对话以阅读')
  expect(visiblePane()).toBeNull()
  expect(recordedReads()).toHaveLength(0)
  expect(await watches()).toHaveLength(0)

  list.scrollTop = 68
  const firstRow = row(neighborAgent.id), secondRow = row(secondId)
  firstRow.focus()
  await moteClick(firstRow)
  await wait(() => expect(visiblePane()?.textContent).toContain(originalBodies.get(neighborAgent.id)))
  const firstReader = visiblePane()!
  expect(firstReader.querySelector('[data-mote-session-conversation]')?.getAttribute('data-mote-session-conversation'))
    .toBe(JSON.stringify({ hostId: 'local', agentSessionId: neighborAgent.id }))
  expect(firstRow.getAttribute('aria-current')).toBe('page')
  expect(list.hidden).toBe(false)
  expect(list.scrollTop).toBe(68)
  expect(document.activeElement).toBe(firstRow)
  expect(back()).toBeNull()
  expect(recordedReads().length).toBeGreaterThan(0)
  expect(recordedReads().every(([input]) => input.hostId === 'local' && input.agentSessionId === neighborAgent.id)).toBe(true)
  await wait(() => expect(watch.mock.calls.some(([input]) => input.agentSessionId === neighborAgent.id)).toBe(true))
  const firstWatches = (await watches()).filter(handle => handle.agentSessionId === neighborAgent.id)
  expect(firstWatches.some(handle => !handle.closed.aborted)).toBe(true)

  secondRow.focus()
  await moteClick(secondRow)
  await wait(() => expect(visiblePane()?.textContent).toContain(originalBodies.get(secondId)))
  expect(secondRow.getAttribute('aria-current')).toBe('page')
  expect(document.activeElement).toBe(secondRow)
  expect(list.scrollTop).toBe(68)
  expect(firstWatches.every(handle => handle.closed.aborted)).toBe(true)
  await wait(() => expect(watch.mock.calls.some(([input]) => input.agentSessionId === secondId)).toBe(true))
  const secondWatches = (await watches()).filter(handle => handle.agentSessionId === secondId)
  expect(secondWatches.some(handle => !handle.closed.aborted)).toBe(true)
  expect(visiblePane()?.textContent).not.toContain(originalBodies.get(neighborAgent.id))

  const resize = observers.get(browser)!
  expect(resize).toBeTypeOf('function')
  await act(async () => {
    width = 410
    resize([], {} as ResizeObserver)
  })
  expect(browser.dataset.layout).toBe('stack')
  expect(list.hidden).toBe(true)
  expect(visiblePane()?.textContent).toContain(originalBodies.get(secondId))
  const activeBack = visiblePane()!.querySelector<HTMLButtonElement>('[data-mote-reader-back]')!
  await moteClick(activeBack)
  await wait(() => expect(document.activeElement).toBe(secondRow))
  expect(list.hidden).toBe(false)
  expect(list.scrollTop).toBe(68)
  expect(secondRow.getAttribute('aria-current')).toBe('page')
  expect(secondWatches.every(handle => handle.closed.aborted)).toBe(true)
  await moteClick(firstRow)
  expect(visiblePane()).toBe(firstReader)
  await wait(() => expect(visiblePane()?.textContent).toContain(originalBodies.get(neighborAgent.id)))
  await selectMoteThreadCategory(app.container, 'work')
  const hiddenWatches = await watches()
  expect(hiddenWatches.length).toBeGreaterThan(0)
  expect(hiddenWatches.every(handle => handle.closed.aborted)).toBe(true)
  await selectMoteThreadCategory(app.container, 'members')
  expect(visiblePane()).toBe(firstReader)
  expect(firstRow.getAttribute('aria-current')).toBe('page')
  expect(list.scrollTop).toBe(68)
  expect(visiblePane()?.textContent).toContain(originalBodies.get(neighborAgent.id))
  expect(useAppStore.getState().tabs).toBe(tabs)
  expect(useAppStore.getState().layouts).toBe(layouts)
  expect(useAppStore.getState().sessions).toBe(sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(agentComposerDrafts)
  expect(await core.store.readMetadata(neighborAgent.id)).toEqual(metadata)
  await expect(readFile(transcriptPath, 'utf8')).resolves.toBe(originalTranscript)
  unchanged()
})

it('rotation reads only the exact saved range of each former Main tenure, even for the same Session', async () => {
  const identity = { hostId: 'local', moteId: moteTopics[0]!.id }
  const session = { hostId: 'local', agentSessionId: core.session.agentSessionId }
  const reference = { hostId: 'local', sessionId: core.session.agentSessionId, displayWorkspaceId: scratchWorkspace.id,
    groupId: 'retained-history-group', tabId: 'retained-history-tab', regionId: 'retained-history-region' }
  const native = (id: string, content: string) => ({
    type: 'user', uuid: id, sessionId: 'native-main', message: { role: 'user', content }
  })
  const firstBody = '只属于第一段主对话的请求', secondBody = '只属于第二段主对话的请求', afterBoth = '轮转以后同一会话中的工作'
  const before = (await core.client.conversationCheckpoint(session)).checkpoint
  await appendFile(core.path, jsonl([native('first-tenure-input', firstBody)]))
  const between = (await core.client.conversationCheckpoint(session)).checkpoint
  await appendFile(core.path, jsonl([native('second-tenure-input', secondBody)]))
  const through = (await core.client.conversationCheckpoint(session)).checkpoint
  await appendFile(core.path, jsonl([native('after-both-input', afterBoth)]))
  type MainSource = Extract<MoteDialoguePage['links'][number], { kind: 'main' }>
  const period = (id: string, sequence: number, range: NonNullable<MainSource['period']>['range']): MainSource => ({
    kind: 'main', identity, operationId: 'handoff-' + id, associatedAt: sequence, sequence, roleRevision: id, reference,
    range: 'whole-session',
    file: { resource: { ...target.expectedResource, zoneId: target.zoneId, zonePath: moteTopics[0]!.directoryPath, path: 'MOTE.md' }, revision: 'original-role-file' },
    period: { id, roleRevision: id, reference, startedAt: sequence * 1000, endedAt: sequence * 2000,
      start: { kind: 'selection', operationId: 'selected-' + id },
      end: { kind: 'manual-takeover', operationId: 'handoff-' + id }, range }
  })
  const first = period('first-tenure', 1, { kind: 'bounded', after: before, through: between })
  const second = period('second-tenure', 2, { kind: 'bounded', after: between, through })
  const live = period('original-role', 3, { kind: 'bounded', after: through, through: null })
  live.period = { ...live.period!, endedAt: null, end: null }
  const unfinished = period('unfinished-tenure', 4, { kind: 'unconfirmed', issue: '原退任回执未确认' })
  unfinished.period = { ...unfinished.period!, endedAt: null, end: null }
  const source = vi.mocked(api.moteDialogue.read), readOriginal = source.getMockImplementation()!
  const older = { identity, incarnation: 'original-work-links', selection: '["main",null,null]', throughSequence: 4, beforeSequence: 2 }
  source.mockImplementation(async input => {
    const reading = await readOriginal(input)
    return input.kind === 'main' ? { ...reading, links: input.cursor ? [first] : [unfinished, live, second], throughSequence: 4,
      next: input.cursor ? null : older } : reading
  })
  const reads = vi.mocked(api.conversation.readAgentConversation)
  const changes = vi.mocked(api.conversation.readConversationChanges)
  const observe = vi.mocked(api.conversation.observeConversation)
  const forOriginal = () => changes.mock.calls.filter(([input]) => input.agentSessionId === session.agentSessionId)
  const noLiveReads = () => {
    expect(reads.mock.calls.filter(([input]) => input.agentSessionId === session.agentSessionId)).toHaveLength(0)
    expect(observe.mock.calls.filter(([input]) => input.agentSessionId === session.agentSessionId)).toHaveLength(0)
  }
  const visibleRotationRow = (id: string) => [...app.container.querySelectorAll<HTMLElement>('[data-mote-period]')]
    .find(row => row.dataset.motePeriod === id && !row.closest('[hidden]') && Boolean(row.closest('button') || row.querySelector('button')))
  const rowButton = (id: string) => {
    const row = visibleRotationRow(id)
    return row?.closest<HTMLButtonElement>('button') ?? row?.querySelector<HTMLButtonElement>('button') ?? null
  }
  const visibleReader = () => [...app.container.querySelectorAll<HTMLElement>('.mote-conversation__earlier')]
    .find(node => !node.closest('[hidden]'))
  await selectMoteThreadCategory(app.container, 'rotation')
  await wait(() => expect(rowButton('second-tenure')).toBeTruthy())
  expect(visibleRotationRow('original-role')).toBeUndefined()
  expect(visibleRotationRow('unfinished-tenure')).toBeUndefined()
  expect(visibleRotationRow('first-tenure')).toBeUndefined()
  expect(source.mock.calls.some(([input]) => input.kind === 'main' && JSON.stringify(input.target) === JSON.stringify(target))).toBe(true)
  expect(forOriginal()).toHaveLength(0)
  noLiveReads()

  const more = [...app.container.querySelectorAll<HTMLButtonElement>('button')].find(button => !button.closest('[hidden]') && /更早/.test(button.textContent ?? ''))!
  await moteClick(more)
  await wait(() => expect(rowButton('first-tenure')).toBeTruthy())
  expect(source.mock.calls.some(([input]) => input.kind === 'main' && input.cursor?.beforeSequence === older.beforeSequence)).toBe(true)
  expect(forOriginal()).toHaveLength(0)

  await moteClick(rowButton('first-tenure')!)
  await wait(() => expect(forOriginal().length + reads.mock.calls.filter(([input]) => input.agentSessionId === session.agentSessionId).length).toBeGreaterThan(0))
  noLiveReads()
  await wait(() => expect(visibleReader()?.textContent).toContain(firstBody))
  const firstReader = visibleReader()!
  expect(firstReader.textContent).not.toContain(secondBody)
  expect(firstReader.textContent).not.toContain(afterBoth)
  expect(firstReader.textContent).not.toContain('我在飞书里的原问题')
  const firstReads = forOriginal()
  expect(firstReads.length).toBeGreaterThan(0)
  expect(firstReads.every(([input]) => input.hostId === 'local' && JSON.stringify(input.checkpoint) === JSON.stringify(before) &&
    JSON.stringify(input.through) === JSON.stringify(between))).toBe(true)
  const back = () => visibleReader()!.closest('[data-mote-conversation-pane]')!.querySelector<HTMLButtonElement>('[data-mote-reader-back]')!
  await moteClick(back())
  const realChanges = changes.getMockImplementation()!
  let pendingRead: AbortSignal | undefined
  changes.mockImplementationOnce((input, options) => {
    expect(input).toMatchObject({ ...session, checkpoint: between, through })
    const signal = options?.signal
    if (!signal) throw Error('The original tenure read requires a cancellable request')
    pendingRead = signal
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  })
  await moteClick(rowButton('second-tenure')!)
  await wait(() => expect(pendingRead).toBeDefined())
  await moteClick(back())
  expect(pendingRead?.aborted).toBe(true)
  changes.mockImplementation(realChanges)
  await moteClick(rowButton('second-tenure')!)
  await wait(() => expect(visibleReader()?.textContent).toContain(secondBody))
  expect(visibleReader()?.textContent).not.toContain(firstBody)
  expect(visibleReader()?.textContent).not.toContain(afterBoth)
  const secondReads = forOriginal().slice(firstReads.length)
  expect(secondReads.length).toBeGreaterThan(0)
  expect(secondReads.every(([input]) => input.hostId === 'local' && JSON.stringify(input.checkpoint) === JSON.stringify(between) &&
    JSON.stringify(input.through) === JSON.stringify(through))).toBe(true)
  noLiveReads()
  await moteClick(back())
  await moteClick(rowButton('first-tenure')!)
  expect(visibleReader()).toBe(firstReader)
  expect(firstReader.textContent).toContain(firstBody)
  expect(forOriginal()).toHaveLength(firstReads.length + secondReads.length)
  unchanged()
})

it('narrow private reading takes one row click and returns directly to its original selected list', async () => {
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 400, 700))
  await openPrivate()
  const pane = app.container.querySelector('.mote-private-source__pane:not([hidden])')!
  const reads = vi.mocked(api.conversation.readAgentConversation)
  expect(reads.mock.calls.some(([input]) => input.agentSessionId === core.session.agentSessionId)).toBe(false)
  const row = pane.querySelector('[data-mote-chat-generation="original-generation"]')!
  await act(async () => row.closest<HTMLButtonElement>('button')!.click())
  await wait(() => expect(pane.querySelector('.mote-conversation-browser__pane:not([hidden])')?.textContent).toContain('小脏手的原完整回复'))
  expect(pane.querySelector('.mote-conversation-browser__list')?.hasAttribute('hidden')).toBe(true)
  const scroll = pane.querySelector<HTMLElement>('[data-workbench-reading-scroll]')!
  Object.defineProperties(scroll, { clientHeight: { configurable: true, value: 100 }, scrollHeight: { configurable: true, value: 700 } })
  const bounds = vi.mocked(HTMLElement.prototype.getBoundingClientRect).getMockImplementation()!
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-conversation-reading-tail') ? new DOMRect(0, 700 - scroll.scrollTop, 400, 0) : bounds.call(this)
  })
  await act(async () => { scroll.scrollTop = 600; scroll.dispatchEvent(new Event('scroll')); scroll.scrollTop = 73; scroll.dispatchEvent(new Event('scroll')) })
  await act(async () => pane.querySelector<HTMLButtonElement>('[aria-label="返回对话列表"]')!.click())
  expect(pane.querySelector('.mote-conversation-browser__list')?.hasAttribute('hidden')).toBe(false)
  expect(pane.querySelector('.mote-conversation-browser__detail')?.hasAttribute('hidden')).toBe(true)
  await act(async () => row.closest<HTMLButtonElement>('button')!.click())
  expect(scroll.scrollTop).toBe(73); unchanged()
})
