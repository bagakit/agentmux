// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createClientUiRoot } from './helpers/client-ui-render'
import { MoteWorkThreads } from '@agentmux/client-ui/components/MoteConversationThreads'
import { MobileMoteConversation } from '../../mobile/src/conversation/MobileMoteConversation'
import { MobileMoteThreads } from '../../mobile/src/navigation/MobileMoteThreads'
import type { MoteDialogueLink, MoteDialoguePage } from '@agentmux/core/mote-dialogue'
import { createMoteApp, moteClick, selectMoteThreadCategory, settleMoteApp, type MoteAppFixture } from './fixtures/mote-app'
import { defaultAgent, defaultTab, neighborAgent, moteTopics, scratchWorkspace } from './fixtures/mote-workface'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { requestPmoTeamsTopicFloatingOpen } from '../src/renderer/src/lib/pmo-teams-topic-floating'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { MoteWorkface } from '../src/renderer/src/components/MoteWorkface'
import type { MoteChatRepliesInput, MoteChatRepliesPage, MoteChatReplyEntry } from '@agentmux/core/mote-chat'
import { projectConversationRecordSequence } from '../../../packages/client-ui/src/lib/conversation-record-sequence'
import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { useMotePrivateReplies } from '../src/renderer/src/components/MotePrivateReplies'
import { MoteActivityConversation } from '../src/renderer/src/components/MoteActivityConversation'
import { createMoteWorkThreadFixture, openMoteWorkThread } from '../../../packages/core/test/helpers/mote-work-thread'

type Work = Extract<MoteDialogueLink, { kind: 'work' }>
const current = { hostId: 'local', sessionId: defaultAgent.id, displayWorkspaceId: scratchWorkspace.id, groupId: 'mote-group', tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId }
const identity = { hostId: 'local', moteId: moteTopics[0]!.id }
const target = { spaceId: 'mote-space', zoneId: 'mote-zone', expectedResource: { hostId: 'local', workspaceId: scratchWorkspace.id, workspacePath: scratchWorkspace.path } }
function work(id: string, hostId = 'local'): Work {
  return { kind: 'work', sequence: id === 'login' ? 1 : id === 'cache' ? 2 : 3, identity, operationId: 'link-' + id, associatedAt: 999999,
    eventId: id, mainRoleRevision: 'original-role', main: { hostId, agentSessionId: current.sessionId },
    origin: { hostId, messageId: id, threadId: 'thread-' + id, senderSessionId: current.sessionId, recipientSessionId: neighborAgent.id, createdAt: 2 } }
}
const sources = [work('login'), work('cache'), work('foreign', 'other-host')]
const page = (links = sources): MoteDialoguePage => ({ main: { target, identity, status: 'ready', resource: null, documentRevision: 'original-doc', roleRevision: 'original-role', current, issue: null },
  links: [...links].sort((a, b) => b.sequence - a.sequence), incarnation: 'original-links', throughSequence: 3, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null })
function dispatch(source: Work) {
  const title = source.eventId === 'login' ? '登录方案' : source.eventId === 'cache' ? '缓存排查' : '另一个执行端'
  return { hostId: source.origin.hostId, source: { envelope: { ...source.origin, body: title } },
    dispatch: { sourceMessageId: source.origin.messageId, ownerAgentSessionId: source.main.agentSessionId, workerAgentSessionId: source.origin.recipientSessionId, threadId: source.origin.threadId,
      openedAt: 2, originAwaits: true, events: source.eventId === 'foreign' ? [] : [{ kind: source.eventId === 'login' ? 'worker_done' : 'question', replyMessageId: source.eventId + '-reply', at: 3 }] },
    replies: [{ envelope: { messageId: source.eventId + '-reply', threadId: source.origin.threadId, senderSessionId: source.origin.recipientSessionId, recipientSessionId: current.sessionId, body: title + '的**原回复**', createdAt: 3 } }], identityDiagnostics: [] } as any
}
let container: HTMLDivElement, root: ReturnType<typeof createClientUiRoot>, app: MoteAppFixture | undefined
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 50))
  vi.stubGlobal('IntersectionObserver', class { constructor(readonly cb: IntersectionObserverCallback) {} observe(target: Element) { this.cb([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) } disconnect() {} unobserve() {} })
  container = document.createElement('div'); document.body.append(container); root = createClientUiRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); if (app) { await app.dispose(); app = undefined }; container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const click = async (node: HTMLElement) => { await act(async () => node.click()) }
