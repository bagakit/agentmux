// @vitest-environment happy-dom
import { Decoration, type Editor } from '@tiptap/core'
import { act, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseAgentMuxControlReceipt, type AgentMuxControlRequest, type AgentSessionHistoryItem } from '@agentmux/core'
import { applyNotebookChange, DEFAULT_NOTEBOOK_ID, emptyNotebookState, type NoteResource } from '@agentmux/core/notebook-catalog'
import { observeNotebookLibraryContent, parseNotebookGraph, readRecallCard, recallCardBlocks, recallCardHref, type RecallCard } from '@agentmux/core/notebook-observation'
import { fileUploadRevision, parseFileCreateResult, parseFileWriteResult, parseFileHistoryResult, type FileHistoryParams } from '@agentmux/core/files'
import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'
import { createWorkspaceLayout } from '@agentmux/layout'
import * as observation from '@agentmux/core/notebook-observation'
import * as noteDocument from '@agentmux/client-ui/note/note-document'
import { newNoteDocument, readNoteDocument, recallCardNoteBlock, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
import { NoteFileLinkContext } from '@agentmux/client-ui/components/NoteFileContext'
import { noteKnowledge } from '@agentmux/client-ui/note/note-knowledge'
import { NotebookObservationOwner } from '../../host/src/notebook-observation-owner'
import { fixture as conversationFixture, session as conversationSession } from '../../mobile/test/conversation-fixture'
import { installConversationReading } from '../../mobile/test/conversation-reading-fixture'
import { FileResourceOwner } from '../../host/src/file-resource'
import { api } from '../src/renderer/src/lib/api'
import { checkRecallCard, saveRecallCard } from '../src/renderer/src/lib/recall-card-capture'
import { createRecallDaily, newRecallDailyNote, recallDailyAddress } from '../src/renderer/src/lib/recall-daily'
import { copyRecallLink } from '../src/renderer/src/lib/recall-object-links'
import { recallBacklinks } from '../src/renderer/src/lib/recall-card-navigation'
import { restoreRecallCardIntents } from '../src/renderer/src/lib/recall-card-intent'
import { ConversationRecallCard } from '../src/renderer/src/components/ConversationRecallCard'
import { ConversationLandmarkList, ConversationLandmarkScope, SaveConversationLandmark, renderConversationLandmarkAction } from '../src/renderer/src/components/ConversationLandmarks'
import { StaticConversationView as ConversationView } from './helpers/conversation-static-fixture'
import { NotebookDirectoryContextMenu } from '../src/renderer/src/components/NotebookDirectoryContextMenu'
import { openDesktopObjectLink } from '../src/main/desktop-object-link'
import { SpatialLinkIngress } from '../src/main/spatial-link-ingress'
import { installDesktopPresentationOwner } from '../src/renderer/src/lib/desktop-presentation'
import { FocusScanActions } from '../src/renderer/src/components/FocusScanActions'
import { focusScanAction } from './fixtures/focus-scan-actions'
import { GlobalRecallSurface } from '../src/renderer/src/components/GlobalRecallSurface'
import { NoteReferenceScope, ReadOnlyBlock } from '../src/renderer/src/components/NoteBlockEditor'
import { NoteFileView } from '../src/renderer/src/components/NoteFileView'
import { useNotebookLibrary } from '../src/renderer/src/lib/notebook-library'
import { createWorkbenchTab, documentKey } from '../src/renderer/src/lib/workbench-tabs'
import { spatialCatalog } from '../src/renderer/src/lib/space-agent-control'
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { holdSourceOpening } from '../../../packages/core/test/helpers/settled-conversation-opening'
import { createClientUiRoot } from './helpers/client-ui-render'
import * as workbench from '../src/renderer/src/store'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'

const workspace = { ...composerConfig.workspaces[0]!, id: NOTES_WORKSPACE_ID }
const workface = { zoneId: 'original-note-zone', workspaceId: workspace.id }
const spaceId = directoryIdentity(workspace.hostId, workspace.path)
const actor = { kind: 'user', id: 'reader' } as const
const date = new Date(fixtureEpoch(16))
const path = 'original.recall.md'
const resource = (path: string): NoteResource => ({ path, hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path })
const card: RecallCard = { id: 'reading-point', title: 'Where we decided [why]', routeHostId: 'reader-route',
  reference: { hostId: 'native-source', agentSessionId: 'original-agent', source: { kind: 'native', providerId: 'provider', nativeSessionId: 'source', recordId: 'original-record' } } }
const body = serializeNoteDocument(newNoteDocument('Keep existing bytes.', 'selected-note', 'source-block', 'Research note'))
const revision = (content: string) => fileUploadRevision(new TextEncoder().encode(content))
const files = new Map<string, string>()
let catalog: ReturnType<typeof emptyNotebookState>
let root: ReturnType<typeof createClientUiRoot> | undefined
let container: HTMLDivElement | undefined

const read = (requested: string) => {
  const content = files.get(requested)
  return content === undefined ? { status: 'deleted' as const } : { status: 'read' as const, document: { path: requested, content, revision: revision(content) } }
}
const originalObservation = new NotebookObservationOwner({ workspace: id => id === workspace.id ? workspace : undefined,
  files: { read: async (_, requested) => read(requested) } })
const originalFiles = new FileResourceOwner({
  catalog: async () => spatialCatalog(workbench.useAppStore.getState(), []),
  workspace: id => id === workspace.id ? workspace : undefined,
  files: {
    read: async (_, requested) => read(requested),
    listFiles: async () => { throw new Error('Unexpected directory listing') },
    async write(_, input) {
      const actual = files.get(input.path)
      const observedRevision = actual === undefined ? null : revision(actual)
      if (input.expectedRevision !== observedRevision) return { status: 'conflict', observedRevision }
      if (input.baseContent !== undefined) expect(input.baseContent).toBe(actual)
      files.set(input.path, input.content)
      return { status: 'written', revision: revision(input.content) }
    }
  }
})
const settle = async () => { await act(async () => { await Promise.resolve() }) }
function originalConversation(parts: AgentSessionHistoryItem['contentParts']) {
  const conversation = conversationFixture()
  const reference = card.reference
  if (reference.source.kind !== 'native') throw new Error('The fixture uses an original native message.')
  conversation.sessions.set(reference.agentSessionId, { ...conversationSession(), hostId: reference.hostId })
  conversation.setPage({ agentSessionId: reference.agentSessionId, sourceHostId: reference.hostId,
    source: { providerId: reference.source.providerId, nativeSessionId: reference.source.nativeSessionId }, nextCursor: null,
    items: [
      { id: 'adjacent-record', kind: 'assistant-message', contentParts: [{ kind: 'text', text: 'Unselected neighbour.' }] },
      { id: reference.source.recordId, kind: 'user-message', contentParts: parts }
    ] })
  installConversationReading(conversation)
  return conversation
}
function journalGeometry() {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('recall-daily-day') ? 220 : 440
  })
}
function registerTestDaily(offset: number, content: string) {
  const old = new Date(date)
  old.setDate(date.getDate() + offset)
  const daily = recallDailyAddress(old)
  const noteId = 'journal-fixture-' + offset
  const note = { ...newNoteDocument(content, noteId, 'journal-body', 'Journal fixture'), journalDay: daily.day }
  files.set(daily.path, serializeNoteDocument(note))
  catalog = applyNotebookChange(catalog, { expectedRevision: catalog.revision, operationId: noteId,
    change: { kind: 'register', notebookId: DEFAULT_NOTEBOOK_ID, noteId, title: 'Journal fixture', journalDay: daily.day,
      resource: resource(daily.path), workface } }, actor, old.getTime())
  return { ...daily, noteId, note }
}
async function display(node: ReactNode) {
  if (!root) {
    container = document.createElement('div')
    document.body.append(container)
    root = createClientUiRoot(container)
  }
  await act(async () => root!.render(node))
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  files.clear()
  files.set(path, body)
  catalog = emptyNotebookState()
  const changeBook = (change: Parameters<typeof applyNotebookChange>[1]['change'], operationId: string) => {
    catalog = applyNotebookChange(catalog, { expectedRevision: catalog.revision, operationId, change }, actor, date.getTime())
  }
  changeBook({ kind: 'bind', notebookId: DEFAULT_NOTEBOOK_ID, workface }, 'bind-notes')
  changeBook({ kind: 'register', noteId: 'selected-note', title: 'Research note', resource: resource(path) }, 'selected-note-register')
  workbench.useAppStore.setState({
    config: { ...composerConfig, workspaces: [workspace] }, conversationLandmarkIntents: {}, recallCardIntents: {}, tabs: {}, sessions: [],
    spaceZoneBindings: { [workface.zoneId]: { spaceId, workspaceId: workspace.id, directoryPath: workspace.path, relations: { [spaceId]: false } } }
  })
  useNotebookLibrary.setState({ state: catalog })
  vi.spyOn(workbench, 'persistRecallCardIntent').mockImplementation(async (intent, settled) => {
    const key = JSON.stringify([intent.card.routeHostId, intent.card.reference.agentSessionId, intent.card.id])
    const intents = { ...workbench.useAppStore.getState().recallCardIntents }
    if (settled) delete intents[key]; else intents[key] = intent
    workbench.useAppStore.setState({ recallCardIntents: restoreRecallCardIntents(intents) })
  })
  vi.spyOn(api.notebooks, 'read').mockImplementation(async () => catalog)
  vi.spyOn(api.notebooks, 'apply').mockImplementation(async input => { changeBook(input.change, input.operationId); return catalog })
  vi.spyOn(api.files, 'readPublic').mockImplementation(input => originalFiles.read(input))
  vi.spyOn(api.files, 'createPublic').mockImplementation(input => originalFiles.create(input))
  vi.spyOn(api.files, 'writePublic').mockImplementation(input => originalFiles.write(input))
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  container?.remove(); root = undefined; container = undefined
  vi.restoreAllMocks(); vi.unstubAllGlobals()
})

it.each(['Conversation', 'Message menu', 'Message menu retry', 'Lost point receipt', 'Lost Daily receipt', 'Input history'])('saves one selected original message to today’s Daily from %s', async surface => {
  const originalText = '**An idea** to keep.\n\nThese supporting details belong to the same record.'
  const conversation = originalConversation([{ kind: 'text', text: originalText }])
  vi.spyOn(api.conversation, 'readAgentConversation').mockImplementation(conversation.client.readAgentConversation)
  vi.spyOn(api.conversation, 'releaseConversationView').mockImplementation(conversation.client.releaseConversationView)
  const scope = { hostId: card.routeHostId, agentSessionId: card.reference.agentSessionId }
  let points: Awaited<ReturnType<typeof api.landmarks.list>>['points'] = []
  vi.spyOn(api.landmarks, 'list').mockImplementation(async () => ({ ...scope, revision: points.length, points, recordedOperation: null }))
  vi.spyOn(api.landmarks, 'apply').mockImplementation(async input => {
    if (input.change.kind !== 'create') throw new Error('Expected original bookmark creation')
    points = [...points, input.change.point]
    return { ...scope, revision: points.length, points, recordedOperation: { input, actor, revision: points.length } }
  })
  const source = card.reference.source
  if (source.kind !== 'native') throw new Error('Expected an original native message')
  const providerSource = { providerId: source.providerId, nativeSessionId: source.nativeSessionId }
  if (surface !== 'Input history') await display(<ConversationLandmarkScope><ConversationView page={{
    agentSessionId: scope.agentSessionId, sourceHostId: card.reference.hostId, nextCursor: null,
    source: providerSource,
    items: [{ id: source.recordId, kind: 'user-message', contentParts: [{ kind: 'text', text: originalText }] }]
  }} sessionId={scope.agentSessionId} executionHostId={scope.hostId} renderRecordActions={renderConversationLandmarkAction}/></ConversationLandmarkScope>)
  else {
    vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [], nextCursor: null })
    vi.spyOn(api.search, 'query').mockResolvedValue({
      mode: 'history', query: '', scope: {}, nextCursor: null, budgetBytes: 1024 * 1024,
      coverage: { complete: true, examined: 1, totalSources: 1, completedSources: 1, remainingSources: 0, unavailableCount: 0, unavailable: [] },
      hits: [{
        kind: 'history', reference: { ...scope, sourceHostId: card.reference.hostId, source: 'native' },
        page: { ...scope, sourceHostId: card.reference.hostId, source: 'native', kind: 'user-message', nativeSource: providerSource,
          revision: 'b'.repeat(64), availability: 'available', order: 'newest-first', nextCursor: null, budgetBytes: 1024 * 1024,
          items: [], scan: { examined: 1, complete: true }, userMessages: [{ id: 'native:' + source.recordId, rawId: source.recordId,
            agentSessionId: scope.agentSessionId, source, sourceRecord: { record: card.reference, revision: 'a'.repeat(64) },
            author: { kind: 'unknown' }, publicContent: 'unknown',
            content: originalText, contentParts: [{ kind: 'text', text: originalText }] }] }
      }]
    })
    await display(<FocusScanActions order="priority" onOrderChange={() => {}} />)
    await focusScanAction(container!, 'Input history')
  }
  const bookmark = (surface !== 'Input history' ? container! : document.querySelector('.focus-input-history')!)
    .querySelector<HTMLButtonElement>('button[aria-label="保存到今日日记"]')!
  expect(bookmark).not.toBeNull()
  expect(api.landmarks.list).not.toHaveBeenCalled()
  const daily = recallDailyAddress(new Date())
  const more = bookmark.closest('.log-turn')?.querySelector<HTMLButtonElement>('.conversation-actions-trigger')
  const pointRetry = surface === 'Lost point receipt', check = surface === 'Lost Daily receipt'
  const retry = surface === 'Message menu retry' || pointRetry || check
  if (pointRetry) {
    const apply = vi.mocked(api.landmarks.apply).getMockImplementation()!
    vi.mocked(api.landmarks.apply).mockImplementationOnce(async input => {
      await apply(input)
      throw new Error('Lost original point reply')
    }).mockImplementationOnce(async input => {
      expect(input).toEqual(vi.mocked(api.landmarks.apply).mock.calls[0]![0])
      return { ...scope, revision: points.length, points, recordedOperation: { input, actor, revision: points.length } }
    })
  } else if (check) {
    vi.mocked(api.files.createPublic).mockImplementationOnce(async input => {
      await originalFiles.create(input)
      throw new Error('Lost original Daily reply')
    })
  } else if (retry) vi.mocked(workbench.persistRecallCardIntent).mockRejectedValueOnce(new Error('Desktop storage is busy'))
  if (surface === 'Message menu' || retry) {
    await act(async () => more!.click())
    const save = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent === '收藏今日日记')!
    expect(save).toBeDefined()
    await act(async () => save.click())
    if (retry) {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"][data-capture-result]')!
      expect(dialog.textContent).toContain(check ? '检查原笔记不会重复写入' : pointRetry ? '阅读点保存尚未确认' : '阅读点已保留，笔记尚未写入，请稍后重试')
      expect(api.files.createPublic).toHaveBeenCalledTimes(check ? 1 : 0)
      if (check) vi.mocked(api.landmarks.list).mockRejectedValue(new Error('A readback does not require the original point catalog'))
      expect(api.files.writePublic).not.toHaveBeenCalled()
      const button = [...dialog.querySelectorAll('button')].find(item => item.textContent === (check ? '检查上次保存' : '重试收藏'))!
      await act(async () => { button.focus(); button.click() })
      expect(document.activeElement).toBe(dialog.querySelector('[aria-label="关闭收藏到今日日记"]'))
    }
  } else await act(async () => bookmark.click())
  for (let attempt = 0; attempt < 30 && !bookmark.dataset.saved; attempt++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  if (surface === 'Message menu' || retry) {
    const receipt = document.querySelector<HTMLElement>('[role="dialog"][data-capture-result]')!
    expect(receipt).not.toBeNull()
    const destination = Object.values(catalog.pages).find(page => page.journalDay === daily.day)
    expect(destination?.resource).toEqual(resource(daily.path))
    expect(receipt.textContent).toContain('已保存到「' + destination!.title + '」')
    expect(document.querySelector('[data-naming]')).toBeNull()
    await act(async () => receipt.querySelector<HTMLButtonElement>('[aria-label="关闭收藏到今日日记"]')!.click())
    await act(async () => { await vi.waitFor(() => expect(document.activeElement).toBe(more)) })
  }
  expect(document.querySelector('.conversation-landmark')).toBeNull()
  expect(bookmark.dataset.saved).toBe('true')
  expect(points).toMatchObject([{ name: 'An idea to keep.', reference: card.reference, routeHostId: scope.hostId }])
  const note = readNoteDocument(files.get(daily.path)!)
  if (note.status !== 'valid') throw new Error('Expected the saved Daily Markdown')
  expect(recallCardBlocks(note.note.content)).toMatchObject([{ card: { id: points[0]!.id, reference: card.reference } }])
  expect(files.get(daily.path)).toContain('These supporting details belong to the same record.')
  expect(recallCardBlocks(note.note.content)[0]?.body?.[0]?.content?.[0]).toMatchObject({ text: 'An idea', marks: [{ type: 'bold' }] })
  expect(files.get(daily.path)).not.toContain('Unselected neighbour.')
  expect(api.conversation.readAgentConversation).toHaveBeenCalledTimes(retry && !check ? 2 : 1)
  await act(async () => bookmark.click())
  for (let attempt = 0; attempt < 30 && bookmark.getAttribute('aria-busy'); attempt++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  expect(bookmark.dataset.saved).toBe('true')
  expect(document.querySelector('.recall-card-preview')).not.toBeNull()
  expect(api.landmarks.apply).toHaveBeenCalledTimes(pointRetry ? 2 : 1)
  expect(workbench.useAppStore.getState().conversationLandmarkIntents).toEqual({})
  expect(api.files.createPublic).toHaveBeenCalledTimes(1)
  expect(api.files.writePublic).not.toHaveBeenCalled()
})

