import type { Editor } from '@tiptap/core'
import type { EditorView } from '@tiptap/pm/view'

// Both scrolling away and opening a preview can put the caret off screen on purpose.
// Resume following it as soon as the draft or insertion point changes.
const reading = new WeakMap<EditorView, { doc: WeakRef<Editor['state']['doc']>; head: number }>()

export function setComposerReading(view: EditorView, active: boolean) {
  const { doc, selection } = view.state
  if (active) reading.set(view, { doc: new WeakRef(doc), head: selection.head })
  else reading.delete(view)
}

// A transaction can finish before React mounts its inline nodes or a preview decodes.
// Observe only those nodes. A batch of references needs just one caret check per layout.
function referenceLayout(editor: Editor) {
  const viewport = editor.view.dom
  function outside() {
    const caret = editor.view.coordsAtPos(editor.state.selection.head)
    const bounds = viewport.getBoundingClientRect()
    return caret.bottom > bounds.bottom || caret.top < bounds.top
  }
  function recordScroll() {
    setComposerReading(editor.view, outside())
  }
  function startReading() {
    // The compositor can scroll before a passive wheel listener runs. Check the
    // resulting viewport on scroll, never infer movement from a click or wheel.
    viewport.addEventListener('scroll', recordScroll, { once: true })
  }
  function revealCaret() {
    const { view, state } = editor
    if (!view.hasFocus() || !state.selection.empty) return
    if (view.composing) {
      viewport.addEventListener('compositionend', revealCaret, { once: true })
      return
    }
    const position = reading.get(view)
    if (position?.doc.deref() === state.doc && position.head === state.selection.head) return
    if (viewport.scrollHeight <= viewport.clientHeight) return
    if (outside()) editor.commands.scrollIntoView()
  }
  const observer = new ResizeObserver(revealCaret)
  observer.observe(viewport)
  const gestures = ['wheel', 'touchmove', 'pointerdown']
  for (const event of gestures) viewport.addEventListener(event, startReading, { passive: true })
  let count = 0
  return (element: HTMLElement) => {
    count++
    observer.observe(element)
    return () => {
      observer.unobserve(element)
      if (--count) return
      observer.disconnect()
      viewport.removeEventListener('compositionend', revealCaret)
      viewport.removeEventListener('scroll', recordScroll)
      for (const event of gestures) viewport.removeEventListener(event, startReading)
      layouts.delete(editor)
    }
  }
}

const layouts = new WeakMap<Editor, ReturnType<typeof referenceLayout>>()

export function observeComposerReference(editor: Editor, element: HTMLElement) {
  let observe = layouts.get(editor)
  if (!observe) {
    observe = referenceLayout(editor)
    layouts.set(editor, observe)
  }
  return observe(element)
}