const button = (parent: ParentNode, text: string) => [...parent.querySelectorAll<HTMLButtonElement>('button')].find(node => node.getAttribute('aria-label') === text || node.textContent?.trim() === text)!
async function search(parent: ParentNode, value: string) {
  const input = parent.querySelector<HTMLInputElement>('[aria-label="查找工作标题或执行者"]')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) })
}
const detail = (parent: ParentNode, eventId: string) => parent.querySelector<HTMLElement>(`[data-mote-work-thread="${eventId}"]`)!
const shown = (parent: ParentNode) => [...parent.querySelectorAll<HTMLElement>('.mote-threads__list > li:not([hidden]) [data-mote-work-event]')].map(node => node.dataset.moteWorkEvent)

it('public agent.open first-task output reaches the real shared and Mobile Threads consumers through original Dispatch reads', async () => {
  const f = await createMoteWorkThreadFixture()
  try {
    const work = await openMoteWorkThread(f), open = vi.fn()
    const read = vi.fn(async (source: Work) => f.rpc.call('message.dispatch.read', {
      hostId: source.origin.hostId, sourceMessageId: source.origin.messageId }))
    await act(async () => root.render(<MoteWorkThreads page={work.page} issue={null} loading={false} visible
      readWork={read} memberName={() => '原任务执行者'} onRefresh={() => {}} onOpenWork={open} />))
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
    await act(async () => { await read.mock.results[0]!.value })
    expect(container.textContent).toContain('Research the original scoped outcome')
    expect(read).toHaveBeenCalledExactlyOnceWith(work.page.links[0])
    await click(container.querySelector<HTMLElement>('.mote-work-event__summary')!)
    expect(container.textContent).toContain('Original scoped research result')
    await click(button(container, '继续原工作'))
    expect(open).toHaveBeenCalledExactlyOnceWith(work.page.links[0])
    const rpc = vi.fn((method: string, params: any) => f.rpc.call(method as any, params))
    await act(async () => root.render(<MobileMoteThreads client={{ forwardRpc: rpc } as any}
      dialogue={{ page: work.page, issue: null, loading: false, refresh() {}, older: async () => {} } as any}
      team={null} issue={null} visible currentSessionId="primary" onOpen={() => {}} onWork={open} onMain={() => {}}
      onConfigure={() => {}} onRefresh={() => {}} />))
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledExactlyOnceWith('message.dispatch.read', {
      hostId: 'local', sourceMessageId: work.messageId }))
    await act(async () => { await rpc.mock.results[0]!.value })
    expect(container.textContent).toContain('Research the original scoped outcome')
    expect((await f.client.readMessage({ messageId: work.messageId }))?.envelope.recipientRunId).toBeNull()
    expect(f.launches).toHaveLength(1); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  } finally { await f.close(); vi.unstubAllEnvs() }
}, 45_000)

it('shared Threads searches original titles and executors, filters exact report records and retains expanded DOM without rereads', async () => {
  const read = vi.fn(async (source: Work) => dispatch(source)), open = vi.fn()
  await act(async () => root.render(<MoteWorkThreads page={page()} issue={null} loading={false} visible readWork={read} memberName={() => '资料研究员'} onRefresh={() => {}} onOpenWork={open} />))
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3))
  await click(container.querySelector<HTMLElement>('[data-mote-work-event="login"] .mote-work-event__summary')!)
  const original = container.querySelector('[data-mote-work-event="login"]')
  const originalThread = detail(container, 'login')
  expect(originalThread.textContent).toContain('登录方案的原回复')
  expect(originalThread.querySelector('.mote-work-event__reply strong')?.textContent).toBe('原回复')
  await search(container, '登录'); expect(shown(container)).toEqual(['login'])
  await search(container, '缓存'); expect(originalThread.hidden).toBe(true)
  await search(container, '登录'); expect(detail(container, 'login')).toBe(originalThread)
  expect(originalThread.hidden).toBe(false)
  await search(container, '研究员'); expect(shown(container)).toHaveLength(3)
  await search(container, ''); await click(button(container, '含问题')); expect(shown(container)).toEqual(['cache'])
  await click(button(container, '已回报')); expect(shown(container)).toEqual(['login'])
  await click(button(container, '事件历史'))
  expect(container.querySelector('[data-mote-work-event="login"]')).toBe(original)
  expect(original?.getAttribute('data-expanded')).toBe('true'); expect(read).toHaveBeenCalledTimes(3)
  await click(button(originalThread, '继续原工作')); expect(open).toHaveBeenCalledExactlyOnceWith(sources[0])
  await search(container, '不存在'); expect(shown(container)).toHaveLength(0); expect(container.textContent).toContain('没有匹配的已载入工作')
})