it('saves the message to the selected note and shows its original name and content', async () => {
  const source = originalConversation([{ kind: 'text', text: 'The selected note receives this exact excerpt.' }])
  vi.spyOn(api.conversation, 'readAgentConversation').mockImplementation(source.client.readAgentConversation)
  vi.spyOn(api.conversation, 'releaseConversationView').mockImplementation(source.client.releaseConversationView)
  const scope = { hostId: card.routeHostId, agentSessionId: card.reference.agentSessionId }
  const point = { id: card.id, name: card.title, reference: card.reference, routeHostId: card.routeHostId }
  vi.spyOn(api.landmarks, 'list').mockResolvedValue({ ...scope, revision: 1, points: [point], recordedOperation: null })
  const before = { catalog, graph: await originalObservation.graph(catalog, {}) }
  let finish!: (snapshot: typeof before) => void
  const lookup = vi.spyOn(api.notebooks, 'graph').mockImplementation(() => new Promise(resolve => { finish = resolve }))
  vi.spyOn(api.notebooks, 'content').mockImplementation(noteId => originalObservation.content(catalog, noteId))
  await display(<ConversationLandmarkScope>
    <ConversationLandmarkList reference={scope} reveal={vi.fn()} active/>
    <SaveConversationLandmark reference={card.reference} routeHostId={card.routeHostId}/>
    <ConversationRecallCard card={card}/>
  </ConversationLandmarkScope>)
  expect(lookup).toHaveBeenCalledTimes(1)
  const bookmark = container!.querySelector<HTMLButtonElement>('.conversation-landmark__trigger--capture')!
  expect(bookmark.dataset.saved).toBeUndefined()
  const details = container!.querySelector<HTMLDetailsElement>('.recall-card-capture details')!
  expect(details.querySelector('summary')?.textContent).toBe('保存到其他笔记')
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  const select = details.querySelector('select')!
  expect(select.labels?.[0]?.textContent).toContain('目标笔记')
  await act(async () => { select.value = 'selected-note'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  const save = details.querySelector<HTMLButtonElement>('button[type="submit"]')!
  expect(save.textContent).toBe('保存到笔记')
  await act(async () => save.click())
  expect(container!.querySelector('[aria-label="打开笔记「Research note」"]')?.textContent).toBe('Research note')
  expect(container!.querySelector('[aria-label="复制卡片链接"]')).not.toBeNull()
  expect(files.get(path)).toContain('The selected note receives this exact excerpt.')
  expect(bookmark.dataset.saved).toBe('true')
  await act(async () => finish(before))
  expect(bookmark.dataset.saved).toBe('true')
  await act(async () => bookmark.click())
  expect(document.querySelector('.recall-card-preview')?.textContent).toContain('The selected note receives this exact excerpt.')
  expect(lookup).toHaveBeenCalledTimes(1)
  expect(api.files.createPublic).not.toHaveBeenCalled()
})

it('writes the chosen original file and projects one exact card from the Notebook graph into both consumers', async () => {
  const saved = await saveRecallCard(card, catalog.pages['selected-note']!, date)
  expect(saved.page.resource).toEqual(resource(path))
  expect(files.get(path)).toMatch(/^---[\s\S]*Keep existing bytes\./u)
  expect(files.get(path)?.startsWith(body)).toBe(true)
  expect(api.files.createPublic).not.toHaveBeenCalled()
  const graph = parseNotebookGraph(await originalObservation.graph(catalog, {}), {})
  expect(graph.recallCards).toEqual([{ source: { noteId: saved.page.noteId, blockId: saved.blockId }, card }])
  expect(readRecallCard(recallCardHref(card), card.title)).toEqual(card)
  const backlinks = recallBacklinks({ catalog, graph }, { hostId: card.routeHostId, agentSessionId: card.reference.agentSessionId })
  await display(<ConversationRecallCard card={card} backlinks={backlinks} />)
  expect(container!.querySelector('.recall-knowledge-card__reference')?.textContent).toBe('Research note')
  const beforeNoteOpen = workbench.useAppStore.getState()
  const openFile = vi.fn(async () => true)
  const originalRead = vi.spyOn(api.files, 'read').mockImplementation(async (_, requested) => read(requested))
  try {
    workbench.useAppStore.setState({
      openFile, layouts: {},
      prepareWorkbenchLayout: () => createWorkspaceLayout('notes-group', []),
      setMainSurface: mainSurface => workbench.useAppStore.setState({ mainSurface }),
      setRecallNotebook: (recallNotebookId, recallNoteId) => workbench.useAppStore.setState({ recallNotebookId, recallNoteId: recallNoteId ?? null }),
      setRecallZoneSelection: recallZoneSelection => workbench.useAppStore.setState({ recallZoneSelection })
    })
    const link = container!.querySelector<HTMLButtonElement>('button[aria-label="打开笔记「Research note」"]')!
    await act(async () => link.click())
    expect(originalRead).not.toHaveBeenCalled()
    expect(openFile).toHaveBeenCalledWith(path, 'notes-group', {
      line: 1, noteBlock: { noteId: saved.page.noteId, blockId: saved.blockId }
    }, workspace.id, true, expect.objectContaining({
      expectedNoteId: saved.page.noteId,
      space: expect.objectContaining({ zoneId: workspaceZoneId(spaceId, workspace.id) })
    }), undefined)
  } finally {
    workbench.useAppStore.setState(beforeNoteOpen)
  }
  const actual = read(path)
  expect(actual.status).toBe('read')
  if (actual.status !== 'read') throw new Error('Fixture note must be readable')
  await display(<NoteFileView document={actual.document} resource={resource(path)} knowledge={{ scope: 'complete', sources: [], invalid: [], references: [] }}
    onChange={() => {}} onSave={() => {}} onOpen={() => {}} />)
  await settle()
  expect(container!.querySelector('.note-recall-heading--source-line')?.textContent).toBe('Original message')
  const navigation = workbench.useAppStore.getState()
  // The durable conversation identity can be presented under a different local Session ID.
  const session = composerSession('presented-agent')
  const location = { displayWorkspaceId: workspace.id, groupId: 'source-group', tabId: 'source-tab', regionId: 'source-region' }
  const tab = createWorkbenchTab(location.tabId, { kind: 'agent', phase: 'attached', regionId: location.regionId, workspaceId: workspace.id, sessionId: session.id })
  const focus = vi.fn(navigation.focusExecutionSession), reveal = vi.fn(navigation.revealConversationItem)
  try {
    workbench.useAppStore.setState({
      sessions: [{ ...session, control: { ...session.control, hostId: card.routeHostId, agentSessionId: card.reference.agentSessionId } }],
      tabs: { [tab.id]: tab }, layouts: { [workspace.id]: createWorkspaceLayout(location.groupId, [tab.id]) },
      activeWorkspaceId: workspace.id, workbenchSpaceSelection: null, mainSurface: 'recall',
      focusExecutionSession: focus, revealConversationItem: reveal
    })
    const source = container!.querySelector<HTMLAnchorElement>('.note-recall-heading--source-line a[title="Recall source"]')!
    await act(async () => source.click())
    expect(reveal).toHaveBeenCalledExactlyOnceWith(card.reference, card.routeHostId, expect.any(Function))
    expect(focus).toHaveBeenCalledExactlyOnceWith(session.id, location)
    const state = workbench.useAppStore.getState()
    expect(state.mainSurface).toBe('agents')
    expect(state.conversationRevealIntent).toMatchObject({
      itemRef: card.reference, routeHostId: card.routeHostId, presentationSessionId: session.id, reference: location
    })
    expect(state.conversationRevealIntent!.isCurrent()).toBe(true)
    await act(async () => state.conversationRevealIntent!.complete({ kind: 'located' }))
    await expect(reveal.mock.results[0]!.value).resolves.toEqual({ kind: 'located' })
  } finally {
    workbench.useAppStore.getState().conversationRevealIntent?.complete({ kind: 'cancelled' })
    workbench.useAppStore.setState(navigation, true)
  }
})

it('creates one default Daily per local day and appends different cards to its original file', async () => {
  const first = await saveRecallCard(card, null, date)
  const second = await saveRecallCard({ ...card, id: 'another-reading-point' }, null, date)
  expect(first.page.resource).toEqual(second.page.resource)
  expect(first.page.noteId).toBe(second.page.noteId)
  expect(first.page.noteId).toMatch(/^[1-9A-HJ-NP-Za-km-z]{12}$/u)
  expect(second.page.journalDay).toBe(recallDailyAddress(date).day)
  expect(second.page.notebookId).toBe(DEFAULT_NOTEBOOK_ID)
  expect(second.page.resource.path).toMatch(/^Daily-\d{4}-\d{2}-\d{2}\.recall\.md$/u)
  expect(api.files.createPublic).toHaveBeenCalledTimes(1)
  expect(api.files.writePublic).toHaveBeenCalledTimes(1)
  const content = readNoteDocument(files.get(second.page.resource.path)!)
  expect(content).toMatchObject({ note: { noteId: first.page.noteId, journalDay: second.page.journalDay } })
  expect(content.status === 'valid' && recallCardBlocks(content.note.content)).toHaveLength(2)
  const library = { libraryId: 'original-library', state: catalog }, clipboard = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  vi.spyOn(api.notebooks, 'content').mockImplementation((noteId, options) => observeNotebookLibraryContent(library, originalObservation, noteId, options))
  await expect(copyRecallLink(first.page.noteId, first.blockId, first.page.resource)).resolves.toBe(true)
  expect(clipboard).toHaveBeenCalledExactlyOnceWith('amux://recall/' + first.page.noteId + '/block/' + first.blockId + '?library=original-library')
  const tomorrow = new Date(date); tomorrow.setDate(date.getDate() + 1)
  const third = await saveRecallCard(card, null, tomorrow)
  expect(third.page.noteId).not.toBe(first.page.noteId)
})

it('saves the exact message text inside the card in one original write and displays it with its link', async () => {
  const reference = card.reference
  const exactText = 'The decision preserves the original file.\n\nA later edit can still refer to it.'
  const conversation = originalConversation([{ kind: 'text', text: exactText }])
  const readOriginal = vi.spyOn(api.conversation, 'readAgentConversation').mockImplementation(conversation.client.readAgentConversation)
  const held = holdSourceOpening()
  const release = vi.spyOn(api.conversation, 'releaseConversationView').mockImplementation(async input => {
    const result = await conversation.client.releaseConversationView(input)
    await held.promise
    return result
  })

  const saving = saveRecallCard(card, catalog.pages['selected-note']!, date)
  let saved: Awaited<typeof saving>
  try {
    await vi.waitFor(() => expect(api.files.writePublic).toHaveBeenCalled())
    expect(release).toHaveBeenCalledOnce()
  } finally {
    held.resolve()
    saved = await saving
  }
  expect(saved.text).toBe('saved')
  expect(readOriginal).toHaveBeenCalledTimes(1)
  expect(readOriginal.mock.calls[0]![0]).toMatchObject({ hostId: card.routeHostId, record: reference })
  expect(api.files.writePublic).toHaveBeenCalledTimes(1)
  const document = read(path)
  if (document.status !== 'read') throw new Error('Saved Note is unavailable.')
  expect(document.document.content.startsWith(body)).toBe(true)
  expect(document.document.content).not.toContain('Unselected neighbour.')
  const persisted = readNoteDocument(document.document.content)
  const occurrence = persisted.status === 'valid' && recallCardBlocks(persisted.note.content)[0]
  expect(occurrence).toMatchObject({ blockId: saved.blockId, card, body: [{ content: [{ type: 'text', text: exactText }] }] })

  await display(<NoteFileView document={document.document} resource={resource(path)} knowledge={{ scope: 'complete', sources: [], invalid: [], references: [] }}
    onChange={() => {}} onSave={() => {}} onOpen={() => {}} />)
  const inline = container!.querySelector('.note-block-content [data-note-card]')
  expect(inline?.textContent).toContain('A later edit')
  expect(inline?.querySelector('a[title="Recall source"]')?.textContent).toBe('Original message')
  expect(container!.querySelector('[aria-label="Knowledge cards"]')).toBeNull()
  expect(container!.textContent!.match(/A later edit/gu)).toHaveLength(1)
})

it('writes structured Reading Point Markdown and preserves source identity when the plain title is edited', async () => {
  const exactText = '## Decision\n\n**Compare** [the docs](https://example.org/guide) with `draft`.\n\n- Keep the original.\n  - Preserve the exact route.\n\n```text\nLiteral code text.\n```'
  const conversation = originalConversation([{ kind: 'text', text: exactText }])
  vi.spyOn(api.conversation, 'readAgentConversation').mockImplementation(conversation.client.readAgentConversation)
  vi.spyOn(api.conversation, 'releaseConversationView').mockImplementation(conversation.client.releaseConversationView)

  const saved = await saveRecallCard({ ...card, title: 'Routing decision' }, catalog.pages['selected-note']!, date)
  expect(saved.text).toBe('saved')
  const markdown = files.get(path)!
  expect(markdown).toContain(':::card{#' + saved.blockId + '}')
  expect(markdown).toContain('### Routing decision')
  expect(markdown).toContain('## Decision')
  expect(markdown).toMatch(/\n- /u)
  expect(markdown).toContain('Keep the original.')
  expect(markdown).toContain('```text')
  const source = markdown.slice(markdown.indexOf(':::card{#'))
  expect(source).toContain('- Keep the original.\n  - Preserve the exact route.')
  expect(source).not.toMatch(/(?:^|\n)[ \t]*\^|<!--amux-item:/u)
  const edited = markdown.replace('### Routing decision', '### Routing decision · revised')
  files.set(path, edited)
  const parsed = readNoteDocument(edited)
  if (parsed.status !== 'valid') throw new Error(parsed.message)
  const [occurrence] = recallCardBlocks(parsed.note.content)
  expect(occurrence).toMatchObject({ blockId: saved.blockId, card: { ...card, title: 'Routing decision · revised' } })
  expect(occurrence!.body?.map(block => block.type)).toEqual(['heading', 'paragraph', 'bulletList', 'codeBlock'])
  expect(occurrence!.body?.[1]?.content?.find(node => node.text === 'the docs')?.marks?.[0]?.attrs?.href).toBe('https://example.org/guide')
  expect(occurrence!.body?.[3]?.content?.[0]?.text).toBe('Literal code text.')
  const observed = await originalObservation.graph(catalog, {})
  expect(observed.observations[0]).toMatchObject({ status: 'read', blockIds: ['source-block', saved.blockId] })
  expect(observed.recallCards).toEqual([{ source: { noteId: saved.page.noteId, blockId: saved.blockId }, card: occurrence!.card }])
})

it('renders rich legacy messages with one editor and keeps their controls read only', async () => {
  const note = newNoteDocument('Introduction', 'selected-note', 'intro')
  const source = [
    '**First** with $x+y$ and [guide](https://example.org/read)',
    '- [ ] Pending\n- [x] Ready',
    'Step | Status\n--- | ---\nRead | Ready',
    '```ts\nconst x = 1\n```', '- # Keep this list'
  ].join('\n\n')
  note.content.content!.push(recallCardNoteBlock(card, 'original-card', [
    { type: 'noteRawBlock', attrs: { format: 'markdown', source } }
  ]))
  const content = serializeNoteDocument(note)
  const changed = vi.fn()
  const open = vi.fn().mockResolvedValue(true)
  await display(<NoteFileLinkContext.Provider value={open}><NoteFileView document={{ path, content, revision: revision(content) }} resource={resource(path)}
    knowledge={noteKnowledge([])} onChange={changed} onSave={vi.fn()} onOpen={vi.fn()} /></NoteFileLinkContext.Provider>)
  const preview = () => container!.querySelector('.note-embedded-content')!
  expect(preview().querySelector('strong')?.textContent).toBe('First')
  expect(preview().querySelector('.note-formula .md-math')).not.toBeNull()
  expect(preview().querySelector('.tableWrapper td')?.textContent).toBe('Read')
  expect(preview().querySelector('.note-code-block__source')?.textContent).toBe('const x = 1')
  expect(preview().querySelector('.note-raw-block__source')?.textContent).toBe('- # Keep this list')
  const tasks = [...preview().querySelectorAll<HTMLInputElement>('input[type=checkbox]')]
  expect(tasks.map(task => task.checked)).toEqual([false, true])
  expect(tasks.every(task => task.disabled && task.getAttribute('aria-label'))).toBe(true)
  tasks[0]!.click()
  expect(tasks[0]?.checked).toBe(false)
  const link = preview().querySelector('a')!
  await act(async () => {
    link.click()
    link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    link.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }))
  })
  expect(open).toHaveBeenCalledTimes(3)
  expect(open).toHaveBeenCalledWith(resource(path), 'https://example.org/read')
  open.mockResolvedValue(false)
  await act(async () => { link.click() })
  expect(container!.textContent).toContain('This link could not be opened')
  const toggle = () => act(async () => container!.querySelector<HTMLButtonElement>('.note-recall-source-toggle')!.click())
  await toggle()
  expect(preview()).toBeNull()
  await toggle()
  expect(preview().querySelector('.note-code-block__source')?.textContent).toBe('const x = 1')
  expect(container!.querySelectorAll('.ProseMirror')).toHaveLength(1)
  expect(changed).not.toHaveBeenCalled()
})

