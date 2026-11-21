import { NoteFileContext } from '@agentmux/client-ui/components/NoteFileContext'
import { recallCardHref } from '@agentmux/core/notebook-observation'
import { recallOriginsForNote } from '@agentmux/client-ui/note/note-document'
import { useSavedNote } from '../lib/saved-note-read'
import { openRecallCardNote, type RecallDestination } from '../lib/recall-card-navigation'
import { useNoteLinkNavigation } from '../lib/use-note-link-navigation'
import { useNoteSourceTitle } from '../lib/note-source-name'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { NoteReferenceScope } from './NoteBlockEditor'
import { RecallCardContent } from './RecallCardBody'

/** Observe the exact Note occurrence while the card is visible in the conversation UI. */
export function SavedRecallCardBody({ destination, href }: { destination: RecallDestination; href: string }) {
  const { page, blockId } = destination
  const { result, retry } = useSavedNote(page)
  const ownedDocument = useWorkbenchDocument()
  const sourceName = useNoteSourceTitle()
  const links = useNoteLinkNavigation((target, block) => openRecallCardNote(target, block, ownedDocument))
  if (!result) return <p role="status">Reading saved content…</p>
  const retryButton = <button type="button" className="note-text-button" onClick={retry}>Retry saved content</button>
  if ('issue' in result) return <p role="status">{result.issue} {retryButton}</p>
  const occurrence = recallOriginsForNote(result.note).get(blockId)
  if (!occurrence || recallCardHref(occurrence.card) !== href) return <p role="status">This card could not be confirmed in its original Note. Refresh the Reading Points list. {retryButton}</p>
  if (!occurrence.body?.length) return <p>Only the source link was saved.</p>
  return <NoteFileContext.Provider value={page.resource}>
    <NoteReferenceScope knowledge={result.knowledge} sourceName={sourceName} onOpenLink={links.openLink}
      onOpen={(source, block) => { void links.openLink({ text: sourceName(source) ?? source.location.path, target: { noteId: source.note.noteId, blockId: block } }) }}>
      <RecallCardContent blocks={occurrence.body} />
    </NoteReferenceScope>
    {links.dialog}
  </NoteFileContext.Provider>
}
