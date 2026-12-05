// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConversationLandmarkStore } from '@agentmux/core'
import { applyNotebookChange, emptyNotebookState } from '@agentmux/core/notebook-catalog'
import { newNoteDocument, recallCardNoteBlock, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
import type { ConversationItemRef, ConversationLandmarkPage } from '@agentmux/core/conversation'
import type { AgentSessionHistoryPage } from '@agentmux/core'
import { StaticConversationView as ConversationView } from './helpers/conversation-static-fixture'
import { ConversationAnnotationOwner } from './helpers/conversation-annotation-owner'
import { createClientUiRoot } from './helpers/client-ui-render'
import { StaticActivityView as ActivityView } from './helpers/conversation-static-fixture'
import { fileUploadRevision } from '@agentmux/core/files'
import { ConversationLandmarkScope, ConversationLandmarkList, SaveConversationLandmark, renderConversationLandmarkAction } from '../src/renderer/src/components/ConversationLandmarks'
import { createConversationLandmarksApi } from '../src/renderer/src/lib/conversation-landmarks-api'
import { useAppStore } from '../src/renderer/src/store'
import { documentKey } from '../src/renderer/src/lib/workbench-tabs'
import { useSavedNote } from '../src/renderer/src/lib/saved-note-read'
import { composerConfig } from './helpers/composer-dom-fixture'
import { api } from '../src/renderer/src/lib/api'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'

let root: Root, host: HTMLDivElement, directory: string, store: ConversationLandmarkStore
const scope = { hostId: 'original-host', agentSessionId: 'original-session' }, actor = { kind: 'user', id: 'original-user' } as const
const ref = (source = 'source-a'): ConversationItemRef => ({ ...scope, source: { kind: 'native', providerId: 'reading-provider', nativeSessionId: source, recordId: 'original-message' } })
const page = (): AgentSessionHistoryPage => ({ agentSessionId: scope.agentSessionId, sourceHostId:scope.hostId, source: { providerId: 'reading-provider', nativeSessionId: 'source-a' }, nextCursor: null, items: [
  { id: 'original-message', kind: 'user-message', contentParts: [{ kind: 'text', text: 'Original body remains selectable.' }] },
  { id: 'answer', kind: 'assistant-message', contentParts: [{ kind: 'text', text: 'Original answer remains readable.' }] },
  { id: 'system', kind: 'system-message', contentParts: [{ kind: 'text', text: 'Recorded original notice.' }] }
] })
const tick = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
const render = async (node: ReactNode) => { await act(async () => root.render(node)); await tick() }
const click = async (node: HTMLElement) => { expect(node).not.toBeNull(); await act(async () => node.click()); await tick() }
const openBookmarkOptions = async (node: HTMLElement) => {
  expect(node).not.toBeNull()
  await act(async () => node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  await tick()
}
const named = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!
const button = (text: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(node => node.textContent === text)!
const input = () => document.querySelector<HTMLInputElement>('.conversation-landmark input')!
const edit = async (value: string) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value); input().dispatchEvent(new Event('input', { bubbles: true })) }); await tick() }
async function until(assertion: () => void) { let failure: unknown; for (let attempt = 0; attempt < 150; attempt++) { await tick(); try { assertion(); return } catch (error) { failure = error }; await new Promise(resolve => setTimeout(resolve, 5)) } throw failure }
const savedStatus = () => expect(document.body.textContent).toContain('已保存，可从阅读点列表返回。')
async function confirmObservedSave() {
  await click(button('检查上次保存'))
  await until(() => expect(button('确认上次保存')?.disabled).toBe(false))
  expect(Object.keys(useAppStore.getState().conversationLandmarkIntents)).toHaveLength(1)
  await click(button('确认上次保存'))
}
const submit = async () => { await act(async () => document.querySelector('.conversation-landmark form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await tick() }
async function saved(reference = ref(), name = 'Original point', id = 'original-point') { return store.apply({ ...scope, operationId: id + '-create', expectedRevision: (await store.list(scope)).revision, change: { kind: 'create', point: { id, name, reference } } }, actor) }
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  useAppStore.setState({ conversationLandmarkIntents: {}, workbenchSaveWarning: null })
  directory = await mkdtemp(join(tmpdir(), 'amx-reading-point-ui-')); store = new ConversationLandmarkStore(join(directory, 'points.json'))
  const original = createConversationLandmarksApi({ list: value => store.list(value), apply: value => store.apply(value, actor) })
  vi.spyOn(api.landmarks, 'list').mockImplementation(original.list); vi.spyOn(api.landmarks, 'apply').mockImplementation(original.apply)
  host = document.createElement('div'); document.body.append(host); root = createClientUiRoot(host)
})
afterEach(async () => { getSelection()?.removeAllRanges(); await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true }) })

async function linkedPoint() {
  await saved()
  const noteId = 'research-note'
  const catalog = applyNotebookChange(emptyNotebookState(), {
    expectedRevision: 0, operationId: 'register-research',
    change: { kind: 'register', noteId, title: 'Research note', resource: {
      hostId: scope.hostId, workspaceId: 'original-workspace', workspacePath: directory, path: 'research.recall.md'
    } }
  }, actor, _historyFixtureEpoch(0))
  const snapshot: Awaited<ReturnType<typeof api.notebooks.graph>> = {
    catalog, graph: { catalogRevision: catalog.revision, scope: { kind: 'catalog' }, scannedScope: 'catalog',
      completeness: 'complete', observations: [], hierarchy: [], duplicateNoteIds: [], references: [], recallCards: [
        { source: { noteId, blockId: 'wrong-block' }, card: { id: 'original-point', title: 'Original point', reference: ref(), routeHostId: 'different-host' } },
        { source: { noteId, blockId: 'research-block' }, card: { id: 'original-point', title: 'Original point', reference: ref(), routeHostId: scope.hostId } }
      ] }
  }
  const note = newNoteDocument('Outside the card.', noteId, 'note-intro', 'Research note')
  const originalCard = snapshot.graph.recallCards![1]!.card
  note.content.content!.push(recallCardNoteBlock(originalCard, 'research-block', [{ type: 'paragraph', attrs: { blockId: 'complete-body' }, content: [{ type: 'text', text: 'Read the saved body without another click.' }] }]))
  const content = vi.spyOn(api.notebooks, 'content').mockResolvedValue({
    noteId, resource: catalog.pages[noteId]!.resource, status: 'read', revision: 'original-revision',
    content: serializeNoteDocument(note), actualNoteId: noteId, blockIds: ['research-block', 'complete-body']
  })
  return { noteId, snapshot, originalCard, content }
}