it('hidden member view pauses searched work reads until the original work view returns', async () => {
  const read = vi.fn(async (source: Work) => dispatch(source)), changeView = vi.fn()
  function Threads({ value }: { value: MoteDialoguePage }) {
    return <MoteWorkThreads page={value} issue={null} loading={false} visible readWork={read} memberName={() => '资料研究员'}
      onRefresh={() => {}} onOpenWork={() => {}}
      onViewChange={changeView} privateChats={visible => <p data-private-visible={String(visible)}>原私聊</p>}
      members={{ count: null, content: () => <p>原成员目录</p> }} />
  }
  await act(async () => root.render(<Threads value={page()} />))
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3))
  await click(container.querySelector<HTMLElement>('[data-mote-work-event="login"] .mote-work-event__summary')!)
  const original = container.querySelector('[data-mote-work-event="login"]')
  const reply = detail(container, 'login').querySelector('.mote-work-event__reply')
  expect(reply?.textContent).toContain('登录方案的原回复')
  await search(container, '方案')
  const tabs = container.querySelector<HTMLElement>('[role="tablist"]')!
  const workTab = tabs.querySelector<HTMLButtonElement>('[aria-selected="true"]')!
  const privateTab = button(tabs, '外部交互')
  const membersTab = button(tabs, '空间成员')
  tabs.style.direction = 'rtl'
  const navigate = async (anchor: HTMLButtonElement, keyName: string, isComposing = false) => {
    const key = new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true, isComposing })
    await act(async () => { anchor.focus(); anchor.dispatchEvent(key) })
    return key
  }
  expect((await navigate(workTab, 'ArrowLeft', true)).defaultPrevented).toBe(false)
  expect(workTab.getAttribute('aria-selected')).toBe('true')
  await navigate(workTab, 'ArrowLeft')
  expect(document.activeElement).toBe(privateTab)
  expect(container.querySelector('[data-private-visible="true"]')).not.toBeNull()
  await navigate(privateTab, 'ArrowLeft')
  expect(document.activeElement).toBe(membersTab)
  expect(membersTab.getAttribute('aria-selected')).toBe('true')
  expect(tabs.querySelectorAll('[tabindex="0"]')).toHaveLength(1)
  const membersPanel = document.getElementById(membersTab.getAttribute('aria-controls')!)!
  expect(membersPanel.hidden).toBe(false)
  expect(membersPanel.getAttribute('aria-labelledby')).toBe(membersTab.id)
  expect(changeView.mock.calls).toEqual([['private'], ['members']])
  expect(container.querySelector('.mote-threads__work')?.hasAttribute('hidden')).toBe(true)
  expect(button(container, '刷新')).toBeUndefined()
  await act(async () => root.render(<Threads value={page()} />))
  expect(read).toHaveBeenCalledTimes(3)
  expect(container.querySelector('[data-mote-work-event="login"]')).toBe(original)
  expect(detail(container, 'login').querySelector('.mote-work-event__reply')).toBe(reply)
  expect(original?.getAttribute('data-expanded')).toBe('true')
  await navigate(membersTab, 'Home')
  expect(document.activeElement).toBe(workTab)
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(6))
  expect(read.mock.calls.slice(3).map(([source]) => source.origin.messageId).sort()).toEqual(['cache', 'foreign', 'login'])
  expect(container.querySelector<HTMLInputElement>('[aria-label="查找工作标题或执行者"]')?.value).toBe('方案')
  expect(shown(container)).toEqual(['login'])
  expect(container.querySelector('[data-mote-work-event="login"]')).toBe(original)
  expect(detail(container, 'login').querySelector('.mote-work-event__reply')).toBe(reply)
  expect(original?.getAttribute('data-expanded')).toBe('true')
  await navigate(workTab, 'End')
  expect(document.activeElement).toBe(membersTab)
  expect(changeView.mock.calls).toEqual([['private'], ['members'], ['work'], ['members']])
})