it.each([4, 40])('limits card work to affected blocks across %i saved messages', async count => {
  const note = newNoteDocument('Intro', 'selected-note', 'intro')
  for (let i = 0; i < count; i++) {
    note.content.content!.push(recallCardNoteBlock({ ...card, id: 'point-' + i }, 'card-' + i, [
      { type: 'paragraph', content: [{ type: 'text', text: '**Item ' + i + '**' }] }
    ]))
  }
  const changed = vi.fn()
  const content = serializeNoteDocument(note)
  const sources = vi.spyOn(Decoration, 'Node')
  const sourcePositions = () => sources.mock.calls.filter(([, , attrs]) => attrs?.class === 'note-recall-heading--source-line').map(([pos]) => pos)
  await display(<NoteFileView document={{ path, content, revision: revision(content) }} resource={resource(path)}
    knowledge={noteKnowledge([])} onChange={changed} onSave={vi.fn()} onOpen={vi.fn()} />)
  const editor = container!.querySelector<HTMLElement & { editor: Editor }>('.note-block-content')!.editor
  const cards = () => [...container!.querySelectorAll('[data-note-card]')]
  const first = () => cards()[0]!.querySelector('.note-embedded-content strong')
  const last = cards().at(-1)!
  const toggle = () => last.querySelector<HTMLButtonElement>('.note-recall-source-toggle')!
  expect(sourcePositions().length).toBeGreaterThanOrEqual(count)
  expect(container!.querySelectorAll('.note-embedded-content')).toHaveLength(count)
  expect(container!.querySelectorAll('.ProseMirror')).toHaveLength(1)
  sources.mockClear()
  await act(async () => { editor.commands.insertContentAt(2, 'more') })
  expect(sourcePositions().length).toBe(0)
  expect(first()?.textContent).toBe('Item 0')
  await act(async () => toggle().click())
  expect(sourcePositions().length).toBe(1)
  expect(last.querySelector('.note-embedded-content')).toBeNull()
  await act(async () => toggle().click())
  expect(last.querySelector('strong')?.textContent).toBe('Item ' + (count - 1))
  const start = editor.state.doc.child(0).nodeSize + editor.state.doc.child(1).child(0).nodeSize + 2
  sources.mockClear()
  await act(async () => { editor.commands.setTextSelection(start) })
  expect(sourcePositions().length).toBe(1)
  expect(first()).toBeNull()
  // The same transaction writes the last card and moves the selection out of the first.
  sources.mockClear()
  await act(async () => last.querySelector<HTMLButtonElement>('.note-recall-convert')!.click())
  // An appended markup transaction can revisit the destination, never intervening cards.
  expect(new Set(sourcePositions()).size).toBe(2)
  expect(sourcePositions().length).toBeLessThanOrEqual(3)
  expect(first()?.textContent).toBe('Item 0')
  expect(last.querySelector('.note-embedded-content')).toBeNull()
  expect(last.querySelector('strong')?.textContent).toBe('Item ' + (count - 1))
  await act(async () => { editor.commands.undo() })
  expect(first()).toBeNull()
  expect(cards().at(-1)?.querySelector('.note-embedded-content strong')?.textContent).toBe('Item ' + (count - 1))
  expect(changed.mock.calls.at(-1)![0]).toBe(changed.mock.calls[0]![0])

  // Extending a range in the last card must not revisit its unchanged interior.
  const doc = editor.state.doc, tail = doc.child(count)
  const end = doc.content.size - tail.nodeSize + tail.child(0).nodeSize + 4
  await act(async () => { editor.commands.setTextSelection({ from: start, to: end }) })
  expect(container!.querySelector('.note-embedded-content')).toBeNull()
  sources.mockClear()
  await act(async () => { editor.commands.setTextSelection({ from: start, to: end + 1 }) })
  expect(sourcePositions().length).toBeLessThanOrEqual(1)
  await act(async () => { editor.commands.setTextSelection(1) })
  expect(container!.querySelectorAll('.note-embedded-content')).toHaveLength(count)
})

it('reveals the folded title when Backspace moves the caret out of a removed first paragraph', async () => {
  const note = newNoteDocument('', 'selected-note', 'intro')
  note.content.content!.push(recallCardNoteBlock({ ...card, title: 'First' }, 'original-card', [
    { type: 'paragraph', content: [{ type: 'text', text: '**First**' }] }
  ]))
  const content = serializeNoteDocument(note)
  await display(<NoteFileView document={{ path, content, revision: revision(content) }} resource={resource(path)}
    knowledge={noteKnowledge([])} onChange={vi.fn()} onSave={vi.fn()} onOpen={vi.fn()} />)
  const editor = container!.querySelector<HTMLElement & { editor: Editor }>('.note-block-content')!.editor
  const folded = () => container!.querySelector('.note-recall-duplicate')
  expect(folded()?.textContent).toBe('First')
  await act(async () => { editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })) })
  expect(editor.state.selection.$from.parent.type.name).toBe('heading')
  expect(folded()).toBeNull()
  await act(async () => { editor.commands.undo() })
  expect(editor.state.selection.$from.parent.type.name).toBe('paragraph')
  expect(folded()?.textContent).toBe('First')
})

it('refreshes message projections after attribute-only edits and source mark removal, then restores deleted cards', async () => {
  const note = newNoteDocument('Intro', 'selected-note', 'intro')
  for (const id of ['first', 'second']) {
    note.content.content!.push(recallCardNoteBlock({ ...card, id }, id, [
      { type: 'noteRawBlock', attrs: { format: 'markdown', source: '**' + id + '**' } }
    ]))
  }
  const content = serializeNoteDocument(note)
  await display(<NoteFileView document={{ path, content, revision: revision(content) }} resource={resource(path)}
    knowledge={noteKnowledge([])} onChange={vi.fn()} onSave={vi.fn()} onOpen={vi.fn()} />)
  const editor = container!.querySelector<HTMLElement & { editor: Editor }>('.note-block-content')!.editor
  const visible = () => [...container!.querySelectorAll('.note-embedded-content strong')].map(node => node.textContent)
  const start = editor.state.doc.child(0).nodeSize
  const body = start + 1 + editor.state.doc.child(1).child(0).nodeSize
  await act(async () => { editor.view.dispatch(editor.state.tr.setNodeAttribute(body, 'source', '**edited**')) })
  expect(visible()).toEqual(['edited', 'second'])
  const source = body + editor.state.doc.nodeAt(body)!.nodeSize
  const end = start + editor.state.doc.child(1).nodeSize
  await act(async () => { editor.view.dispatch(editor.state.tr.removeMark(source, end - 1, editor.schema.marks.link!)) })
  expect(visible()).toEqual(['second'])
  expect(container!.querySelectorAll('.note-recall-heading--source-line')).toHaveLength(1)
  const tail = end + editor.state.doc.child(2).nodeSize
  await act(async () => { editor.commands.deleteRange({ from: start, to: tail }) })
  expect(visible()).toEqual([])
  expect(container!.querySelector('.note-recall-convert')).toBeNull()
  await act(async () => { editor.commands.undo() })
  expect(visible()).toContain('second')
  expect(container!.querySelectorAll('.recall-card-link-copy')).toHaveLength(2)
})

it('does not reparse unchanged card bodies on unrelated edits and converts at the current position', async () => {
  const origin = vi.spyOn(observation, 'recallOriginInCard')
  const parse = vi.spyOn(noteDocument, 'noteBlocksFromMessageMarkdown')
  const note = newNoteDocument('Introduction', 'selected-note', 'intro')
  for (let i = 0; i < 20; i++) {
    note.content.content!.push(recallCardNoteBlock({ ...card, id: 'point-' + i, title: 'Item ' + i }, 'card-' + i, [
      { type: 'paragraph', content: [{ type: 'text', text: '**Item ' + i + '**' }] }
    ]))
  }
  const content = serializeNoteDocument(note)
  await display(<NoteFileView document={{ path, content, revision: revision(content) }} resource={resource(path)}
    knowledge={noteKnowledge([])} onChange={vi.fn()} onSave={vi.fn()} onOpen={vi.fn()} />)
  const editor = container!.querySelector<HTMLElement & { editor: Editor }>('.note-block-content')!.editor
  const last = container!.querySelectorAll<HTMLButtonElement>('.note-recall-convert')[19]!
  expect(parse).toHaveBeenCalledTimes(20)
  expect(origin).toHaveBeenCalled()
  origin.mockClear()
  await act(async () => { editor.commands.insertContentAt(1, 'Revised ') })
  expect(origin).not.toHaveBeenCalled()
  expect(parse).toHaveBeenCalledTimes(20)
  await act(async () => last.click())
  const cards = container!.querySelectorAll('[data-note-card]')
  expect(cards[19]?.querySelector('strong')?.textContent).toBe('Item 19')
  expect(cards[0]?.querySelector('.note-embedded-content strong')?.textContent).toBe('Item 0')
  expect(cards[19]?.querySelector('.note-embedded-content')).toBeNull()
  expect(parse).toHaveBeenCalledTimes(20)
})