it('finds saved Recall cards when the list opens, shares its lookup and cancels it when closed', async () => {
  const { snapshot, content } = await linkedPoint()
  let finish!: (snapshot: Awaited<ReturnType<typeof api.notebooks.graph>>) => void
  const graph = vi.spyOn(api.notebooks, 'graph')
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce(snapshot)
    .mockRejectedValueOnce(new Error('Original Notebook unavailable'))
    .mockResolvedValueOnce({ ...snapshot, graph: { ...snapshot.graph, recallCards: [] } })
  await render(<ConversationLandmarkList reference={scope} reveal={vi.fn()} active/>)
  expect(graph).not.toHaveBeenCalled()
  expect(content).not.toHaveBeenCalled()
  await click(named('阅读点'))
  await until(() => expect(document.body.textContent).toContain('正在查找关联笔记…'))
  expect(named('打开笔记「Research note」')).toBeNull()

  await click(button('刷新阅读点'))
  expect(graph).toHaveBeenCalledTimes(1)
  const signal = graph.mock.calls[0]![1]!.signal!
  await click(named('关闭阅读点'))
  expect(signal.aborted).toBe(true)
  await act(async () => finish(snapshot))
  expect(named('打开笔记「Research note」')).toBeNull()
  await click(named('阅读点'))
  await until(() => expect(named('打开笔记「Research note」')).not.toBeNull())
  await until(() => expect(document.querySelector('.recall-knowledge-card .note-embedded-content')?.textContent).toBe('Read the saved body without another click.'))
  expect(graph).toHaveBeenCalledTimes(2)
  expect(document.querySelectorAll('button[aria-label="打开笔记「Research note」"]')).toHaveLength(1)
  await click(button('刷新阅读点'))
  expect(named('打开笔记「Research note」')).not.toBeNull()
  await until(() => expect(document.body.textContent).toContain('已找到的笔记仍可打开。'))
  await click(button('刷新阅读点'))
  await until(() => expect(document.body.textContent).toContain('这段对话暂无关联笔记。'))
  expect(named('打开笔记「Research note」')).toBeNull()
  expect(graph).toHaveBeenCalledTimes(4)
  expect(content).toHaveBeenCalledTimes(1)
})

it('refreshes the same block as one revision and keeps the bookmark distinct from its saved title and first sentence', async () => {
  const { noteId, snapshot, originalCard, content } = await linkedPoint()
  const graph = vi.spyOn(api.notebooks, 'graph').mockResolvedValue(snapshot)
  const reveal = vi.fn(async () => ({ kind: 'located' as const }))
  const body = () => document.querySelector('.recall-knowledge-card .note-embedded-content')
  const title = () => document.querySelector('.recall-knowledge-card__title')?.textContent
  const sharesName = () => document.querySelector('.recall-knowledge-card')?.hasAttribute('data-shows-bookmark')
  const updated = (title: string, text: string, revision: string) => {
    const note = newNoteDocument('Outside.', noteId, 'outside')
    note.content.content!.push(recallCardNoteBlock({ ...originalCard, title }, 'research-block', [
      { type: 'paragraph', attrs: { blockId: 'complete-body' }, content: [{ type: 'text', text }] }
    ]))
    return { noteId, resource: snapshot.catalog.pages[noteId]!.resource, status: 'read' as const, revision,
      content: serializeNoteDocument(note), actualNoteId: noteId, blockIds: ['research-block', 'complete-body'] }
  }
  await render(<ConversationLandmarkList reference={scope} reveal={reveal} active/>)
  await click(named('阅读点'))
  await until(() => expect(body()?.textContent).toBe('Read the saved body without another click.'))
  const first = body(), bookmark = named('回到原消息：Original point')
  expect(title()).toBe('Original point')
  expect(sharesName()).toBe(true)
  expect(bookmark.querySelector('[data-semantic-icon="object.bookmark"]')).not.toBeNull()
  expect(named('复制卡片链接').querySelector('[data-semantic-icon="action.copy"]')).not.toBeNull()
  expect(named('打开笔记「Research note」').querySelector('[data-semantic-icon="object.link"]')).not.toBeNull()
  expect(first?.querySelector('.note-block-author')).toBeNull()
  await click(named('显示作者'))
  expect(first?.querySelector('.note-block-author')).not.toBeNull()
  await click(named('显示作者'))
  expect(first?.querySelector('.note-block-author')).toBeNull()
  expect(body()).toBe(first)
  expect(graph).toHaveBeenCalledTimes(1)
  expect(content).toHaveBeenCalledTimes(1)
  let resolveOld!: (value: ReturnType<typeof updated>) => void
  content.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve }))
  graph.mockResolvedValue({ ...snapshot, graph: { ...snapshot.graph, recallCards: [
    { source: { noteId, blockId: 'research-block' }, card: { ...originalCard, title: 'Stale graph caption' } }
  ] } })
  await click(button('刷新阅读点'))
  await until(() => expect(content).toHaveBeenCalledTimes(2))
  expect(body()).toBe(first)
  expect(title()).toBe('Original point')
  expect(document.body.textContent).toContain('当前显示上次读取的内容')
  content.mockResolvedValue(updated('Edited finding', 'The new body.', 'newer'))
  await click(button('刷新阅读点'))
  await until(() => expect(body()?.textContent).toBe('The new body.'))
  expect(content.mock.calls[1]![1]!.signal!.aborted).toBe(true)
  await act(async () => resolveOld(updated('Older title', 'Late draft.', 'older')))
  expect(title()).toBe('Edited finding')
  expect(body()?.textContent).toBe('The new body.')
  expect(sharesName()).toBe(false)
  expect(named('回到原消息：Original point')).toBe(bookmark)
  await click(named('重命名：Original point'))
  expect(input().value).toBe('Original point')
  await edit('先复核。')
  await submit()
  await until(() => expect(named('重命名：先复核。')).not.toBeNull())
  expect(content).toHaveBeenCalledTimes(3)
  content.mockResolvedValue(updated('核对清单', '先复核。继续确认地址。', 'opening'))
  await click(button('刷新阅读点'))
  await until(() => expect(title()).toBe('核对清单'))
  expect(sharesName()).toBe(true)
  expect(body()?.textContent).toBe('先复核。继续确认地址。')
  await click(named('回到原消息：先复核。'))
  expect(reveal).toHaveBeenCalledExactlyOnceWith(ref(), scope.hostId)
  expect(graph).toHaveBeenCalledTimes(4)
  content.mockResolvedValue(updated('先复核。', '先复核。继续确认地址。', 'identical'))
  await click(button('刷新阅读点'))
  await until(() => expect(title()).toBeUndefined())
  expect(sharesName()).toBe(true)
  expect(body()?.textContent).toBe('先复核。继续确认地址。')
  expect((await store.list(scope)).points[0]?.name).toBe('先复核。')
})

