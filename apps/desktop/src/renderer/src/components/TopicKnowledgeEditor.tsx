import { mintObjectId } from '@agentmux/core/object-id'
import { ComposerTextarea, TextInput } from '@agentmux/client-ui/input'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { INBOX_CATEGORY_ID } from '@agentmux/core/spatial-graph'
import { defaultTopicProjectName } from '../lib/topic-creation-authorization'
import { useDesktopProjectCatalog } from '../lib/project-topic-navigation'
import { parseTopicResult, type KnowledgeTopic, type TopicKnowledge, type TopicKnowledgeSource, type TopicKnowledgeResource, type TopicKnowledgeWrite } from '@agentmux/core/control'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { api } from '../lib/api'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { ConfirmationDialog } from './ConfirmationDialog'
import { useAppStore } from '../store'
import { refreshTopicSpatial } from '../lib/topic-knowledge-actions'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { WorkspaceRecord } from '../../../shared/contracts'

import { knowledgeDraftSession } from '../lib/knowledge-draft-session'
import { knowledgeCaptureKey, knowledgeDraftKey, type KnowledgeCapture, type KnowledgeDraft, type KnowledgeFields, type KnowledgeEditTarget, type BoundKnowledgeWrite } from '../../../shared/topic-knowledge-draft'
export type { KnowledgeEditTarget } from '../../../shared/topic-knowledge-draft'

function resourceOfTopic(topic: KnowledgeTopic, workspace: WorkspaceRecord | undefined): TopicKnowledgeResource | null {
  if (!workspace || topic.workspaceId !== workspace.id || topic.hostId !== workspace.hostId || topic.readError) return null
  return { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path,
    zoneId: topic.zoneId, zonePath: topic.directoryPath }
}

function initialKnowledgeFields(target: KnowledgeEditTarget | null) {
  return {
    title: target?.entry?.title ?? target?.title ?? '',
    content: target?.entry?.content ?? '',
    scope: target?.entry?.scope ?? '',
    form: target?.entry?.form ?? (target?.sources?.length ? 'reference' : 'derived'),
    certainty: target?.entry?.certainty ?? 'proposal',
  } as const
}

// Each of these owner errors is raised before replacing the original knowledge entry.
// The RPC parameter validator precedes the write; malformed result receipts have their own protocol error.
const rejectedBeforeWrite = new Set(['INVALID_CONTROL_REQUEST', 'TOPIC_WORKSPACE_UNAVAILABLE', 'TOPIC_NOT_FOUND',
  'TOPIC_SCOPE_UNCONFIRMED', 'TOPIC_IDENTITY_UNCONFIRMED', 'TOPIC_KNOWLEDGE_RESOURCE_UNCONFIRMED', 'TOPIC_CONTENT_CONFLICT'])

function sameKnowledgeContents(left: TopicKnowledgeWrite | TopicKnowledge, right: TopicKnowledgeWrite | TopicKnowledge) {
  return left.topicId === right.topicId && left.entryId === right.entryId && left.title === right.title &&
    left.content === right.content && left.scope === right.scope && left.form === right.form && left.certainty === right.certainty &&
    left.sources.length === right.sources.length && left.sources.every((source, index) => {
      const fields = Object.entries(source)
      const observed = Object.entries(right.sources[index]!)
      return fields.length === observed.length && fields.every(([key, value]) => observed.some(([name, item]) => name === key && item === value))
    })
}

type EditorProps = { onCreated?(topic: KnowledgeTopic): void; presented?: boolean; onClose(): void; onSaved(entry: TopicKnowledge, noteIds?: string[]): void }

