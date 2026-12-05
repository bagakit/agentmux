import { memo, useMemo, type ComponentProps } from 'react'
import { dequal } from 'dequal'
import { NoteFileContext } from '@agentmux/client-ui/components/NoteFileContext'
import { fileUploadRevision } from '@agentmux/core/files'
import type { NotebookActor } from '@agentmux/core/notebook-catalog'
import { recallCardHref } from '@agentmux/core/notebook-observation'
import { recallOriginsForNote, type NoteDocument } from '@agentmux/client-ui/note/note-document'
import { noteContentSchema } from '@agentmux/client-ui/note/note-content-schema'
import { noteSemanticText } from '@agentmux/client-ui/note/note-wikilinks'
import { useAppStore } from '../store'
import type { FileDocument } from '../../../shared/contracts'
import { noteKnowledge } from '../lib/note-knowledge'
import { sameNoteResource } from '../lib/notebook-library'
import { repeatsRecallLine } from '../lib/recall-card-markdown'
import { recallCardUpdate } from '../lib/recall-card-update'
import { useSavedNote } from '../lib/saved-note-read'
import { openRecallCardNote, type RecallDestination } from '../lib/recall-card-navigation'
import { useNoteLinkNavigation } from '../lib/use-note-link-navigation'
import { useNoteSourceTitle } from '../lib/note-source-name'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { NoteReferenceScope } from './NoteBlockEditor'
import { RecallCardContent } from './RecallCardBody'
import { RecallCardLinkCopy, RecallCardReference, RecallKnowledgeCard } from './RecallKnowledgeCard'

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' })

// ReadOnlyBlock normally applies incoming changes asynchronously. Replace a changed
// body with its title in one render, keeping the editor and selection of untouched cards.
const SavedBody = memo(function SavedBody({ revision, blocks }: ComponentProps<typeof RecallCardContent> & { revision: string }) {
  return <RecallCardContent key={revision} blocks={blocks} />
}, (before, after) => dequal(before.blocks, after.blocks))