it('keeps the original card actions and retries when the latest graph or saved body is incomplete', async () => {
  const { snapshot, content } = await linkedPoint()
  const graph = vi.spyOn(api.notebooks, 'graph').mockResolvedValue(snapshot)
  await render(<ConversationLandmarkList reference={scope} reveal={vi.fn()} active/>)
  await click(named('阅读点'))
  const body = () => document.querySelector('.recall-knowledge-card .note-embedded-content')
  await until(() => expect(body()?.textContent).toBe('Read the saved body without another click.'))
  graph.mockResolvedValueOnce({ ...snapshot, graph: { ...snapshot.graph, completeness: 'partial', recallCards: [] } })
  content.mockRejectedValueOnce(new Error('Original source unavailable'))
  await click(button('刷新阅读点'))
  await until(() => expect(document.body.textContent).toContain('Original source unavailable'))
  expect(document.body.textContent).toContain('部分关联笔记暂时无法确认')
  expect(named('打开笔记「Research note」')).not.toBeNull()
  expect(named('回到原消息：Original point')).not.toBeNull()
  expect(body()).toBeNull()
  await click(button('重新读取正文'))
  await until(() => expect(body()?.textContent).toBe('Read the saved body without another click.'))
  expect(content).toHaveBeenCalledTimes(3)
  expect(graph).toHaveBeenCalledTimes(2)
})
it('names the actual common native record without reading metadata on mount or replacing its body/Range', async () => {
  await render(<ConversationView page={page()} sessionId={scope.agentSessionId} executionHostId={scope.hostId} renderRecordActions={renderConversationLandmarkAction}/>)
  expect(api.landmarks.list).not.toHaveBeenCalled(); expect(host.querySelectorAll('[aria-label="保存到今日日记"]')).toHaveLength(3)
  const body = host.querySelector('[data-native-record-id="original-message"] .log-turn__text p')!, range = document.createRange(); range.selectNodeContents(body); getSelection()!.addRange(range)
  await openBookmarkOptions(named('保存到今日日记')); await edit('Named original input'); await submit(); await until(savedStatus)
  expect((await store.list(scope)).points[0]).toMatchObject({ name: 'Named original input', reference: ref() })
  expect(host.querySelector('[data-native-record-id="original-message"] .log-turn__text p')).toBe(body); expect(range.toString()).toBe('Original body remains selectable.'); expect(document.body.textContent).toContain('已保存，可从阅读点列表返回。')
})
it('keeps saving and an uncertain result in the original bookmark slot with explicit retry', async () => {
  let fail!: (error: Error) => void
  vi.mocked(api.landmarks.list).mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
  await render(<ConversationView page={page()} sessionId={scope.agentSessionId} executionHostId={scope.hostId} renderRecordActions={renderConversationLandmarkAction}/>)
  const record = host.querySelector('[data-native-record-id="original-message"]')!
  const body = record.querySelector('.log-turn__body')!
  const bookmark = record.querySelector<HTMLButtonElement>('.conversation-landmark__trigger')!
  await click(bookmark)
  expect(bookmark.getAttribute('aria-busy')).toBe('true')
  expect(bookmark.querySelector('[data-semantic-icon="status.loading"]')).not.toBeNull()
  expect(record.querySelector('[role="status"]')?.className).toBe('conversation-landmark__announcement')
  expect(record.querySelector('.log-turn__body')).toBe(body)
  await click(bookmark)
  expect(api.landmarks.list).toHaveBeenCalledTimes(1)
  await act(async () => fail(new Error('原收藏结果未确认，可核对后重试。')))
  expect(bookmark.getAttribute('aria-busy')).toBeNull()
  expect(bookmark.querySelector('[data-semantic-icon="status.info"]')).not.toBeNull()
  expect(document.querySelector('[data-capture-result]')).toBeNull()
  await click(bookmark)
  expect(document.querySelector('[data-capture-result]')?.textContent).toContain('原收藏结果未确认，可核对后重试。')
  expect(api.landmarks.list).toHaveBeenCalledTimes(1)
  vi.mocked(api.landmarks.list).mockRejectedValueOnce(new Error('暂时无法读取保存结果。'))
  await click(button('重试收藏'))
  expect(api.landmarks.list).toHaveBeenCalledTimes(2)
  expect(record.querySelector('.conversation-landmark__trigger')).toBe(bookmark)
  expect(record.querySelector('.log-turn__body')).toBe(body)
})
it('keeps save feedback in the panel anchored to More when filing from the message menu', async () => {
  let fail!: (error: Error) => void
  vi.mocked(api.landmarks.list).mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
  await render(<ConversationView page={page()} sessionId={scope.agentSessionId} executionHostId={scope.hostId} renderRecordActions={renderConversationLandmarkAction}/>)
  const more = host.querySelector<HTMLElement>('[data-native-record-id="original-message"] .conversation-actions-trigger')!
  await click(more)
  await click(button('收藏今日日记'))
  const panel = document.querySelector('[data-capture-result]')!
  expect(panel.textContent).toContain('正在保存…')
  await act(async () => fail(new Error('笔记服务暂时不可用。')))
  expect(document.querySelector('[data-capture-result]')).toBe(panel)
  expect(panel.textContent).toContain('笔记服务暂时不可用。')
  await click(named('关闭收藏到今日日记'))
  expect(document.activeElement).toBe(more)
})
it('message menu names the original point and opens the same reader’s list', async () => {
  await render(<ActivityView sessionId={scope.agentSessionId} executionHostId={scope.hostId} nativeHistoryPage={page()}
    items={[]} capability="complete-events" renderRecordActions={renderConversationLandmarkAction}
    renderReadingTools={(active, reveal) => <ConversationLandmarkList reference={scope} active={active} reveal={reveal} />} />)
  const original = host.querySelector<HTMLElement>('[data-native-record-id="original-message"]')!
  const more = original.querySelector<HTMLButtonElement>('.conversation-actions-trigger')!
  const body = original.querySelector('.log-turn__text p')!, range = document.createRange()
  range.selectNodeContents(body)
  await click(more)
  expect(button('收藏今日日记')).toBeDefined()
  await click(button('命名阅读点'))
  const excerpt = document.querySelector<HTMLButtonElement>('.conversation-landmark__excerpt')!
  expect(excerpt).not.toBeNull()
  expect(excerpt.textContent).toBe('Original body remains selectable.')
  const source = document.querySelector<HTMLDetailsElement>('.conversation-landmark__provenance')!
  expect(source.open).toBe(false)
  expect(source.querySelector('code')?.textContent).toBe('original-message')
  expect(document.querySelector('.conversation-landmark form')?.textContent).not.toContain('original-message')
  await edit('Point from message')
  const record = more.closest<HTMLElement>('.log-turn')!
  const scroll = vi.spyOn(record, 'scrollIntoView').mockImplementation(() => {})
  await click(excerpt)
  expect(scroll).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(record)
  await click(more); await click(button('命名阅读点'))
  expect(input().value).toBe('Point from message')
  await submit(); await until(savedStatus)
  expect((await store.list(scope)).points[0]).toMatchObject({ name: 'Point from message', reference: ref() })
  await click(named('关闭命名阅读点')); await click(more)
  await click(button('打开阅读点列表'))
  await until(() => expect(named('重命名：Point from message')).not.toBeNull())
  expect(body.isConnected).toBe(true)
  expect(range.toString()).toBe('Original body remains selectable.')
})

it('message menu copies complete text and edits only the chosen passage on the original body', async () => {
  const originalPage = page(), copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const originalText = 'First repeated passage.\n\nSecond **repeated** passage.'
  originalPage.items[0] = { ...originalPage.items[0]!, contentParts: [{ kind: 'text', text: originalText }] }
  const append = vi.fn()
  await render(<ConversationAnnotationOwner onAnnotate={append}>{onSelectAnnotation =>
    <ConversationView page={originalPage} sessionId={scope.agentSessionId} executionHostId={scope.hostId} onSelectAnnotation={onSelectAnnotation} />
  }</ConversationAnnotationOwner>)
  const original = host.querySelector<HTMLElement>('[data-native-record-id="original-message"]')!
  const more = original.querySelector<HTMLButtonElement>('.conversation-actions-trigger')!
  const selected = original.querySelector<HTMLElement>('strong')!, range = document.createRange()
  range.selectNodeContents(selected); getSelection()!.addRange(range)
  await click(more); await click(button('复制完整消息'))
  expect(copy).toHaveBeenCalledExactlyOnceWith(originalText)
  getSelection()!.removeAllRanges(); getSelection()!.addRange(range)
  await click(more); await click(button('批注选中文字'))
  expect(document.querySelector('.log-turn__annotation-quote')?.textContent).toBe('repeated')
  expect(append).not.toHaveBeenCalled()
  getSelection()!.removeAllRanges()
  await click(more); await click(button('批注一段文字'))
  const choices = document.querySelector<HTMLElement>('[role="menu"][aria-label="选择要批注的段落"]')!
  expect(choices).not.toBeNull()
  await click([...choices.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node => node.textContent === 'Second repeated passage.')!)
  expect(document.querySelector('.log-turn__annotation-quote')?.textContent).toBe('Second repeated passage.')
  expect(original.querySelector('strong')).toBe(selected)
  expect(range.toString()).toBe('repeated')
  expect(append).not.toHaveBeenCalled()
})

