import { useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ClientUiProvider } from '@agentmux/client-ui/platform'
import { AgentComposer } from '@agentmux/client-ui/components/AgentComposer'
import { mountThemeRuntime } from '@agentmux/client-ui/theme'
import '../../../src/renderer/src/styles/tokens.css'
import '@agentmux/client-ui/styles/semantic-icons.css'
import '@agentmux/client-ui/styles/composer.css'
import { Peer, label } from 'fixture-peer'
import './fixture.css'

mountThemeRuntime()
const platform = { overlayContainer: () => document.body, bindComposerFocus: () => () => {} }
const root = createRoot(document.querySelector('#root'))
const values = new Map()
const lastDecorationSnapshots = new Map()
let serial = 0
let active
let measuring = true
let setDraft
const submissions = []
const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve()))
const summarizeText = value => ({ length: value.length, tail: value.slice(-160) })

window.__composerPerformance = {
  counters: { markdown: 0, markdownItems: 0, keyword: 0, keywordItems: 0, fold: 0, foldItems: 0 },
  reset() { this.counters = { markdown: 0, markdownItems: 0, keyword: 0, keywordItems: 0, fold: 0, foldItems: 0 } },
  recordDecorations(kind, count) { this.counters[kind] += 1; this.counters[`${kind}Items`] = (this.counters[`${kind}Items`] ?? 0) + count },
  recordFold(expanded, count) { this.counters.fold += 1; this.counters.foldItems += count; this.counters.foldExpanded = expanded },
  snapshot() { return { ...this.counters } }
}

window.addEventListener('keydown', event => {
  if (!measuring || event.key === 'Shift') return
  if (active || !event.isTrusted) throw new Error('Overlapping or untrusted edit')
  active = {
    timeStamp: event.timeStamp, field: event.target.closest('section').id, key: event.key, shift: event.shiftKey,
    start: performance.now(), ready: Promise.withResolvers()
  }
}, true)
window.addEventListener('input', event => {
  if (active && event.isTrusted) active.input ??= performance.now()
}, true)

function Controlled({ id, initial }) {
  const [value, setValue] = useState(initial)
  useLayoutEffect(() => {
    if (id === 'agent') setDraft = setValue
    values.set(id, value)
    if (active?.field !== id) return
    const sample = active
    sample.commit = performance.now()
    requestAnimationFrame(() => sample.ready.resolve(performance.now()))
  }, [id, value])
  const props = { value, onChange: setValue, onSubmit: () => submissions.push(value) }
  return <section id={id}>
    <h2>{id === 'agent' ? 'AgentMux · AgentComposer' : label}</h2>
    {id === 'agent' ? <AgentComposer {...props} placeholder="Message" disabled={false} /> : <Peer {...props} />}
  </section>
}

function findField(id) {
  return document.querySelector('#' + id + ' [contenteditable=true], #' + id + ' textarea')
}

function field(id) {
  const element = findField(id)
  if (!element) throw new Error('Missing editor for ' + id)
  return element
}

function editorText(element, id) {
  if (element instanceof HTMLTextAreaElement) return element.value
  return id === 'agent' ? Array.from(element.querySelectorAll('p'), paragraph => paragraph.innerText).join('\n') : element.innerText
}

const contentEditableBlockTags = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DIV', 'DL', 'DT', 'DD', 'FIELDSET',
  'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV',
  'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL'])

function contentEditableTextBefore(element, selection) {
  let text = ''
  let reached = false
  const append = node => {
    if (reached) return
    if (node === selection.focusNode) {
      if (node.nodeType === Node.TEXT_NODE) text += node.textContent.slice(0, selection.focusOffset)
      else for (let index = 0; index < selection.focusOffset; index++) append(node.childNodes[index])
      reached = true
      return
    }
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.textContent
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    if (node.tagName === 'BR') {
      text += '\n'
      return
    }
    for (const child of node.childNodes) {
      append(child)
      if (reached) return
    }
    if (node !== element && node.nextSibling && contentEditableBlockTags.has(node.tagName) && !text.endsWith('\n')) text += '\n'
  }
  append(element)
  return text
}

