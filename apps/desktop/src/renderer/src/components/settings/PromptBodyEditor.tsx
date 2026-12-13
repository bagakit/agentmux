import { useImperativeHandle, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { promptReferences } from '@agentmux/core/prompt-library'
import type { ComposerShortcut } from '../../../../shared/contracts'
import type { ComposerCompletionEditorProps } from '@agentmux/client-ui/components/ComposerCompletionEditor'
import type { ComposerTextareaProps } from '@agentmux/client-ui/input'
import { composerWordBefore } from '@agentmux/client-ui/composer-completion'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'

type Bindings = Parameters<NonNullable<ComposerCompletionEditorProps['renderEditor']>>[0]

/** Only the durable source owns identity. A label is a decoration, never a lookup key. */
function project(source: string, library: Record<string, ComposerShortcut>) {
  const spans: { start: number; end: number; raw: string }[] = []
  let text = '', offset = 0
  for (const { id, from, to } of promptReferences(source)) {
    const prompt = Object.hasOwn(library, id) ? library[id] : undefined
    text += source.slice(offset, from)
    const start = text.length
    text += '⟦' + (prompt ? prompt.label.trim() || prompt.keyword.trim() : 'Missing prompt').replace(/[\r\n]/g, ' ') + '⟧'
    spans.push({ start, end: text.length, raw: source.slice(from, to) })
    offset = to
  }
  text += source.slice(offset)
  function slice(from: number, to: number) {
    let result = '', pos = from
    for (const span of spans) {
      if (span.start < from || span.end > to) continue
      result += text.slice(pos, span.start) + span.raw
      pos = span.end
    }
    return result + text.slice(pos, to)
  }
  return { text, spans, slice }
}

type NativeInput = Pick<ComposerTextareaProps, 'value' | 'references' | 'onValueChange' | 'onInput' | 'onSelect' | 'onKeyDown' |
  'onFocus' | 'onPaste' | 'onCompositionStartCapture' | 'onCompositionEndCapture' | 'onCopy' | 'onCut'>

export function PromptBodyEditor({ bindings, input, prompt, library, children }: {
  bindings: Bindings
  input: RefObject<HTMLTextAreaElement | null>
  prompt: ComposerShortcut
  library: Record<string, ComposerShortcut>
  children(props: NativeInput): ReactNode
}) {
  const view = project(prompt.body, library)
  // The browser records the visible spelling, not the underlying reference. Keep only
  // the displaced atoms for native undo/redo, scoped to this original prompt.
  const removed = useRef<{ undo: typeof view.spans[]; redo: typeof view.spans[] }>({ undo: [], redo: [] })
  const inputType = useRef('')
  const composing = useRef(false)
  const pending = useRef<number | null>(null)
  const replacement = useRef<string | null>(null)
  useLayoutEffect(() => {
    removed.current = { undo: [], redo: [] }
    pending.current = null
    inputType.current = ''
  }, [prompt.id])
  function report(node: HTMLTextAreaElement) {
    const { selectionStart: from, selectionEnd: to, value } = node
    bindings.onSelectionChange({ from, to, before: composerWordBefore(value, from), after: value.slice(to, to + 1), composing: composing.current })
  }
  useLayoutEffect(() => {
    const node = input.current
    if (node && pending.current !== null) {
      node.setSelectionRange(pending.current, pending.current)
      pending.current = null
      report(node)
    }
  })
  function insert(from: number, to: number, source: string, skipSpace = false) {
    const node = input.current
    if (!node || composing.current || node.value !== view.text) return false
    const text = project(source, library).text
    const body = view.slice(0, from) + source + view.slice(to, view.text.length)
    pending.current = from + text.length + Number(skipSpace)
    node.focus()
    node.setSelectionRange(from, to)
    // Chromium's native edit retains Undo. A host without insertText still receives the same source.
    replacement.current = body
    try {
      if (!node.ownerDocument.execCommand?.('insertText', false, text)) bindings.onValueChange(body)
    } finally { replacement.current = null }
    return true
  }
  useImperativeHandle(bindings.insertionRef, () => ({
    replace(value) { insert(0, view.text.length, value) },
    async insert(resolve) { const value = await resolve(); if (value) this.replaceRange?.(null, value) },
    replaceRange(range, value) {
      const node = input.current
      if (!node) return false
      const { from, to } = range ?? { from: node.selectionStart, to: node.selectionEnd }
      if (range && (view.text.slice(from, to) !== range.expected || node.selectionStart !== to || node.selectionEnd !== to)) return false
      const before = view.text.slice(from - 1, from), after = view.text.slice(to, to + 1)
      const prefix = !range && /\S/u.test(before) ? ' ' : ''
      const suffix = !/\s$/u.test(value) && !/\s/u.test(after) ? ' ' : ''
      return insert(from, to, prefix + value + suffix, after === ' ')
    }
  }))
  function copy(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    const node = event.currentTarget
    const value = view.slice(node.selectionStart, node.selectionEnd)
    if (value === view.text.slice(node.selectionStart, node.selectionEnd)) return
    event.clipboardData.setData('text/plain', value)
    event.preventDefault()
    if (event.type === 'cut') insert(node.selectionStart, node.selectionEnd, '')
  }
  return children({
    value: view.text, references: view.spans, onCopy: copy, onCut: copy,
    onPaste(event) {
      const source = event.clipboardData.getData('text/plain')
      if (promptReferences(source).next().done) return
      const node = event.currentTarget
      if (insert(node.selectionStart, node.selectionEnd, source.replace(/\r\n?/g, '\n'))) event.preventDefault()
    },
    onInput(event) {
      inputType.current = (event.nativeEvent as InputEvent).inputType
      report(event.currentTarget)
    },
    onFocus: event => report(event.currentTarget),
    onSelect(event) {
      const node = event.currentTarget
      if (!composing.current && node.value === view.text) {
        let { selectionStart: from, selectionEnd: to } = node
        for (const span of view.spans) {
          if (from > span.start && from < span.end) from = span.start
          if (to > span.start && to < span.end) to = span.end
        }
        if (from !== node.selectionStart || to !== node.selectionEnd) node.setSelectionRange(from, to)
      }
      report(node)
    },
    onCompositionStartCapture(event) { composing.current = true; report(event.currentTarget) },
    onCompositionEndCapture(event) { composing.current = false; report(event.currentTarget) },
    onValueChange(next) {
      const undo = inputType.current === 'historyUndo', redo = inputType.current === 'historyRedo'
      const history = removed.current
      if (!undo && !redo) history.redo.length = 0
      if (!view.spans.length && !undo && !redo) return bindings.onValueChange(replacement.current ?? next)
      // Native typing or paste replaces one range. Preserve intact atoms on both sides,
      // including when adjacent prompts have identical labels but different identities.
      const end = input.current?.selectionEnd ?? next.length
      let left = 0, tail = 0
      while (tail < next.length - end && tail < view.text.length && next.at(-1 - tail) === view.text.at(-1 - tail)) tail++
      while (left < end && left < view.text.length - tail && next[left] === view.text[left]) left++
      const lost = view.spans.filter(span => span.end > left && span.start < view.text.length - tail)
      if (lost.length) (undo ? history.redo : history.undo).push(lost)
      if (replacement.current !== null) return bindings.onValueChange(replacement.current)
      const restore = undo ? history.undo : redo ? history.redo : undefined
      const returned = restore?.at(-1)
      let middle = next.slice(left, next.length - tail)
      if (returned?.every(span => span.start >= left && span.end <= next.length - tail &&
          next.slice(span.start, span.end) === project(span.raw, library).text)) {
        // Native undo of Backspace can select the restored label. Leave the caret
        // after the reference so continuing to type cannot replace it accidentally.
        pending.current = returned.at(-1)!.end
        restore!.pop()
        for (const span of returned.reverse()) {
          middle = middle.slice(0, span.start - left) + span.raw + middle.slice(span.end - left)
        }
      }
      bindings.onValueChange(view.slice(0, left) + middle + view.slice(view.text.length - tail, view.text.length))
    },
    onKeyDown(event) {
      if (composing.current || isImeOwnedKeyboardEvent(event)) return
      const node = event.currentTarget
      const { selectionStart: from, selectionEnd: to } = node
      if (from === to && (event.key === 'Backspace' || event.key === 'Delete')) {
        const span = view.spans.find(item => event.key === 'Backspace' ? item.end === from : item.start === from)
        if (span) node.setSelectionRange(span.start, span.end)
      }
      bindings.onKeyDown(event.nativeEvent, from, from === to)
      if (event.nativeEvent.defaultPrevented) { event.preventDefault(); event.stopPropagation() }
    }
  })
}