function CardUpdate({ edit, self, local }: { edit: ReturnType<typeof recallCardUpdate>; self: NotebookActor | null; local: boolean }) {
  const names = useAppStore(state => state.agentNames)
  if (!edit || !Number.isFinite(new Date(edit.at).valueOf())) return <small className="recall-card-update">{local ? '上次保存信息未确认' : '更新人和时间未确认'}</small>
  const at = new Date(edit.at)
  const identities = edit.actors.map(actor => actor.kind + ' · ' + actor.id).join('、')
  const label = edit.actors.map(actor => {
    if (actor.kind === 'agent') return names[actor.id] || actor.id
    if (self?.kind === actor.kind && self.id === actor.id) return '你'
    return actor.kind === 'device' ? '设备 ' + actor.id : actor.id
  }).join('、')
  return <small className="recall-card-update">
    {local && <span>上次保存</span>}
    <bdi title={identities}>{label}</bdi>{!local && <span>更新于</span>}
    <time dateTime={at.toISOString()}>{at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
  </small>
}

type PreviewDraft = FileDocument | 'unconfirmed' | undefined

function matchingCard(note: NoteDocument, blockId: string, href: string) {
  const occurrence = recallOriginsForNote(note).get(blockId)
  return occurrence && recallCardHref(occurrence.card) === href ? occurrence : undefined
}

// A draft keeps the saved revision across edits. Compare only this card's
// visible data and ignore out-of-band authorship on untouched paragraphs.
function visibleBody(body: ComponentProps<typeof RecallCardContent>['blocks'] | undefined) {
  return JSON.stringify(body ?? [], (key, value) => key === 'provenance' ? undefined : value)
}

function previewDraft(draft: PreviewDraft, { page, blockId }: RecallDestination, href: string,
  revision: string, original: NonNullable<ReturnType<typeof matchingCard>>) {
  if (!draft || draft === 'unconfirmed') return draft
  const { resource } = page
  const editing = draft.noteEditing
  if (draft.path !== resource.path || draft.revision !== revision || editing?.input || editing?.attempt?.phase === 'unknown' ||
    editing?.baseline && editing.baseline.revision !== revision ||
    draft.noteProvenance && !sameNoteResource(draft.noteProvenance.resource, resource)) return 'unconfirmed'
  const knowledge = noteKnowledge([{ location: { workspaceId: resource.workspaceId, path: resource.path }, document: draft }])
  const note = knowledge.sources[0]?.note
  if (note?.noteId !== page.noteId) return 'unconfirmed'
  const occurrence = matchingCard(note, blockId, href)
  if (!occurrence) return 'unconfirmed'
  const body = visibleBody(occurrence.body)
  if (occurrence.card.title === original.card.title && body === visibleBody(original.body)) return
  return { occurrence, knowledge, revision: fileUploadRevision(new TextEncoder().encode(body)) }
}

/** The graph supplies an address. Both the title and body belong to one verified occurrence. */
export function SavedRecallCardBody({ destination, href, observation, bookmark, onOpen, preview }: {
  preview?: { self: NotebookActor | null; draft: PreviewDraft }
  destination: RecallDestination; href: string; observation: object; bookmark: string | undefined; onOpen(document: Document): void
}) {
  const { page, blockId } = destination
  const { result, retry, refreshing } = useSavedNote(page, true, observation)
  const ownedDocument = useWorkbenchDocument()
  const sourceName = useNoteSourceTitle()
  const links = useNoteLinkNavigation((target, block) => openRecallCardNote(target, block, ownedDocument))
  const draft = preview?.draft
  const showUpdate = !!preview
  const view = useMemo(() => {
    if (!result || 'issue' in result) return
    const original = matchingCard(result.note, blockId, href)
    if (!original) return
    const candidate = previewDraft(draft, destination, href, result.revision, original)
    const local = candidate === 'unconfirmed' ? undefined : candidate
    const occurrence = local?.occurrence ?? original
    const first = occurrence.body?.[0]
    const line = first ? noteSemanticText(noteContentSchema.nodeFromJSON(first), '\n').split('\n', 1)[0]!.trim() : ''
    const sentence = sentences.segment(line).containing(0)?.segment.trim()
    const showTitle = occurrence.card.title !== sentence && !repeatsRecallLine(occurrence.card.title, line)
    const edit = showUpdate ? recallCardUpdate(result.knowledge.sources[0], original.legacyContainerId ?? blockId) : undefined
    return { knowledge: local?.knowledge ?? result.knowledge, revision: local?.revision ?? result.revision,
      local: !!local, unconfirmed: candidate === 'unconfirmed', edit, showTitle, title: occurrence.card.title, body: occurrence.body, line, sentence }
  }, [result, destination, blockId, href, draft, showUpdate])
  const retryButton = <button type="button" className="note-text-button" onClick={retry}>重新读取正文</button>
  return <RecallKnowledgeCard title={view?.title ?? page.title}
    showTitle={!!view?.showTitle}
    showsBookmark={!!view && !!bookmark && (bookmark === view.title || bookmark === view.line || bookmark === view.sentence)}
    reference={<div className="recall-card-reference-actions">
      <RecallCardReference label={page.title} openLabel={`打开笔记「${page.title}」`} onOpen={onOpen} />
      <RecallCardLinkCopy noteId={page.noteId} blockId={blockId} resource={page.resource} />
    </div>}>
    {!result ? <p role="status">正在读取已保存的正文…</p>
      : 'issue' in result ? <p role="status">无法更新卡片。{result.issue} {retryButton}</p>
      : !view ? <p role="status">暂时无法在原笔记中确认这张卡片。可刷新阅读点列表。 {retryButton}</p>
      : <>
        {preview && <div className="recall-card-preview__version">
          {view.local && <span className="recall-card-preview__draft" role="status">本机草稿 · 未保存</span>}
          {view.unconfirmed && <span role="status">草稿待核对，当前显示已保存版本</span>}
          <CardUpdate edit={view.edit} self={preview.self} local={view.local} />
        </div>}
        {refreshing ? <span className="recall-card-updating" role="status">正在更新，当前显示上次读取的内容。</span> : null}
        {view.body?.length ? <NoteFileContext.Provider value={page.resource}>
          <NoteReferenceScope knowledge={view.knowledge} sourceName={sourceName} onOpenLink={links.openLink}
            onOpen={(source, block) => { void links.openLink({ text: sourceName(source) ?? source.location.path, target: { noteId: source.note.noteId, blockId: block } }) }}>
            <SavedBody revision={view.revision} blocks={view.body} />
          </NoteReferenceScope>
          {links.dialog}
        </NoteFileContext.Provider> : <p>已保存原消息链接。</p>}
      </>}
  </RecallKnowledgeCard>
}