it('contributes the same exact action to actual captured Activity records without forging native source', async () => {
  const originalItem = { id: 'captured-answer', agentSessionId:scope.agentSessionId,kind:'assistant_message' as const,title:'Original',content:'Captured original answer.',status:'complete' as const,source:'native-hook' as const,createdAt:_historyFixtureEpoch(0, 0, 1),updatedAt:_historyFixtureEpoch(0, 0, 1)}
  await render(<ActivityView timelineSnapshot={{agentSessionId:scope.agentSessionId,sourceHostId:scope.hostId,revision:1,items:[originalItem]}} sessionId={scope.agentSessionId} executionHostId={scope.hostId} items={[{ id: 'captured-answer', agentSessionId: scope.agentSessionId, kind: 'assistant_message', title: 'Original', content: 'Captured original answer.', status: 'complete', source: 'native-hook', createdAt: _historyFixtureEpoch(0, 0, 1), updatedAt: _historyFixtureEpoch(0, 0, 1) }]} capability="complete-events" renderRecordActions={renderConversationLandmarkAction}/>)
  await click(host.querySelector<HTMLButtonElement>('[data-captured-reply-observation] [aria-expanded]')!);
  await openBookmarkOptions(named('保存到今日日记')); await edit('Captured point'); await submit(); await until(savedStatus)
  expect((await store.list(scope)).points[0]?.reference).toEqual({ ...scope, source: { kind: 'captured', recordId: 'captured-answer' } })
})
it('focuses only explicit rename requests, preserves another draft and returns to the matching button on cancel', async () => {
  const { snapshot, content } = await linkedPoint()
  vi.spyOn(api.notebooks, 'graph').mockResolvedValue(snapshot)
  await saved(ref('other-source'), 'Second point', 'other')
  await render(<ConversationLandmarkList reference={scope} reveal={vi.fn()} active/>)
  await click(named('阅读点'))
  await until(() => expect(content).toHaveBeenCalledTimes(1))
  await click(named('重命名：Original point'))
  expect(document.activeElement).toBe(input())
  expect([input().selectionStart, input().selectionEnd]).toEqual([0, 'Original point'.length])
  await edit('First draft')
  const cancel = button('取消')
  cancel.focus()
  await click(button('刷新阅读点'))
  await until(() => expect(content).toHaveBeenCalledTimes(2))
  expect(document.activeElement).toBe(cancel)
  expect(input().value).toBe('First draft')
  await click(named('重命名：Second point'))
  expect(document.activeElement).toBe(input())
  expect(input().value).toBe('Second point')
  await click(button('取消'))
  expect(document.activeElement).toBe(named('重命名：Second point'))
  await click(named('重命名：Original point'))
  expect(input().value).toBe('First draft')
  expect(input().selectionStart).toBe(input().selectionEnd)
  await click(button('取消'))
  expect(document.activeElement).toBe(named('重命名：Original point'))
  expect(content).toHaveBeenCalledTimes(2)
  expect(api.landmarks.apply).not.toHaveBeenCalled()
})