it('actual Mobile Threads adapter uses the same search and report filters with exact public source reads', async () => {
  const rpc = vi.fn(async (_method: string, params: any) => dispatch(sources.find(source => source.origin.hostId === params.hostId && source.origin.messageId === params.sourceMessageId)!))
  const open = vi.fn(), work = vi.fn(), dialogue = { page: page(), issue: null, loading: false, refresh() {}, older: async () => {} } as any
  await act(async () => root.render(<MobileMoteThreads client={{ forwardRpc: rpc } as any} dialogue={dialogue} team={null} issue={null} visible currentSessionId={current.sessionId}
    onOpen={open} onWork={work} onMain={() => {}} onConfigure={() => {}} onRefresh={() => {}} />))
  await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(3))
  await search(container, '缓存'); expect(shown(container)).toEqual(['cache'])
  expect(rpc).toHaveBeenCalledWith('message.dispatch.read', { hostId: 'local', sourceMessageId: 'cache' })
  await click(container.querySelector<HTMLElement>('[data-mote-work-event="cache"] .mote-work-event__summary')!)
  await click(button(detail(container, 'cache'), '继续原工作'))
  expect(work).toHaveBeenCalledExactlyOnceWith(sources[1]); expect(open).not.toHaveBeenCalled()
})

it('actual Mobile Discussion exposes only its original Main Host/SID related work and reads lazily without remounting the current body', async () => {
  const rpc = vi.fn(async (_method: string, params: any) => dispatch(sources.find(source => source.origin.hostId === params.hostId && source.origin.messageId === params.sourceMessageId)!)), show = vi.fn()
  const dialogue = { page: page(), issue: null, older: async () => {} } as any
  await act(async () => root.render(<MobileMoteConversation client={{ forwardRpc: rpc } as any} target={target} dialogue={dialogue} agentSessionId={current.sessionId} hostId={current.hostId} name="搭档" visible
    memberName={() => '研究员'} onShowThreads={show} renderCurrent={() => <textarea data-main-draft defaultValue="原主对话草稿" />} readingGeometry={{ viewport: () => null, following: () => false, pinToBottom() {} }} describeSpeaker={() => ({ name: '搭档' } as any)} />))
  const body = container.querySelector('[data-main-draft]')
  expect(rpc).not.toHaveBeenCalled(); expect(container.querySelector('[data-mote-work-event]')).toBeNull()
  const disclosure = container.querySelector<HTMLDetailsElement>('[data-mote-related-work]')!
  await act(async () => { disclosure.open = true; disclosure.dispatchEvent(new Event('toggle')) })
  await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(2))
  expect(container.querySelector('[data-mote-work-event="foreign"]')).toBeNull()
  await click(container.querySelector<HTMLElement>('[data-mote-work-event="login"] .mote-work-event__summary')!)
  expect(container.textContent).toContain('登录方案的原回复'); expect(container.querySelector('[data-main-draft]')).toBe(body)
  await click(button(container, '查看全部 Threads')); expect(show).toHaveBeenCalledTimes(1)
  await act(async () => { disclosure.open = false; disclosure.dispatchEvent(new Event('toggle')) })
  await act(async () => { disclosure.open = true; disclosure.dispatchEvent(new Event('toggle')) })
  expect(rpc).toHaveBeenCalledTimes(2); expect(container.querySelector('[data-main-draft]')).toBe(body)
})

function prepareDesktop() {
  app = createMoteApp()
  const topics = moteTopics.map((topic, i) => i ? topic : { ...topic, quickMode: { status: 'saved' as const, version: 'original-doc', defaults: { conversation: current } } })
  useAppStore.setState({ scratchTopicSnapshots: { [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), topics, revision: 0, error: null, reading: false } } })
  vi.mocked(api.scratch.listTopics).mockResolvedValue(topics); vi.mocked(api.scratch.readTopic).mockImplementation(async (_w, id) => topics.find(topic => topic.id === id) ?? null)
  vi.spyOn(api.moteDialogue, 'read').mockImplementation(async input => ({ ...page(), main: { ...page().main, target: input.target } }))
  vi.spyOn(api.motePreferences, 'read').mockResolvedValue({ status: 'unconfirmed', issue: 'Read-only settings fixture', choices: { executors: [], conversations: [], destinations: [] }, defaults: {}, maintenance: { status: 'unconfirmed', schedule: null, issue: null } } as any)
  vi.spyOn(api.moteDialogue, 'inspectRecovery').mockResolvedValue({ operation: null } as any); vi.spyOn(api.moteDialogue, 'ensureRecovery').mockRejectedValue(Error('Controlled recovery boundary'))
  vi.spyOn(api.files, 'readDirectory').mockResolvedValue([])
  return vi.spyOn(api.sessions, 'dispatch').mockImplementation(async (actor, mid) => dispatch(sources.find(source => source.origin.hostId === actor.hostId && source.origin.messageId === mid)!))
}

