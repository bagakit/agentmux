import type { Slice } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'
import { documentDraft } from './composer-document.js'
import { parseComposerDraft, selectedImageReference } from './composer-semantic-reference.js'
import { splitPastedImageReferences } from './pasted-image-reference.js'

const IMAGE_DRAFT = 'application/x-agentmux-image-draft'

function selectionDraft(slice: Slice): string {
  return documentDraft({ type: 'doc', content: slice.content.toJSON() })
}

/** The public clipboard contains the exact image text. Other draft atoms retain their own copy semantics. */
function imageText(draft: string, localSessionId?: string): string {
  if (!draft.includes('](agentmux-image:')) return draft
  return parseComposerDraft(draft).map(part => {
    if ('text' in part) return part.text
    const image = selectedImageReference(part.reference)
    if (!image) return part.raw
    if (localSessionId === undefined) return image.text
    // A different local Agent can use the pasted file as text, never another Session's upload.
    if (image.upload.hostId !== 'local' || image.upload.agentSessionId === localSessionId) return part.raw
    const segments = splitPastedImageReferences(image.text)
    return segments.length === 1 && segments[0]?.kind === 'image' ? image.text : part.raw
  }).join('')
}

export function composerClipboardText(slice: Slice): string {
  return imageText(selectionDraft(slice))
}

export function copyComposerImages(view: EditorView, event: ClipboardEvent): boolean {
  const data = event.clipboardData, { selection } = view.state
  if (!data || selection.empty || event.type === 'cut' && !view.editable) return false
  const slice = selection.content(), draft = selectionDraft(slice)
  if (!draft.includes('](agentmux-image:')) return false
  const { dom, text } = view.serializeForClipboard(slice)
  if (text === draft) return false
  data.clearData()
  data.setData('text/plain', text)
  data.setData('text/html', dom.innerHTML)
  // Only the private format carries the original immutable uploads back into the editor.
  try { data.setData(IMAGE_DRAFT, draft) } catch { /* Some hosts only support standard clipboard formats. */ }
  event.preventDefault()
  if (event.type === 'cut') view.dispatch(view.state.tr.deleteSelection().scrollIntoView().setMeta('uiEvent', 'cut'))
  return true
}

export function pastedComposerDraft(data: DataTransfer, localSessionId?: string): string {
  const plain = data.getData('text/plain').replace(/\r\n?/g, '\n')
  const privateDraft = data.types?.includes(IMAGE_DRAFT) ? data.getData(IMAGE_DRAFT) : ''
  const draft = privateDraft && imageText(privateDraft) === plain ? privateDraft : plain
  // Older clients placed the full draft in text/plain.
  return localSessionId === undefined ? draft : imageText(draft, localSessionId)
}
