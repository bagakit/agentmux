import { TextInput } from '@agentmux/client-ui/input'
import { useDesktopProjectCatalog } from '../lib/project-topic-navigation'
import { sameTopicKnowledgeResource, type KnowledgeTopic, type TopicKnowledge, type TopicKnowledgeDocument, type TopicKnowledgeItem, type TopicKnowledgeResource, type TopicKnowledgeSource, type TopicUnavailable } from '@agentmux/core/control'
import { AgentMarkdown } from '@agentmux/client-ui/components/AgentMarkdown'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import type { ScratchTopicSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { scratchTopicLogicalPath } from '@agentmux/host/mote-model'
import { api } from '../lib/api'
import { isImeCompositionKeyDown } from '../lib/ime-composition-keyboard-event'
import { openKnowledgeSource } from '../lib/topic-knowledge-actions'
import { topicKnowledgeObservationKey } from '../lib/topic-knowledge-observation'
import { useAppStore } from '../store'
import { TopicKnowledgeEditor, knowledgeSourceLabel, type KnowledgeEditTarget } from './TopicKnowledgeEditor'
import { TopicMoveDialog, type TopicMoveTarget } from './TopicMoveDialog'
import { TopicKnowledgeDocumentReader } from './TopicKnowledgeDocumentReader'
import { topicKnowledgeScope, topicSnapshotResource } from './TopicKnowledgeDrafts'

const TopicIcon = semanticIconComponent('object.topic')
const ThemeActionExchangeIcon = semanticIconComponent('action.exchange')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeActionCreateKnowledgeIcon = semanticIconComponent('action.create-knowledge')
const ThemeActionSearchIcon = semanticIconComponent('action.search')
const ThemeActionClearIcon = semanticIconComponent('action.clear')
const ThemeNavigationReturnIcon = semanticIconComponent('navigation.return')
const ThemeFileTextIcon = semanticIconComponent('file.text')
const ThemeActionEditIcon = semanticIconComponent('action.edit')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const KNOWLEDGE_SOURCE_ICONS: Record<TopicKnowledgeSource['kind'], typeof TopicIcon> = {
  topic: TopicIcon,
  file: semanticIconComponent('object.file'),
  note: semanticIconComponent('object.note'),
  notebook: semanticIconComponent('object.notebook'),
  survey: semanticIconComponent('navigation.survey'),
  space: semanticIconComponent('navigation.space'),
  url: semanticIconComponent('action.open-external')
}

const BOUNDED_DISCOVERY_CODES = new Set(['TOPIC_KNOWLEDGE_PARTIAL', 'TOPIC_DOCUMENTS_GIT_IGNORED',
  'TOPIC_DOCUMENT_DISCOVERY_LIMIT', 'TOPIC_DOCUMENT_DISCOVERY_BUDGET'])

function KnowledgeIssues({ issues, kind, search, causes }: { issues: readonly TopicUnavailable[]; kind: 'partial' | 'sources' | 'history' | 'topic'; search?: string; causes?: readonly string[] }) {
  const partial = kind === 'partial'
  const summary = kind === 'topic' ? 'Topic details unavailable' : kind === 'history' ? 'Search history unavailable' : partial ? 'Results may be incomplete' : 'Some sources are unavailable'
  return <details className={`topic-knowledge-notice${partial || kind === 'topic' ? '' : ' topic-knowledge-notice--error'}`}
    aria-label={kind === 'history' || kind === 'topic' ? summary : partial ? 'Knowledge discovery incomplete' : 'Knowledge sources unavailable'}>
    <summary>{summary}</summary>
    <div className="topic-knowledge-notice__details">
      {causes?.map(cause => <p key={cause}>{cause}</p>)}
      <p>{kind === 'topic' ? 'Refresh to check this Topic. Available knowledge results can still be opened.' : kind === 'history' ? `${search ? 'Refresh to retry.' : 'Submit a search to retry.'} Search results remain available.` : partial ? 'Narrow your search or open an original file. Refreshing does not remove discovery limits.' : 'Available results and original files remain accessible.'}</p>
      <ul>{issues.map((issue, index) => <li key={index}>
        <span>{issue.message}</span>
        <small><code>{issue.code}</code>{issue.source ? <> · {issue.source}</> : null}</small>
        {issue.recovery ? <span>{issue.recovery}</span> : null}
      </li>)}</ul>
    </div>
  </details>
}


function documentKey(document: TopicKnowledgeDocument): string {
  const { target } = document
  return [document.topicId, target.zoneId, target.expectedResource.hostId, target.expectedResource.workspaceId,
    target.expectedResource.workspacePath, target.path].join('\0')
}

type ReadEntrySource = { originalResource?: TopicKnowledgeResource | undefined; originalTitle?: string | undefined }
type ReadEntry = TopicKnowledgeItem & ReadEntrySource
type ReadableEntry = TopicKnowledge & ReadEntrySource
function sameOrigin(left?: TopicKnowledgeResource | null, right?: TopicKnowledgeResource | null): boolean {
  return left && right ? sameTopicKnowledgeResource(left, right) : !left && !right
}

/** Project, exact Topic and global searches share the original Topic and file results. */
export function TopicKnowledgePanel({ workspace, topic, topics = [], categorySpaceId, active = true, restoring = false, onEdit, savedEntry }: {
  onEdit?(target: KnowledgeEditTarget): void; savedEntry?: { entry: TopicKnowledge; resource: TopicKnowledgeResource } | undefined
  active?: boolean | undefined; restoring?: boolean; workspace: WorkspaceRecord; topic?: ScratchTopicSnapshot | undefined
  topics?: readonly ScratchTopicSnapshot[] | undefined; categorySpaceId?: string | undefined
}) {
  const { overviewById, projectLabel } = useDesktopProjectCatalog()
  const observationKey = useAppStore(state => active ? topicKnowledgeObservationKey(state.spaceZoneBindings, topic?.id) : null)
  const [entries, setEntries] = useState<ReadEntry[]>([])
  const [metadata, setMetadata] = useState<{ scope: string; fact: KnowledgeTopic | null; issues: TopicUnavailable[]; error?: string } | null>(null)
  const scope = topicKnowledgeScope(workspace, topic?.id, topic)
  const inspection = metadata?.scope === scope ? metadata : null
  const fact = inspection?.fact
  const [query, setQuery] = useState(''), [submission, setSubmission] = useState({ query: '' })
  const search = submission.query
  const [attempt, setAttempt] = useState(0)
  const [selected, setSelected] = useState<ReadableEntry | null>(null), [edit, setEdit] = useState<KnowledgeEditTarget | null>(null)
  const [documents, setDocuments] = useState<TopicKnowledgeDocument[]>([])
  const [selectedDocument, setSelectedDocument] = useState<TopicKnowledgeDocument | null>(null)
  const [loading, setLoading] = useState(false), [error, setError] = useState<string | null>(null)
  const [issues, setIssues] = useState<TopicUnavailable[]>([])
  const [historyIssues, setHistoryIssues] = useState<TopicUnavailable[]>([])
  const [confirmedScope, setConfirmedScope] = useState<{ topicId: string | null; title: string; query: string } | null>(null)
  const [moveTarget, setMoveTarget] = useState<TopicMoveTarget | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const selectedRow = useRef<HTMLButtonElement>(null)
  const detailReturnFocus = useRef<HTMLElement | null>(null)
  const activeResource = topicSnapshotResource(workspace, topic)
  useLayoutEffect(() => {
    if (selected || selectedDocument || !detailReturnFocus.current) return
    const target = detailReturnFocus.current
    detailReturnFocus.current = null
    if (target.isConnected) target.focus()
  }, [selected, selectedDocument])
  useEffect(() => { setMoveTarget(null); setHistoryIssues([]) }, [scope])
  useEffect(() => {
    if (!active || !topic) return
    let live = true
    void api.topics.call('topic.inspect', { topicId: topic.id }).then(result => {
      if (!live) return
      const observed = result.topic
      const mismatched = observed && (observed.topicId !== topic.id || observed.hostId !== workspace.hostId ||
        observed.workspaceId !== undefined && observed.workspaceId !== workspace.id ||
        activeResource && (observed.zoneId !== activeResource.zoneId || observed.directoryPath !== activeResource.zonePath))
      if (mismatched) {
        setMetadata(previous => ({ scope, fact: previous?.scope === scope ? previous.fact : null, issues: result.unavailable,
          error: 'The response did not identify the original Topic.' }))
        return
      }
      setMetadata(previous => ({ scope, fact: observed ?? (result.unavailable.length && previous?.scope === scope ? previous.fact : null), issues: result.unavailable }))
    }).catch(cause => {
      if (live) setMetadata(previous => ({ scope, fact: previous?.scope === scope ? previous.fact : null, issues: [], error: presentError(cause) }))
    })
    return () => { live = false }
  }, [active, scope, attempt, observationKey])
  useEffect(() => {
    if (!active) return
    let live = true
    if (!topic && !search) { setEntries([]); setDocuments([]); setSelected(null); setSelectedDocument(null); setError(null); setIssues([]); setLoading(false); return }
    setLoading(true)
    const listing = search
      ? api.topics.call('topic.knowledge.search', { ...(topic ? { topicId: topic.id } : {}), ...(categorySpaceId ? { spaceId: categorySpaceId } : {}),
        query: search, limit: 100, includeEntryResources: true }).then(knowledge => ({ knowledge, historyUnavailable: knowledge.observation.unavailable }))
      : api.topics.call('topic.knowledge.ls', { topicId: topic!.id, limit: 100, includeEntryResources: true }).then(knowledge => ({ knowledge, historyUnavailable: null }))
    void listing.then(({ knowledge, historyUnavailable }) => {
      if (!live) return
      const resources = new Map<string, TopicKnowledgeResource>()
      for (const binding of knowledge.entryResources ?? []) resources.set(binding.topicId, binding.resource)
      const observed: ReadEntry[] = knowledge.entries.map(entry => {
        const originalResource = resources.get(entry.topicId)
        const snapshot = topic?.id === entry.topicId ? topic : topics.find(candidate => candidate.id === entry.topicId)
        const originalTitle = snapshot && originalResource && sameOrigin(topicSnapshotResource(workspace, snapshot), originalResource)
          ? snapshot.title : undefined
        return { ...entry, originalResource, originalTitle }
      })
      setEntries(observed); setDocuments(knowledge.documents); setError(null)
      setIssues(knowledge.unavailable)
      setConfirmedScope({ topicId: topic?.id ?? null, title, query: search })
      if (historyUnavailable !== null) setHistoryIssues(historyUnavailable)
      setSelected(previous => previous ? observed.find((entry): entry is ReadableEntry => !('readError' in entry) &&
        entry.topicId === previous.topicId && entry.entryId === previous.entryId && sameOrigin(entry.originalResource, previous.originalResource))
        ?? (knowledge.unavailable.length ? previous : null) : null)
      setSelectedDocument(previous => previous ? knowledge.documents.find(document => documentKey(document) === documentKey(previous)) ?? (knowledge.unavailable.length ? previous : null) : null)
    }).catch(cause => { if (live) setError(presentError(cause)) }).finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [active, topic?.id, categorySpaceId, activeResource?.zonePath, activeResource?.zoneId, workspace.id, workspace.hostId, workspace.path, submission, attempt, observationKey])
  const current = (fact?.projectSpaceIds ?? fact?.categorySpaceIds ?? []).flatMap(id => overviewById.get(id) ?? [])
  const sourceTopic = selected ? topics.find(candidate => candidate.id === selected.topicId && selected.originalResource &&
    sameOrigin(topicSnapshotResource(workspace, candidate), selected.originalResource))
    ?? (topic?.id === selected.topicId && selected.originalResource && sameOrigin(activeResource, selected.originalResource) ? topic : undefined) : topic
  const rootPath = sourceTopic ? scratchTopicLogicalPath(workspace, sourceTopic) : null
  function showSaved(entry: TopicKnowledge, resource: TopicKnowledgeResource | null) {
    if (!resource || (!sameOrigin(activeResource, resource) &&
        !(selected?.entryId === entry.entryId && sameOrigin(selected.originalResource, resource)))) return
    setSelectedDocument(null)
    setSelected({ ...entry, originalResource: resource, originalTitle: selected?.originalTitle ?? topic?.title })
    setAttempt(value => value + 1)
  }
  useEffect(() => { if (savedEntry) showSaved(savedEntry.entry, savedEntry.resource) }, [savedEntry])
  const openEditor = onEdit ?? setEdit
  const categoryTitle = categorySpaceId ? overviewById.get(categorySpaceId)?.title : undefined
  const title = topic?.title ?? categoryTitle ?? (categorySpaceId ? 'Selected project' : 'All Topics')
  const searchLabel = topic ? 'Search this Topic' : categorySpaceId ? 'Search project knowledge' : 'Search all Topics'
  const readableCount = entries.filter(entry => !('readError' in entry)).length + documents.length
  const hasResults = entries.length > 0 || documents.length > 0
  const boundedIssues = issues.filter(issue => BOUNDED_DISCOVERY_CODES.has(issue.code))
  const failedIssues = issues.filter(issue => !BOUNDED_DISCOVERY_CODES.has(issue.code))
  const incomplete = Boolean(error || issues.length)
  const topicCauses = [...new Set([topic?.readError, inspection?.error].filter((cause): cause is string => Boolean(cause)))]
  const metadataUnavailable = Boolean(topicCauses.length || inspection?.issues.length)
  const refreshLabel = metadataUnavailable ? 'Refresh knowledge and Topic details' : 'Refresh knowledge'
  const resultNoun = confirmedScope?.query ? (readableCount === 1 ? 'result' : 'results') : (readableCount === 1 ? 'item' : 'items')
  const previousResults = hasResults && confirmedScope && (loading || error || confirmedScope.query !== search || confirmedScope.topicId !== (topic?.id ?? null))
  const resultLabel = previousResults ? `Last confirmed: ${readableCount} ${resultNoun} · ${confirmedScope.title}${confirmedScope.query ? ` · “${confirmedScope.query}”` : ''}` : loading ? 'Reading knowledge…'
    : hasResults ? `${readableCount} ${resultNoun}${incomplete ? ' shown' : ''}`
    : incomplete ? 'Search incomplete' : search ? 'No results' : 'Saved knowledge and files'
  function clearSearch() {
    setQuery(''); if (search) setSubmission({ query: '' })
    setSelected(null); setSelectedDocument(null)
    if (!topic) { setEntries([]); setDocuments([]) }
    searchInput.current?.focus()
  }
  function closeDetail() {
    detailReturnFocus.current = selectedRow.current ?? searchInput.current
    setSelected(null); setSelectedDocument(null)
  }
  const emptyHint = incomplete ? 'Narrow your search or open an original file. Existing files remain available.'
    : search ? 'No saved knowledge or text documents match this search.'
    : topic ? 'Keep useful references and conclusions from your discussions here.'
    : categorySpaceId ? 'Find saved knowledge and files in this project.'
    : 'Search across all Topics to find saved knowledge and original text documents.'
  const scopeLabel = topic
    ? [title, current.map(projectLabel).join(' · ') || 'Project not confirmed'].join(' · ')
    : categorySpaceId
      ? `${title} · Project knowledge`
      : 'Search across all Topics'
  return <>{restoring ? null : <section className="topic-knowledge-panel" aria-label={`Knowledge in ${title}`}>
    <header className="topic-knowledge-panel__header"><span className="topic-knowledge-scope" title={scopeLabel}><TopicIcon size={13} aria-hidden="true" /><strong>{title}</strong></span>
      {topic && fact?.contentKind !== 'mote' && !topic.soul ? <IconButton type="button" aria-label="Move to project…" title="Move to project…" onClick={() => setMoveTarget({ topicId: topic.id, title: topic.title })}><ThemeActionExchangeIcon size={14} /></IconButton> : null}
      <button type="button" className="icon-button" aria-label={refreshLabel} title={refreshLabel} onClick={() => setAttempt(value => value + 1)}><ThemeActionRefreshIcon size={13} /></button>
      {topic ? <button type="button" className="icon-button" aria-label="New knowledge" onClick={() => openEditor({ topicId: topic.id, topicLabel: topic.title, expectedResource: activeResource })}><ThemeActionCreateKnowledgeIcon size={14} /></button> : null}</header>
    <form className="topic-knowledge-search" role="search" onSubmit={event => { event.preventDefault(); setSubmission({ query: query.trim() }) }}>
      <ThemeActionSearchIcon size={14} aria-hidden="true" />
      <TextInput ref={searchInput} type="text" aria-label={searchLabel} value={query} placeholder={categorySpaceId && !topic ? `${searchLabel}…` : 'Search knowledge and files…'} onChange={event => { setQuery(event.target.value); if (!event.target.value) clearSearch() }} onKeyDown={event => { if (event.key === 'Escape' && query && !isImeCompositionKeyDown(event)) { event.preventDefault(); event.stopPropagation(); clearSearch() } }} />
      {query ? <IconButton type="button" aria-label="Clear search" title="Clear search" onClick={clearSearch}><ThemeActionClearIcon size={12} /></IconButton> : null}
      <IconButton type="submit" className="topic-knowledge-search__submit" aria-label="Search" title="Search · Enter"><ThemeNavigationReturnIcon size={14} /></IconButton>
    </form>
    {error || issues.length || historyIssues.length || metadataUnavailable ? <div className="topic-knowledge-status">
      {error ? <div className="surface-inline-error" role="status">{error} Existing discussions and files remain available.</div> : null}
      {metadataUnavailable ? <KnowledgeIssues issues={inspection?.issues ?? []} kind="topic" causes={topicCauses} /> : null}
      {failedIssues.length ? <KnowledgeIssues issues={failedIssues} kind="sources" /> : null}
      {boundedIssues.length ? <KnowledgeIssues issues={boundedIssues} kind="partial" /> : null}
      {historyIssues.length ? <KnowledgeIssues issues={historyIssues} kind="history" search={search} /> : null}
    </div> : null}
    <div className="topic-knowledge-results" data-detail-open={selected || selectedDocument ? '' : undefined}>
      <p className="topic-knowledge-results__label" role="status">{resultLabel}</p>
      <div className="topic-knowledge-list" aria-label="Knowledge results">{entries.map(entry => {
        const key = `${entry.topicId}:${entry.entryId}`
        if ('readError' in entry) return <p key={key} className="surface-inline-error" role="status">{entry.readError}</p>
        const rowSelected = selected?.topicId === entry.topicId && selected.entryId === entry.entryId && sameOrigin(selected.originalResource, entry.originalResource)
        const sourceTitle = !topic ? entry.originalTitle ?? entry.topicId : undefined
        return <button type="button" key={key} ref={rowSelected ? selectedRow : undefined}
          data-knowledge-topic-id={entry.topicId} aria-pressed={rowSelected} className="topic-knowledge-row" onClick={() => { setSelectedDocument(null); setSelected(entry) }}>
          <strong>{entry.title}</strong>
          <span>{entry.content.slice(0, 140) || (entry.form === 'reference' ? 'Source reference' : '')}</span>
          <small><span title={sourceTitle}>{sourceTitle ?? entry.certainty}</span>
            {entry.sources.length ? <span>{entry.sources.length} source{entry.sources.length === 1 ? '' : 's'}</span> : null}
          </small>
        </button>
      })}{documents.map(document => {
        const key = documentKey(document), rowSelected = selectedDocument !== null && documentKey(selectedDocument) === key
        const sourceTitle = !topic ? topics.find(candidate => candidate.id === document.topicId)?.title ?? document.topicId : undefined
        return <button type="button" key={key} ref={rowSelected ? selectedRow : undefined} className="topic-knowledge-row"
          data-document-topic-id={document.topicId} data-document-path={document.target.path} aria-pressed={rowSelected}
          onClick={() => { setSelected(null); setSelectedDocument(document) }}>
          <strong>{document.title}</strong>
          {document.snippet ? <span>{document.snippet}</span> : null}
          <small><ThemeFileTextIcon size={11} aria-hidden="true" /><span title={[sourceTitle, document.target.path].filter(Boolean).join(' · ')}>{sourceTitle ? `${sourceTitle} · ` : ''}{document.target.path}</span></small>
        </button>
      })}</div>
      {!loading && !hasResults ? <div className="topic-knowledge-empty"><ThemeActionSearchIcon size={20} aria-hidden="true" /><strong>{incomplete ? 'Some sources could not be searched' : search ? 'No matches' : topic ? 'A place for useful knowledge' : 'Find something worth keeping'}</strong><p className="topic-knowledge-hint">{emptyHint}</p></div> : null}
    </div>
    {selected ? <article className="topic-knowledge-entry" aria-label="Knowledge detail" onKeyDown={event => { if (event.key === 'Escape' && !isImeCompositionKeyDown(event)) { event.preventDefault(); event.stopPropagation(); closeDetail() } }}>
      <header><span><strong title={selected.title}>{selected.title}</strong><small>{selected.certainty}{selected.scope ? ` · ${selected.scope}` : ''}</small></span><IconButton type="button" aria-label="Edit knowledge" title="Edit knowledge" onClick={() => openEditor({ topicId: selected.topicId, topicLabel: selected.originalTitle ?? selected.topicId,
        expectedResource: selected.originalResource ?? null, entry: selected })}><ThemeActionEditIcon size={13} /></IconButton><IconButton type="button" aria-label="Close knowledge detail" title="Back to results" onClick={closeDetail}><ThemeActionCloseIcon size={13} /></IconButton></header>
      <div className="topic-knowledge-entry__body">
      {!rootPath ? <div className="surface-inline-error" role="status">The source Topic directory is not confirmed. Text, sources and editing remain available; refresh the directory to open its file links.
        <IconButton type="button" aria-label="Refresh source Topic directory" title="Refresh source Topic directory" onClick={() => void useAppStore.getState().refreshScratchTopics(workspace.id, true)}><ThemeActionRefreshIcon size={13} /></IconButton>
      </div> : null}
      <AgentMarkdown content={selected.content} className="topic-knowledge-prose" workspaceRoot={workspace.path} {...(rootPath ? {
        sourcePath: rootPath + '/knowledge/' + selected.entryId + '.json',
        openWorkspaceFile: (path: string) => { void useAppStore.getState().openFile(path, undefined, undefined, workspace.id).catch(cause => setError(presentError(cause))) }
      } : {})} />
      {selected.sources.length ? <details className="topic-knowledge-sources" open><summary>Sources</summary>{selected.sources.map((source, index) => { const SourceIcon = KNOWLEDGE_SOURCE_ICONS[source.kind]; return <button type="button" className="topic-knowledge-source" key={index} title={knowledgeSourceLabel(source)} onClick={event => { void openKnowledgeSource(source, event.currentTarget.ownerDocument).catch(cause => setError(presentError(cause))) }}><SourceIcon size={12} /><span>{knowledgeSourceLabel(source)}</span></button> })}</details> : null}
      </div>
    </article> : null}
    {selectedDocument ? <TopicKnowledgeDocumentReader key={JSON.stringify(selectedDocument.target)} document={selectedDocument} refresh={attempt} onClose={closeDetail} /> : null}
    <TopicMoveDialog target={moveTarget} onClose={() => setMoveTarget(null)} onMoved={() => setAttempt(value => value + 1)} />
  </section>}
    {onEdit ? null : <TopicKnowledgeEditor target={edit} onClose={() => setEdit(null)} onSaved={entry => showSaved(entry, edit?.expectedResource ?? null)} />}
  </>
}
