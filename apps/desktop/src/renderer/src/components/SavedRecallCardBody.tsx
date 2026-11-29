import { memo, useMemo, type ComponentProps } from 'react'
import { dequal } from 'dequal'
import { NoteFileContext } from '@agentmux/client-ui/components/NoteFileContext'
import { recallCardHref } from '@agentmux/core/notebook-observation'
import { recallOriginsForNote } from '@agentmux/client-ui/note/note-document'
import { noteContentSchema } from '@agentmux/client-ui/note/note-content-schema'
import { noteSemanticText } from '@agentmux/client-ui/note/note-wikilinks'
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

/** The graph supplies an address. Both the title and body belong to one verified occurrence. */
export function SavedRecallCardBody({ destination, href, observation, bookmark, onOpen }: {
  destination: RecallDestination; href: string; observation: object; bookmark: string | undefined; onOpen(document: Document): void
}) {
  const { page, blockId } = destination
  const { result, retry, refreshing } = useSavedNote(page, true, observation)
  const ownedDocument = useWorkbenchDocument()
  const sourceName = useNoteSourceTitle()
  const links = useNoteLinkNavigation((target, block) => openRecallCardNote(target, block, ownedDocument))
  const saved = useMemo(() => {
    if (!result || 'issue' in result) return
    const occurrence = recallOriginsForNote(result.note).get(blockId)
    if (!occurrence || recallCardHref(occurrence.card) !== href) return
    const first = occurrence.body?.[0]
    const line = first ? noteSemanticText(noteContentSchema.nodeFromJSON(first), '\n').split('\n', 1)[0]!.trim() : ''
    const sentence = sentences.segment(line).containing(0)?.segment.trim()
    return { ...result, title: occurrence.card.title, body: occurrence.body, line, sentence }
  }, [result, blockId, href])
  const retryButton = <button type="button" className="note-text-button" onClick={retry}>重新读取正文</button>
  return <RecallKnowledgeCard title={saved?.title ?? page.title}
    showTitle={!!saved && saved.title !== saved.line && saved.title !== saved.sentence}
    showsBookmark={!!saved && !!bookmark && (bookmark === saved.title || bookmark === saved.line || bookmark === saved.sentence)}
    reference={<div className="recall-card-reference-actions">
      <RecallCardReference label={page.title} openLabel={`打开笔记「${page.title}」`} onOpen={onOpen} />
      <RecallCardLinkCopy noteId={page.noteId} blockId={blockId} resource={page.resource} />
    </div>}>
    {!result ? <p role="status">正在读取已保存的正文…</p>
      : 'issue' in result ? <p role="status">无法更新卡片。{result.issue} {retryButton}</p>
      : !saved ? <p role="status">暂时无法在原笔记中确认这张卡片。可刷新阅读点列表。 {retryButton}</p>
      : <>
        {refreshing ? <span className="recall-card-updating" role="status">正在更新，当前显示上次读取的内容。</span> : null}
        {saved.body?.length ? <NoteFileContext.Provider value={page.resource}>
          <NoteReferenceScope knowledge={saved.knowledge} sourceName={sourceName} onOpenLink={links.openLink}
            onOpen={(source, block) => { void links.openLink({ text: sourceName(source) ?? source.location.path, target: { noteId: source.note.noteId, blockId: block } }) }}>
            <SavedBody revision={saved.revision} blocks={saved.body} />
          </NoteReferenceScope>
          {links.dialog}
        </NoteFileContext.Provider> : <p>已保存原消息链接。</p>}
      </>}
  </RecallKnowledgeCard>
}