it.each(['paragraph', 'noteRawBlock'])('previews a literal %s before any edit, then converts only on request and lets the reader undo it', async type => {
  const message = '请**先保存**，用 `Tab` 返回[清单](https://example.org/guide)。\n\n- 核对草稿\n- 返回消息'
  const literal = type === 'paragraph'
    ? { type, content: [{ type: 'text', text: '**先保存**，用 `Tab` 返回' }] }
    : { type, attrs: { format: 'markdown', source: message } }
  const note = newNoteDocument('Before the card.', 'selected-note', 'intro')
  note.content.content!.push(recallCardNoteBlock(card, 'original-card', [literal]))
  note.content.content!.push(recallCardNoteBlock({ ...card, id: 'addressed' }, 'other-card', [
    { type: 'paragraph', attrs: { blockId: 'keep' }, content: [{ type: 'text', text: '**literal**' }] }
  ]))
  const content = serializeNoteDocument(note)
  const changed = vi.fn()
  await display(<NoteFileView document={{ path, content, revision: revision(content) }} resource={resource(path)}
    knowledge={noteKnowledge([])} onChange={changed} onSave={vi.fn()} onOpen={vi.fn()} />)
  const editor = container!.querySelector<HTMLElement & { editor: Editor }>('.note-block-content')!.editor
  const buttons = () => container!.querySelectorAll<HTMLButtonElement>('.note-recall-convert')
  const preview = () => container!.querySelector('[data-note-card] .note-embedded-content')
  const toggle = () => container!.querySelector<HTMLButtonElement>('.note-recall-source-toggle')!
  expect(buttons()).toHaveLength(1)
  expect(preview()?.querySelector('strong')?.textContent).toBe('先保存')
  expect(preview()?.querySelector('code')?.textContent).toBe('Tab')
  expect(container!.querySelectorAll('[data-note-card]')[1]?.querySelector('strong')).toBeNull()
  await act(async () => toggle().click())
  expect(preview()).toBeNull()
  expect(container!.querySelector('[data-note-card]')?.textContent).toContain('**先保存**')
  await act(async () => toggle().click())
  expect(preview()?.querySelector('strong')?.textContent).toBe('先保存')
  expect(changed).not.toHaveBeenCalled()
  await act(async () => buttons()[0]!.click())
  expect(changed).toHaveBeenCalledTimes(1)
  expect(buttons()).toHaveLength(0)
  expect(editor.state.selection.$from.parent.textContent).toContain('先保存')
  const updated = readNoteDocument(changed.mock.calls[0]![0])
  if (updated.status !== 'valid') throw new Error(updated.message)
  const cards = recallCardBlocks(updated.note.content)
  expect(cards[0]).toMatchObject({ blockId: 'original-card', card })
  expect(cards[1]?.body?.[0]?.attrs?.blockId).toBe('keep')
  const article = container!.querySelector('[data-note-card]')!
  expect(article.querySelector('strong')?.textContent).toBe('先保存')
  expect(article.querySelector('code')?.textContent).toBe('Tab')
  if (type === 'noteRawBlock') {
    expect(article.querySelectorAll('li')).toHaveLength(2)
    expect(article.querySelector('a')?.textContent).toBe('清单')
  }
  await act(async () => { editor.commands.undo() })
  expect(buttons()).toHaveLength(1)
  expect(changed.mock.calls.at(-1)![0]).toBe(content)
  expect(preview()?.querySelector('strong')?.textContent).toBe('先保存')
})

it('isolates Markdown conversion from immediate typing on both sides in the original Note history', async () => {
  const note = newNoteDocument('Intro', 'selected-note', 'intro')
  note.content.content!.push(recallCardNoteBlock(card, 'original-card', [
    { type: 'paragraph', content: [{ type: 'text', text: '**First**' }] }
  ]))
  const content = serializeNoteDocument(note)
  const changed = vi.fn()
  await display(<NoteFileView document={{ path, content, revision: revision(content) }} resource={resource(path)}
    knowledge={noteKnowledge([])} onChange={changed} onSave={vi.fn()} onOpen={vi.fn()} />)
  const editor = container!.querySelector<HTMLElement & { editor: Editor }>('.note-block-content')!.editor
  const body = () => editor.state.doc.child(1).child(1)
  const start = editor.state.doc.child(0).nodeSize + 1 + editor.state.doc.child(1).child(0).nodeSize
  await act(async () => { editor.commands.setTextSelection({ from: 1, to: start + 4 }) })
  expect(container!.querySelector('.note-recall-literal')).toBeNull()
  await act(async () => { editor.commands.insertContentAt(start + 3, 'a') })
  const edited = changed.mock.calls.at(-1)![0]
  await act(async () => container!.querySelector<HTMLButtonElement>('.note-recall-convert')!.click())
  expect(body().textContent).toBe('aFirst')
  const formatted = changed.mock.calls.at(-1)![0]
  await act(async () => { editor.commands.insertContent('b') })
  expect(body().textContent).toBe('baFirst')
  await act(async () => { editor.commands.undo() })
  expect(changed.mock.calls.at(-1)![0]).toBe(formatted)
  await act(async () => { editor.commands.undo() })
  expect(changed.mock.calls.at(-1)![0]).toBe(edited)
  await act(async () => { editor.commands.redo() })
  expect(changed.mock.calls.at(-1)![0]).toBe(formatted)
  await act(async () => { editor.commands.undo() })
  await act(async () => { editor.commands.undo() })
  expect(changed.mock.calls.at(-1)![0]).toBe(content)
})

it('keeps a moved origin in place when reading and converting an escaped message', async () => {
  const note = newNoteDocument('Intro', 'selected-note', 'intro')
  const block = recallCardNoteBlock(card, 'moved', [{ type: 'paragraph', content: [{ type: 'text', text: '正文*重点*。' }] }])
  block.content!.splice(1, 0, block.content!.pop()!)
  note.content.content!.push(block)
  const content = serializeNoteDocument(note)
  const parsed = readNoteDocument(content)
  if (parsed.status !== 'valid') throw new Error(parsed.message)
  await display(<ReadOnlyBlock content={parsed.note.content} />)
  expect(container!.querySelector('[data-note-card] em')?.textContent).toBe('重点')
  const changed = vi.fn()
  await display(<NoteFileView document={{ path, content, revision: revision(content) }} resource={resource(path)}
    knowledge={noteKnowledge([])} onChange={changed} onSave={vi.fn()} onOpen={vi.fn()} />)
  expect(container!.querySelector('.note-embedded-content em')?.textContent).toBe('重点')
  await act(async () => container!.querySelector<HTMLButtonElement>('.note-recall-convert')!.click())
  const saved = readNoteDocument(changed.mock.calls.at(-1)![0])
  if (saved.status !== 'valid') throw new Error(saved.message)
  const updated = saved.note.content.content![1]!
  expect(updated.content![1]).toEqual(parsed.note.content.content![1]!.content![1])
  expect(recallCardBlocks(saved.note.content)).toMatchObject([{ blockId: 'moved', card }])
  expect(updated.content![2]?.content?.[1]?.marks).toEqual([{ type: 'italic' }])
})

it('retains the original source title after folding a matching paragraph and reuses untouched Daily blocks', async () => {
  const note = newNoteDocument('Intro', 'selected-note', 'intro')
  const original = { ...card, title: 'Decision' }
  note.content.content!.push(recallCardNoteBlock(original, 'original-card', [
    { type: 'paragraph', content: [{ type: 'text', text: 'Decision\n\n**Later**' }] }
  ]))
  const open = vi.fn()
  const parse = vi.spyOn(noteDocument, 'noteBlocksFromMessageMarkdown')
  const show = () => display(<NoteReferenceScope knowledge={noteKnowledge([])} sourceName={() => undefined}
    onOpen={vi.fn()} onOpenLink={vi.fn()} onOpenRecall={open}>
    <ReadOnlyBlock content={{ ...note.content }} />
  </NoteReferenceScope>)
  await show()
  expect(container!.querySelector('[data-note-card] h3')).toBeNull()
  expect(container!.querySelector('[data-note-card] strong')?.textContent).toBe('Later')
  parse.mockClear()
  await show()
  expect(parse).not.toHaveBeenCalled()
  await act(async () => container!.querySelector<HTMLAnchorElement>('a[title="Recall source"]')!.click())
  expect(open).toHaveBeenCalledWith(original)
})

it('reveals selected raw nodes and keeps the selection on a converted divider', async () => {
  const note = newNoteDocument('Intro', 'selected-note', 'intro')
  note.content.content!.push(recallCardNoteBlock(card, 'divider', [
    { type: 'noteRawBlock', attrs: { format: 'markdown', source: '---' } }
  ]))
  const content = serializeNoteDocument(note)
  const changed = vi.fn()
  await display(<NoteFileView document={{ path, content, revision: revision(content) }} resource={resource(path)}
    knowledge={noteKnowledge([])} onChange={changed} onSave={vi.fn()} onOpen={vi.fn()} />)
  const editor = container!.querySelector<HTMLElement & { editor: Editor }>('.note-block-content')!.editor
  const start = editor.state.doc.child(0).nodeSize + 1 + editor.state.doc.child(1).child(0).nodeSize
  expect(container!.querySelector('.note-embedded-content hr')).not.toBeNull()
  await act(async () => { editor.commands.setNodeSelection(start) })
  expect(container!.querySelector('.note-message-preview')).toBeNull()
  expect(container!.querySelector<HTMLTextAreaElement>('textarea[aria-label="Original Markdown source"]')?.value).toBe('---')
  await act(async () => { editor.commands.setTextSelection(1) })
  expect(container!.querySelector('.note-embedded-content hr')).not.toBeNull()
  await act(async () => container!.querySelector<HTMLButtonElement>('.note-recall-convert')!.click())
  expect(editor.state.selection.from).toBe(start)
  expect(editor.state.selection.$from.nodeAfter?.type.name).toBe('horizontalRule')
  await act(async () => { editor.commands.undo() })
  expect(changed.mock.calls.at(-1)![0]).toBe(content)
})

it('reads an original quoted capture through its addressed first paragraph', async () => {
  const note = newNoteDocument('Intro', 'selected-note', 'intro')
  note.content.content!.push({ type: 'blockquote', attrs: { blockId: 'quote' }, content: [
    { type: 'paragraph', attrs: { blockId: 'source' }, content: [
      { type: 'text', text: card.title, marks: [{ type: 'link', attrs: { href: recallCardHref(card) } }] }
    ] },
    { type: 'paragraph', content: [{ type: 'text', text: '**Original**' }] }
  ] })
  const content = serializeNoteDocument(note)
  const parsed = readNoteDocument(content)
  if (parsed.status !== 'valid') throw new Error(parsed.message)
  await display(<ReadOnlyBlock content={parsed.note.content} />)
  expect(container!.querySelector('blockquote strong')?.textContent).toBe('Original')
  const changed = vi.fn()
  await display(<NoteFileView document={{ path, content, revision: revision(content) }} resource={resource(path)}
    knowledge={noteKnowledge([])} onChange={changed} onSave={vi.fn()} onOpen={vi.fn()} />)
  expect(container!.querySelector('.note-embedded-content strong')?.textContent).toBe('Original')
  await act(async () => container!.querySelector<HTMLButtonElement>('.note-recall-convert')!.click())
  const updated = readNoteDocument(changed.mock.calls.at(-1)![0])
  if (updated.status !== 'valid') throw new Error(updated.message)
  expect(recallCardBlocks(updated.note.content)).toMatchObject([{ card, blockId: 'source', legacyContainerId: 'quote' }])
})

it('keeps a repeated message title editable and follows the original body when its text changes', async () => {
  const note = newNoteDocument('Intro', 'selected-note', 'intro')
  const title = '## **Decision**'
  note.content.content!.push(recallCardNoteBlock({ ...card, title }, 'original-card', [
    { type: 'paragraph', content: [{ type: 'text', text: title + '\n\n**First**' }] }
  ]))
  const content = serializeNoteDocument(note)
  const changed = vi.fn()
  await display(<NoteFileView document={{ path, content, revision: revision(content) }} resource={resource(path)}
    knowledge={noteKnowledge([])} onChange={changed} onSave={vi.fn()} onOpen={vi.fn()} />)
  const editor = container!.querySelector<HTMLElement & { editor: Editor }>('.note-block-content')!.editor
  const click = (name: string) => act(async () => container!.querySelector<HTMLButtonElement>('.note-recall-' + name)!.click())
  await click('source-toggle')
  const end = editor.state.doc.child(0).nodeSize + 1 + editor.state.doc.child(1).child(0).nodeSize + 1 + title.length + 2
  await act(async () => { editor.commands.insertContentAt({ from: end, to: end + '**First**'.length }, '**Next**') })
  await click('source-toggle')
  expect(container!.querySelector('.note-embedded-content p strong')?.textContent).toBe('Next')
  expect(container!.querySelector('.note-recall-duplicate')?.textContent).toBe(title)
  expect(changed).toHaveBeenCalledTimes(1)
  await click('convert')
  expect(editor.state.selection.$from.parent.textContent).toBe('Decision')
  expect(container!.querySelector('.note-recall-duplicate')?.textContent).toBe(title)
  await click('edit-title')
  expect(editor.state.selection.$from.parent.textContent).toBe(title)
  expect(container!.querySelector('.note-recall-duplicate')).toBeNull()
  expect(changed).toHaveBeenCalledTimes(2)
})

it('renders legacy tables in a read-only Daily without changing authored blocks or activating message resources', async () => {
  const title = '### **Plan**'
  const message = [title, '| Stage | Key |\n| --- | --- |\n| **Review** | `Tab` |',
    '![asset](https://example.org/asset.png) [other](note:other)', '- Keep\n- Return'].join('\n\n')
  const text = (value: string) => ({ type: 'paragraph', content: [{ type: 'text', text: value }] })
  const note = newNoteDocument('**Literal outside**', 'selected-note', 'intro')
  note.content.content!.push(recallCardNoteBlock({ ...card, title }, 'old', [text(message)]),
    recallCardNoteBlock({ ...card, id: 'edited' }, 'native', [text('**First**'), text('**Second**')]),
    { type: 'noteCard', attrs: { blockId: 'handwritten' }, content: [text('**Keep this**')] })
  const linked = recallCardNoteBlock({ ...card, id: 'linked', title: 'Plan' }, 'linked', [text('Plan\n\n**Read**')])
  linked.content![0]!.content![0]!.marks = [{ type: 'link', attrs: { href: 'https://example.org/plan' } }]
  note.content.content!.push(linked)
  const content = serializeNoteDocument(note)
  const parsed = readNoteDocument(content)
  if (parsed.status !== 'valid') throw new Error(parsed.message)
  const original = structuredClone(parsed.note.content)
  await display(<ReadOnlyBlock content={parsed.note.content} label="Daily Note, read only" />)
  const [old, edited, handwritten] = container!.querySelectorAll('[data-note-card]')
  expect(old?.querySelector('td strong')?.textContent).toBe('Review')
  expect(old?.querySelector('td code')?.textContent).toBe('Tab')
  expect(old?.querySelectorAll('li')).toHaveLength(2)
  expect(old?.querySelector('img, a[href^="note:"]')).toBeNull()
  expect(old?.querySelectorAll('h3')).toHaveLength(1)
  expect(old?.textContent).not.toContain(title)
  expect(old?.querySelector('a[title="Recall source"]')).not.toBeNull()
  expect(edited?.textContent).toContain('**First**')
  expect(handwritten?.textContent).toBe('**Keep this**')
  expect(container!.querySelector('h3 a[href="https://example.org/plan"]')?.textContent).toBe('Plan')
  expect(container!.textContent).toContain('**Literal outside**')
  expect(parsed.note.content).toEqual(original)
})