it('real Desktop App Threads searches the same original dispatch records and returns to its preserved Main body', async () => {
  const read = prepareDesktop()
  await app!.mount(); await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: moteTopics[0]!.id })); await settleMoteApp()
  const body = app!.panel().querySelector('[data-activity-session="' + current.sessionId + '"]')
  await selectMoteThreadCategory(app!.panel(), 'work')
  expect(app!.panel().querySelector('[data-thread-category="work"][aria-current="page"]')?.textContent).toContain('委派记录')
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3))
  await search(app!.panel(), '缓存'); expect(shown(app!.panel())).toEqual(['cache'])
  await moteClick(button(app!.panel(), '主对话')); await settleMoteApp()
  expect(app!.panel().querySelector('[data-activity-session="' + current.sessionId + '"]')).toBe(body)
  expect(app!.send).not.toHaveBeenCalled(); expect(app!.launch).not.toHaveBeenCalled(); expect(app!.stop).not.toHaveBeenCalled()
})

it('opens each requested settings destination for the original Mote without entering Main', async () => {
  prepareDesktop()
  await app!.mount()
  const recover = vi.mocked(api.moteDialogue.ensureRecovery)
  for (const [threadDestination, category] of [
    ['handson', 'handson'], ['group', 'group'], ['private', 'external-group'], ['main-settings', 'members']
  ] as const) {
    await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: moteTopics[0]!.id, threadDestination }))
    await settleMoteApp()
    expect(button(app!.panel(), '讨论串').getAttribute('aria-selected')).toBe('true')
    expect(app!.panel().querySelector(`[data-thread-category="${category}"]`)?.getAttribute('aria-current')).toBe('page')
  }
  expect(recover).not.toHaveBeenCalled()
  await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: moteTopics[0]!.id, threadDestination: 'private' }))
  await settleMoteApp()
  await moteClick(button(app!.panel(), '主对话'))
  expect(button(app!.panel(), '主对话').getAttribute('aria-selected')).toBe('true')
  expect(app!.send).not.toHaveBeenCalled()
  expect(app!.launch).not.toHaveBeenCalled()
})

const owner = { hostId: 'local', runtimeId: 'hosting' }
const reply = (operationId: string): MoteChatReplyEntry => ({ operationId, ingressId: 'ingress', messageId: 'message', body: '原回复 · ' + operationId,
  observedAt: 2, state: 'confirmed', confirmed: 1, total: 1 })
function readReplies(read: (input: MoteChatRepliesInput) => Promise<MoteChatRepliesPage>) {
  vi.spyOn(api.connections, 'hostingTarget').mockResolvedValue(owner)
  return vi.spyOn(api.moteChat, 'call').mockImplementation(async (method, params, host) => {
    if (method !== 'space.mote.chat.replies' || host !== owner) throw Error('Unexpected private reply owner')
    return read(params as MoteChatRepliesInput)
  })
}

