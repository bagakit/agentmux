import type { Editor } from '@tiptap/core'
import { Decoration } from '@tiptap/pm/view'
import { createSemanticIconElement } from '../theme/icon-sprite.js'
import { PASTED_IMAGE_MIME_TYPES, PASTED_IMAGE_MAX_BYTES } from './pasted-images.js'

/** Presentation of a user-selected file. Only the resource owner produces the actual draft reference. */
export type ComposerImagePreparation = {
  file: File
  cancel: AbortController
  result: Promise<string | null>
}

/** A preview lives until the gesture settles, including while history temporarily hides its draft. */
export function createImagePreviews(editor: Editor, images: readonly ComposerImagePreparation[]) {
  const document = editor.view.dom.ownerDocument
  return images.map(image => {
    const { file, cancel, result } = image
    const tile = document.createElement('span')
    tile.className = 'composer-image composer-image-preparation'
    tile.contentEditable = 'false'
    const name = file.name || 'Image'
    tile.title = name
    tile.dataset.state = 'preparing'
    tile.setAttribute('aria-busy', 'true')
    const preview = document.createElement('span')
    preview.className = 'composer-image-preparation__preview'
    preview.setAttribute('role', 'img')
    preview.setAttribute('aria-label', 'Preparing ' + name)
    preview.append(createSemanticIconElement('object.image', document, { size: 14 }))
    const filename = document.createElement('span')
    filename.textContent = name
    preview.append(filename)
    let url: string | undefined
    const urls = document.defaultView?.URL
    if (urls?.createObjectURL && file.size <= PASTED_IMAGE_MAX_BYTES && Object.values(PASTED_IMAGE_MIME_TYPES).includes(file.type)) {
      try { url = urls.createObjectURL(file) } catch { /* The filename still identifies the original item. */ }
    }
    if (url) {
      const thumb = document.createElement('img')
      thumb.alt = ''
      thumb.decoding = 'async'
      thumb.loading = 'lazy'
      thumb.onload = () => { tile.dataset.preview = 'true' }
      thumb.src = url
      preview.append(thumb)
    }
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'composer-image__remove'
    button.setAttribute('aria-label', 'Cancel ' + name)
    button.title = 'Cancel ' + name
    button.append(createSemanticIconElement('action.close', document, { size: 10 }))
    button.onmousedown = event => event.preventDefault()
    button.onclick = () => {
      const restoreFocus = document.activeElement === button
      cancel.abort()
      if (restoreFocus && !editor.isDestroyed) editor.view.focus()
    }
    const status = document.createElement('span')
    status.className = 'composer-image-preparation__state'
    status.setAttribute('aria-hidden', 'true')
    status.append(createSemanticIconElement('status.waiting', document, { size: 11 }))
    tile.append(status, preview, button)
    function releasePreview() { if (url) { urls!.revokeObjectURL(url); url = undefined } }
    function hide() { tile.hidden = true; releasePreview() }
    cancel.signal.addEventListener('abort', hide, { once: true })
    void result.then(reference => {
      if (!reference || cancel.signal.aborted) { hide(); return }
      status.replaceChildren(createSemanticIconElement('status.saved', document, { size: 11 }))
      tile.dataset.state = 'ready'
      tile.setAttribute('aria-busy', 'false')
      preview.setAttribute('aria-label', 'Prepared ' + name)
    })
    const stopEvent = (event: Event) => button.contains(event.target as Node)
    return {
      at: (position: number, side: number) => Decoration.widget(position, tile, { side, ignoreSelection: true, stopEvent }),
      dispose() {
        cancel.signal.removeEventListener('abort', hide)
        releasePreview()
      }
    }
  })
}
