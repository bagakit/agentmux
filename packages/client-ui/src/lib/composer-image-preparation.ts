import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { createSemanticIconElement } from '../theme/icon-sprite.js'
import { PASTED_IMAGE_MIME_TYPES, PASTED_IMAGE_MAX_BYTES } from './pasted-images.js'

/** Presentation of a user-selected file. Only the resource owner produces the actual draft reference. */
export type ComposerImagePreparation = {
  file: File
  cancel: AbortController
  result: Promise<string | null>
}

export const imagePreparationKey = new PluginKey<DecorationSet>('composerImagePreparations')
export const composerImagePreparation = Extension.create({
  name: 'composerImagePreparations',
  addProseMirrorPlugins() {
    return [new Plugin<DecorationSet>({
      key: imagePreparationKey,
      state: {
        init: () => DecorationSet.empty,
        apply(tr, current) {
          const change = tr.getMeta(imagePreparationKey) as { add?: Decoration[]; remove?: object; commit?: object } | undefined
          // Normal typing stays after the previews. An earlier paste settling at
          // the same caret goes before them, in the original gesture order.
          if (change?.commit) {
            const remaining = current.find(undefined, undefined, spec => spec.owner !== change.commit)
            return DecorationSet.create(tr.doc, remaining.map(widget =>
              Decoration.widget(tr.mapping.map(widget.from), widget.spec.tile, widget.spec)))
          }
          const mapped = current.map(tr.mapping, tr.doc)
          if (change?.add) return mapped.add(tr.doc, change.add)
          if (change?.remove) return mapped.remove(mapped.find(undefined, undefined, spec => spec.owner === change.remove))
          return mapped
        }
      },
      props: { decorations: state => imagePreparationKey.getState(state) }
    })]
  }
})

// Negative widget sides keep the caret after each preview. Increase in paste order.
let gestureOrder = Number.MIN_SAFE_INTEGER
export function showPreparingImages(editor: Editor, images: readonly ComposerImagePreparation[]) {
  const document = editor.view.dom.ownerDocument
  const owner = {}
  const decorations = images.map(image => {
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
    return Decoration.widget(editor.state.selection.from, tile, {
      owner, tile, side: ++gestureOrder, ignoreSelection: true,
      stopEvent: event => button.contains(event.target as Node),
      destroy() {
        cancel.signal.removeEventListener('abort', hide)
        releasePreview()
      }
    })
  })
  editor.view.dispatch(editor.state.tr.setMeta(imagePreparationKey, { add: decorations }))
  return {
    owner,
    position: () => imagePreparationKey.getState(editor.state)?.find(undefined, undefined, spec => spec.owner === owner)[0]?.from,
    hide() {
      if (!editor.isDestroyed && this.position() !== undefined) editor.view.dispatch(editor.state.tr.setMeta(imagePreparationKey, { remove: owner }))
    }
  }
}