it('actual Desktop dialogue keeps work in Threads without replacing its current body', async () => {
  const read = prepareDesktop(), reference = { displayWorkspaceId: current.displayWorkspaceId, groupId: current.groupId, tabId: current.tabId, regionId: current.regionId }
  const privateRead = readReplies(async scope => ({ ...scope, replies: [reply('议题')], next: null }))
  await act(async () => root.render(<MoteWorkface workspaceId={scratchWorkspace.id} topicId={moteTopics[0]!.id} floating visible recoverOnOpen={false} reference={reference}>
    <MoteActivityConversation historical={false} records={[]} sessionId={current.sessionId} executionHostId={current.hostId} visible enabled sourceRevision="original-native-revision">
      {entries => <>{entries.map(entry => <div key={entry.key}>{entry.content}</div>)}<textarea data-original-main defaultValue="保留原稿" /></>}
    </MoteActivityConversation>
  </MoteWorkface>))
  await vi.waitFor(() => expect(container.querySelector('[data-mote-discussion] [data-original-main]')).not.toBeNull())
  expect(privateRead).toHaveBeenCalledWith('space.mote.chat.replies', expect.objectContaining({
    agentSessionId: current.sessionId, executionHostId: current.hostId, target: vi.mocked(api.moteDialogue.read).mock.calls[0]![0].target }), owner)
  expect(container.textContent).toContain('原回复 · 议题')
  expect(container.textContent).toContain('私信已送达')
  const body = container.querySelector('[data-original-main]')
  expect(container.querySelector('[data-mote-related-work]')).toBeNull()
  expect(read).not.toHaveBeenCalled()
  await selectMoteThreadCategory(container, 'work')
  expect(container.querySelector('.mote-threads-panel:not([hidden])')).not.toBeNull()
  await vi.waitFor(() => expect(read).toHaveBeenCalledWith(expect.objectContaining({ hostId: 'local' }), 'cache'))
  const original = await vi.waitFor(() => {
    const node = container.querySelector<HTMLButtonElement>('[data-mote-work-event="cache"] > button[aria-expanded]')
    expect(node).not.toBeNull()
    return node!
  })
  await click(original)
  await vi.waitFor(() => expect(container.textContent).toContain('缓存排查的原回复'))
  expect(container.querySelector('[data-original-main]')).toBe(body)
})

it('repeated dispatch sources preserve both originals without counting the same Host/Agent as two workers', async () => {
  const original = sources[0]!, repeated = { ...original, sequence: 4, operationId: 'repeat-link', origin: { ...original.origin, messageId: 'repeat-source' } }
  const read = vi.fn(async (source: Work) => dispatch(source))
  await act(async () => root.render(<MoteWorkThreads page={{ ...page([repeated, original]), throughSequence: 4 }} issue={null} loading={false} visible readWork={read} memberName={() => '同一研究员'} onRefresh={() => {}} onOpenWork={() => {}} />))
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  const event = container.querySelector<HTMLElement>('[data-mote-work-event="login"]')!
  expect(event.querySelector('.mote-work-event__summary')?.textContent).toContain('同一研究员')
  expect(event.querySelector('.mote-work-event__summary')?.textContent).not.toContain('2 位执行者')
  await click(event.querySelector<HTMLElement>('.mote-work-event__summary')!)
  expect(detail(container, 'login').querySelectorAll('.mote-work-event__actions button')).toHaveLength(2)
  expect(detail(container, 'login').textContent).toContain('repeat-source')
})

it('active search reads this loaded page only in the foreground and resumes that page when the document returns', async () => {
  const read = vi.fn(async (source: Work) => dispatch(source))
  const render = (value: MoteDialoguePage) => <MoteWorkThreads page={value} issue={null} loading={false} visible readWork={read} memberName={() => '研究员'} onRefresh={() => {}} onOpenWork={() => {}} />
  await act(async () => root.render(render(page())))
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3))
  await search(container, '方案')
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); root.render(render({ ...page(), throughSequence: 4 })) })
  expect(read).toHaveBeenCalledTimes(3)
  await act(async () => { visibility.mockReturnValue('visible'); document.dispatchEvent(new Event('visibilitychange')) })
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(6))
  expect(shown(container)).toEqual(['login'])
})

function PrivateReading({ id, revision, visible = true, tail = 'work' }: { id: string; revision: string; visible?: boolean; tail?: string }) {
  const process: ConversationRecord = { id: tail, rawId: tail, agentSessionId: id, role: 'process', source: { kind: 'native', recordId: tail, providerId: 'provider', nativeSessionId: 'thread' }, kind: 'activity',
    content: '', contentParts: [], original: { kind: 'native', item: { id: tail, kind: 'activity', contentParts: [] } } }
  const entries = useMotePrivateReplies({ target, executionHostId: 'local', agentSessionId: id }, visible, revision, [process])
  const { rows } = projectConversationRecordSequence([process], id, new Map(), undefined, entries)
  return <>{rows.map(row => row.kind === 'anchor' ? <div key={row.insertion.key}>{entries.find(item => item.key === row.insertion.key)?.content}</div> : null)}</>
}