it('keeps Note-looking message syntax literal and preserves already saved title-link cards', async () => {
  const oldCard = { ...card, id: 'older-reading-point' }
  const note = newNoteDocument('Original file.', 'selected-note', 'introduction')
  note.content.content!.push({ type: 'paragraph', attrs: { blockId: 'original-card' }, content: [
    { type: 'text', text: oldCard.title, marks: [{ type: 'link', attrs: { href: recallCardHref(oldCard) } }] },
    { type: 'text', text: ' · more context' }
  ] })
  const original = serializeNoteDocument(note)
  files.set(path, original)
  const exactText = '## Keep this exact\n\n[[not a Note link]]\n\n^foreign-anchor\n\n::note-include{target="note:foreign" path="foreign.recall.md"}'
  const conversation = originalConversation([{ kind: 'text', text: exactText }])
  vi.spyOn(api.conversation, 'readAgentConversation').mockImplementation(conversation.client.readAgentConversation)
  vi.spyOn(api.conversation, 'releaseConversationView').mockImplementation(conversation.client.releaseConversationView)
  const saved = await saveRecallCard(card, catalog.pages['selected-note']!, date)
  expect(saved.text).toBe('saved')
  const markdown = files.get(path)!
  expect(markdown.startsWith(original)).toBe(true)
  const parsed = readNoteDocument(markdown)
  if (parsed.status !== 'valid') throw new Error(parsed.message)
  const cards = recallCardBlocks(parsed.note.content)
  expect(cards[0]).toMatchObject({ blockId: 'original-card', card: { ...oldCard, title: oldCard.title + ' · more context' } })
  expect(cards[1]).toMatchObject({ blockId: saved.blockId })
  expect(cards[1]?.body?.map(block => block.type)).toEqual(['heading', 'paragraph', 'paragraph', 'paragraph'])
  expect(cards[1]?.body?.map(block => block.content?.map(part => part.text).join('')).join('\n\n')).toBe(exactText.slice(3))
  const knowledge = noteKnowledge([{ location: { workspaceId: workspace.id, path },
    document: { path, content: markdown, revision: revision(markdown) } }])
  expect(knowledge.references).toEqual([])
})

it('opens a reference in a saved card body using the original Note citation scope', async () => {
  const note = newNoteDocument('Original file.', 'selected-note', 'source-block', 'Research note')
  const target = { noteId: 'supporting-note', blockId: 'evidence-block' }
  note.content.content!.push(recallCardNoteBlock(card, 'reading-anchor', [{ type: 'blockReference', attrs: { blockId: 'quoted-evidence', referenceId: 'quoted-evidence-link', mode: 'reference', target } }]))
  const content = serializeNoteDocument(note)
  const original = { path, content, revision: revision(content) }
  const supportingPath = 'supporting.recall.md'
  const supporting = serializeNoteDocument(newNoteDocument('Keep the original evidence.', target.noteId, target.blockId, 'Evidence'))
  const knowledge = noteKnowledge([
    { location: { workspaceId: workspace.id, path }, document: original },
    { location: { workspaceId: workspace.id, path: supportingPath }, document: { path: supportingPath, content: supporting, revision: revision(supporting) } }
  ], 'complete')
  const open = vi.fn()
  await display(<NoteFileView document={original} resource={resource(path)} knowledge={knowledge}
    onChange={() => {}} onSave={() => {}} onOpen={open} />)
  const preview = container!.querySelector('[data-note-card] .note-reference')
  expect(preview?.querySelector('.note-reference__excerpt')?.textContent).toBe('Keep the original evidence.')
  await act(async () => preview!.querySelector('button')!.click())
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ location: { workspaceId: workspace.id, path: supportingPath } }), target.blockId)
})

it('reads the exact original card body directly from Conversation without expanding', async () => {
  const note = newNoteDocument('Outside the card.', 'selected-note', 'source-block', 'Research note')
  note.content.content!.push(recallCardNoteBlock(card, 'saved-card', [
      { type: 'heading', attrs: { blockId: 'finding', level: 2 }, content: [{ type: 'text', text: 'Saved finding' }] },
      { type: 'codeBlock', attrs: { blockId: 'example' }, content: [{ type: 'text', text: 'const example = true' }] },
      { type: 'paragraph', attrs: { blockId: 'last-line' }, content: [{ type: 'text', text: 'The complete last paragraph.' }] }
    ]))
  files.set(path, serializeNoteDocument(note))
  const graph = await originalObservation.graph(catalog, {})
  const content = vi.spyOn(api.notebooks, 'content').mockImplementation(noteId => originalObservation.content(catalog, noteId))
  const backlinks = recallBacklinks({ catalog, graph }, { hostId: card.routeHostId, agentSessionId: card.reference.agentSessionId })
  await display(<ConversationRecallCard card={{ ...card, title: 'Renamed reading point' }} backlinks={backlinks} inNamedRow />)
  expect(container!.querySelector('.recall-knowledge-card strong')?.textContent).toBe(card.title)
  expect(container!.querySelector('.recall-knowledge-card summary')).toBeNull()
  const preview = container!.querySelector('.recall-knowledge-card .note-embedded-content')!
  expect(preview.querySelector('h2')?.textContent).toBe('Saved finding')
  expect(preview!.querySelector('pre')?.textContent).toBe('const example = true')
  expect(preview.textContent).toContain('The complete last paragraph.')
  expect(preview!.textContent).not.toContain('Outside the card.')
  expect(content).toHaveBeenCalledExactlyOnceWith('selected-note', { signal: expect.any(AbortSignal) })
  await display(null)
  expect(container!.querySelector('.recall-knowledge-card .note-embedded-content')).toBeNull()
  expect(api.files.writePublic).not.toHaveBeenCalled()
})

it('shares an original Note read across cards and cancels it only after the final card leaves', async () => {
  const other = { ...card, id: 'another-reading-point', title: 'Second finding' }
  const note = newNoteDocument('Outside the cards.', 'selected-note', 'intro', 'Research note')
  for (const [point, words] of [[card, 'First saved body.'], [other, 'Second saved body.']] as const) {
    note.content.content!.push(recallCardNoteBlock(point, point.id, [{ type: 'paragraph', attrs: { blockId: point.id + '-body' }, content: [{ type: 'text', text: words }] }]))
  }
  files.set(path, serializeNoteDocument(note))
  const graph = await originalObservation.graph(catalog, {})
  const original = await originalObservation.content(catalog, note.noteId)
  const backlinks = recallBacklinks({ catalog, graph }, { hostId: card.routeHostId, agentSessionId: card.reference.agentSessionId })
  const requests: { signal: AbortSignal; complete: () => void }[] = []
  const read = vi.spyOn(api.notebooks, 'content').mockImplementation((_, options) => new Promise(resolve => {
    requests.push({ signal: options!.signal!, complete: () => resolve(original) })
  }))
  const cards = (points: RecallCard[], observed = backlinks) => <>{points.map(point => <ConversationRecallCard key={point.id} card={point} backlinks={observed} />)}</>
  const previews = () => [...container!.querySelectorAll('.recall-knowledge-card .note-embedded-content')].map(node => node.textContent)

  await display(cards([card, other]))
  expect(read).toHaveBeenCalledTimes(1)
  await act(async () => requests[0]!.complete())
  expect(previews()).toEqual(['First saved body.', 'Second saved body.'])

  await display(null)
  await display(cards([card, other]))
  expect(read).toHaveBeenCalledTimes(2)
  await display(cards([other]))
  expect(requests[1]!.signal.aborted).toBe(false)
  await display(null)
  expect(requests[1]!.signal.aborted).toBe(true)

  await display(cards([other]))
  expect(read).toHaveBeenCalledTimes(3)
  await act(async () => requests[1]!.complete())
  expect(previews()).toEqual([])
  await act(async () => requests[2]!.complete())
  expect(previews()).toEqual(['Second saved body.'])
  await display(cards([card, other], { ...backlinks }))
  expect(read).toHaveBeenCalledTimes(4)
  await act(async () => requests[3]!.complete())
  expect(previews()).toEqual(['First saved body.', 'Second saved body.'])
})

it('updates only the original Note on a real save receipt, sharing reads and ignoring drafts and unrelated files', async () => {
  const other = { ...card, id: 'another-point' }
  const daily = registerTestDaily(0, 'Daily intro')
  const saved = (point: RecallCard, title: string, text: string) => recallCardNoteBlock({ ...point, title }, point.id, [
    { type: 'paragraph', attrs: { blockId: point.id + '-body' }, content: [{ type: 'text', text }] }
  ])
  daily.note.content.content!.push(saved(card, 'From Daily', 'Daily body.'))
  files.set(daily.path, serializeNoteDocument(daily.note))
  const note = newNoteDocument('Intro', 'selected-note', 'intro')
  note.content.content!.push(saved(card, 'First title', 'First body.'), saved(other, 'Second title', 'Second body.'))
  const baseline = serializeNoteDocument(note)
  files.set(path, baseline)
  const graph = await originalObservation.graph(catalog, {})
  const backlinks = recallBacklinks({ catalog, graph }, { hostId: card.routeHostId, agentSessionId: card.reference.agentSessionId })
  const content = vi.spyOn(api.notebooks, 'content').mockImplementation(noteId => originalObservation.content(catalog, noteId))
  const lookup = vi.spyOn(api.notebooks, 'graph')
  vi.spyOn(api.files, 'read').mockImplementation(async (_, requested) => read(requested))
  const write = vi.spyOn(api.files, 'write').mockImplementation(async (workspaceId, input) => {
    expect(workspaceId).toBe(workspace.id)
    expect(input.expectedRevision).toBe(revision(files.get(input.path)!))
    files.set(input.path, input.content)
    return { status: 'written', revision: revision(input.content) }
  })
  const state = workbench.useAppStore.getState(), key = documentKey(workspace.id, path)
  const target = { ...resource(path), noteId: note.noteId }
  const release = state.observeNoteFile(target, 'reading-point-save', false)
  const cardNamed = (title: string) => container!.querySelector(`article[aria-label="${title}"] .note-embedded-content`)
  const previews = () => <><ConversationRecallCard card={card} backlinks={backlinks}/><ConversationRecallCard card={other} backlinks={backlinks}/></>
  const enumerate = vi.fn((pages: typeof catalog.pages) => Reflect.ownKeys(pages))
  useNotebookLibrary.setState({ state: { ...catalog, pages: new Proxy(catalog.pages, { ownKeys: enumerate }) } })
  try {
    await display(previews())
    expect(content.mock.calls.map(([id]) => id).sort()).toEqual([daily.noteId, note.noteId].sort())
    const untouched = cardNamed('From Daily')
    expect(untouched?.textContent).toBe('Daily body.')
    expect(cardNamed('First title')?.textContent).toBe('First body.')
    const second = cardNamed('Second title')
    expect(second?.textContent).toBe('Second body.')
    const draft = baseline.replace('First title', 'Edited title').replace('First body.', 'Edited body.')
    const unrelated = Object.fromEntries(Array.from({ length: 2_000 }, (_, i) => [
      documentKey(workspace.id, `other-${i}.recall.md`), { path: `other-${i}.recall.md`, content: 'Not a card', revision: 'other' }
    ]))
    await act(async () => workbench.useAppStore.setState({ documents: {
      ...unrelated, [key]: { path, content: draft, revision: revision(baseline), noteEditing: { baseline: { content: baseline, revision: revision(baseline) } } }
    }, dirtyDocuments: { [key]: true }, documentIssues: {} }))
    const receipt = { status: 'written' as const, revision: 'another-revision' }
    const document = workbench.useAppStore.getState().documents[key]!
    for (const foreign of [{ ...target, hostId: 'different-host' }, { ...target, noteId: 'different-note' }]) {
      await act(async () => workbench.useAppStore.setState(s => ({ documents: { ...s.documents, [key]: { ...document,
        noteEditing: { receipt, attempt: { phase: 'written', operationId: 'other', content: draft, resource: foreign,
          noteId: foreign.noteId, written: receipt, expectedRevision: null, generation: 1 } }
      } } })))
      await act(async () => workbench.useAppStore.setState(s => ({ documents: { ...s.documents, [key]: document } })))
    }
    expect(content).toHaveBeenCalledTimes(2)
    expect(cardNamed('Edited title')).toBeNull()
    await act(async () => state.saveNoteFile(target))
    expect(write).toHaveBeenCalledTimes(1)
    expect(files.get(path)).toBe(draft)
    expect(content).toHaveBeenCalledTimes(3)
    expect(content.mock.calls.at(-1)?.[0]).toBe(note.noteId)
    expect(cardNamed('Edited title')?.textContent).toBe('Edited body.')
    expect(cardNamed('Second title')).toBe(second)
    expect(cardNamed('From Daily')).toBe(untouched)
    expect(lookup).not.toHaveBeenCalled()
    await display(null)
    const next = draft.replace('Edited body.', 'Final body.')
    workbench.useAppStore.setState(s => ({ documents: { ...s.documents, [key]: { ...s.documents[key]!, content: next } }, dirtyDocuments: { [key]: true } }))
    await state.saveNoteFile(target)
    expect(write).toHaveBeenCalledTimes(2)
    expect(content).toHaveBeenCalledTimes(3)
    await display(previews())
    expect(content).toHaveBeenCalledTimes(5)
    expect(cardNamed('Edited title')?.textContent).toBe('Final body.')
    expect(enumerate).not.toHaveBeenCalled()
  } finally {
    await display(null)
    useNotebookLibrary.setState({ state: catalog })
    release()
    workbench.useAppStore.setState(state, true)
  }
})

it('starts one fresh read for a newly opened card group while an earlier reader still awaits the same Note', async () => {
  const note = newNoteDocument('Intro', 'selected-note', 'intro')
  note.content.content!.push(recallCardNoteBlock(card, 'saved-card', [
    { type: 'paragraph', attrs: { blockId: 'body' }, content: [{ type: 'text', text: 'Previous paragraph' }] }
  ]))
  const initial = serializeNoteDocument(note)
  files.set(path, initial)
  const graph = await originalObservation.graph(catalog, {})
  const first = recallBacklinks({ catalog, graph }, { hostId: card.routeHostId, agentSessionId: card.reference.agentSessionId })
  const next = { ...first }
  const previous = await originalObservation.content(catalog, note.noteId)
  let finish!: () => void
  const read = vi.spyOn(api.notebooks, 'content').mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(previous) }))
    .mockImplementation(noteId => originalObservation.content(catalog, noteId))
  const readers = (opened: boolean) => <>
    <ConversationRecallCard card={card} backlinks={first} />
    {opened && <><ConversationRecallCard card={card} backlinks={next} /><ConversationRecallCard card={card} backlinks={next} /></>}
  </>
  await display(readers(false))
  files.set(path, initial.replace('Previous paragraph', 'Current paragraph'))
  await display(readers(true))
  expect(read).toHaveBeenCalledTimes(2)
  expect(read.mock.calls[0]![1]?.signal?.aborted).toBe(false)
  await act(async () => finish())
  expect([...container!.querySelectorAll('.note-embedded-content')].map(body => body.textContent))
    .toEqual(['Previous paragraph', 'Current paragraph', 'Current paragraph'])
})

it('rejects late saved content even when another reader still holds the original request', async () => {
  const note = newNoteDocument('Intro', 'selected-note', 'intro')
  note.content.content!.push(recallCardNoteBlock(card, 'saved-card', [
    { type: 'paragraph', attrs: { blockId: 'body' }, content: [{ type: 'text', text: 'Original body.' }] }
  ]))
  const initial = serializeNoteDocument(note)
  files.set(path, initial)
  const graph = await originalObservation.graph(catalog, {})
  const backlinks = recallBacklinks({ catalog, graph }, { hostId: card.routeHostId, agentSessionId: card.reference.agentSessionId })
  const previous = await originalObservation.content(catalog, note.noteId)
  let done!: () => void
  const read = vi.spyOn(api.notebooks, 'content').mockImplementationOnce(() => new Promise(resolve => { done = () => resolve(previous) }))
    .mockImplementation(noteId => originalObservation.content(catalog, noteId))
  const readers = (first: typeof backlinks) => <>
    <ConversationRecallCard card={card} backlinks={first} />
    <ConversationRecallCard card={card} backlinks={backlinks} />
  </>
  await display(readers(backlinks))
  expect(read).toHaveBeenCalledTimes(1)
  files.set(path, initial.replace('Original body.', 'Latest body.'))
  await display(readers({ ...backlinks }))
  expect(read).toHaveBeenCalledTimes(2)
  expect(read.mock.calls[0]![1]!.signal!.aborted).toBe(false)
  await act(async () => done())
  expect([...container!.querySelectorAll('.note-embedded-content')].map(body => body.textContent)).toEqual(['Latest body.', 'Original body.'])
})