/** A view can leave or remount while the original immutable submission stays with its local row. */
export function TopicKnowledgeEditor({ target, ...props }: EditorProps & { target: KnowledgeEditTarget | null }) {
  return target ? <KnowledgeEditor key={knowledgeDraftKey(target)} initial={target} {...props} /> : null
}
function KnowledgeEditor({ initial, onCreated, presented = true, onClose, onSaved }: EditorProps & { initial: KnowledgeEditTarget }) {
  const [session] = useState(() => knowledgeDraftSession(knowledgeDraftKey(initial), api.ui))
  const [fresh] = useState<KnowledgeDraft>(() => ({ target: initial, fields: initialKnowledgeFields(initial), entryId: initial.entry?.entryId ?? mintObjectId() }))
  const { draft: retained, issue, busy } = useSyncExternalStore(session.subscribe, session.get)
  useEffect(() => { void session.load() }, [session])
  const draft = retained ?? fresh
  const { target, fields, submission, confirmed, entryId } = draft
  const { title, content, scope, form, certainty } = fields
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [checkedMatch, setCheckedMatch] = useState<TopicKnowledge | null>(null)
  const [retryAllowed, setRetryAllowed] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const openingFocus = useRef<{ target: KnowledgeEditTarget; element: HTMLElement | null } | null>(null)
  const editorFocus = useRef<HTMLElement>(null)
  const visible = useRef(presented)
  useLayoutEffect(() => { visible.current = presented }, [presented])
  const originalEntry = confirmed ?? target.entry
  const sources = originalEntry?.sources ?? target.sources ?? []
  const original = initialKnowledgeFields(originalEntry ? { ...target, entry: originalEntry } : target)
  const dirty = title !== original.title || content !== original.content || scope !== original.scope ||
    form !== original.form || certainty !== original.certainty

  function current() { return session.get().draft ?? fresh }
  function update(patch: Partial<KnowledgeFields>) {
    const latest = current()
    session.edit({ ...latest, fields: { ...latest.fields, ...patch } })
  }
  async function discard() {
    if (!session.begin('saving')) return
    try {
      if (await session.clear()) onClose()
    } catch (cause) { setError(presentError(cause)) }
    finally { session.end() }
  }
  function requestClose() {
    if (session.get().busy) return
    if (dirty || submission || target.creation?.stage === 'checking') setConfirmDiscard(true)
    else void discard()
  }

  function draftWrite(topicId: string, expectedResource: TopicKnowledgeResource): BoundKnowledgeWrite {
    return { topicId, expectedResource, entryId, title: title.trim(), content, form, certainty, sources,
      ...(scope.trim() ? { scope: scope.trim() } : {}), expectedRevision: originalEntry?.revision ?? null }
  }

  async function finish(entry: TopicKnowledge, submittedFields: KnowledgeFields | null) {
    if (current().fields === submittedFields && await session.clear()) {
      onSaved(entry, target.capture?.noteIds)
      onClose()
      return
    }
    session.edit({ ...current(), confirmed: entry, submission: null })
    setCheckedMatch(null)
    setStatus('The saved entry is now the base. Your newer edits are still here.')
    await session.checkpoint()
  }

  function originalWorkspace() {
    const capture = target.capture
    const workspace = useAppStore.getState().config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
    if (!capture || workspace?.hostId !== capture.hostId || workspace.path !== capture.workspacePath) {
      throw new Error('The original Topic workspace is unavailable. Restore that workspace to continue.')
    }
    return workspace
  }

  async function bindCreatedTopic(topic: KnowledgeTopic) {
    const resource = resourceOfTopic(topic, originalWorkspace())
    const spaceId = target.creation?.spaceId
    if (!resource || topic.topicId !== target.topicId || topic.contentKind !== 'topic' ||
        spaceId !== undefined && (topic.ownerSpaceId !== spaceId || !topic.projectSpaceIds?.includes(spaceId)))
      throw new Error('The original Topic location is unconfirmed. Check the destination again.')
    session.edit({ ...current(), target: { ...target, expectedResource: resource, topicLabel: topic.title,
      creation: { ...target.creation!, stage: 'created' } } })
    await session.checkpoint()
    onCreated?.(topic)
    // Refresh the catalogue separately. Its observation cannot take away an exact Host receipt.
    void refreshTopicSpatial().then(() => useAppStore.getState().refreshScratchTopics(SCRATCH_WORKSPACE_ID, true))
      .catch(cause => useAppStore.getState().reportError(cause))
    return resource
  }

  async function checkDestination() {
    if (target.creation?.stage !== 'checking' || !session.begin('checking')) return
    setError(null)
    try {
      originalWorkspace()
      const read = { topicId: target.topicId }
      const result = parseTopicResult('topic.inspect', await api.topics.call('topic.inspect', read), read)
      if (result.topic?.contentKind === 'topic') await bindCreatedTopic(result.topic)
      else if (!result.topic && !result.unavailable.length) {
        session.edit({ ...current(), target: { ...target, creation: { ...target.creation, stage: 'planned' } } })
        setStatus('The Topic was not found. Save again to use the same destination identity.')
      } else setError('The original Topic is not confirmed. Check its location and try again.')
    } catch (cause) { setError(presentError(cause)) }
    finally { session.end() }
  }

  async function save() {
    if (target.creation?.stage === 'checking') return checkDestination()
    if ((!target.expectedResource && !target.creation) || submission && !retryAllowed || !title.trim() || !session.begin('saving')) return
    setError(null); setStatus(null); setCheckedMatch(null); setRetryAllowed(false)
    let sent = false, saved = false
    try {
      let resource = target.expectedResource
      if (target.creation?.stage === 'planned') {
        // Already saved drafts may still carry their original Host category key.
        const { title, categoryId, spaceId } = target.creation
        if (spaceId !== undefined && categoryId !== undefined)
          throw new Error('The original draft identifies two projects. Check its destination before saving.')
        session.edit({ ...current(), target: { ...target, creation: { ...target.creation, stage: 'checking' } } })
        await session.checkpoint()
        originalWorkspace()
        const request = { topicId: target.topicId, title,
          ...(spaceId !== undefined ? { spaceId } : categoryId !== undefined ? { categoryId } : {}) }
        const result = parseTopicResult('topic.create', await api.topics.call('topic.create', request), request)
        resource = await bindCreatedTopic(result.topic)
      }
      if (!resource) throw new Error('The original Topic location is unconfirmed.')
      const write = draftWrite(target.topicId, resource)
      session.edit({ ...current(), submission: write })
      await session.checkpoint()
      sent = true
      const result = parseTopicResult('topic.knowledge.write', await api.topics.call('topic.knowledge.write', write), write)
      saved = true
      await finish(result.entry, fields)
    } catch (cause) {
      const code = (cause as { code?: unknown } | null)?.code
      if (saved) setError('The note was saved. Local draft cleanup is unconfirmed. ' + presentError(cause))
      else if (!sent || typeof code === 'string' && rejectedBeforeWrite.has(code)) {
        session.edit({ ...current(), submission: null })
        setError(presentError(cause) + ' Your draft is kept here.')
      } else {
        setError('Save outcome is unknown. Check the saved entry for this draft. Your draft is kept here. ' + presentError(cause))
      }
    } finally { session.end() }
  }

  async function checkSaved() {
    if (!submission || !session.begin('checking')) return
    setError(null); setStatus(null); setCheckedMatch(null); setRetryAllowed(false)
    try {
      const { topicId, entryId, expectedRevision, expectedResource } = submission
      const read = { topicId, entryId, expectedResource }
      const { entry } = parseTopicResult('topic.knowledge.read', await api.topics.call('topic.knowledge.read', read), read)
      if (entry && entry.revision !== expectedRevision && sameKnowledgeContents(entry, submission)) {
        setCheckedMatch(entry)
        setStatus('The saved entry matches this draft. The original save is still unconfirmed.')
      } else if ((entry?.revision ?? null) === expectedRevision) {
        setRetryAllowed(true)
        setStatus('The original entry still shows the previous revision. You can choose Save knowledge to submit again.')
      } else {
        setError('The saved entry has changed. The earlier save could not be confirmed. Your draft is kept here.')
      }
    } catch (cause) {
      setError('The original save is still unconfirmed. ' + presentError(cause))
    } finally { session.end() }
  }
  async function useSavedEntry() {
    if (!submission || !checkedMatch || !session.begin('saving')) return
    try {
      const same = sameKnowledgeContents(draftWrite(submission.topicId, submission.expectedResource), submission)
      await finish(checkedMatch, same ? fields : null)
    } catch (cause) { setError(presentError(cause)) }
    finally { session.end() }
  }

  return <><Dialog.Root recoveryCloseDisabled={Boolean(busy)} open={Boolean(target) && presented} onOpenChange={open => { if (!open) requestClose() }}>
    <DocumentOverlayPortal component={Dialog.Portal}><Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content className="confirmation-dialog dialog-surface topic-dialog topic-knowledge-editor"
        onOpenAutoFocus={event => {
          event.preventDefault()
          const field = input.current
          if (target && openingFocus.current?.target !== target) {
            const active = field?.ownerDocument.activeElement
            openingFocus.current = { target, element: active?.nodeType === 1 ? active as HTMLElement : null }
          }
          field?.focus()
        }}
        onCloseAutoFocus={event => {
          const previous = openingFocus.current?.element
          openingFocus.current = null
          if (!visible.current) { event.preventDefault(); return }
          const active = previous?.ownerDocument.activeElement
          if (previous?.isConnected && (active === previous.ownerDocument.body || active === previous)) {
            event.preventDefault()
            previous.focus({ preventScroll: true })
          }
        }}
        onEscapeKeyDown={event => { if (busy) event.preventDefault() }}
        onFocusCapture={event => { editorFocus.current = event.target as HTMLElement }}
        onInteractOutside={event => { if (busy) event.preventDefault() }}>
        <Dialog.Title className="confirmation-dialog__title">{originalEntry ? 'Edit knowledge note' : 'Create knowledge note'}</Dialog.Title>
        <Dialog.Description className="confirmation-dialog__description">{target?.topicLabel ? `In ${target.topicLabel}. ` : ''}{sources.length ? 'Keep the source references and add what you learned.' : 'Write what future discussions should be able to find.'}</Dialog.Description>
        <form onSubmit={event => { event.preventDefault(); void save() }}>
          <label>Title<TextInput ref={input} value={title} maxLength={120} onChange={event => update({ title: event.target.value })} /></label>
          <label>Knowledge<ComposerTextarea syntax="markdown" value={content} rows={9} placeholder="What should future discussions be able to find?" onValueChange={content => update({ content })} /></label>
          <div className="topic-dialog__row"><label>Form<select value={form} onChange={event => update({ form: event.target.value as TopicKnowledge['form'] })}><option value="derived">Written knowledge</option>{sources.length ? <option value="reference">Source reference</option> : null}</select></label>
            <label>Status<select value={certainty} onChange={event => update({ certainty: event.target.value as TopicKnowledge['certainty'] })}><option value="proposal">Proposal</option><option value="inference">Inference</option><option value="fact">Fact</option><option value="decision">Decision</option></select></label></div>
          <label>Applies to<TextInput value={scope} placeholder="Optional context or limits" onChange={event => update({ scope: event.target.value })} /></label>
          {sources.length ? <details className="topic-knowledge-sources"><summary>{sources.length} original source{sources.length === 1 ? '' : 's'}</summary>{sources.map((source, index) => <p key={index}>{knowledgeSourceLabel(source)}</p>)}</details> : null}
          {target.creation && !busy ? <p role="status" className="confirmation-dialog__description">
            {target.creation.stage === 'checking' ? 'Topic creation is unconfirmed. Check the destination before saving.'
              : target.creation.stage === 'created' ? 'The Topic exists. Continue saving this note there.'
              : 'This Topic will be created only when you save the note.'}
          </p> : null}
          {!target.creation && !target.expectedResource ? <p role="status" className="surface-inline-error">
            The original Topic location is unconfirmed. You can still edit or copy this draft. Open the original Topic to save to it.
          </p> : null}
          {issue ? <div role="status" className="surface-inline-error">{issue} <Button type="button" onClick={() => void session.retry().catch(() => {})}>Retry local draft</Button></div> : null}
          {submission && !busy && !error && !status ? <p role="status">The earlier save is unconfirmed. Check the saved entry before submitting again.</p> : null}
          {error ? <p role="alert" className="surface-inline-error">{error}</p> : null}
          {status ? <p role="status" className="confirmation-dialog__description">{status}</p> : null}
          <footer>
            <Button type="button" disabled={Boolean(busy)} onClick={requestClose}>Cancel</Button>
            {submission && (checkedMatch || retryAllowed) ? <Button type="button" disabled={Boolean(busy)} onClick={() => void checkSaved()}>Check saved entry</Button> : null}
            <Button type={submission && !retryAllowed ? 'button' : 'submit'} variant="primary"
              disabled={Boolean(busy) || (!target.expectedResource && !target.creation) || (target.creation?.stage !== 'checking' && (!submission || retryAllowed) && !title.trim())}
              onClick={checkedMatch ? useSavedEntry : submission && !retryAllowed ? () => void checkSaved() : undefined}>
              {target.creation?.stage === 'checking' ? (busy ? 'Checking…' : 'Check destination') : checkedMatch ? 'Use saved entry' : submission && !retryAllowed ? (busy ? 'Checking…' : 'Check saved entry') : (busy ? 'Saving…' : target.creation?.stage === 'created' ? 'Continue saving' : 'Save knowledge')}
            </Button>
          </footer>
        </form>
      </Dialog.Content></DocumentOverlayPortal>
  </Dialog.Root>
    {target ? <ConfirmationDialog open={confirmDiscard && presented} title="Discard knowledge draft?"
      subject={[originalEntry?.title ?? 'New knowledge note', target.topicLabel ?? target.topicId].join(' · ')}
      description={submission ? 'Discard this local draft. The earlier save may already have taken effect.'
        : target.creation?.stage === 'checking' ? 'The Topic may already exist. Only this local draft will be removed.'
        : target.creation?.stage === 'created' ? 'The Topic will remain. Only this local draft will be removed.'
        : originalEntry ? 'The saved note will stay as it is.' : 'The unsaved note will be cleared.'}
      cancelLabel="Keep editing" returnFocusRef={editorFocus} confirmLabel="Discard draft" onCancel={() => setConfirmDiscard(false)}
      onConfirm={() => { setConfirmDiscard(false); void discard() }} /> : null}
  </>
}
export function knowledgeSourceLabel(source: TopicKnowledgeSource): string {
  return source.kind === 'file' ? source.path : source.kind === 'url' ? source.url : source.kind === 'note' ? 'Original note' : source.kind === 'notebook' ? 'Original notebook' : source.kind === 'topic' ? 'Original discussion' : source.kind === 'survey' ? 'Original research' : 'Original workface'
}
type Collection = { title: string; sources: TopicKnowledgeSource[]; noteIds?: string[] }
type CollectionProps = { onClose(): void; onSaved?: EditorProps['onSaved'] }
export function TopicKnowledgeCapture({ target, ...props }: CollectionProps & { target: Collection | null }) {
  const workspace = useAppStore(state => state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID))
  if (!target) return null
  const capture = workspace ? { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path,
    sources: target.sources, ...(target.noteIds ? { noteIds: target.noteIds } : {}) } : undefined
  return <CollectionDialog key={capture ? knowledgeCaptureKey(capture) : JSON.stringify(target.sources)}
    target={target} capture={capture} workspace={workspace} {...props} />
}