function assertCaret(element, expected, caret) {
  if (element instanceof HTMLTextAreaElement) {
    if (element.selectionStart !== element.selectionEnd || element.selectionStart !== caret) throw new Error('Wrong textarea caret')
    return
  }
  const selection = getSelection()
  if (!selection.isCollapsed || !element.contains(selection.focusNode)) throw new Error('Lost caret in composer')
  if (!element.editor) {
    const actual = contentEditableTextBefore(element, selection)
    const expectedPrefix = expected.slice(0, caret)
    if (actual !== expectedPrefix) throw new Error('Exact contenteditable caret mismatch ' + JSON.stringify({
      actual, expected: expectedPrefix, html: element.innerHTML, focusNode: selection.focusNode?.nodeName, focusOffset: selection.focusOffset
    }))
    return
  }
  const paragraphs = Array.from(element.querySelectorAll('p'))
  const row = paragraphs.findIndex(paragraph => paragraph.contains(selection.focusNode))
  if (row < 0) throw new Error('Caret is outside a composer paragraph')
  const range = document.createRange()
  range.setStart(paragraphs[row], 0)
  range.setEnd(selection.focusNode, selection.focusOffset)
  const column = range.toString().length
  const expectedLines = expected.slice(0, caret).split('\n')
  const expectedPosition = { row: expectedLines.length - 1, column: expectedLines.at(-1).length }
  const editorSelection = element.editor?.state.selection
  const modelPosition = editorSelection ? { row: editorSelection.$head.index(0), column: editorSelection.$head.parentOffset } : null
  const actualPosition = { row, column }
  if (!editorSelection?.empty || actualPosition.row !== expectedPosition.row || actualPosition.column !== expectedPosition.column ||
      modelPosition?.row !== expectedPosition.row || modelPosition?.column !== expectedPosition.column) {
    throw new Error('Exact paragraph caret mismatch ' + JSON.stringify({ dom: actualPosition, model: modelPosition, expected: expectedPosition }))
  }
}

function verify(id, expected, caret) {
  const element = field(id)
  const text = editorText(element, id)
  const actual = values.get(id)
  if (actual !== (element instanceof HTMLTextAreaElement ? text : id === 'agent' ? text : actual) ||
      text !== expected || submissions.length || document.activeElement !== element) {
    throw new Error(JSON.stringify({ id, expected: expected.slice(-80), text: text.slice(-80), host: actual?.slice(-80),
      submissions, focused: document.activeElement === element }))
  }
  assertCaret(element, expected, caret)
}

function foldState() {
  const toggle = document.querySelector('.composer-long-paste-toggle')
  return {
    present: Boolean(toggle),
    expanded: toggle?.getAttribute('aria-expanded') === 'true',
    hidden: document.querySelectorAll('.composer-long-paste-hidden').length
  }
}

function foldVisibility(id = 'agent') {
  const element = field(id)
  if (element instanceof HTMLTextAreaElement) return { caretVisible: true, tailVisible: true, buttonVisible: false, overlap: 0 }
  const viewport = element.getBoundingClientRect()
  const editor = element.editor
  const caret = editor.view.coordsAtPos(editor.state.selection.head)
  const toggle = element.closest('.composer')?.querySelector('.composer-long-paste-toggle')
  const toggleRect = toggle?.getBoundingClientRect()
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  let last
  while (walker.nextNode()) {
    const node = walker.currentNode
    if (!node.textContent || node.parentElement?.closest('.composer-long-paste-hidden, .composer-long-paste-toggle, [contenteditable="false"]')) continue
    last = node
  }
  if (!last) return { caretVisible: false, tailVisible: false, buttonVisible: false, overlap: 0 }
  const tailRange = document.createRange()
  tailRange.setStart(last, last.textContent.length - 1)
  tailRange.setEnd(last, last.textContent.length)
  const tail = tailRange.getBoundingClientRect()
  const overlap = toggleRect
    ? Math.max(0, Math.min(tail.right, toggleRect.right) - Math.max(tail.left, toggleRect.left)) *
      Math.max(0, Math.min(tail.bottom, toggleRect.bottom) - Math.max(tail.top, toggleRect.top))
    : 0
  const within = rect => rect.top >= viewport.top - 1 && rect.bottom <= viewport.bottom + 1 &&
    rect.left >= viewport.left - 1 && rect.right <= viewport.right + 1
  return { caretVisible: within(caret), tailVisible: within(tail), buttonVisible: !toggleRect || within(toggleRect), overlap }
}

function selectionState(id) {
  const element = field(id)
  if (element instanceof HTMLTextAreaElement) return { start: element.selectionStart, end: element.selectionEnd, empty: element.selectionStart === element.selectionEnd }
  const editor = element.editor
  const selection = getSelection()
  const paragraphs = Array.from(element.querySelectorAll('p'))
  const row = paragraphs.findIndex(paragraph => paragraph.contains(selection.focusNode))
  let column = null
  if (row >= 0 && selection.isCollapsed) {
    const range = document.createRange()
    range.setStart(paragraphs[row], 0)
    range.setEnd(selection.focusNode, selection.focusOffset)
    column = range.toString().length
  }
  if (!editor) {
    const prefix = contentEditableTextBefore(element, selection)
    const lines = prefix.split('\n')
    return { start: null, end: null, empty: selection.isCollapsed, row: lines.length - 1, column: lines.at(-1).length }
  }
  return { start: editor.state.selection.from, end: editor.state.selection.to, empty: editor.state.selection.empty, row, column }
}

function decorationDelta(before, after) {
  return Object.fromEntries(Object.keys(after).map(key => [key, (after[key] ?? 0) - (before[key] ?? 0)]))
}