it('shows a confirmed link-only card and keeps the Note action when its saved body cannot be checked', async () => {
  const saved = await saveRecallCard(card, catalog.pages['selected-note']!, date)
  const graph = await originalObservation.graph(catalog, {})
  const content = vi.spyOn(api.notebooks, 'content').mockImplementation(noteId => originalObservation.content(catalog, noteId))
    .mockRejectedValueOnce(new Error('Original read unavailable'))
  const backlinks = recallBacklinks({ catalog, graph }, { hostId: card.routeHostId, agentSessionId: card.reference.agentSessionId })
  await display(<ConversationRecallCard card={card} backlinks={backlinks} />)
  expect(container!.querySelector('[role="status"]')?.textContent).toContain('Original read unavailable')
  expect(container!.querySelector('.recall-knowledge-card__reference')?.getAttribute('aria-label')).toBe('打开笔记「Research note」')
  const retry = [...container!.querySelectorAll('button')].find(button => button.textContent === '重新读取正文')!
  await act(async () => retry.click())
  expect(container!.textContent).toContain('已保存原消息链接。')
  files.set(path, body)
  await display(null)
  await display(<ConversationRecallCard card={card} backlinks={backlinks} />)
  expect(container!.textContent).toContain('暂时无法在原笔记中确认这张卡片。')
  expect(container!.textContent).not.toContain('已保存原消息链接。')
  expect(content).toHaveBeenCalledTimes(3)
  expect(saved.page.noteId).toBe('selected-note')
})

it('keeps the directory usable until the user creates today’s Daily, then captures into the same file', async () => {
  const original = workbench.useAppStore.getState()
  const openFile = vi.fn(async () => true)
  vi.spyOn(api.files, 'read').mockImplementation(async (_, requested) => read(requested))
  workbench.useAppStore.setState({
    loading: false, mainSurface: 'recall', recallNotebookId: null, recallNoteId: null, recallZoneSelection: null,
    notebookRecoveries: [], openFile, layouts: {},
    prepareWorkbenchLayout: () => createWorkspaceLayout('notes-group', [])
  })
  try {
    await display(<GlobalRecallSurface catalog={null} projection={null} selection={null} />)
    const create = [...container!.querySelectorAll('button')].find(button => button.textContent === 'Create today’s Daily')!
    expect(create).toBeDefined()
    expect(api.files.createPublic).not.toHaveBeenCalled()
    await act(async () => create.click())
    await vi.waitFor(() => expect(openFile).toHaveBeenCalled())
    const current = catalog.pages[workbench.useAppStore.getState().recallNoteId!]!
    expect(current.notebookId).toBe(DEFAULT_NOTEBOOK_ID)
    const captured = await saveRecallCard(card, null)
    expect(captured.page.resource).toEqual(current.resource)
    expect(await createRecallDaily()).toEqual(current)
    expect(api.files.createPublic).toHaveBeenCalledTimes(1)
    expect(api.files.writePublic).toHaveBeenCalledTimes(1)
  } finally {
    await display(null)
    workbench.useAppStore.setState(original)
  }
})

it('reads today then existing older Dailies on scroll and edits the selected original without writing while reading', async () => {
  vi.setSystemTime(date)
  journalGeometry()
  const today = registerTestDaily(0, 'Today’s introduction.')
  today.note.content.content!.push(recallCardNoteBlock(card, 'daily-card', [{ type: 'paragraph', attrs: { blockId: 'daily-card-paragraph' }, content: [{ type: 'text', text: 'The entire saved reading point.' }] }]))
  files.set(today.path, serializeNoteDocument(today.note))
  const newer = registerTestDaily(-2, 'Recent journal entry.')
  registerTestDaily(-4, 'An earlier entry.')
  registerTestDaily(-5, 'Another earlier entry.')
  const oldest = registerTestDaily(-8, 'The oldest entry.')
  const archived = registerTestDaily(-3, 'Archived journal text.')
  catalog = applyNotebookChange(catalog, { expectedRevision: catalog.revision, operationId: 'archive-daily',
    change: { kind: 'archive', noteId: archived.noteId } }, actor, date.getTime())
  const future = registerTestDaily(1, 'Unrelated future Daily.')
  useNotebookLibrary.setState({ state: catalog })
  const original = workbench.useAppStore.getState()
  const openFile = vi.fn(async () => true)
  const content = vi.spyOn(api.notebooks, 'content').mockImplementation(noteId => originalObservation.content(catalog, noteId))
  vi.spyOn(api.files, 'read').mockImplementation(async (_, requested) => read(requested))
  workbench.useAppStore.setState({
    loading: false, mainSurface: 'recall', recallNotebookId: null, recallNoteId: null, recallZoneSelection: null,
    notebookRecoveries: [], openFile, layouts: {}, prepareWorkbenchLayout: () => createWorkspaceLayout('notes-group', [])
  })
  try {
    await display(<GlobalRecallSurface catalog={null} projection={null} selection={null} />)
    const journal = container!.querySelector<HTMLElement>('.recall-daily-stream')!
    expect(journal).not.toBeNull()
    const visibleDates = () => [...journal.querySelectorAll<HTMLTimeElement>('time')].map(time => time.dateTime)
    expect(visibleDates().slice(0, 2)).toEqual([today.day, newer.day])
    expect(journal.querySelector('[data-note-card] [data-block-id="daily-card-paragraph"]')?.textContent).toBe('The entire saved reading point.')
    expect(journal.querySelector('.note-recall-heading--source-line a[title="Recall source"]')?.textContent).toBe('Original message')
    expect(journal.querySelectorAll('[contenteditable="true"]')).toHaveLength(0)
    expect(content.mock.calls.map(([noteId]) => noteId)).not.toContain(oldest.noteId)
    expect(openFile).not.toHaveBeenCalled()

    await act(async () => { journal.scrollTop = 660; journal.dispatchEvent(new Event('scroll')) })
    await vi.waitFor(() => expect(journal.textContent).toContain('The oldest entry.'))
    expect(visibleDates().at(-1)).toBe(oldest.day)
    expect(content.mock.calls.map(([noteId]) => noteId)).not.toContain(future.noteId)
    expect(content.mock.calls.map(([noteId]) => noteId)).not.toContain(archived.noteId)
    const edit = journal.querySelector<HTMLButtonElement>(`article:has(time[datetime="${oldest.day}"]) button`)!
    await act(async () => edit.click())
    await vi.waitFor(() => expect(openFile).toHaveBeenCalled())
    expect(openFile.mock.calls[0]).toEqual(expect.arrayContaining([oldest.path, workspace.id]))
    expect(workbench.useAppStore.getState().recallNoteId).toBe(oldest.noteId)
    expect(api.files.writePublic).not.toHaveBeenCalled()
    expect(api.files.createPublic).not.toHaveBeenCalled()
  } finally {
    await display(null)
    vi.useRealTimers()
    workbench.useAppStore.setState(original)
  }
})

it('reads older Dailies when today is absent and retries an unavailable original in place', async () => {
  vi.setSystemTime(date)
  journalGeometry()
  const original = workbench.useAppStore.getState()
  const openFile = vi.fn(async () => true)
  const target = { noteId: 'selected-note', blockId: 'source-block' }
  const content = vi.spyOn(api.notebooks, 'content').mockImplementation(noteId => originalObservation.content(catalog, noteId))
    .mockRejectedValueOnce(new Error('The Daily could not be read.'))
  vi.spyOn(api.files, 'read').mockImplementation(async (_, requested) => read(requested))
  workbench.useAppStore.setState({
    loading: false, mainSurface: 'recall', recallNotebookId: null, recallNoteId: null, recallZoneSelection: null,
    notebookRecoveries: [], openFile, layouts: {}, prepareWorkbenchLayout: () => createWorkspaceLayout('notes-group', [])
  })
  try {
    await display(<GlobalRecallSurface catalog={null} projection={null} selection={null} />)
    expect(container!.querySelector('.recall-daily-stream')).toBeNull()
    const earlier = registerTestDaily(-1, 'The saved original date.')
    earlier.note.content.content!.push({ type: 'blockReference', attrs: { blockId: 'daily-reference',
      referenceId: 'daily-reference-link', mode: 'reference', target } })
    files.set(earlier.path, serializeNoteDocument(earlier.note))
    await act(async () => useNotebookLibrary.setState({ state: catalog }))
    const journal = container!.querySelector('.recall-daily-stream')!
    expect(journal.querySelector('.recall-daily-heading')?.textContent).toContain('Today')
    expect(journal.textContent).toContain('Create today’s Daily')
    expect(journal.textContent).toContain('The Daily could not be read.')
    const retry = [...journal.querySelectorAll('button')].find(button => button.textContent === 'Retry Daily')!
    await act(async () => retry.click())
    expect(journal.textContent).toContain('The saved original date.')
    expect(content.mock.calls.map(([noteId]) => noteId)).toEqual([earlier.noteId, earlier.noteId, target.noteId])
    const originalBlock = journal.querySelector<HTMLButtonElement>('.note-reference__source button')!
    expect(originalBlock.textContent).toContain('Research note')
    await act(async () => originalBlock.click())
    await vi.waitFor(() => expect(openFile.mock.calls[0]).toEqual(expect.arrayContaining([path, { line: 1, noteBlock: target }])))
    expect(api.files.createPublic).not.toHaveBeenCalled()
  } finally {
    await display(null)
    vi.useRealTimers()
    workbench.useAppStore.setState(original)
  }
})

it('checks the same Daily after midnight without replaying its unconfirmed creation', async () => {
  const original = workbench.useAppStore.getState()
  const tomorrow = new Date(date); tomorrow.setDate(date.getDate() + 1)
  const button = (label: string) => [...container!.querySelectorAll('button')].find(candidate => candidate.textContent === label)!
  workbench.useAppStore.setState({
    loading: false, mainSurface: 'recall', recallNotebookId: null, recallNoteId: null, recallZoneSelection: null, notebookRecoveries: []
  })
  vi.mocked(api.files.createPublic).mockResolvedValueOnce({
    resource: null, result: { status: 'unknown', code: 'ACK_UNKNOWN', message: 'Original reply unavailable' }
  })
  vi.setSystemTime(date)
  try {
    await display(<GlobalRecallSurface catalog={null} projection={null} selection={null} />)
    await act(async () => button('Create today’s Daily').click())
    expect(button('Check this Daily')).toBeDefined()
    vi.setSystemTime(tomorrow)
    await act(async () => button('Check this Daily').click())
    expect(api.files.readPublic).toHaveBeenCalledTimes(2)
    expect(vi.mocked(api.files.readPublic).mock.calls.map(([input]) => input.path))
      .toEqual([recallDailyAddress(date).path, recallDailyAddress(date).path])
    expect(api.files.createPublic).toHaveBeenCalledTimes(1)
    expect(button('Create today’s Daily')).toBeDefined()
  } finally {
    vi.useRealTimers()
    await display(null)
    workbench.useAppStore.setState(original)
  }
})

function captureHistory(input: FileHistoryParams, status: 'committed' | 'not-applied' | 'prepared', before: string, after: string,
  originalResource: NoteResource = resource(input.expectedResource.path)) {
  const { eventId, expectedResource, noteId } = input
  if (!eventId) throw Error('Expected an exact history check')
  const current = resource(expectedResource.path), at = date.getTime()
  return parseFileHistoryResult({ resource: expectedResource, result: { status: 'read', noteId, resource: current, hasMore: false,
    batches: [{ batchId: eventId, actor, from: at, to: at, eventIds: [eventId] }],
    entries: [{ eventId, batchId: eventId, sequence: 1, noteId, resource: current, originalResource,
      at, actor, parentEventId: null, status, operation: 'edit', baseRevision: revision(before), revision: revision(after) }] } }, input)
}

it('keeps the exact pending destination after a lost write reply and checks the same file without a duplicate write', async () => {
  const conversation = originalConversation([
    { kind: 'text', text: 'The visible text.' },
    { kind: 'resource', resourceType: 'image', reference: 'opaque:image' }
  ])
  vi.spyOn(api.conversation, 'readAgentConversation').mockImplementation(conversation.client.readAgentConversation)
  vi.spyOn(api.conversation, 'releaseConversationView').mockImplementation(conversation.client.releaseConversationView)
  vi.mocked(api.files.writePublic).mockImplementationOnce(async input => {
    await originalFiles.write(input)
    throw new Error('Reply lost for the original file')
  })
  await expect(saveRecallCard(card, catalog.pages['selected-note']!, date)).rejects.toThrow('Reply lost')
  const originalIntent = Object.values(workbench.useAppStore.getState().recallCardIntents)[0]!
  expect(originalIntent.phase).toBe('checking')
  const history = vi.spyOn(api.files, 'historyPublic').mockImplementation(async input => {
    expect(input.eventId).toBe(originalIntent.writeAttempt)
    expect(input.path).toBe(path)
    const saved = read(path), { eventId, expectedResource } = input
    if (saved.status !== 'read' || !eventId || !expectedResource) throw new Error('Original saved history fixture is incomplete.')
    return captureHistory(input, 'committed', body, saved.document.content)
  })
  await expect(saveRecallCard(card, null, date)).rejects.toThrow('Check the original Recall save')
  await display(<ConversationRecallCard card={card} />)
  const check = [...container!.querySelectorAll('button')].find(button => button.textContent === '检查上次保存')!
  await act(async () => check.click())
  expect(container!.querySelector('[aria-label="打开笔记「Research note」"]')).not.toBeNull()
  expect(container!.textContent).toContain('已保存可读取的正文。')
  expect(history).toHaveBeenCalledTimes(1)
  expect(api.files.writePublic).toHaveBeenCalledTimes(1)
  expect(api.files.createPublic).not.toHaveBeenCalled()
  expect(workbench.useAppStore.getState().recallCardIntents).toEqual({})
})

it.each(['NOTEBOOK_JOURNAL_UNCONFIRMED', 'NOTE_BASELINE_UNAVAILABLE', 'NOTE_MERGE_UNAVAILABLE'])(
  'permits an explicit retry after the original writer refuses before IO with %s', async code => {
    const create = code === 'NOTEBOOK_JOURNAL_UNCONFIRMED'
    const target = create ? null : catalog.pages['selected-note']!
    if (create) vi.mocked(api.files.createPublic).mockImplementationOnce(async input => parseFileCreateResult({
      resource: input.expectedResource, result: { status: 'unknown', code, message: 'Directory unavailable' }
    }, input))
    else vi.mocked(api.files.writePublic).mockImplementationOnce(async input => parseFileWriteResult({
      resource: input.expectedResource, result: { status: 'unknown', code, message: 'Preparation unavailable',
        noteHistory: { status: 'unconfirmed', eventId: input.operationId, reason: 'Unavailable' } }
    }, input))
    await expect(saveRecallCard(card, target, date, null)).rejects.toThrow('尚未写入')
    expect(workbench.useAppStore.getState().recallCardIntents).toEqual({})
    expect(files.get(path)).toBe(body)
    expect(files.has(recallDailyAddress(date).path)).toBe(false)
    const result = await saveRecallCard(card, target, date, null)
    const saved = readNoteDocument(files.get(result.page.resource.path)!)
    expect(saved.status === 'valid' && recallCardBlocks(saved.note.content)).toMatchObject([{ blockId: result.blockId, card }])
  })