it('lazily lists original points and renames/removes through the actual durable owner', async () => {
  await saved(); const reveal = vi.fn(async () => ({ kind: 'located' as const }))
  await render(<ConversationLandmarkList reference={scope} reveal={reveal} active/>); await until(() => expect(named('阅读点').textContent).toBe('1'))
  await click(named('阅读点')); await until(() => expect(named('重命名：Original point')).not.toBeNull())
  await click(named('重命名：Original point')); await edit('Renamed point'); await submit(); await until(() => expect(named('移除：Renamed point')).not.toBeNull()); expect((await store.list(scope)).points[0]?.name).toBe('Renamed point')
  await click(named('重命名：Renamed point')); await edit('Second name'); await submit(); await until(() => expect(named('移除：Second name')).not.toBeNull()); await click(named('移除：Second name')); await until(() => expect(document.body.textContent).toContain('这段对话暂无阅读点。')); expect(named('阅读点').textContent).toBe(''); expect((await store.list(scope)).points).toEqual([]); expect(document.body.textContent).toContain('这段对话暂无阅读点。'); expect(reveal).not.toHaveBeenCalled()
})
it('keeps the original save after a lost reply and retries exactly the same immutable operation', async () => {
  const write = vi.spyOn(api.landmarks, 'apply'), attempts: any[] = []; write.mockImplementation(async value => { attempts.push(structuredClone(value)); const result = await store.apply(value, actor); if (attempts.length === 1) throw Object.assign(new Error('Original write reply unavailable'), { code: 'ACK_UNKNOWN' }); return result })
  await render(<SaveConversationLandmark reference={ref()}/>); await openBookmarkOptions(named('保存到今日日记')); await edit('Retained name'); await submit(); await until(() => expect(document.body.textContent).toContain('Original write reply unavailable'))
  await click(named('关闭命名阅读点')); await openBookmarkOptions(named('保存到今日日记')); expect(input().readOnly).toBe(true); expect(input().value).toBe('Retained name'); expect(document.body.textContent).toContain('Original write reply unavailable')
  await click(button('重试上次保存')); await until(savedStatus); expect(attempts).toHaveLength(2); expect(attempts[1]).toEqual(attempts[0]); expect((await store.list(scope)).points).toHaveLength(1); expect(document.body.textContent).toContain('已保存，可从阅读点列表返回。')
})
it('creates again from the same original mounted record after removing its confirmed point', async () => {
  await render(<><SaveConversationLandmark reference={ref()}/><ConversationLandmarkList reference={scope} reveal={async () => ({ kind: 'located' })} active/></>)
  await openBookmarkOptions(named('保存到今日日记')); await edit('First saved point'); await submit(); await until(savedStatus)
  const originalId = (await store.list(scope)).points[0]!.id
  await click(named('关闭命名阅读点')); await click(named('阅读点')); await until(() => expect(named('移除：First saved point')).not.toBeNull()); await click(named('移除：First saved point')); await until(() => expect(document.body.textContent).toContain('这段对话暂无阅读点。')); await click(named('关闭阅读点'))
  await openBookmarkOptions(named('保存到今日日记')); expect(input().readOnly).toBe(false); expect(input().value).toBe(''); await edit('Second saved point'); await submit(); await until(savedStatus)
  const points = (await store.list(scope)).points; expect(points).toHaveLength(1); expect(points[0]!.id).not.toBe(originalId); expect(points[0]!.reference).toEqual(ref()); expect(points[0]!.name).toBe('Second saved point')
})
it('keeps the rejected name and requires an explicit new save after a real global revision conflict', async () => {
  let conflict = true
  vi.spyOn(api.landmarks, 'apply').mockImplementation(async value => {
    if (conflict) { conflict = false; const other = { hostId: 'other-host', agentSessionId: 'other-session' }; await store.apply({ ...other, operationId: 'unrelated-manual-write', expectedRevision: 0, change: { kind: 'create', point: { id: 'unrelated', name: 'Other point', reference: { ...other, source: { kind: 'captured', recordId: 'other-record' } } } } }, actor) }
    return store.apply(value, actor)
  })
  await render(<SaveConversationLandmark reference={ref()}/>); await openBookmarkOptions(named('保存到今日日记')); await edit('Keep this name'); await submit(); await until(() => expect(button('刷新保存状态')).not.toBeUndefined()); expect(input().readOnly).toBe(true)
  await click(button('刷新保存状态')); await until(() => expect(input().readOnly).toBe(false)); expect(input().value).toBe('Keep this name'); expect((await store.list(scope)).points).toHaveLength(0); expect(api.landmarks.apply).toHaveBeenCalledTimes(1)
  await submit(); await until(savedStatus); expect((await store.list(scope)).points[0]!.name).toBe('Keep this name'); expect(api.landmarks.apply).toHaveBeenCalledTimes(2)
})
it('checks the original durable receipt without resending after an unknown save', async () => {
  vi.spyOn(api.landmarks, 'apply').mockImplementationOnce(async value => { await store.apply(value, actor); throw new Error('Original reply missing') })
  await render(<SaveConversationLandmark reference={ref()}/>); await openBookmarkOptions(named('保存到今日日记')); await edit('Receipt point'); await submit(); await until(() => expect(button('检查上次保存')?.disabled).toBe(false)); await confirmObservedSave(); await until(savedStatus)
  expect(api.landmarks.apply).toHaveBeenCalledTimes(2); expect(document.body.textContent).toContain('已保存，可从阅读点列表返回。'); expect((await store.list(scope)).points).toHaveLength(1)
})
it('does not carry source A naming intent or its late completion through A-B-A', async () => {
  let finish!: (page: ConversationLandmarkPage) => void, original!: ConversationLandmarkPage
  vi.spyOn(api.landmarks, 'apply').mockImplementationOnce(async value => { original = await store.apply(value, actor); return new Promise(resolve => { finish = resolve }) })
  await render(<SaveConversationLandmark reference={ref()}/>); await openBookmarkOptions(named('保存到今日日记')); await edit('Only first A'); await submit(); await until(() => expect(finish).toBeTypeOf('function'))
  await render(<SaveConversationLandmark reference={ref('source-b')}/>); expect(document.querySelector('.conversation-landmark')).toBeNull(); await openBookmarkOptions(named('保存到今日日记')); expect(input().value).toBe('')
  await render(<SaveConversationLandmark reference={ref()}/>); await openBookmarkOptions(named('保存到今日日记')); expect(input().value).toBe('Only first A'); expect(input().readOnly).toBe(true); await act(async () => finish(original)); await tick()
  expect(document.body.textContent).not.toContain('已保存，可从阅读点列表返回。'); await confirmObservedSave(); await until(savedStatus); expect(api.landmarks.apply).toHaveBeenCalledTimes(2); expect((await store.list(scope)).points[0]?.reference).toEqual(ref()); expect(Object.keys(useAppStore.getState().conversationLandmarkIntents)).toHaveLength(0)
})
it('recovers an unknown original operation in the reading tool while its message is outside the loaded window', async () => {
  vi.spyOn(api.landmarks, 'apply').mockImplementationOnce(async value => { await store.apply(value, actor); throw new Error('Original reply unavailable') })
  await render(<SaveConversationLandmark reference={ref()}/>); await openBookmarkOptions(named('保存到今日日记')); await edit('Off-window pending point'); await submit(); await until(() => expect(button('检查上次保存')?.disabled).toBe(false))
  const original = Object.values(useAppStore.getState().conversationLandmarkIntents)[0]!
  expect(document.body.textContent).toContain(original.operationId)
  await render(<ConversationLandmarkList reference={scope} reveal={async () => ({ kind: 'unavailable', message: 'Read the original record window.' })} active/>); await click(named('阅读点')); await until(() => expect(button('检查上次保存')?.disabled).toBe(false)); expect(document.body.textContent).toContain(original.operationId)
  await confirmObservedSave(); await until(() => expect(Object.keys(useAppStore.getState().conversationLandmarkIntents)).toHaveLength(0)); expect(api.landmarks.apply).toHaveBeenCalledTimes(2); expect((await store.list(scope)).points).toHaveLength(1)
})
it('shows one original receipt recovery after a list rename loses its reply', async () => {
  await saved(); vi.spyOn(api.landmarks, 'apply').mockImplementationOnce(async value => { await store.apply(value, actor); throw new Error('Original rename reply unavailable') })
  await render(<ConversationLandmarkList reference={scope} reveal={async () => ({ kind: 'located' })} active/>); await click(named('阅读点')); await until(() => expect(named('重命名：Original point')).not.toBeNull())
  await click(named('重命名：Original point')); await edit('One pending rename'); await submit(); await until(() => expect(document.body.textContent).toContain('Original rename reply unavailable'))
  expect(Array.from(document.querySelectorAll('button')).filter(node => node.textContent === '检查上次保存')).toHaveLength(1)
  await confirmObservedSave(); await until(() => expect(named('移除：One pending rename')).not.toBeNull()); expect(Object.keys(useAppStore.getState().conversationLandmarkIntents)).toHaveLength(0)
  expect(named('重命名：One pending rename').disabled).toBe(false); expect(api.landmarks.apply).toHaveBeenCalledTimes(2)
})
it('explicitly reviews the original missing-point rejection and unlocks the other saved points', async () => {
  await saved(); await saved(ref('source-b'), 'Other point', 'other-point')
  await render(<ConversationLandmarkList reference={scope} reveal={async () => ({ kind: 'located' })} active/>); await click(named('阅读点')); await until(() => expect(named('重命名：Original point')).not.toBeNull())
  await store.apply({ ...scope, operationId: 'external-remove', expectedRevision: (await store.list(scope)).revision, change: { kind: 'remove', id: 'original-point' } }, actor)
  await click(named('重命名：Original point')); await edit('Unavailable original point'); await submit(); await until(() => expect(button('检查缺失的阅读点')).not.toBeUndefined())
  expect(named('重命名：Other point').disabled).toBe(true); const original = Object.values(useAppStore.getState().conversationLandmarkIntents)[0]!
  await click(button('检查缺失的阅读点')); await until(() => expect(named('重命名：Other point')?.disabled).toBe(false)); expect(Object.keys(useAppStore.getState().conversationLandmarkIntents)).toHaveLength(0)
  expect((await store.list({ ...scope, operationId: original.operationId })).recordedOperation).toBeNull(); expect(api.landmarks.apply).toHaveBeenCalledTimes(1); expect(document.body.textContent).toContain('because its point no longer exists')
})
it('reconciles its original operation on explicit reopen after another reading tool confirms it', async () => {
  vi.spyOn(api.landmarks, 'apply').mockImplementationOnce(async value => { await store.apply(value, actor); throw new Error('Original receipt unavailable') })
  await render(<><SaveConversationLandmark reference={ref()}/><ConversationLandmarkList reference={scope} reveal={async () => ({ kind: 'located' })} active/></>)
  await openBookmarkOptions(named('保存到今日日记')); await edit('Same original intent'); await submit(); await until(() => expect(button('检查上次保存')?.disabled).toBe(false)); await click(named('关闭命名阅读点'))
  await click(named('阅读点')); await until(() => expect(button('检查上次保存')?.disabled).toBe(false)); await confirmObservedSave(); await until(() => expect(Object.keys(useAppStore.getState().conversationLandmarkIntents)).toHaveLength(0)); await click(named('关闭阅读点'))
  await openBookmarkOptions(named('保存到今日日记')); await until(savedStatus); await click(named('关闭命名阅读点')); await openBookmarkOptions(named('保存到今日日记')); expect(input().readOnly).toBe(false); expect(input().value).toBe(''); expect(api.landmarks.apply).toHaveBeenCalledTimes(2)
})
it('hands initial focus to the original popup only after its floating position becomes visible', async () => {
  await render(<><SaveConversationLandmark reference={ref()}/><ConversationLandmarkList reference={scope} reveal={async () => ({ kind: 'located' })} active/></>)
  await openBookmarkOptions(named('保存到今日日记')); await until(() => expect(document.activeElement).toBe(input())); expect(document.querySelector<HTMLElement>('.conversation-landmark')!.style.visibility).toBe('visible')
  await click(named('关闭命名阅读点')); await click(named('阅读点')); await until(() => expect(document.activeElement).toBe(named('关闭阅读点'))); expect(document.querySelector<HTMLElement>('.conversation-landmark')!.style.visibility).toBe('visible')
})
it('preserves IME Enter as editing rather than creating a reading point', async () => {
  await render(<SaveConversationLandmark reference={ref()}/>); await openBookmarkOptions(named('保存到今日日记')); await edit('组字中的名字')
  const enter = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true, isComposing: true }); await act(async () => input().dispatchEvent(enter))
  expect(enter.defaultPrevented).toBe(true); expect(api.landmarks.apply).not.toHaveBeenCalled(); expect(input().value).toBe('组字中的名字')
})
it('rejects another original metadata response at the real renderer adapter', async () => {
  const actual = await saved(), bridge = createConversationLandmarksApi({ list: async () => ({ ...actual, hostId: 'other-host' }), apply: async () => actual })
  await expect(bridge.list(scope)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' }); expect((await store.list(scope)).points[0]?.reference).toEqual(ref())
})
it('passes the complete original reference to navigation and keeps unknown records in the list', async () => {
  await saved(); const reveal = vi.fn(async () => ({ kind: 'unavailable' as const, message: 'Original source temporarily unavailable. Point retained.' }))
  await render(<ConversationLandmarkList reference={scope} reveal={reveal} active/>); await click(named('阅读点')); await until(() => expect(document.querySelector('.conversation-landmark__destination')).not.toBeNull()); await click(document.querySelector<HTMLButtonElement>('.conversation-landmark__destination')!)
  expect(reveal).toHaveBeenCalledWith(ref(), scope.hostId); expect(document.body.textContent).toContain('Original source temporarily unavailable. Point retained.'); expect((await store.list(scope)).points).toHaveLength(1)
})
it('returns to the exact already-loaded record in the original Activity reader without a Run or second reader', async () => {
  await saved(); let local!: Parameters<NonNullable<Parameters<typeof ActivityView>[0]['renderReadingTools']>>[1]
  const reads = vi.spyOn(api.sessions, 'historyPage'), view = <ActivityView sessionId={scope.agentSessionId} executionHostId={scope.hostId} nativeHistoryPage={page()} items={[]} capability="complete-events" renderReadingTools={(active, revealLoaded) => { local = revealLoaded; return <ConversationLandmarkList reference={scope} active={active} reveal={revealLoaded}/> }}/>
  await render(view)
  const original = host.querySelector<HTMLElement>('[data-native-record-id="original-message"] .log-turn')!, head = original.querySelector<HTMLElement>('.log-turn__head')!, viewport = host.querySelector<HTMLElement>('.activity-feed')!
  vi.spyOn(head, 'getBoundingClientRect').mockReturnValue({ x: 1, y: 20, left: 1, right: 100, top: 20, bottom: 40, width: 99, height: 20, toJSON() {} }); vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, right: 200, top: 0, bottom: 300, width: 200, height: 300, toJSON() {} })
  const scroll = vi.spyOn(head, 'scrollIntoView').mockImplementation(() => {})
  await click(named('阅读点')); await until(() => expect(document.querySelector('.conversation-landmark__destination')).not.toBeNull()); await click(document.querySelector<HTMLButtonElement>('.conversation-landmark__destination')!); expect(scroll).toHaveBeenCalled(); expect(document.activeElement).toBe(original); expect(reads).not.toHaveBeenCalled()
  expect(await local(ref('another-native-source'))).toMatchObject({ kind: 'unavailable' }); expect(await local({ ...ref(), hostId: 'other-host' })).toMatchObject({ kind: 'unavailable' }); expect((await store.list(scope)).points).toHaveLength(1)
})