window.comparison = {
  finishTiming() { measuring = false },
  replace(value) { setDraft(value) },
  async reset(initial) {
    const previous = findField('agent')
    submissions.length = 0
    lastDecorationSnapshots.clear()
    window.__composerPerformance.reset()
    root.render(<ClientUiProvider key={++serial} platform={platform}>
      <h1>Message editing <small>{initial.length.toLocaleString('en-US')} initial characters</small></h1>
      <Controlled id="agent" initial={initial} />
      <Controlled id="peer" initial={initial} />
    </ClientUiProvider>)
    const start = performance.now()
    while (!findField('agent') || findField('agent') === previous || !findField('peer')) {
      if (performance.now() - start > 5000) throw new Error('Editors did not remount')
      await frame()
    }
    await frame()
  },
  async focus(id, initial, caret) {
    const element = field(id)
    if (element.editor) element.editor.view.focus()
    else element.focus()
    if (element instanceof HTMLTextAreaElement) element.setSelectionRange(caret, caret)
    else getSelection().collapse(document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode(), caret)
    await frame()
    await frame()
    verify(id, initial, caret)
    lastDecorationSnapshots.set(id, window.__composerPerformance.snapshot())
  },
  async read(id, key, expected, caret) {
    const sample = active
    if (sample?.field !== id || sample.key !== key || sample.shift !== (key === 'Enter')) throw new Error('Missing or wrong key')
    const timer = setTimeout(() => sample.ready.reject(new Error('No controlled commit')), 2000)
    const nextFrame = await sample.ready.promise
    clearTimeout(timer)
    verify(id, expected, caret)
    active = undefined
    const currentDecorations = window.__composerPerformance.snapshot()
    const previousDecorations = lastDecorationSnapshots.get(id) ?? currentDecorations
    lastDecorationSnapshots.set(id, currentDecorations)
    return {
      timeStamp: sample.timeStamp, input: sample.input == null ? null : sample.input - sample.start,
      commit: sample.commit - sample.start, frame: nextFrame - sample.start,
      body: values.get(id), caret, selection: selectionState(id),
      decorations: decorationDelta(previousDecorations, currentDecorations)
    }
  },
  async readCaret(id, key, expected, caret) {
    const sample = active
    if (sample?.field !== id || sample.key !== key || sample.shift !== (key === 'Enter')) throw new Error('Missing or wrong key')
    const timer = setTimeout(() => {
      const element = field(id)
      sample.ready.reject(new Error('No controlled commit ' + JSON.stringify({
        live: summarizeText(values.get(id)), dom: summarizeText(editorText(element, id)),
        focused: document.activeElement === element,
        selection: selectionState(id), active: {
          field: active?.field, key: active?.key, input: active?.input
        }
      })))
    }, 2000)
    const nextFrame = await sample.ready.promise
    clearTimeout(timer)
    const element = field(id)
    if (values.get(id) !== expected || submissions.length || document.activeElement !== element) throw new Error('Wrong controlled draft around caret')
    assertCaret(element, expected, caret)
    active = undefined
    const currentDecorations = window.__composerPerformance.snapshot()
    const previousDecorations = lastDecorationSnapshots.get(id) ?? currentDecorations
    lastDecorationSnapshots.set(id, currentDecorations)
    return {
      timeStamp: sample.timeStamp, input: sample.input == null ? null : sample.input - sample.start,
      commit: sample.commit - sample.start, frame: nextFrame - sample.start,
      body: values.get(id), caret, selection: selectionState(id),
      decorations: decorationDelta(previousDecorations, currentDecorations)
    }
  },
  async inspect() {
    await frame()
    await frame()
    const element = field('agent')
    return { value: values.get('agent'), live: Array.from(element.querySelectorAll('p'), paragraph => paragraph.textContent).join('\n'),
      focused: document.activeElement === element, sent: submissions.splice(0) }
  },
  async paste(text) {
    const element = field('agent')
    if (element instanceof HTMLTextAreaElement) throw new Error('Fold paste requires AgentComposer')
    element.editor.view.focus()
    const data = new DataTransfer()
    data.setData('text/plain', text)
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
    await frame()
    await frame()
    const body = values.get('agent')
    const state = foldState()
    return { body, selection: selectionState('agent'), state, decorations: window.__composerPerformance.snapshot() }
  },
  verifyCaret(id, expected, caret) {
    const element = field(id)
    if (values.get(id) !== expected || submissions.length || document.activeElement !== element) throw new Error('Wrong controlled draft around caret')
    assertCaret(element, expected, caret)
    return selectionState(id)
  },
  async toggleFold() {
    const toggle = document.querySelector('.composer-long-paste-toggle')
    if (!toggle) return foldState()
    toggle.click()
    await frame()
    await frame()
    return foldState()
  },
  async snapshot() {
    return { body: values.get('agent'), selection: selectionState('agent'), fold: foldState() }
  },
  foldVisibility(id = 'agent') { return foldVisibility(id) },
  async undo() {
    const editor = document.querySelector('#agent .tiptap').editor
    editor.commands.undo()
    await frame()
    await frame()
    return { body: values.get('agent'), selection: selectionState('agent'), fold: foldState() }
  },
  async cleanup() {
    const before = document.querySelectorAll('.tiptap').length
    const started = performance.now()
    root.unmount()
    await frame()
    return { elapsed: performance.now() - started, before, after: document.querySelectorAll('.tiptap').length }
  }
}