it('keeps an uncertain physical write even when its diagnostic text suggests a preflight failure', async () => {
  const page = catalog.pages['selected-note']!
  vi.mocked(api.files.writePublic).mockImplementationOnce(async input => parseFileWriteResult({
    resource: input.expectedResource, result: { status: 'unknown', code: 'FILE_WRITE_UNCONFIRMED', message: 'NOTE_BASELINE_UNAVAILABLE',
      noteHistory: { status: 'unconfirmed', eventId: input.operationId, reason: 'Original event unconfirmed' } }
  }, input))
  await expect(saveRecallCard(card, page, date, null)).rejects.toThrow('unconfirmed')
  const [held] = Object.values(workbench.useAppStore.getState().recallCardIntents)
  expect(held?.phase).toBe('checking')
  await expect(saveRecallCard(card, page, date, null)).rejects.toThrow('Check the original')
  expect(api.files.writePublic).toHaveBeenCalledTimes(1)
})

it.each(['missing block', 'wrong revision'])('does not accept the proposed card as a canonical receipt with a %s', async failure => {
  const page = catalog.pages['selected-note']!
  vi.mocked(api.files.writePublic).mockImplementationOnce(async input => ({
    resource: input.expectedResource,
    result: { status: 'written', revision: revision(failure === 'missing block' ? body : input.content),
      ...(failure === 'missing block' ? { content: body } : { contentUnavailable: 'Read the saved version separately' }),
      noteHistory: { status: 'committed', eventId: input.operationId!, batchId: 'original-batch' } }
  }))
  await expect(saveRecallCard(card, page, date, null)).rejects.toThrow('检查上次保存')
  expect(Object.values(workbench.useAppStore.getState().recallCardIntents)).toMatchObject([{ phase: 'checking' }])
  expect(api.files.writePublic).toHaveBeenCalledTimes(1)
})

it.each(['committed', 'not-applied'] as const)('settles a %s original operation after the Note path is reused, without replay', async status => {
  let proposed = ''
  vi.mocked(api.files.writePublic).mockImplementationOnce(async input => {
    proposed = input.content
    throw new Error('Original reply missing')
  })
  await expect(saveRecallCard(card, catalog.pages['selected-note']!, date, null)).rejects.toThrow('Original reply missing')
  const held = Object.values(workbench.useAppStore.getState().recallCardIntents)[0]!
  files.set(path, serializeNoteDocument(newNoteDocument('Unrelated', 'replacement', 'another-block')))
  vi.spyOn(api.files, 'historyPublic').mockImplementationOnce(async input => captureHistory(input, 'prepared', body, proposed))
    .mockImplementationOnce(async input => captureHistory(input, status, body, proposed))
  await expect(checkRecallCard(card, held.operationId)).rejects.toThrow('尚未确认')
  expect(Object.values(workbench.useAppStore.getState().recallCardIntents)).toEqual([held])
  await expect(checkRecallCard(card, held.operationId)).rejects.toThrow(status === 'committed' ? '原笔记已被移走或替换' : '未写入笔记')
  expect(workbench.useAppStore.getState().recallCardIntents).toEqual({})
  expect(files.get(path)).toContain('Unrelated')
  expect(api.files.writePublic).toHaveBeenCalledTimes(1)
  expect(api.files.createPublic).not.toHaveBeenCalled()
})

it('keeps the Note untouched on an unconfirmed Recall request and saves one card on retry', async () => {
  const page = catalog.pages['selected-note']!
  vi.mocked(workbench.persistRecallCardIntent).mockRejectedValueOnce(new Error('Desktop storage is busy'))
  await expect(saveRecallCard(card, page, date, null)).rejects.toThrow('阅读点已保留，笔记尚未写入，请稍后重试')
  expect(api.files.createPublic).not.toHaveBeenCalled()
  expect(api.files.writePublic).not.toHaveBeenCalled()
  expect(workbench.useAppStore.getState().recallCardIntents).toEqual({})
  const saved = await saveRecallCard(card, page, date, null)
  const graph = parseNotebookGraph(await originalObservation.graph(catalog, {}), {})
  expect(graph.recallCards).toEqual([{ source: { noteId: page.noteId, blockId: saved.blockId }, card }])
  expect(api.files.writePublic).toHaveBeenCalledTimes(1)
})

it('returns the confirmed card receipt even if clearing the local intent cannot be acknowledged', async () => {
  const persist = vi.mocked(workbench.persistRecallCardIntent).getMockImplementation()!
  vi.mocked(workbench.persistRecallCardIntent).mockImplementation(async (intent, settled) => {
    if (settled) throw new Error('Local metadata is busy')
    await persist(intent, settled)
  })
  const destination = await saveRecallCard(card, catalog.pages['selected-note']!, date, null)
  expect(destination.page.noteId).toBe('selected-note')
  const graph = parseNotebookGraph(await originalObservation.graph(catalog, {}), {})
  expect(graph.recallCards).toEqual([{ source: { noteId: destination.page.noteId, blockId: destination.blockId }, card }])
  expect(api.files.writePublic).toHaveBeenCalledTimes(1)
})

it('keeps overlapping requests for two destinations distinct', async () => {
  let release = () => {}
  const confirmFirst = new Promise<void>(resolve => { release = resolve })
  vi.mocked(api.files.writePublic).mockImplementationOnce(async input => {
    await confirmFirst
    return originalFiles.write(input)
  })
  const selected = catalog.pages['selected-note']!
  const first = saveRecallCard(card, selected, date)
  await vi.waitFor(() => expect(api.files.writePublic).toHaveBeenCalledTimes(1))
  expect(saveRecallCard(card, selected, date)).toBe(first)
  const originalIntent = Object.values(workbench.useAppStore.getState().recallCardIntents)[0]!
  expect(checkRecallCard(card, originalIntent.operationId)).toBe(first)
  const second = saveRecallCard(card, null, date)
  const secondResult = expect(second).rejects.toThrow('another Note is already in progress')
  release()
  await expect(first).resolves.toMatchObject({ page: { noteId: selected.noteId } })
  await secondResult
  expect(api.files.createPublic).not.toHaveBeenCalled()
  await expect(saveRecallCard(card, null, date)).resolves.toMatchObject({ page: { journalDay: recallDailyAddress(date).day } })
})

it('writes an explicitly selected nested Note using the original Zone-relative address', async () => {
  const nested = { ...workface, zoneId: 'journal-zone' }
  const nestedPath = 'journal/decisions.recall.md'
  workbench.useAppStore.setState(state => ({ spaceZoneBindings: { ...state.spaceZoneBindings, [nested.zoneId]: {
    spaceId, workspaceId: workspace.id, directoryPath: workspace.path + '/journal', relations: { [spaceId]: false }
  } } }))
  files.set(nestedPath, serializeNoteDocument(newNoteDocument('Decisions', 'decisions', 'existing-block', 'Decisions')))
  await api.notebooks.apply({ expectedRevision: catalog.revision, operationId: 'register-decisions',
    change: { kind: 'register', noteId: 'decisions', title: 'Decisions', resource: resource(nestedPath), workface: nested } })

  const saved = await saveRecallCard(card, catalog.pages.decisions!, date)
  expect(saved.page.resource.path).toBe(nestedPath)
  expect(api.files.readPublic).toHaveBeenCalledWith(expect.objectContaining({ zoneId: nested.zoneId, path: 'decisions.recall.md' }))
  const nestedNote = readNoteDocument(files.get(nestedPath)!)
  expect(nestedNote.status === 'valid' && recallCardBlocks(nestedNote.note.content)).toEqual([{ blockId: saved.blockId, card }])
  expect(files.get(path)).toBe(body)
  expect(files.has('journal/' + nestedPath)).toBe(false)
})

it('continues the same Daily after the original file and catalog entry move', async () => {
  const first = await saveRecallCard(card, null, date)
  const from = first.page.resource, to = resource('journal/renamed.recall.md')
  files.set(to.path, files.get(from.path)!)
  files.delete(from.path)
  await api.notebooks.apply({ expectedRevision: catalog.revision, operationId: 'move-daily',
    change: { kind: 'relocate', noteId: first.page.noteId, from, resource: to } })
  const second = await saveRecallCard({ ...card, id: 'another-reading-point' }, null, date)
  expect(second.page.noteId).toBe(first.page.noteId)
  expect(second.page.resource).toEqual(to)
  expect(api.files.createPublic).toHaveBeenCalledTimes(1)
  expect(files.has(from.path)).toBe(false)
  const moved = readNoteDocument(files.get(to.path)!)
  expect(moved.status === 'valid' && recallCardBlocks(moved.note.content)).toHaveLength(2)
})

it('joins the confirmed winner of simultaneous Daily creation and appends the card once', async () => {
  const slot = recallDailyAddress(date), winner = newRecallDailyNote(slot.day, 'other-client-note', 'winner-intro')
  vi.mocked(api.files.createPublic).mockImplementationOnce(async input => {
    await originalFiles.create({ ...input, content: serializeNoteDocument(winner) })
    return originalFiles.create(input)
  })
  const result = await saveRecallCard(card, null, date)
  expect(result.page).toMatchObject({ noteId: winner.noteId, journalDay: slot.day, resource: resource(slot.path) })
  expect(api.files.createPublic).toHaveBeenCalledTimes(1)
  expect(api.files.writePublic).toHaveBeenCalledTimes(1)
  const saved = readNoteDocument(files.get(slot.path)!)
  expect(saved.status === 'valid' && recallCardBlocks(saved.note.content)).toEqual([{ blockId: result.blockId, card }])
})

it('keeps a lost first capture bound to the minted Note ID as well as the card ID', async () => {
  const slot = recallDailyAddress(date)
  vi.mocked(api.files.createPublic).mockImplementationOnce(async input => {
    await originalFiles.create(input)
    throw new Error('The original reply was lost')
  })
  await expect(saveRecallCard(card, null, date)).rejects.toThrow('original reply was lost')
  const intent = Object.values(workbench.useAppStore.getState().recallCardIntents)[0]!
  const original = files.get(slot.path)!, header = readNoteDocument(original)
  expect(header).toMatchObject({ note: { noteId: intent.location.noteId, journalDay: slot.day } })
  files.set(slot.path, original.replace(JSON.stringify(intent.location.noteId), JSON.stringify('different-note')))
  await expect(checkRecallCard(card, intent.operationId)).rejects.toThrow('original Note identity')
  files.set(slot.path, original)
  await expect(checkRecallCard(card, intent.operationId)).resolves.toMatchObject({
    page: { noteId: intent.location.noteId, journalDay: slot.day }, blockId: intent.operationId
  })
  expect(api.files.createPublic).toHaveBeenCalledTimes(1)
  expect(api.files.writePublic).not.toHaveBeenCalled()
})

it('checks the same captured card at the confirmed migrated path without another write', async () => {
  const daily = registerTestDaily(0, 'Already saved in the original journal.')
  const to = catalog.pages[daily.noteId]!.resource
  const from = { ...to, path: to.path.replace(/\.recall\.md$/u, '.note.md') }
  expect(from.path).not.toBe(to.path)
  files.set(from.path, files.get(to.path)!)
  files.delete(to.path)
  await api.notebooks.apply({ expectedRevision: catalog.revision, operationId: 'fixture-old-daily',
    change: { kind: 'relocate', noteId: daily.noteId, from: to, resource: from } })
  vi.mocked(api.files.writePublic).mockImplementationOnce(async input => {
    await originalFiles.write(input)
    throw new Error('The original reply was lost')
  })
  await expect(saveRecallCard(card, catalog.pages[daily.noteId]!)).rejects.toThrow('original reply was lost')
  const intent = Object.values(workbench.useAppStore.getState().recallCardIntents)[0]!
  const savedBody = files.get(from.path)!
  files.set(to.path, savedBody)
  files.delete(from.path)
  await api.notebooks.apply({ expectedRevision: catalog.revision, operationId: 'fixture-rename-daily',
    change: { kind: 'relocate', noteId: daily.noteId, from, resource: to } })
  await workbench.applyNotesStorageSnapshot({ directory: to.workspacePath, catalogPath: to.workspacePath + '/notebooks.json',
    resourceChanges: [{ noteId: daily.noteId, from, to }], directoryChanges: [], operation: null,
    coverage: { resourceChanges: 'retained-committed-operations', directoryChanges: 'retained-committed-operations', conversionIssues: 'latest-directory-observation' } })
  const eventId = intent.writeAttempt!
  const history = vi.spyOn(api.files, 'historyPublic').mockImplementation(async input =>
    captureHistory(input, 'committed', serializeNoteDocument(daily.note), savedBody, from))
  await expect(checkRecallCard(card, intent.operationId)).resolves.toMatchObject({ page: { noteId: daily.noteId, resource: to }, blockId: intent.operationId })
  expect(history).toHaveBeenCalledWith(expect.objectContaining({ path: to.path, eventId }))
  expect(api.files.writePublic).toHaveBeenCalledTimes(1)
})

it('holds an ambiguous journal day while each original Note remains available for explicit capture', async () => {
  const first = registerTestDaily(0, 'One journal original.')
  const secondId = 'another-journal', secondPath = 'another-journal.recall.md'
  const second = newRecallDailyNote(first.day, secondId, 'another-intro')
  files.set(secondPath, serializeNoteDocument(second))
  await api.notebooks.apply({ expectedRevision: catalog.revision, operationId: 'register-competing-journal',
    change: { kind: 'register', noteId: secondId, journalDay: first.day, title: 'Another journal', resource: resource(secondPath), workface } })
  await expect(saveRecallCard(card, null, date)).rejects.toThrow('Several Notes claim this journal day')
  await expect(createRecallDaily(date)).rejects.toThrow('Several Notes claim this journal day')
  expect(api.files.createPublic).not.toHaveBeenCalled()
  expect(api.files.writePublic).not.toHaveBeenCalled()
  await expect(saveRecallCard(card, catalog.pages[secondId]!, date)).resolves.toMatchObject({ page: { noteId: secondId } })
  expect(files.get(first.path)).toBe(serializeNoteDocument(first.note))
})

it('continues an existing date-ID Daily without rekeying its saved file or withholding it after rename', async () => {
  const { day } = recallDailyAddress(date)
  const noteId = 'daily-' + day, relocated = 'journal/original-day.recall.md', title = 'A renamed older journal'
  files.set(relocated, serializeNoteDocument(newNoteDocument('Original journal', noteId, 'original-intro', title)))
  await api.notebooks.apply({ expectedRevision: catalog.revision, operationId: 'register-legacy-journal',
    change: { kind: 'register', noteId, title, resource: resource(relocated), workface } })
  await expect(createRecallDaily(date)).resolves.toMatchObject({ noteId, title })
  await expect(saveRecallCard(card, null, date)).resolves.toMatchObject({ page: { noteId, resource: resource(relocated) } })
  expect(api.files.createPublic).not.toHaveBeenCalled()
})