it('separates the original source reference from two route catalogs at the actual shared action and retained-intent boundary',async()=>{
  const sourceRef={...ref(),hostId:'semantic-owner'},route='route-a'
  await render(<SaveConversationLandmark reference={sourceRef} routeHostId={route}/>)
  await openBookmarkOptions(named('保存到今日日记'));await edit('Scoped source record');await submit();await until(savedStatus)
  const catalog=await store.list({hostId:route,agentSessionId:scope.agentSessionId})
  expect(catalog.points).toHaveLength(1)
  expect(catalog.points[0]).toMatchObject({reference:sourceRef,routeHostId:route})
  expect((await store.list({hostId:'route-b',agentSessionId:scope.agentSessionId})).points).toEqual([])
  const original=vi.mocked(api.landmarks.apply).mock.calls[0]![0]
  expect(original.hostId).toBe(route)
  if(original.change.kind!=='create')throw Error('Expected exact original create')
  expect(original.change.point.reference).toEqual(sourceRef)
  const {conversationLandmarkIntentKey}=await import('../src/renderer/src/lib/conversation-landmark-intent')
  const other={...original,hostId:'route-b',change:{...original.change,point:{...original.change.point,routeHostId:'route-b'}}}
  expect(conversationLandmarkIntentKey(original)).not.toBe(conversationLandmarkIntentKey(other))
})

