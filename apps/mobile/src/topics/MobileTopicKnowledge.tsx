import { MobileNotice } from '../notices/MobileNotice'
import { mintObjectId } from '@agentmux/core/object-id'
import { ComposerTextarea, TextInput } from '@agentmux/client-ui/input'
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { parseTopicKnowledgeResource, sameTopicKnowledgeResource, type TopicKnowledge, type TopicKnowledgeDocument, type TopicKnowledgeItem,
  type TopicKnowledgeResource, type TopicKnowledgeSource } from '@agentmux/core/control'
import { AgentMarkdown, type OpenHttpLink } from '@agentmux/client-ui/components/AgentMarkdown'
import { useMarkdownCopyText } from '@agentmux/client-ui/platform'
import { getDeviceWorkface } from '../recovery/device-workface'
import { mobileKnowledgeDraftKey, sameMobileKnowledgeDraftScope, type MobileKnowledgeDraft, type MobileKnowledgeDraftScope } from '../recovery/knowledge-drafts'
import { knowledgePosition, sameKnowledgeTarget, type KnowledgeTarget, type TopicsNavigationController } from './topics-navigation'
import { MobileWorkfaceFrame, MobileWorkfacePane } from '../layout/MobileWorkfaceFrame'
import { workfacePanes } from '../layout/workface-presentation'
import { useKnowledgeDraft, type KnowledgeSourceChoice, type MobileKnowledgeEditTarget } from './useKnowledgeDraft'
import { useContentCopyAction } from '@agentmux/client-ui/use-content-copy-action'
import { Notice, NoticeDetails } from '@agentmux/client-ui/components/Notice'
import { readTopicsSource, type TopicsRpc } from './topics-source'
import './knowledge-actions.css'