it('permits choosing another destination after the first Note cannot be read', async () => {
  files.delete(path)
  await expect(saveRecallCard(card, catalog.pages['selected-note']!, date)).rejects.toThrow('cannot be read')
  expect(workbench.persistRecallCardIntent).not.toHaveBeenCalled()
  expect(api.files.writePublic).not.toHaveBeenCalled()
  const saved = await saveRecallCard(card, null, date)
  expect(saved.page.resource.path).not.toBe(path)
  expect(files.has(path)).toBe(false)
})

it('permits choosing another destination after a confirmed revision conflict', async () => {
  const edited = body + '\nIndependent edit\n'
  vi.mocked(api.files.writePublic).mockImplementationOnce(input => {
    files.set(path, edited)
    return originalFiles.write(input)
  })
  await expect(saveRecallCard(card, catalog.pages['selected-note']!, date)).rejects.toThrow('destination changed')
  expect(workbench.useAppStore.getState().recallCardIntents).toEqual({})
  const saved = await saveRecallCard(card, null, date)
  expect(saved.page.resource.path).not.toBe(path)
  expect(files.get(path)).toBe(edited)
})

it('renders a full hand-written card from a closed Note when another Note references it', async () => {
  const supportingPath = 'supporting.recall.md', destinationId = 'supporting-note'
  const target = { noteId: destinationId, blockId: 'evidence-card' }
  const supporting = [
    '---', 'schema: agentmux.note.md.v1', 'note-id: "' + destinationId + '"', 'title: "Evidence"', '---',
    '', 'Outside the card.', '', ':::card{#evidence-card}', '', '## Findings', '',
    '- One verified claim.', '', '```text', 'Evidence content', '```', '', ':::', ''
  ].join('\n')
  files.set(supportingPath, supporting)
  catalog = applyNotebookChange(catalog, { expectedRevision: catalog.revision, operationId: 'register-evidence',
    change: { kind: 'register', noteId: destinationId, title: 'Evidence', resource: resource(supportingPath) } }, actor, date.getTime())
  useNotebookLibrary.setState({ state: catalog })

  const note = newNoteDocument('Original file.', 'selected-note', 'source-block', 'Research note')
  note.content.content!.push({ type: 'blockReference', attrs: { blockId: 'reference', referenceId: 'to-evidence', target, mode: 'reference' } })
  const content = serializeNoteDocument(note), document = { path, content, revision: revision(content) }
  const knowledge = noteKnowledge([{ location: { workspaceId: workspace.id, path }, document }])
  const read = vi.spyOn(api.notebooks, 'content').mockImplementation(noteId => originalObservation.content(catalog, noteId))
  const open = vi.fn()
  await display(<NoteFileView document={document} resource={resource(path)} knowledge={knowledge}
    onChange={() => {}} onSave={() => {}} onOpen={open} />)
  const preview = container!.querySelector('.note-reference [data-note-card]')
  expect(preview).not.toBeNull()
  expect(preview!.querySelector('h2')?.textContent).toBe('Findings')
  expect(preview!.querySelector('li')?.textContent).toBe('One verified claim.')
  expect(preview!.querySelector('pre')?.textContent).toBe('Evidence content')
  expect(preview!.textContent).not.toContain('Outside the card.')
  expect(read).toHaveBeenCalledExactlyOnceWith(destinationId, { signal: expect.any(AbortSignal) })
  await act(async () => container!.querySelector<HTMLButtonElement>('.note-reference__source button')!.click())
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ location: { workspaceId: workspace.id, path: supportingPath } }), target.blockId)
})

it('keeps identical Reading Point labels or IDs distinct across original conversations', async () => {
  const destination = catalog.pages['selected-note']!
  const first = await saveRecallCard(card, destination, date)
  const other = { ...card, reference: { ...card.reference, agentSessionId: 'another-agent-session' } }
  const second = await saveRecallCard(other, destination, date)
  expect(second.blockId).not.toBe(first.blockId)
  expect((await saveRecallCard(other, destination, date)).blockId).toBe(second.blockId)
  expect(api.files.writePublic).toHaveBeenCalledTimes(2)
  const graph = await originalObservation.graph(catalog, {})
  expect(graph.recallCards).toEqual([
    { source: { noteId: destination.noteId, blockId: first.blockId }, card },
    { source: { noteId: destination.noteId, blockId: second.blockId }, card: other }
  ])
})

it('keeps the Reading Point connected to its original card in a confirmed shared file', async () => {
  const note = { ...newNoteDocument('Original reading.', 'shared-evidence', 'intro'), kind: 'shared-block' as const }
  const sharedPath = 'shared-evidence.recall.md'
  note.content.content!.push(recallCardNoteBlock(card, 'shared-card', [{ type: 'paragraph', content: [{ type: 'text', text: 'Card content moved with its identity.' }] }]))
  const content = serializeNoteDocument(note)
  const observation = { noteId: note.noteId, actualNoteId: note.noteId, status: 'read' as const, kind: 'shared-block' as const,
    fileIdentity: 'confirmed' as const, resource: resource(sharedPath), blockIds: ['intro', 'shared-card'], revision: revision(content) }
  const graph = await originalObservation.graph(catalog, {})
  graph.observations.push(observation)
  graph.recallCards = [{ source: { noteId: note.noteId, blockId: 'shared-card' }, card }]
  const backlinks = recallBacklinks({ catalog, graph }, { hostId: card.routeHostId, agentSessionId: card.reference.agentSessionId })
  const read = vi.spyOn(api.notebooks, 'content').mockResolvedValue({ ...observation, content })
  await display(<ConversationRecallCard card={card} backlinks={backlinks} />)
  expect(container!.querySelector('.recall-knowledge-card')?.textContent).toContain('Card content moved with its identity.')
  expect(container!.querySelector('.recall-knowledge-card__reference')?.textContent).toBe('Shared Note')
  expect(read).toHaveBeenCalledExactlyOnceWith(note.noteId, { signal: expect.any(AbortSignal) })
})

it('copies exact Note and saved card URLs from their Recall controls', async () => {
  const saved = await saveRecallCard(card, catalog.pages['selected-note']!, date)
  const clipboard = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const library = { libraryId: 'original-library', state: catalog }
  vi.spyOn(api.notebooks, 'readLibrary').mockResolvedValue(library)
  vi.spyOn(api.notebooks, 'content').mockImplementation((noteId, options) => observeNotebookLibraryContent(library, originalObservation, noteId, options))
  const page = saved.page
  await display(<NotebookDirectoryContextMenu pages={[page]}><div><button data-note-id={page.noteId}>Research Note</button></div></NotebookDirectoryContextMenu>)
  const trigger = container!.querySelector('button')!
  await act(async () => trigger.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))
  const menu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(row => row.textContent === 'Copy Note link')
  expect(menu).toBeDefined()
  await act(async () => menu!.click())
  expect(clipboard).toHaveBeenLastCalledWith('amux://recall/' + page.noteId + '?library=original-library')

  const actual = read(path)
  if (actual.status !== 'read') throw new Error('Fixture Note is unavailable')
  await display(<NoteFileView document={actual.document} resource={page.resource} knowledge={noteKnowledge([])}
    onChange={() => {}} onSave={() => {}} onOpen={() => {}} />)
  const copy = container!.querySelector<HTMLButtonElement>('[aria-label="Copy card link"]')
  expect(copy?.closest('[data-note-card]')).toBeTruthy()
  await act(async () => copy!.click())
  expect(clipboard).toHaveBeenLastCalledWith('amux://recall/' + page.noteId + '/block/' + saved.blockId + '?library=original-library')
  expect(copy?.getAttribute('aria-label')).toBe('Card link copied')
  const blockCopy = container!.querySelector<HTMLButtonElement>('[aria-label="Copy block link"]')!
  expect(blockCopy.disabled).toBe(false)
  await act(async () => blockCopy.click())
  expect(clipboard).toHaveBeenLastCalledWith('amux://recall/' + page.noteId + '/block/source-block?library=original-library')
  expect(blockCopy.getAttribute('aria-label')).toBe('Block link copied')
  expect(api.files.writePublic).toHaveBeenCalledTimes(1)
})

it('opens the copied Recall link through Desktop and reveals the exact saved block after a file move', async () => {
  const renamedPath = 'moved.recall.md'
  const note = newNoteDocument('Ordinary note text.', 'selected-note', 'intro', 'Reading Note')
  note.content.content!.push({ type: 'noteCard', attrs: { blockId: 'my-card' }, content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'This exact card.' }] }
  ] })
  files.set(renamedPath, serializeNoteDocument(note))
  const page = catalog.pages[note.noteId]!
  catalog = { ...catalog, pages: { ...catalog.pages, [note.noteId]: { ...page, title: 'Renamed Note', resource: resource(renamedPath) } } }
  let library = { libraryId: 'different-device-library', state: catalog }
  const originalContent = vi.spyOn(originalObservation, 'content')
  const catalogRead = vi.spyOn(api.notebooks, 'readLibrary').mockImplementation(async () => library)
  vi.spyOn(api.notebooks, 'content').mockImplementation((noteId, options) => observeNotebookLibraryContent(library, originalObservation, noteId, options))
  vi.spyOn(api.files, 'read').mockImplementation(async (_, requested) => read(requested))
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 200))
  const clipboardOpen = { currentCapsuleAddress: vi.fn() }
  const owner = installDesktopPresentationOwner(() => ({ loading: false, floating: null, overlays: { settings: false, quickSwitcher: false } }))
  const state = workbench.useAppStore.getState()
  const navigation = { displayWorkspaceId: workspace.id, regionId: 'recall-file', tabId: 'recall-tab', groupId: 'notes-group' }
  let verified = false
  const openFile: typeof state.openFile = async (requested, _, reveal) => {
    expect(requested).toBe(renamedPath)
    const selection = workbench.useAppStore.getState().recallZoneSelection!
    workbench.useAppStore.setState({ recallZoneSelection: { ...selection, active: navigation } })
    const stored = read(requested)
    if (stored.status !== 'read') return false
    await display(<main data-desktop-surface="recall"><section data-knowledge-surface="recall"><div data-workbench-region-id={navigation.regionId}>
      <NoteFileView document={stored.document} resource={resource(requested)} knowledge={noteKnowledge([])}
        {...(reveal?.noteBlock ? { revealBlock: reveal.noteBlock } : {})}
        onRevealed={() => { verified = true }} onChange={() => {}} onSave={() => {}} onOpen={() => {}} />
    </div></section></main>)
    return true
  }
  workbench.useAppStore.setState({ loading: false, mainSurface: 'board', recallNotebookId: null, recallNoteId: null, recallZoneSelection: null, openFile,
    setMainSurface: mainSurface => workbench.useAppStore.setState({ mainSurface }),
    setRecallNotebook: (recallNotebookId, recallNoteId) => workbench.useAppStore.setState({ recallNotebookId, recallNoteId: recallNoteId ?? null }),
    setRecallZoneSelection: recallZoneSelection => workbench.useAppStore.setState({ recallZoneSelection }),
    prepareWorkbenchLayout: () => createWorkspaceLayout('notes-group', []) })
  try {
    const ingress = new SpatialLinkIngress()
    const execute = vi.fn(async (request: AgentMuxControlRequest, signal: AbortSignal) => {
      const response = await workbench.useAppStore.getState().executeControl(request, signal)
      const { operation, ...result } = response
      parseAgentMuxControlReceipt({ schemaVersion: 5, requestId: request.requestId, ok: true, operation, result })
      return response
    })
    ingress.ready(execute, vi.fn())
    const cardLink = 'amux://recall/selected-note/block/my-card?library=original-library'
    const wrongLibrary = await openDesktopObjectLink(ingress, clipboardOpen, cardLink).catch(error => error)
    expect(originalContent).not.toHaveBeenCalled()
    expect(wrongLibrary).toEqual(expect.objectContaining({ message: expect.stringMatching(/linked Notes library/u) }))
    await expect(openDesktopObjectLink(ingress, clipboardOpen, 'amux://recall/card/selected-note/my-card')).rejects.toThrow(/older Recall link/u)
    expect(originalContent).not.toHaveBeenCalled()
    expect(workbench.useAppStore.getState().mainSurface).toBe('board')
    library = { ...library, libraryId: 'original-library' }
    catalogRead.mockResolvedValueOnce({ ...library, libraryId: 'different-device-library' })
    await expect(openDesktopObjectLink(ingress, clipboardOpen, cardLink)).rejects.toThrow(/selected Notes library changed/u)
    expect(workbench.useAppStore.getState().mainSurface).toBe('board')
    await expect(openDesktopObjectLink(ingress, clipboardOpen, cardLink)).resolves.toBeUndefined()
    expect(verified).toBe(true)
    expect(container!.querySelector('[data-recall-revealed-block="my-card"]')).toBeTruthy()
    await expect(openDesktopObjectLink(ingress, clipboardOpen, 'amux://recall/selected-note/block/intro?library=original-library')).resolves.toBeUndefined()
    expect(container!.querySelector('[data-recall-revealed-block="intro"]')).toBeTruthy()
    const before = workbench.useAppStore.getState().recallZoneSelection
    await expect(openDesktopObjectLink(ingress, clipboardOpen, 'amux://recall/selected-note/block/missing?library=original-library')).rejects.toThrow(/no block/u)
    expect(workbench.useAppStore.getState().recallZoneSelection).toBe(before)
    await expect(openDesktopObjectLink(ingress, clipboardOpen, 'amux://recall/selected-note?library=original-library')).resolves.toBeUndefined()
    expect(execute.mock.calls.at(-1)?.[0]).toMatchObject({ target: { kind: 'recall', libraryId: 'original-library', noteId: 'selected-note' } })
    expect(await execute.mock.results.at(-1)?.value).toMatchObject({ presentation: { recall: { libraryId: 'original-library', noteId: 'selected-note' } } })
  } finally {
    owner()
    await display(null)
    workbench.useAppStore.setState(state, true)
  }
})

it('opens a Markdown Recall link from a Note through the desktop object-link adapter', async () => {
  const uri = 'amux://recall/selected-note?library=original-library'
  const note = newNoteDocument('See the original Note', 'selected-note', 'source-block', 'Research Note')
  note.content.content![0]!.content![0]!.marks = [{ type: 'link', attrs: { href: uri } }]
  const content = serializeNoteDocument(note)
  const open = vi.spyOn(api.ui, 'openObjectLink').mockResolvedValue(undefined)
  await display(<NoteFileView document={{ path, content, revision: revision(content) }} resource={resource(path)} knowledge={noteKnowledge([])}
    onChange={() => {}} onSave={() => {}} onOpen={() => {}} />)
  const anchor = container!.querySelector(`a[href="${uri}"]`)
  expect(anchor).toBeTruthy()
  await act(async () => anchor!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })))
  expect(open).toHaveBeenCalledExactlyOnceWith(uri, undefined)
})