it.each([
  { kind: 'table', title: 'Steps', text: 'Step | State\n:--- | ---:\nRead | Ready', selector: 'td', expected: 'Read' },
  { kind: 'list', title: '## **Plan**', text: '## **Plan**\n\n- Check `Tab`\n- **Return**', selector: 'li strong', expected: 'Return' }
])('reads an escaped $kind as Markdown on hover from a single Note read', async ({ title, text, selector, expected, kind }) => {
  const { snapshot, originalCard, noteId, content } = await linkedPoint()
  vi.spyOn(api.notebooks, 'graph').mockResolvedValue(snapshot)
  const note = newNoteDocument('Outside', noteId, 'intro')
  note.content.content!.push(recallCardNoteBlock({ ...originalCard, title }, 'research-block', [
    { type: 'paragraph', content: [{ type: 'text', text }] }
  ]))
  const markdown = serializeNoteDocument(note)
  content.mockResolvedValue({ status: 'read', noteId, actualNoteId: noteId, resource: snapshot.catalog.pages[noteId]!.resource,
    content: markdown, revision: fileUploadRevision(new TextEncoder().encode(markdown)), blockIds: ['intro', 'research-block'] })
  vi.spyOn(api.notebooks, 'actor').mockResolvedValue(actor)
  await render(<ConversationLandmarkScope>
    <ConversationLandmarkList reference={scope} reveal={vi.fn()} active/>
    <SaveConversationLandmark reference={ref()} />
  </ConversationLandmarkScope>)
  await until(() => expect(host.querySelector('button[data-saved]')).not.toBeNull())
  const bookmark = host.querySelector('button[data-saved]')!
  await act(async () => { bookmark.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' })) })
  const preview = () => document.querySelector('.recall-card-preview')
  await until(() => expect(preview()?.querySelector(selector)?.textContent).toBe(expected))
  if (kind === 'list') {
    expect(preview()?.querySelector('li code')?.textContent).toBe('Tab')
    expect(preview()?.textContent).not.toContain(title)
    expect(preview()?.querySelectorAll('h2 strong')).toHaveLength(1)
  }
  expect(content).toHaveBeenCalledTimes(1)
})

it('reads the current card on reopen even when another reader still holds the first preview request', async () => {
  const { snapshot, noteId, originalCard, content } = await linkedPoint()
  const page = snapshot.catalog.pages[noteId]!
  vi.spyOn(api.notebooks, 'graph').mockResolvedValue(snapshot)
  vi.spyOn(api.notebooks, 'actor').mockResolvedValue(actor)
  const previous = newNoteDocument('Earlier note', noteId, 'intro')
  previous.content.content!.push(recallCardNoteBlock({ ...originalCard, title: 'Earlier title' }, 'research-block'))
  let finish!: () => void
  content.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ status: 'read', resource: page.resource, noteId, actualNoteId: noteId,
      revision: 'earlier', content: serializeNoteDocument(previous), blockIds: ['intro', 'research-block'] })
  }))
  function SecondReader() {
    const { result } = useSavedNote(page)
    return <output>{result && 'revision' in result ? result.revision : 'waiting'}</output>
  }
  const scene = (shared: boolean) => <ConversationLandmarkScope>
    <ConversationLandmarkList reference={scope} reveal={vi.fn()} active/>
    <SaveConversationLandmark reference={ref()}/>
    {shared && <SecondReader/>}
  </ConversationLandmarkScope>
  await render(scene(false))
  const bookmark = () => host.querySelector<HTMLButtonElement>('button[data-saved]')!
  await until(() => expect(bookmark()).not.toBeNull())
  await click(bookmark())
  await until(() => expect(content).toHaveBeenCalledTimes(1))
  await render(scene(true))
  await click(named('关闭卡片预览'))
  await until(() => expect(document.querySelector('.recall-card-preview')).toBeNull())
  expect(content).toHaveBeenCalledTimes(1)
  expect(content.mock.calls[0]![1]?.signal?.aborted).toBe(false)
  await click(bookmark())
  await act(async () => finish())
  await until(() => expect(host.querySelector('output')?.textContent).toBe('earlier'))
  const preview = document.querySelector('.recall-card-preview')
  expect(preview?.textContent).toContain('Read the saved body without another click.')
  expect(preview?.textContent).not.toContain('Earlier title')
  expect(content).toHaveBeenCalledTimes(2)
})