it('private reply stays outside folded work, pages by operation and keeps the last reading on failed refresh', async () => {
  const read = readReplies(async input => ({ ...input, replies: input.cursor ? [reply('新'), reply('旧')] : [reply('新')], next: input.cursor ? null : 'earlier' }))
  const show = (revision: string, visible = true) => act(async () => root.render(<PrivateReading id="main" revision={revision} visible={visible} />))
  await show('idle', false)
  expect(read).not.toHaveBeenCalled()
  await show('active')
  expect(container.textContent).toContain('原回复 · 新')
  await click(button(container, '查看更早的私信回复'))
  expect(container.textContent).toMatch(/原回复 · 旧.*原回复 · 新/s)
  expect(container.textContent?.match(/原回复 · 新/g)).toHaveLength(1)
  read.mockRejectedValueOnce(new Error('offline'))
  await show('idle')
  expect(container.textContent).toContain('原回复 · 新')
  await click(button(container, '私信回复更新失败，重新读取'))
  expect(container.textContent).toContain('原回复 · 旧')
  expect(container.textContent).not.toContain('更新失败')
})

it('private reply never crosses an actor switch, an outdated response, or a mismatched read', async () => {
  let finish!: () => void
  const read = readReplies(async input => {
    if (input.agentSessionId === 'old') await new Promise<void>(resolve => { finish = resolve })
    return { ...input, agentSessionId: input.agentSessionId === 'wrong' ? 'other' : input.agentSessionId,
      replies: [{ ...reply(input.agentSessionId), state: 'unconfirmed', total: 2 }], next: null }
  })
  const show = (id: string, revision: string) => act(async () => root.render(<PrivateReading id={id} revision={revision} />))
  await show('old', 'one')
  await show('old', 'two')
  expect(read).toHaveBeenCalledOnce()
  await show('new', 'two')
  await act(async () => finish())
  expect(container.textContent).toContain('原回复 · new')
  expect(container.textContent).toContain('私信送达待核对 · 1/2')
  expect(container.textContent).not.toContain('原回复 · old')
  await show('wrong', 'two')
  expect(container.textContent).not.toContain('原回复')
})

it('private reply advances through a partially unreadable page and coalesces work inside a long turn', async () => {
  let published = false
  const read = readReplies(async input => input.cursor ? { ...input, replies: [reply('早期')], next: null }
    : { ...input, replies: published ? [reply('进展')] : [], next: 'valid-page', unavailable: 1 })
  const show = (tail: string) => act(async () => root.render(<PrivateReading id="main" revision="active" tail={tail} />))
  await show('start')
  expect(container.textContent).toContain('部分私信未能核实')
  await click(button(container, '查看更早的私信回复'))
  expect(container.textContent).toContain('原回复 · 早期')
  published = true
  vi.useFakeTimers()
  try {
    await show('one')
    await show('two')
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => vi.advanceTimersByTimeAsync(2000).then(() => undefined))
    expect(container.textContent).toContain('原回复 · 进展')
    await act(async () => vi.advanceTimersByTimeAsync(60000).then(() => undefined))
    expect(read).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})

it('private reply discards the old host cursor before reading a new owner and clears a revoked reading', async () => {
  const read = readReplies(async input => ({ ...input, replies: [reply('原端')], next: 'original-owner-only' }))
  const show = (revision: string) => act(async () => root.render(<PrivateReading id="main" revision={revision} />))
  await show('initial')
  expect(container.textContent).toContain('原回复 · 原端')
  const moved = { ...owner, runtimeId: 'another' }
  vi.mocked(api.connections.hostingTarget).mockResolvedValue(moved)
  read.mockResolvedValueOnce({ target, agentSessionId: 'main', executionHostId: 'local', replies: [reply('新端')], next: null })
  await click(button(container, '查看更早的私信回复'))
  expect(read).toHaveBeenLastCalledWith('space.mote.chat.replies', expect.not.objectContaining({ cursor: expect.anything() }), moved)
  expect(container.textContent).not.toContain('原回复 · 原端')
  expect(container.textContent).toContain('原回复 · 新端')
  read.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'CONTROL_PERMISSION_DENIED' }))
  await show('revoked')
  expect(container.textContent).not.toContain('原回复 · 新端')
  expect(container.textContent).toContain('重新读取')
})