function CollectionDialog({ target, capture, workspace, onClose, onSaved }: CollectionProps & {
  target: Collection; capture: KnowledgeCapture | undefined; workspace: WorkspaceRecord | undefined
}) {
  const { overviewById, projectLabel } = useDesktopProjectCatalog()
  const inbox = useAppStore(defaultTopicProjectName)
  const [topics, setTopics] = useState<KnowledgeTopic[]>([]), [topicId, setTopicId] = useState(''), [error, setError] = useState<string | null>(null)
  const [edit, setEdit] = useState<KnowledgeEditTarget | null>(null), [loading, setLoading] = useState(false)
  const [newTitle, setNewTitle] = useState(target.title.slice(0, 120)), [spaceId, setSpaceId] = useState('')
  const [session] = useState(() => capture ? knowledgeDraftSession(knowledgeCaptureKey(capture), api.ui) : null)
  function destinationLabel(topic: KnowledgeTopic): string {
    const categoryNames = (topic.projectSpaceIds ?? topic.categorySpaceIds).flatMap(id => overviewById.get(id) ?? []).map(projectLabel)
    const context = topics.filter(candidate => candidate.title === topic.title).length > 1 ? [topic.hostId, topic.directoryPath] : []
    return [topic.title, ...categoryNames, ...context].join(' · ')
  }
  useEffect(() => {
    let live = true
    setLoading(true)
    const release = session?.subscribe(() => {})
    if (session) void session.load().then(() => {
      const draft = session.get().draft
      if (live && draft) setEdit(current => current ?? draft.target)
    })
    void api.topics.call('topic.ls', {}).then(result => {
      if (live) {
        setTopics(result.topics)
        if (result.unavailable.length) setError(result.unavailable.map(issue => issue.message).join(' '))
      }
    }).catch(cause => { if (live) setError(presentError(cause)) }).finally(() => { if (live) setLoading(false) })
    return () => { live = false; release?.() }
  }, [session])

  function continueCapture() {
    const captured = { title: target.title, sources: target.sources, ...(capture ? { capture } : {}) }
    if (topicId !== '__new_topic__') {
      const topic = topics.find(topic => topic.topicId === topicId)
      if (topic) setEdit({ ...captured, topicId, expectedResource: resourceOfTopic(topic, workspace), topicLabel: destinationLabel(topic) })
    } else if (newTitle.trim()) {
      setEdit({ ...captured, topicId: mintObjectId(), topicLabel: newTitle.trim(), expectedResource: null,
        creation: { title: newTitle.trim(), ...(spaceId ? { spaceId } : {}), stage: 'planned' } })
    }
  }
  return <><Dialog.Root open={!edit} onOpenChange={open => { if (!open && !edit) onClose() }}><DocumentOverlayPortal component={Dialog.Portal}>
    <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" /><Dialog.Content className="confirmation-dialog dialog-surface topic-dialog">
      <Dialog.Title className="confirmation-dialog__title">Collect sources</Dialog.Title><Dialog.Description className="confirmation-dialog__description">Create a knowledge note with references to {target?.title || 'the selected content'}. The original content stays in place.</Dialog.Description>
      <label>Destination topic<select value={topicId} onChange={event => setTopicId(event.target.value)}><option value="">Choose a knowledge topic…</option><option value="__new_topic__">Create a knowledge topic…</option>{topics.map(topic => <option key={topic.topicId} value={topic.topicId}>{destinationLabel(topic)}</option>)}</select></label>
      {topicId === '__new_topic__' ? <><label>Topic title<TextInput value={newTitle} maxLength={120} onChange={event => setNewTitle(event.target.value)} /></label>
        <label>Project<select value={spaceId} onChange={event => setSpaceId(event.target.value)}>
          <option value="">{inbox}</option>
          {Array.from(overviewById.values()).filter(project => project.hostId === 'local' &&
            project.categoryId !== INBOX_CATEGORY_ID && !project.readError).map(project =>
            <option key={project.spaceId} value={project.spaceId}>{projectLabel(project)}</option>)}
        </select></label></> : null}
      {error ? <p role="status" className="surface-inline-error">{error}</p> : null}{loading ? <p role="status">Reading Topics…</p> : null}
      <footer><Button type="button" onClick={onClose}>Cancel</Button><Button type="button" variant="primary" disabled={!topicId || (topicId === '__new_topic__' && !newTitle.trim())} onClick={continueCapture}>Continue</Button></footer>
    </Dialog.Content></DocumentOverlayPortal></Dialog.Root>
    <TopicKnowledgeEditor target={edit} onClose={() => setEdit(null)} onCreated={topic => {
      setTopics(current => [...current.filter(item => item.topicId !== topic.topicId), topic])
      setTopicId(topic.topicId)
    }} onSaved={(entry, noteIds) => { onSaved?.(entry, noteIds); onClose() }} />
  </>
}