export type MobileTopicKnowledgeProps = { rpc: TopicsRpc; navigation: TopicsNavigationController; scopeTopicId: string | null; title: string; visible?: boolean;
  wide?: boolean; client?: AgentMuxHostedClient | null; connected?: boolean;
  openSource(source: TopicKnowledgeSource): void | Promise<void>; openHttpLink?: OpenHttpLink; sourceTopicTitle?(hostId: string, zoneId: string, topicId: string): string | undefined }
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
const certaintyLabels = { fact: '事实', inference: '推断', proposal: '提案', decision: '决定' }
type BodyResult = KnowledgeTarget & (
  { state: 'ready'; entry: TopicKnowledge } |
  { state: 'failed'; message: string }
)
type KnowledgeEditorControl = {
  retainedDraft(): { title: string } | null
  canReplace(): Promise<boolean>
}
function sourceLabel(source: TopicKnowledgeSource): string {
  return source.kind === 'url' ? source.url : source.kind === 'file' ? source.path
    : ({ topic: '讨论', note: '笔记 / 块', notebook: '笔记本', survey: '研究', space: '工作面' } as const)[source.kind]
}
/** Retained data/editor owners consume one canonical navigation position. */
export function MobileTopicKnowledge({ rpc, navigation, scopeTopicId, title, openSource, openHttpLink, sourceTopicTitle, client = null, connected,
  visible = true, wide = false }: MobileTopicKnowledgeProps) {
  const { state, send, observe } = navigation
  const position = knowledgePosition(state, scopeTopicId)
  const currentPosition = useRef(position); currentPosition.current = position
  const topicId = scopeTopicId ?? undefined
  const { query, search, reading: selection, editor } = position
  const editorVisible = position.view === 'edit'
  const source = state.sources.at(-1)?.value.source
  const sourceActive = Boolean(source && source.kind !== 'topic')
  const actionsVisible = visible && !sourceActive
  const viewFence = useRef({ visible: actionsVisible })
  if (viewFence.current.visible !== actionsVisible) viewFence.current = { visible: actionsVisible }
  const device = getDeviceWorkface()
  const connectionSource = connected === false ? null : readTopicsSource(client, device)
  const runtimeId = connectionSource?.scope.runtimeId, origin = connectionSource?.scope.origin
  const deviceHostId = connectionSource?.scope.deviceHostId, ownerInstanceId = connectionSource?.ownerInstanceId
  const [listing, setListing] = useState<{ rpc: TopicsRpc; topicId: string | undefined; search: string; documents: TopicKnowledgeDocument[]; entries: TopicKnowledgeItem[]; resources: Map<string, TopicKnowledgeResource>; sourceScope?: MobileKnowledgeDraftScope } | null>(null)
  const currentListing = (topicId || search) && listing?.rpc === rpc && listing.topicId === topicId
    && (!listing.sourceScope || connectionSource && sameMobileKnowledgeDraftScope(listing.sourceScope, connectionSource.scope)) ? listing : null
  const entries = currentListing?.entries ?? []
  const documents = currentListing?.documents ?? []
  const previousSearch = currentListing && currentListing.search !== search
  const listingResources = currentListing?.resources
  const [body, setBody] = useState<BodyResult | null>(null)
  const readResult = sameKnowledgeTarget(body, selection) ? body : null
  const selected = readResult?.state === 'ready' ? readResult.entry : null
  const selectedScope = selection?.sourceScope
  const readingSourceIssue = !selection ? ''
    : !selectedScope || !selection.expectedResource ? '原知识来源还没确认。请返回知识列表，从原来源选择具名条目。'
    : connectionSource && !sameMobileKnowledgeDraftScope(selectedScope, connectionSource.scope)
      ? selected
        ? `当前连接与原 Mac 不同。下方保留已读正文。打开来源请连回原 Mac（${selectedScope.origin}）。`
        : `当前连接与原 Mac 不同。请连回原来源（${selectedScope.origin}）查看正文。`
      : selected && !connectionSource ? `还没确认原 Mac 的连接。保留已读正文，请连回原来源（${selectedScope.origin}）。` : ''
  const explicitListing = useRef(false)
  const refreshDirectory = () => { explicitListing.current = true; setRefresh(value => value + 1) }
  const [directoryIssue, setDirectoryIssue] = useState<{ rpc: TopicsRpc; search: string; message: string } | null>(null), [loading, setLoading] = useState(false), [refresh, setRefresh] = useState(0)
  const [readAttempt, setReadAttempt] = useState(0), [sourceIssue, setSourceIssue] = useState(''), [editIssue, setEditIssue] = useState('')
  const editorControl = useRef<KnowledgeEditorControl>(null)
  const retainedDraft = editor ? editorControl.current?.retainedDraft() : null
  const selectionIsEditor = sameKnowledgeTarget(selection, editor)
  const storedDraft = useMemo(() => {
    if (!selection || editorVisible) return undefined
    return device.snapshot().record.knowledgeDrafts?.find(draft => sameKnowledgeTarget(selection, { ...draft, sourceScope: draft.scope }))
  }, [device, selection, editorVisible, editor?.draftKey])
  // These are original business data, not another navigation position. The same editor
  // retains its entry/CAS baseline while a different knowledge entry is being read.
  const editorData = useRef<{ token: number; entry?: TopicKnowledge } | null>(null)
  const sourceTopicId = editor?.topicId ?? topicId
  const [offer, setOffer] = useState<{ rpc: TopicsRpc; client: AgentMuxHostedClient | null; choice: KnowledgeSourceChoice } | null>(null)
  const existingResource = editor?.expectedResource ?? (sourceTopicId ? listingResources?.get(sourceTopicId) : undefined)
  useEffect(() => {
    if (!sourceTopicId || !actionsVisible || connected === false || editor?.expectedResource || !editor && (!currentListing || currentListing.entries.length > 0 || existingResource)) return
    const owner = getDeviceWorkface(), recordId = owner.recordIdentity(), original = readTopicsSource(client, owner)
    if (!original || editor?.sourceScope && !sameMobileKnowledgeDraftScope(editor.sourceScope, original.scope)) return
    let live = true
    void Promise.all([rpc('topic.inspect', { topicId: sourceTopicId }), rpc('app.snapshot', { include: ['workspaces'] })]).then(([result, snapshot]) => {
      const topic = result.topic, current = readTopicsSource(client, owner)
      if (!live || !current || current.ownerInstanceId !== original.ownerInstanceId || owner.recordIdentity() !== recordId
        || !sameMobileKnowledgeDraftScope(original.scope, current.scope) || !topic || topic.readError || topic.topicId !== sourceTopicId) return
      const workspaces = snapshot.workspaces.filter(workspace => workspace.workspaceId === topic.workspaceId && workspace.hostId === topic.hostId)
      if (workspaces.length !== 1) return
      setOffer({ rpc, client, choice: { topicId: topic.topicId, title: topic.title, ...original, resource: parseTopicKnowledgeResource({
        hostId: topic.hostId, workspaceId: workspaces[0]!.workspaceId, workspacePath: workspaces[0]!.path,
        zoneId: topic.zoneId, zonePath: topic.directoryPath
      }) } })
    }).catch(() => { /* An observation failure keeps the local editor and copy available. */ })
    return () => { live = false }
  }, [actionsVisible, client, connected, editor, existingResource, currentListing, rpc, sourceTopicId])
  const sourceChoice = offer?.rpc === rpc && offer.client === client && offer.choice.topicId === sourceTopicId
    && connectionSource && sameMobileKnowledgeDraftScope(offer.choice.scope, connectionSource.scope)
    && (!editor?.sourceScope || sameMobileKnowledgeDraftScope(editor.sourceScope, offer.choice.scope)) ? offer.choice : undefined
  if (editor && editorData.current?.token !== editor.token) editorData.current = { token: editor.token,
    ...(selected && sameKnowledgeTarget(editor, readResult) ? { entry: selected } : {}) }
  if (editor && selected && sameKnowledgeTarget(editor, readResult))
    editorData.current = { token: editor.token, entry: selected }
  const edit: MobileKnowledgeEditTarget | null = editor ? { topicId: editor.topicId, entryId: editor.entryId,
    ...(editor.draftKey ? { draftKey: editor.draftKey } : {}), ...(editor.isNew ? { isNew: true } : {}),
    ...(editor.expectedResource ? { expectedResource: editor.expectedResource } : {}),
    ...(editorData.current?.entry ? { entry: editorData.current.entry } : {}), scope: editor.sourceScope ?? null } : null
  const editorKey = editor?.mountKey
  const panes = workfacePanes({ active: visible, split: wide && !sourceActive, hasSelection: !sourceActive && Boolean(selection || editorVisible) })
  const directoryVisible = panes.navigation.observed
  const readingVisible = panes.content.observed
  const readIntent = useRef(0), latestClient = useRef(client), latestConnection = useRef(connected)
  latestClient.current = client; latestConnection.current = connected
  const backToReading = useCallback(() => send({ type: 'knowledge-back', scope: scopeTopicId, to: 'read' }), [send, scopeTopicId])
  const backToList = useCallback(() => { readIntent.current += 1; send({ type: 'knowledge-back', scope: scopeTopicId, to: 'list' }) }, [send, scopeTopicId])
  useEffect(() => {
    if (!topicId && !search) { setListing(null); setDirectoryIssue(null); setLoading(false); return }
    if (!directoryVisible || editorVisible && !explicitListing.current || connected === false) return
    explicitListing.current = false
    let live = true; setLoading(true)
    const recordId = device.recordIdentity(), source = readTopicsSource(client, device)
    const fence = source ? { runtimeId: source.scope.runtimeId, ownerInstanceId: source.ownerInstanceId } : undefined
    const request = search ? rpc('topic.knowledge.search', { ...(topicId ? { topicId } : {}), query: search, includeEntryResources: true }, undefined, fence)
      : rpc('topic.knowledge.ls', { topicId: topicId!, includeEntryResources: true }, undefined, fence)
    void request.then(result => {
      if (!live || latestConnection.current === false || latestClient.current !== client || device.recordIdentity() !== recordId) return
      const current = readTopicsSource(client, device)
      if (source && (!current || current.ownerInstanceId !== source.ownerInstanceId || !sameMobileKnowledgeDraftScope(current.scope, source.scope))) return
      setListing({ rpc, topicId, search, documents: result.documents, entries: result.entries, resources: new Map(result.entryResources?.map(value => [value.topicId, value.resource])),
        ...(source ? { sourceScope: source.scope } : {}) })
      setDirectoryIssue({ rpc, search, message: result.unavailable.map(value => `${value.message} ${value.recovery}`).join('\n') })
    }).catch(error => { if (live && latestConnection.current !== false) setDirectoryIssue({ rpc, search, message: `知识目录读取失败：${errorText(error)}。可以刷新。` }) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [rpc, topicId, search, refresh, directoryVisible, editorVisible, connected, client, device, runtimeId, origin, deviceHostId, ownerInstanceId])
  useEffect(() => {
    if (!readingVisible || editorVisible || connected === false || !selection || selected) return
    const owner = getDeviceWorkface(), recordId = owner.recordIdentity()
    const token = ++readIntent.current, originalClient = client, source = readTopicsSource(client, owner)
    const { topicId, entryId, expectedResource, sourceScope } = selection
    const fail = (message: string) => setBody({ ...selection, state: 'failed', message })
    if (!expectedResource || !sourceScope) return
    if (!source) { fail('还没确认原 Mac 的连接。连回原 Mac 后可重读正文。'); return }
    if (!sameMobileKnowledgeDraftScope(sourceScope, source.scope)) return
    let live = true
    const valid = () => {
      if (!live || latestConnection.current === false || token !== readIntent.current || latestClient.current !== originalClient) return false
      const now = readTopicsSource(latestClient.current, owner)
      if (owner.recordIdentity() === recordId && now && sameMobileKnowledgeDraftScope(source.scope, now.scope)
        && source.ownerInstanceId === now.ownerInstanceId) return true
      fail('正文所属的 Mac 或设备记录已变化。请重读正文。')
      return false
    }
    void rpc('topic.knowledge.read', { topicId, entryId, expectedResource }, undefined, {
      runtimeId: sourceScope.runtimeId, ownerInstanceId: source.ownerInstanceId
    }).then(result => {
      if (!valid()) return
      if (!result.resource || !sameTopicKnowledgeResource(expectedResource, result.resource)) {
        fail('正文读取失败：回执没有确认原 Topic 来源。'); return
      }
      if (!result.entry || result.entry.topicId !== selection.topicId || result.entry.entryId !== selection.entryId) {
        fail('没有读到这条知识的正文。'); return
      }
      setBody({ ...selection, state: 'ready', entry: result.entry })
    }).catch(error => { if (valid()) fail(`正文读取失败：${errorText(error)}`) })
    return () => { live = false; readIntent.current += 1 }
  }, [readingVisible, editorVisible, rpc, selection, selected, client, readAttempt, connected, runtimeId, origin, deviceHostId, ownerInstanceId])
  useEffect(() => () => { readIntent.current += 1 }, [])
  function listedTarget(entry: TopicKnowledgeItem): KnowledgeTarget {
    const expectedResource = listingResources?.get(entry.topicId), sourceScope = currentListing?.sourceScope
    return { topicId: entry.topicId, entryId: entry.entryId,
      ...(expectedResource ? { expectedResource } : {}), ...(sourceScope ? { sourceScope } : {}) }
  }
  const latestListing = useRef(currentListing); latestListing.current = currentListing
  const [documentStatus, setDocumentStatus] = useState<{ document: TopicKnowledgeDocument; position: typeof position; message: string } | null>(null)
  async function openDocument(original: TopicKnowledgeDocument) {
    const listing = currentListing, position = currentPosition.current, view = viewFence.current
    const token = ++readIntent.current, source = readTopicsSource(client, device)
    if (!source || !listing?.sourceScope || !sameMobileKnowledgeDraftScope(source.scope, listing.sourceScope)) {
      setDocumentStatus({ document: original, position, message: '请连回原 Mac，再打开这份文件。' })
      return
    }
    const current = () => token === readIntent.current && latestListing.current === listing &&
      viewFence.current === view && currentPosition.current === position && latestClient.current === client
    setDocumentStatus({ document: original, position, message: '正在打开原文件…' })
    try {
      const { zoneId, path, expectedResource } = original.target
      const target = { zoneId, path, expectedResource }
      const result = await rpc('file.read', original.target, undefined, { runtimeId: source.scope.runtimeId, ownerInstanceId: source.ownerInstanceId })
      if (!current()) return
      const now = readTopicsSource(client, device)
      if (!now || now.ownerInstanceId !== source.ownerInstanceId || !sameMobileKnowledgeDraftScope(source.scope, now.scope)) {
        setDocumentStatus({ document: original, position, message: '原连接已变化，请连回原 Mac 重试。' }); return
      }
      const resource = result.resource
      if (result.result.status !== 'read' || !resource) {
        const reason = result.result.status === 'error' || result.result.status === 'unknown' ? result.result.message
          : result.result.status === 'deleted' ? '文件已不存在。' : '还没读到原文件。'
        setDocumentStatus({ document: original, position, message: reason }); return
      }
      setDocumentStatus(null)
      send({ type: 'source-open', source: { kind: 'file', hostId: resource.hostId, path: resource.zonePath.replace(/[/]+$/u, '') + '/' + path },
        content: { kind: 'file', trail: [{ target, resource }] } })
    } catch (error) {
      if (current()) setDocumentStatus({ document: original, position, message: '打开文件失败：' + errorText(error) + '。可以重试。' })
    }
  }
  function read(entry: TopicKnowledgeItem) {
    readIntent.current += 1; setBody(null); setSourceIssue(''); setEditIssue('')
    send({ type: 'knowledge-read', scope: scopeTopicId, target: listedTarget(entry) })
  }
  function retryBody() {
    readIntent.current += 1; setBody(null); setReadAttempt(value => value + 1)
  }
  function resumeEditor() {
    if (editor) {
      setEditIssue('')
      send({ type: 'knowledge-edit', scope: scopeTopicId, target: editor, mountKey: editor.mountKey })
    }
  }
  async function startEdit(entry?: TopicKnowledge, draft?: MobileKnowledgeDraft) {
    const id = draft?.topicId ?? entry?.topicId ?? topicId
    if (!id) return
    const entryId = draft?.entryId ?? entry?.entryId ?? mintObjectId()
    setEditIssue('')
    const owner = getDeviceWorkface(), recordId = owner.recordIdentity(), intent = readIntent.current
    const originalView = viewFence.current
    if (editor && editorControl.current) {
      const ready = await editorControl.current.canReplace()
      const current = currentPosition.current
      if (current.editor?.token !== editor.token || current.view !== position.view || current.reading !== selection
        || latestClient.current !== client || owner.recordIdentity() !== recordId || readIntent.current !== intent
        || viewFence.current !== originalView || !originalView.visible) return
      if (!ready) {
        setEditIssue('原草稿还没确认保全。请返回原草稿，核对设备上的保存状态。')
        return
      }
    }
    const source = readTopicsSource(client, owner)
    const originalScope = draft?.scope ?? (entry ? selectedScope : source?.scope ?? null)
    const expectedResource = draft ? draft.expectedResource : entry ? selection?.expectedResource : listingResources?.get(id)
      ?? (sourceChoice?.topicId === id && source && sameMobileKnowledgeDraftScope(source.scope, sourceChoice.scope) ? sourceChoice.resource : undefined)
    const targetKey = originalScope ? mobileKnowledgeDraftKey(id, entryId, originalScope, expectedResource) : `${id}:${entryId}`
    const mountKey = entry && !draft ? `${targetKey}:${entry.revision}` : targetKey
    send({ type: 'knowledge-edit', scope: scopeTopicId, target: { topicId: id, entryId, ...(expectedResource ? { expectedResource } : {}),
      ...(originalScope ? { sourceScope: originalScope } : {}) }, mountKey,
      ...(draft ? { draftKey: targetKey } : !entry ? { isNew: true } : {}) })
  }
  const draftKeyChanged = useCallback((draftKey: string) => {
    if (editor) observe({ type: 'draft-key', scope: scopeTopicId, editorToken: editor.token, target: editor, draftKey })
  }, [observe, scopeTopicId, editor])
  const readIssue = connected === false ? '连接中断，知识目录还没重新读取。'
    : directoryIssue?.rpc === rpc && directoryIssue.search === search ? directoryIssue.message : ''
  const listedEntry = selection && entries.find(entry => sameKnowledgeTarget(listedTarget(entry), selection))
  const readingTitle = selected?.title ?? (listedEntry && !('readError' in listedEntry) ? listedEntry.title : '知识正文')
  return <MobileWorkfaceFrame className="mobile-topic-knowledge" presentation={panes} role="region" aria-label={`${title}知识`}>
    <MobileWorkfacePane className="mobile-knowledge-directory" pane="navigation" presentation={panes.navigation} aria-label="知识导航">
    <form className="mobile-topics-search" onSubmit={event => { event.preventDefault(); send({ type: 'knowledge-search', scope: scopeTopicId }); refreshDirectory() }}>
      <TextInput aria-label="搜索知识" placeholder={topicId ? '搜索此 Topic 的知识' : '搜索 All Topics'} value={query} onChange={event => send({ type: 'knowledge-query', scope: scopeTopicId, query: event.target.value })} />
      <button type="submit">搜索</button>
    </form>
    <div className="mobile-topics-actions"><small>{topicId ? '已保存知识' : 'All Topics'}{loading ? ' · 读取中' : ''}</small>
      <button onClick={refreshDirectory}>刷新</button>
      {topicId && (retainedDraft ? <button className="mobile-knowledge-primary" onClick={resumeEditor}>继续编辑草稿</button>
        : <button className="mobile-knowledge-primary" onClick={() => void startEdit()}>新建知识</button>)}
    </div>
    {readIssue && directoryVisible && <MobileNotice identity={[readIssue]} className="mobile-topics-issue" role="status">{readIssue}</MobileNotice>}
    {previousSearch && <p className="mobile-topics-empty" role="status">{currentListing.search ? `上次已确认的搜索结果 · ${currentListing.search}` : '上次已确认的目录'}</p>}
    <ul className="mobile-topics-list">{entries.map(entry => <li key={`${entry.topicId}:${entry.entryId}`}>
      <button aria-current={sameKnowledgeTarget(selection, listedTarget(entry)) ? 'page' : undefined} onClick={() => read(entry)}><strong>{'readError' in entry ? '条目读取未确认' : entry.title}</strong>
        <small>{'readError' in entry ? entry.readError : certaintyLabels[entry.certainty]}{!topicId ? ` · ${entry.topicId}` : ''}</small></button>
    </li>)}{documents.map(original => <li key={JSON.stringify([original.topicId, original.target])}>
      <button type="button" onClick={() => void openDocument(original)}><strong>{original.title}</strong>
        <small>原文件 · {!topicId && <>{sourceTopicTitle?.(original.target.expectedResource.hostId, original.target.zoneId, original.topicId) ?? original.topicId} · </>}{original.target.path}</small>{original.snippet && <small>{original.snippet}</small>}</button>
      {documentStatus?.document === original && documentStatus.position === position && <p role="status">{documentStatus.message}</p>}
    </li>)}</ul>
    {connected !== false && !readIssue && !previousSearch && !entries.length && !documents.length && !loading && <p className="mobile-topics-empty">{!topicId && !search ? '输入关键词，搜索所有 Topic 的知识和原文件。' : search ? '当前已确认结果没有匹配项。' : '此 Topic 暂无已确认的知识或原文件。'}</p>}
    </MobileWorkfacePane>
    <MobileWorkfacePane className="mobile-knowledge-content" pane="content" presentation={panes.content}>
    {selection && <article className="mobile-topic-reading" hidden={editorVisible}>
      <div className="mobile-topics-actions mobile-knowledge-actions">
        <button onClick={backToList}>返回知识列表</button>
        {(selectionIsEditor && retainedDraft) || storedDraft
          ? <button className="mobile-knowledge-primary" onClick={() => {
            if (selectionIsEditor && retainedDraft) resumeEditor()
            else void startEdit(selected ?? undefined, storedDraft)
          }}>继续编辑草稿</button>
          : selected && <button className="mobile-knowledge-primary" onClick={() => void startEdit(selected)}>编辑知识</button>}
        {!selectionIsEditor && retainedDraft && <button onClick={resumeEditor}>继续编辑「{retainedDraft.title || '未命名知识'}」的草稿</button>}
      </div>
      <h2>{readingTitle}</h2>
      {editIssue && <MobileNotice identity={[selection.entryId, editIssue]} className="mobile-topics-issue" role="status">{editIssue}</MobileNotice>}
      {sourceIssue && <MobileNotice identity={[selection.entryId, sourceIssue]} className="mobile-topics-issue" role="status">{sourceIssue}</MobileNotice>}
      {readingSourceIssue && <MobileNotice identity={[selection.topicId, selection.entryId, readingSourceIssue]} className="mobile-topics-issue" role="status">{readingSourceIssue}</MobileNotice>}
      {selected ? <><small>{certaintyLabels[selected.certainty]} · {selected.form === 'reference' ? '来源引用' : '整理成果'}</small>
        {selected.scope && <p>{selected.scope}</p>}
        <AgentMarkdown className="mobile-knowledge-body" content={selected.content} documentMode {...(openHttpLink ? { openHttpLink } : {})} />
        {selected.sources.length > 0 && <details className="mobile-topic-sources" open><summary>来源 · {selected.sources.length}</summary>{selected.sources.map((source, index) =>
          <button className="mobile-topic-source" key={index} onClick={() => {
            const intent = readIntent.current
            setSourceIssue('')
            void Promise.resolve().then(() => {
              const current = readTopicsSource(latestClient.current, device)
              if (source.kind !== 'url' && (latestConnection.current === false || !current || !selectedScope
                || !sameMobileKnowledgeDraftScope(selectedScope, current.scope))) {
                setSourceIssue('请连回原 Mac 再打开这条来源。')
                return
              }
              return openSource(source)
            }).catch(error => {
              if (intent === readIntent.current) setSourceIssue(`来源打开失败：${errorText(error)}。`)
            })
          }}>{sourceLabel(source)}</button>)}</details>}
      </> : readingSourceIssue ? null : connected === false ? <MobileNotice identity={[selection.entryId, 'disconnected']} className="mobile-topics-issue" role="status">连接中断，正文还没读到。</MobileNotice>
        : readResult?.state === 'failed' ? <div className="mobile-knowledge-recovery">
          <MobileNotice identity={[selection.topicId, selection.entryId, readAttempt, readResult.message]} className="mobile-topics-issue" role="status">{readResult.message}</MobileNotice>
          <button className="mobile-knowledge-primary" onClick={retryBody}>重读正文</button>
        </div> : <MobileNotice identity={[selection.topicId, selection.entryId, 'reading']} kind="feedback" role="status">正在读取正文…</MobileNotice>}
    </article>}
    {edit && <div hidden={!editorVisible}><MobileTopicKnowledgeEditor key={editorKey} target={edit} client={client} connected={connected ?? false} controlRef={editorControl}
      {...(sourceChoice ? { sourceChoice } : {})}
      rpc={rpc} onDraftKeyChange={draftKeyChanged} onClose={backToReading} onSaved={(entry, keepEditing) => {
        const current = currentPosition.current
        const target = current.view === 'edit' ? current.editor : current.reading
        if (target?.expectedResource && sameKnowledgeTarget(target, editor))
          setBody({ ...target, state: 'ready', entry })
        setRefresh(value => value + 1)
        if (editor) send({ type: 'knowledge-saved', scope: scopeTopicId, editorToken: editor.token, keepEditing: Boolean(keepEditing) })
    }} /></div>}
    </MobileWorkfacePane>
  </MobileWorkfaceFrame>
}

export function MobileTopicKnowledgeEditor({ rpc: _rpc, target, sourceChoice, onClose, onSaved, client = null, connected = false, onDraftKeyChange, controlRef }: {
  rpc: TopicsRpc; target: Omit<MobileKnowledgeEditTarget, 'entryId'> & { entryId?: string };
  sourceChoice?: KnowledgeSourceChoice;
  client?: AgentMuxHostedClient | null; connected?: boolean; onDraftKeyChange?(key: string): void; controlRef?: Ref<KnowledgeEditorControl>;
  onClose(): void; onSaved(entry: TopicKnowledge, keepEditing?: boolean): void
}) {
  const [original] = useState(() => ({ ...target, entryId: target.entryId ?? target.entry?.entryId ?? mintObjectId(), isNew: target.isNew ?? (!target.entryId && !target.entry) }))
  const editor = useKnowledgeDraft({ ...original, ...(target.entry ? { entry: target.entry } : {}),
    ...(target.expectedResource ? { expectedResource: target.expectedResource } : {}),
    ...(target.scope !== undefined ? { scope: target.scope } : {}) }, client, connected, onSaved)
  useImperativeHandle(controlRef, () => ({ retainedDraft: editor.retainedDraft, canReplace: editor.canReplace }))
  const copyText = useMarkdownCopyText(), [localCopyIssue, setLocalCopyIssue] = useState('')
  const { draft, draftKey, saving, adopting, checked } = editor
  const draftCopy = useContentCopyAction(draft, copyText)
  const copied = draftCopy.state === 'copied', copyFailed = draftCopy.state === 'failed'
  const copyDetails = copyFailed && draftCopy.error !== undefined ? errorText(draftCopy.error) : ''
  useEffect(() => { if (draftKey) onDraftKeyChange?.(draftKey) }, [draftKey, onDraftKeyChange])
  const blocked = draft.attempts.find(value => value.attemptId === draft.blockedAttemptId)
  const recovering = blocked && !saving
  const canCheckRecovery = draft.expectedResource && (recovering || adopting || draft.baselinePending)
  const canCopyDraft = copyText && (!draft.expectedResource || recovering || editor.sourceIssue || editor.storageIssue)
  const copyFeedback = !localCopyIssue && (copied || copyFailed)
  const copyDraftAction = (canCopyDraft || copyFeedback) && <div className="mobile-topic-copy-action">
    {canCopyDraft && <button type="button" onClick={() => {
      setLocalCopyIssue('')
      void draftCopy.copy(JSON.stringify(draft, null, 2))
    }}>复制知识草稿和原请求</button>}
    {copyFeedback && <Notice appearance="row" tone={copied ? 'success' : 'error'} messageRole="status">
      <p>{copied ? '已复制正文和原请求。' : '草稿和原请求没有复制。'}</p>
      {copyDetails.trim() && <NoticeDetails summary="复制详情"><pre>{copyDetails}</pre></NoticeDetails>}
    </Notice>}
  </div>
  const inspectButton = <button type="button" onClick={() => { void editor.inspect() }}>检查保存结果</button>
  const notice = editor.notice && <MobileNotice kind="feedback" identity={[draft.entryId,editor.notice]} className="mobile-topics-issue" role="status">{editor.notice}</MobileNotice>
  const checkedResult = checked && <div className="mobile-knowledge-recovery">
    {checked.entry && <details><summary>查看已保存正文</summary><pre>{checked.entry.content}</pre></details>}
    <button className="mobile-knowledge-primary" type="button" disabled={adopting} onClick={editor.adoptChecked}>
      {adopting ? '正在保全已选择的版本…' : '以检查结果为基准继续编辑'}
    </button>
  </div>
  const checkedNotice = checked && <MobileNotice kind="feedback" identity={[draft.entryId, checked.entry?.revision]} className="mobile-topics-issue" role="status">
    {checked.entry ? '已读到 Mac 上的当前版本。草稿和原请求仍保留。' : '已确认原来源中没有此条目。草稿和原请求仍保留。'}
  </MobileNotice>
  return <section className="mobile-topic-editor" aria-label="知识编辑">
    <h2>{original.entry ? '编辑知识' : original.isNew ? '新建知识' : '知识草稿'}</h2>
    <form onSubmit={event => { event.preventDefault(); void editor.save() }}>
      {editor.sourceIssue && <MobileNotice identity={[draft.entryId,editor.sourceIssue]} className="mobile-topics-issue" role="status">{editor.sourceIssue}</MobileNotice>}
      {!draft.expectedResource && <div className="mobile-knowledge-recovery">
        <MobileNotice identity={[draft.entryId, 'original-source-unconfirmed']} className="mobile-topics-issue" role="status">
          {recovering ? '上一笔保存未确认。请先选择原来源，正文和原请求仍可复制。' : '还没确认这份草稿的原来源。正文及原请求仍可查看和复制。'}
        </MobileNotice>
        {sourceChoice && editor.canChooseSource(sourceChoice) && <button className="mobile-knowledge-source-choice" type="button" onClick={() => { void editor.chooseSource(sourceChoice) }}>
          <span>选择原来源 · {sourceChoice.title}</span><small>{sourceChoice.resource.zonePath}</small>
        </button>}
        {copyDraftAction}
      </div>}
      {canCheckRecovery && <>
        {draft.sourceTitle && <div className="mobile-knowledge-source-receipt">
          <strong>{draft.sourceTitle}</strong><small>{draft.expectedResource?.zonePath}</small>
        </div>}
        {checked ? checkedNotice : <>
          <MobileNotice identity={[draft.entryId,draft.blockedAttemptId]} className="mobile-topics-issue" role="status">
            {recovering ? '保存未确认，请先检查保存结果。' : '请先检查原来源的版本。'}
          </MobileNotice>
          {inspectButton}
        </>}
        {notice}
        {checkedResult}
      </>}
      <label>标题<TextInput aria-label="知识标题" value={draft.title} maxLength={120} onChange={event => editor.edit('title', event.target.value)} /></label>
      <label>正文<ComposerTextarea syntax="markdown" aria-label="知识正文" value={draft.content} rows={10} onValueChange={value => editor.edit('content', value)} /></label>
      <div className="mobile-topics-actions"><label>形式<select value={draft.form} onChange={event => editor.edit('form', event.target.value)}><option value="derived">整理成果</option><option value="reference">来源引用</option></select></label>
        <label>性质<select value={draft.certainty} onChange={event => editor.edit('certainty', event.target.value)}>{Object.entries(certaintyLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label></div>
      <label>适用范围<TextInput aria-label="知识适用范围" value={draft.authoringScope} onChange={event => editor.edit('authoringScope', event.target.value)} /></label>
      {editor.storageIssue && <MobileNotice identity={[draft.entryId,editor.storageIssue]} className="mobile-topics-issue" role="status">{editor.storageIssue}</MobileNotice>}
      {draft.expectedResource && copyDraftAction}
      {!canCheckRecovery && <>{checkedNotice}{notice}</>}
      {!draft.scope && <MobileNotice identity={[draft.entryId,JSON.stringify(draft.scope)]} role="status">还没确认当前连接的 Mac，正文还没备份；仍可编辑和复制。</MobileNotice>}
      {draft.attempts.length > 0 && <details><summary>保存请求与诊断 · {draft.attempts.length}</summary>{draft.attempts.map(attempt =>
        <div key={attempt.attemptId}><p>{attempt.issue ?? (saving && attempt.attemptId === blocked?.attemptId ? '此页明确保存进行中。' : '保存还没确认。')}</p><pre>{JSON.stringify(attempt.input, null, 2)}</pre></div>)}</details>}
      {draft.expectedResource && !canCheckRecovery && !checked && !original.isNew && inspectButton}
      {!canCheckRecovery && checkedResult}
      {editor.storageConflict && <button type="button" onClick={editor.keepDeviceConflict}>保留本页正文和两边的请求</button>}
      {[...editor.choices, ...editor.copies].map((copy, index) => <details key={index}><summary>设备上的副本 · {index + 1}</summary>
        <pre>{JSON.stringify(copy, null, 2)}</pre>{!draft.scope && <button type="button" onClick={() => editor.chooseStored(copy)}>采用这份草稿</button>}</details>)}
      {editor.localCopies.map((copy, index) => <details key={index}><summary>本页先前正文 · {index + 1}</summary>
        <pre>{JSON.stringify(copy, null, 2)}</pre>
        {copyText && <button type="button" onClick={() => {
          const fail = (error: unknown) => setLocalCopyIssue(`副本没有复制：${errorText(error)}`)
          setLocalCopyIssue('')
          void copyText(JSON.stringify(copy, null, 2), fail).then(copied => { if (copied) editor.confirmCopy(copy) }).catch(fail)
        }}>复制本页副本</button>}
      </details>)}
      {localCopyIssue && <MobileNotice identity={[draft.entryId, localCopyIssue]} className="mobile-topics-issue" role="status">{localCopyIssue}</MobileNotice>}
      <div className="mobile-topics-actions"><button type="button" onClick={onClose}>返回阅读</button><button type="submit" disabled={saving || adopting || Boolean(draft.blockedAttemptId)}>{saving ? '保存中…' : '保存知识'}</button></div>
    </form>
  </section>
}