it('previews only the matching local card draft, then follows further edits and discard without writing', async () => {
  const { snapshot, noteId, originalCard, content } = await linkedPoint()
  const resource = snapshot.catalog.pages[noteId]!.resource
  const workspace = { ...composerConfig.workspaces[0]!, id: resource.workspaceId, hostId: resource.hostId, path: resource.workspacePath }
  const key = documentKey(resource.workspaceId, resource.path)
  const graph = vi.spyOn(api.notebooks, 'graph').mockResolvedValue(snapshot)
  vi.spyOn(api.notebooks, 'actor').mockResolvedValue(actor)
  const write = vi.spyOn(api.files, 'write')
  const markdown = (title: string, text: string, point = originalCard, block = 'research-block') => {
    const note = newNoteDocument('Separate paragraph', noteId, 'intro')
    note.content.content!.push(recallCardNoteBlock({ ...point, title }, block, [
      { type: 'paragraph', attrs: { blockId: 'detail' }, content: [{ type: 'text', text }] }
    ]))
    return serializeNoteDocument(note)
  }
  const saved = markdown('Original title', 'Published paragraph')
  const revision = fileUploadRevision(new TextEncoder().encode(saved))
  const edit = { actor, at: _historyFixtureEpoch(1) }
  const block = { created: edit, lastEdited: edit }
  const noteProvenance = { noteId, resource, revision, status: 'recorded' as const, blocks: { 'research-block': block, detail: block } }
  content.mockResolvedValue({ status: 'read', noteId, actualNoteId: noteId, resource, content: saved, revision,
    blockIds: ['intro', 'research-block', 'detail'], noteProvenance })
  const original = useAppStore.getState()
  const change = (text: string, hostId = resource.hostId, base = revision) => act(async () => {
    useAppStore.setState({
      config: { ...composerConfig, workspaces: [{ ...workspace, hostId }] },
      documents: { [key]: { path: resource.path, content: text, revision: base, noteProvenance,
        noteEditing: { baseline: { content: saved, revision: base } } } },
      dirtyDocuments: text === saved ? {} : { [key]: true }
    })
  })
  const preview = () => document.querySelector('.recall-card-preview')
  try {
    await change(markdown('Revised heading', 'Local paragraph'))
    await render(<ConversationLandmarkScope>
      <ConversationLandmarkList reference={scope} reveal={vi.fn()} active/>
      <SaveConversationLandmark reference={ref()}/>
    </ConversationLandmarkScope>)
    await until(() => expect(host.querySelector('button[data-saved]')).not.toBeNull())
    expect(content).not.toHaveBeenCalled()
    const bookmark = host.querySelector('button[data-saved]')!
    await act(async () => { bookmark.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' })) })
    await until(() => expect(preview()?.textContent).toContain('Local paragraph'))
    expect(preview()?.textContent).toContain('Revised heading')
    expect(preview()?.textContent).toContain('未保存')
    expect(preview()?.textContent).toContain('上次保存')
    expect(preview()?.querySelector('time')?.dateTime).toBe(new Date(edit.at).toISOString())
    await change(markdown('Further heading', 'More local text'))
    await until(() => expect(preview()?.textContent).toContain('More local text'))
    expect(preview()?.textContent).not.toContain('Local paragraph')
    await change(saved.replace('Separate paragraph', 'Edited elsewhere'))
    await until(() => expect(preview()?.textContent).toContain('Published paragraph'))
    expect(preview()?.textContent).not.toContain('未保存')
    const other = markdown('Foreign', 'Do not display')
    for (const input of [
      () => change(other, 'another-host'),
      () => change(other, resource.hostId, 'another-revision'),
      () => change(other.replace(noteId, 'different-note')),
      () => change(markdown('Foreign', 'Do not display', { ...originalCard, reference: ref('other-record') })),
      () => change(markdown('Foreign', 'Do not display', originalCard, 'different-block'))
    ]) {
      await input()
      expect(preview()?.textContent).not.toContain('Do not display')
      expect(preview()?.textContent).toContain('已保存版本')
    }
    await change(saved)
    expect(preview()?.textContent).toContain('Published paragraph')
    expect(preview()?.textContent).not.toContain('已保存版本')
    expect(content).toHaveBeenCalledTimes(1)
    expect(graph).toHaveBeenCalledTimes(1)
    expect(write).not.toHaveBeenCalled()
  } finally {
    await render(null)
    useAppStore.setState(original, true)
  }
})

it('keeps a saved card beside its message and reads the same revision and editor only during preview', async () => {
  const { snapshot, originalCard, noteId, content } = await linkedPoint()
  const graph = vi.spyOn(api.notebooks, 'graph').mockResolvedValue(snapshot)
  const edited = (title: string, text: string) => {
    const note = newNoteDocument('Another paragraph', noteId, 'intro')
    note.content.content!.push(recallCardNoteBlock({ ...originalCard, title }, 'research-block', [
      { type: 'paragraph', attrs: { blockId: 'detail' }, content: [{ type: 'text', text }] }
    ]))
    const resource = snapshot.catalog.pages[noteId]!.resource
    const markdown = serializeNoteDocument(note)
    const revision = fileUploadRevision(new TextEncoder().encode(markdown))
    const block = (id: string, order: number) => {
      const edit = { actor: { kind: 'user' as const, id }, at: _historyFixtureEpoch(order) }
      return { created: edit, lastEdited: edit }
    }
    const blocks = { intro: block('unrelated', 3), 'research-block': block('creator', 1), detail: block('editor', 2) }
    return { status: 'read' as const, noteId, actualNoteId: noteId, resource, content: markdown, revision,
      blockIds: Object.keys(blocks), noteProvenance: { status: 'recorded' as const, noteId, resource, revision, blocks } }
  }
  const identity = vi.spyOn(api.notebooks, 'actor').mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValue({ kind: 'user', id: 'editor' })
  content.mockResolvedValue(edited('Revised title', 'Latest card body'))
  await render(<ConversationLandmarkScope>
    <ConversationLandmarkList reference={scope} reveal={vi.fn()} active/>
    <ConversationView page={page()} sessionId={scope.agentSessionId} executionHostId={scope.hostId} renderRecordActions={renderConversationLandmarkAction}/>
    <SaveConversationLandmark reference={ref('wrong-thread')}/>
    <SaveConversationLandmark reference={ref()} routeHostId="other-route"/>
  </ConversationLandmarkScope>)
  await until(() => expect(host.querySelectorAll('button[data-saved]')).toHaveLength(1))
  const record = host.querySelector('[data-native-record-id="original-message"]')!
  const bookmark = record.querySelector<HTMLButtonElement>('button[data-saved]')!
  const original = record.querySelector('.log-turn__body')
  expect(bookmark.textContent).toContain('卡片')
  expect(content).not.toHaveBeenCalled()
  expect(identity).not.toHaveBeenCalled()
  const preview = () => document.querySelector<HTMLElement>('.recall-card-preview')
  await act(async () => { bookmark.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' })) })
  await until(() => expect(preview()?.textContent).toContain('Latest card body'))
  expect(preview()?.textContent).toContain('Revised title')
  expect(preview()?.querySelector('time')?.dateTime).toBe(new Date(_historyFixtureEpoch(2)).toISOString())
  expect(preview()?.querySelector('.recall-card-update')?.textContent).toContain('editor')
  expect(preview()?.textContent).not.toContain('unrelated')
  expect(content).toHaveBeenCalledTimes(1)
  await click(named('关闭卡片预览'))
  await until(() => expect(preview()).toBeNull())
  expect(content.mock.calls[0]![1]?.signal?.aborted).toBe(true)
  content.mockResolvedValue(edited('New title', 'Reopened card'))
  await click(bookmark)
  await until(() => expect(preview()?.textContent).toContain('Reopened card'))
  expect(preview()?.textContent).not.toContain('Latest card body')
  expect(preview()?.querySelector('bdi')?.textContent).toBe('你')
  expect(preview()?.querySelector('bdi')?.title).toContain('editor')
  expect(identity).toHaveBeenCalledTimes(2)
  expect(graph).toHaveBeenCalledTimes(1)
  expect(content).toHaveBeenCalledTimes(2)
  expect(api.landmarks.apply).not.toHaveBeenCalled()
  expect(record.querySelector('.log-turn__body')).toBe(original)
})

it('shares one address lookup across mounted records and distinguishes a named point from a saved card', async () => {
  const { snapshot, content } = await linkedPoint()
  const graph = vi.spyOn(api.notebooks, 'graph').mockResolvedValue({ ...snapshot, graph: { ...snapshot.graph, recallCards: [] } })
  const view = (matched: boolean) => <ConversationLandmarkScope>
    <ConversationLandmarkList reference={scope} reveal={vi.fn()} active/>
    {Array.from({ length: 80 }, (_, i) => <SaveConversationLandmark key={i} reference={ref('another-' + i)} />)}
    {matched && <><SaveConversationLandmark reference={ref()} /><SaveConversationLandmark reference={ref()} /></>}
  </ConversationLandmarkScope>
  await render(view(false))
  await until(() => expect(host.querySelector('.conversation-landmark__count')?.textContent).toBe('1'))
  expect(graph).not.toHaveBeenCalled()
  await render(view(true))
  await render(view(false))
  await render(view(true))
  expect(graph).toHaveBeenCalledTimes(1)
  expect(content).not.toHaveBeenCalled()
  expect(host.querySelector('button[data-saved]')).toBeNull()
})

it('keeps the visible message lookup alive when its other consumer closes and releases it on deactivation', async () => {
  const { snapshot, content } = await linkedPoint()
  let complete!: (value: typeof snapshot) => void
  const graph = vi.spyOn(api.notebooks, 'graph').mockImplementation(() => new Promise(resolve => { complete = resolve }))
  const view = (active: boolean) => <ConversationLandmarkScope>
    <ConversationLandmarkList reference={scope} reveal={vi.fn()} active={active}/>
    <SaveConversationLandmark reference={ref()} active={active}/>
  </ConversationLandmarkScope>
  await render(view(true))
  await until(() => expect(graph).toHaveBeenCalledTimes(1))
  await click(named('阅读点'))
  await click(named('关闭阅读点'))
  expect(graph.mock.calls[0]![1]?.signal?.aborted).toBe(false)
  await act(async () => complete(snapshot))
  await until(() => expect(host.querySelector('button[data-saved]')).not.toBeNull())
  expect(content).not.toHaveBeenCalled()
  await render(view(false))
  await render(view(true))
  await until(() => expect(graph).toHaveBeenCalledTimes(2))
  await render(view(false))
  expect(graph.mock.calls[1]![1]?.signal?.aborted).toBe(true)
  await act(async () => complete(snapshot))
  expect(host.querySelector('button[data-saved]')).toBeNull()
})
