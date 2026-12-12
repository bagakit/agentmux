/// <reference lib="es2024.promise" />
// @vitest-environment happy-dom
import { act, createRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Editor } from '@tiptap/core'
import { Node } from '@tiptap/pm/model'
import { Decoration } from '@tiptap/pm/view'
import { afterEach, expect, it, vi } from 'vitest'
import { draftDocument, documentDraft, projectComposerDocument } from '../src/lib/composer-document.js'
import { ComposerCompletionEditor } from '../src/components/ComposerCompletionEditor.js'
import { InlineComposer } from '../src/components/InlineComposer.js'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'
import * as semantic from '../src/lib/composer-semantic-reference.js'
import * as keywords from '../src/lib/composer-keywords.js'
import type { ComposerInsertionHandle } from '../src/lib/composer-insertion.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const platform: ClientUiPlatform = {
  bindComposerFocus: () => () => {}, overlayContainer: () => document.body, copyText: async () => true,
  renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null
}
let root: Root
let host: HTMLDivElement
afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  vi.restoreAllMocks()
})

const prompt = semantic.encodeSemanticReference({ kind: 'subcommand', token: '/help', label: 'Help', reference: 'explain this' })
async function mount(original: string, disabled = false) {
  const changed = vi.fn(), keyDown = vi.fn(), activity = vi.fn()
  const handle = createRef<ComposerInsertionHandle>()
  function Scene() {
    const [value, setValue] = useState(original)
    return <ClientUiProvider platform={platform}>
      <InlineComposer aria-label="Draft" placeholder="Message" disabled={disabled} value={value}
        onValueChange={text => { changed(text); setValue(text) }} keywords={['review', 'verify']}
        onCompositionActivity={activity} onKeyDown={keyDown} insertionRef={handle} />
    </ClientUiProvider>
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<Scene />))
  const field = host.querySelector<HTMLElement & { editor: Editor }>('[role="textbox"]')!
  return { field, editor: field.editor, changed, keyDown, handle, activity }
}

it('reads the exact caret on a long mixed draft and edits one leaf without re-decoding the controlled echo', async ({ task }) => {
  const lines = 256, keys = 64
  const original = ('review 文本😀 ' + 'sample '.repeat(16) + '\n').repeat(lines) + prompt + '\n\n结尾'
  const { field, editor, keyDown, changed } = await mount(original)
  const json = vi.spyOn(Node.prototype, 'toJSON'), cuts = vi.spyOn(Node.prototype, 'cut')
  const parse = vi.spyOn(semantic, 'parseComposerDraft'), match = vi.spyOn(keywords, 'composerKeywordMatches')
  const start = performance.now()
  for (let i = 0; i < keys; i++) field.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
  const selection = { keys, lines, ms: performance.now() - start, serialized: json.mock.calls.length, cuts: cuts.mock.calls.length }
  expect(keyDown).toHaveBeenCalledTimes(keys)
  expect(keyDown).toHaveBeenLastCalledWith(expect.anything(), original.length, true)
  json.mockClear()
  const editStart = performance.now()
  await act(async () => { editor.commands.insertContent(' verify') })
  const editing = { ms: performance.now() - editStart, decoded: parse.mock.calls.length, serialized: json.mock.calls.length }
  const decorations = { scanned: match.mock.calls.length, hits: field.querySelectorAll('.composer-keyword-hit').length }
  Object.assign(task.meta, { benchmark: { selection, editing, decorations } })
  expect(changed).toHaveBeenLastCalledWith(original + ' verify')
  expect.soft(selection).toMatchObject({ serialized: 0, cuts: 0 })
  expect.soft(editing).toMatchObject({ decoded: 0, serialized: 0 })
  expect(decorations).toEqual({ scanned: 1, hits: lines + 1 })
})

it('maps every valid caret across atoms, blank paragraphs, hard breaks and emoji, reusing one immutable document', async ({ task }) => {
  const { editor } = await mount('')
  const value = '\n😀' + prompt + prompt + '字\n\nabc\n'
  const parsed = draftDocument(value)
  expect(documentDraft(parsed)).toBe(value)
  parsed.content![3]!.content!.splice(0, 0, { type: 'hardBreak' })
  const doc = editor.schema.nodeFromJSON(parsed)
  const visit = vi.spyOn(Node.prototype, 'forEach')
  const start = performance.now()
  const projection = projectComposerDocument(doc)
  const visits = visit.mock.calls.length
  const reads = 4096
  let checksum = 0
  for (let i = 0; i < reads; i++) checksum += projectComposerDocument(doc).offsetAt(i % (doc.content.size + 1))
  const ms = performance.now() - start
  expect(visit).toHaveBeenCalledTimes(visits)
  expect(checksum).toBeGreaterThan(0)
  visit.mockRestore()
  expect(projection.text).toBe(documentDraft(parsed))
  for (let pos = 0; pos <= doc.content.size; pos++) {
    if (doc.resolve(pos).parent.inlineContent) expect(projection.offsetAt(pos)).toBe(documentDraft(doc.cut(0, pos).toJSON()).length)
  }
  expect(projection.offsetAt(0)).toBe(0)
  expect(projection.offsetAt(doc.content.size)).toBe(projection.text.length)
  Object.assign(task.meta, { benchmark: { document: { reads, visits, ms } } })
})

it('protects composition confirmation and preserves the preedit range when interrupted', async ({ task }) => {
  const value = prompt + '前😀后\n尾'
  const { field, editor, changed, keyDown, activity } = await mount(value)
  await act(async () => { editor.commands.setTextSelection({ from: 3, to: 5 }) })
  const cuts = vi.spyOn(Node.prototype, 'cut'), json = vi.spyOn(Node.prototype, 'toJSON')
  const start = performance.now()
  const updates = 32
  await act(async () => {
    field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    for (let i = 0; i < updates; i++) {
      const update = new CompositionEvent('compositionupdate', { bubbles: true })
      Object.defineProperty(update, 'data', { value: '组字' })
      field.dispatchEvent(update)
    }
    for (const shiftKey of [true, false]) field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, shiftKey, bubbles: true }))
  })
  const composition = { updates, cuts: cuts.mock.calls.length, serialized: json.mock.calls.length, ms: performance.now() - start }
  expect(composition).toMatchObject({ cuts: 0, serialized: 0 })
  expect(changed).not.toHaveBeenCalled()
  expect(keyDown).not.toHaveBeenCalled()
  await act(async () => root.render(null))
  expect(activity).toHaveBeenLastCalledWith(false, { base: value, draft: prompt + '前组字后\n尾' })
  Object.assign(task.meta, { benchmark: { composition } })
})

it('preserves a Chinese composition before an external append and keeps local undo reversible', async () => {
  let replaceDraft!: (value: string) => void
  const changed = vi.fn()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  function Scene() {
    const [value, setValue] = useState('前后')
    replaceDraft = setValue
    return <ClientUiProvider platform={platform}>
      <InlineComposer aria-label="Draft" placeholder="Message" disabled={false} value={value}
        onValueChange={text => { changed(text); setValue(text) }} onKeyDown={vi.fn()} />
    </ClientUiProvider>
  }
  await act(async () => root.render(<Scene />))
  const field = host.querySelector<HTMLElement & { editor: Editor }>('[role="textbox"]')!
  const editor = field.editor
  await act(async () => {
    editor.commands.setTextSelection(2)
    field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    editor.view.dispatch(editor.state.tr.insertText('拼', 2))
  })
  await act(async () => { replaceDraft('前拼后追加') })
  await act(async () => {
    field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '拼' }))
  })
  await act(async () => new Promise(resolve => queueMicrotask(resolve)))
  expect(editor.getText({ blockSeparator: '\n' })).toBe('前拼后追加')
  await act(async () => { expect(editor.commands.undo()).toBe(true) })
  expect(editor.getText({ blockSeparator: '\n' })).toBe('前后追加')
  await act(async () => { expect(editor.commands.redo()).toBe(true) })
  expect(editor.getText({ blockSeparator: '\n' })).toBe('前拼后追加')
})

it('keeps immediate typing after the original caret when an async insertion is pending', async () => {
  const { handle, editor } = await mount('前后')
  const saving = Promise.withResolvers<string>()
  let pending!: Promise<void>
  await act(async () => {
    editor.commands.setTextSelection(2)
    pending = handle.current!.insert(() => saving.promise, { separate: 'attachment', focus: false })
    editor.commands.insertContent('字')
  })
  await act(async () => {
    saving.resolve('引用')
    await pending
  })
  expect(editor.getText({ blockSeparator: '\n' })).toBe('前 引用 字后')
  expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 2)
})

it('preserves one newline when composition receives an external multiline append', async () => {
  let replaceDraft!: (value: string) => void
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  function Scene() {
    const [value, setValue] = useState('前后')
    replaceDraft = setValue
    return <ClientUiProvider platform={platform}>
      <InlineComposer aria-label="Draft" placeholder="Message" disabled={false} value={value}
        onValueChange={setValue} onKeyDown={vi.fn()} />
    </ClientUiProvider>
  }
  await act(async () => root.render(<Scene />))
  const field = host.querySelector<HTMLElement & { editor: Editor }>('[role="textbox"]')!
  const editor = field.editor
  await act(async () => {
    editor.commands.setTextSelection(2)
    field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    editor.view.dispatch(editor.state.tr.insertText('拼', 2))
  })
  await act(async () => { replaceDraft('前拼后\n外部') })
  await act(async () => { field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '拼' })) })
  await act(async () => new Promise(resolve => queueMicrotask(resolve)))
  expect(editor.getText({ blockSeparator: '\n' })).toBe('前拼后\n外部')
})

it.each(['skill', 'component', 'subcommand', 'file'] as const)('lets the focused %s button own Enter', async kind => {
  const token = semantic.encodeSemanticReference({ kind, token: '', label: 'Action', reference: 'test' })
  const { field, keyDown } = await mount(token)
  const button = field.querySelector('button')!
  const event = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true })
  await act(async () => { button.focus(); button.dispatchEvent(event) })
  expect(document.activeElement).toBe(button)
  expect(keyDown).not.toHaveBeenCalled()
  expect(event.defaultPrevented).toBe(false)
})

it('expands only the selected prompt, leaving sibling references mounted and undoable', async ({ task }) => {
  const count = 32, original = '前' + prompt.repeat(count) + '后'
  const { field, editor, changed } = await mount(original)
  const buttons = () => [...field.querySelectorAll('button')]
  const before = buttons()
  expect(before).toHaveLength(count)
  const start = performance.now()
  await act(async () => before[0]!.click())
  const after = buttons()
  const references = { count, reused: after.filter((node, i) => node === before[i + 1]).length, ms: performance.now() - start }
  expect(references.reused).toBe(count - 1)
  expect(changed).toHaveBeenLastCalledWith('前explain this' + prompt.repeat(count - 1) + '后')
  expect(editor.state.selection.from).toBe('前explain this'.length + 1)
  await act(async () => { editor.commands.undo() })
  expect(changed).toHaveBeenLastCalledWith(original)
  Object.assign(task.meta, { benchmark: { references } })
})

it('keeps a disabled draft intact when its prompt is clicked', async () => {
  const { field, changed } = await mount(prompt, true)
  await act(async () => field.querySelector('button')!.click())
  expect(changed).not.toHaveBeenCalled()
})

it('keeps a cross-platform paste in its own undo group between two typed edits', async ({ task }) => {
  const { field, editor, changed } = await mount('前')
  await act(async () => { editor.commands.insertContent('刚输入') })
  const text = '甲\r\n乙\r丙'
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { files: [], items: [], types: ['text/plain'], getData: (type: string) => type === 'text/plain' ? text : '' } })
  const start = performance.now()
  await act(async () => { field.dispatchEvent(event) })
  const paste = { ms: performance.now() - start, writes: changed.mock.calls.length - 1 }
  expect(paste.writes).toBe(1)
  expect(changed).toHaveBeenLastCalledWith('前刚输入甲\n乙\n丙')
  await act(async () => { editor.commands.insertContent('新') })
  for (const expected of ['前刚输入甲\n乙\n丙', '前刚输入', '前']) {
    await act(async () => { editor.commands.undo() })
    expect(changed).toHaveBeenLastCalledWith(expected)
  }
  Object.assign(task.meta, { benchmark: { paste } })
})

it('maps delayed insertion over later typing and preserves the newer caret with a single write', async ({ task }) => {
  const { handle, editor, changed } = await mount('前后')
  const saving = Promise.withResolvers<string>()
  let pending!: Promise<void>
  const reads = vi.fn(() => saving.promise)
  await act(async () => {
    editor.commands.setTextSelection(2)
    pending = handle.current!.insert(reads, { focus: false })
    editor.commands.setTextSelection(3)
    for (let i = 0; i < 32; i++) editor.commands.insertContent('字')
  })
  const writes = changed.mock.calls.length
  const start = performance.now()
  await act(async () => { saving.resolve(prompt); await pending })
  const insertion = { edits: writes, writes: changed.mock.calls.length - writes, resolutions: reads.mock.calls.length, ms: performance.now() - start }
  expect(insertion).toMatchObject({ edits: 32, writes: 1, resolutions: 1 })
  expect(changed).toHaveBeenLastCalledWith('前' + prompt + '后' + '字'.repeat(32))
  expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 1)
  Object.assign(task.meta, { benchmark: { insertion } })
})

it('skips candidate scans on a stable query, inactive editor and dismissed panel', async ({ task }) => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  let reads = 0
  const commands = Array.from({ length: 2048 }, (_, index) => ({
    text: '/option' + index, description: '', get searchText() { reads++; return index === 1 ? 'target' : '' }
  }))
  const render = (active: boolean) => act(async () => root.render(<ClientUiProvider platform={platform}>
    <ComposerCompletionEditor active={active} value="/target" commands={commands} onValueChange={vi.fn()} disabled={false}
      aria-label="Draft" placeholder="Message" onKeyDown={vi.fn()} />
  </ClientUiProvider>))
  await render(true)
  expect(document.querySelector('[role="option"]')?.textContent).toBe('/option1')
  expect(reads).toBe(commands.length)
  reads = 0
  const start = performance.now()
  await render(true)
  const field = host.querySelector<HTMLElement>('[role="textbox"]')!
  await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(document.querySelector('[role="option"]')).toBeNull()
  await render(false)
  await render(true)
  const completion = { candidates: commands.length, extraReads: reads, ms: performance.now() - start }
  expect(reads).toBe(0)
  Object.assign(task.meta, { benchmark: { completion } })
})

it('retains unmatched opening brackets typed before a file in the saved draft, reloaded editor and outgoing text', async ({ task }) => {
  const file = semantic.encodeSemanticReference({ kind: 'file', token: '', label: 'index', reference: 'index.ts' })
  const { editor, changed } = await mount('甲' + file + '乙')
  await act(async () => { editor.commands.setTextSelection(2); editor.commands.insertContent('[备注') })
  const saved = changed.mock.lastCall![0]
  expect(saved).toBe('甲[备注' + file + '乙')
  expect(semantic.expandComposerInput(saved).text).toBe('甲[备注index.ts乙')
  const reloaded = editor.schema.nodeFromJSON(draftDocument(saved))
  expect(reloaded.firstChild!.firstChild!.text).toBe('甲[备注')
  expect(reloaded.firstChild!.child(1).attrs.label).toBe('index')
  expect(projectComposerDocument(reloaded).text).toBe(saved)
  const prefix = '['.repeat(16384)
  const start = performance.now()
  const parts = semantic.parseComposerDraft(prefix + file)
  const codec = { characters: prefix.length, parts: parts.length, ms: performance.now() - start }
  expect(parts).toHaveLength(2)
  expect(parts[0]).toEqual({ text: prefix })
  Object.assign(task.meta, { benchmark: { codec } })
})

it('measures the caret once for a whole batch of mounted references and releases the observer', async ({ task }) => {
  const batches = new Set<ResizeObserverCallback>()
  const targets = new Set<Element>()
  const observed = new Set<Element>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private notify: ResizeObserverCallback) {}
    observe(target: Element) {
      observed.add(target)
      if (target.classList.contains('composer-file')) targets.add(target)
      batches.add(this.notify)
    }
    unobserve(target: Element) { targets.delete(target); observed.delete(target) }
    disconnect() { batches.delete(this.notify); observed.clear() }
  })
  try {
    const file = semantic.encodeSemanticReference({ kind: 'file', token: '', label: 'index', reference: 'index.ts' })
    const { field, editor } = await mount((file + ' ').repeat(64) + 'end')
    expect(targets.size).toBe(64)
    expect(observed.has(field)).toBe(true)
    expect(batches.size).toBe(1)
    Object.defineProperties(field, { scrollHeight: { value: 800 }, clientHeight: { value: 80 } })
    vi.spyOn(field, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 240, 80))
    vi.spyOn(editor.view, 'hasFocus').mockReturnValue(true)
    const caret = vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ top: 40, bottom: 56, left: 0, right: 0 })
    const start = performance.now()
    for (const notify of batches) notify([], {} as ResizeObserver)
    const layout = { references: targets.size, measurements: caret.mock.calls.length, ms: performance.now() - start }
    Object.assign(task.meta, { benchmark: { layout } })
    expect(layout.measurements).toBe(1)
    await act(async () => { editor.commands.clearContent() })
    expect(targets.size).toBe(0)
    expect(observed.size).toBe(0)
    expect(batches.size).toBe(0)
  } finally { vi.unstubAllGlobals() }
})

it('preserves the expanded paste while reading and resumes following edits after reference layout', async () => {
  let resize: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(notify: ResizeObserverCallback) { resize = () => notify([], this) }
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  try {
    const { field, editor } = await mount('')
    const file = semantic.encodeSemanticReference({ kind: 'file', token: '', label: 'index', reference: 'index.ts' })
    await pastePlainText(field, file + ' one\ntwo\nthree\nfour\nfive\nsix')
    expect(field.querySelector('.composer-file')).toBeTruthy()
    Object.defineProperties(field, { scrollHeight: { value: 800 }, clientHeight: { value: 80 } })
    vi.spyOn(field, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 240, 80))
    vi.spyOn(editor.view, 'hasFocus').mockReturnValue(true)
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ top: 400, bottom: 416, left: 0, right: 0 })
    const toggle = () => field.querySelector<HTMLButtonElement>('.composer-long-paste-toggle')!
    await act(async () => toggle().click())
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    const dispatch = vi.spyOn(editor.view, 'dispatch')
    await act(async () => resize!())
    expect(dispatch.mock.calls.some(([tr]) => tr.scrolledIntoView)).toBe(false)
    await act(async () => { editor.commands.insertContent('续') })
    dispatch.mockClear()
    await act(async () => resize!())
    expect(dispatch.mock.calls.some(([tr]) => tr.scrolledIntoView)).toBe(true)
  } finally { vi.unstubAllGlobals() }
})

it('does not mount reference layout observation for a draft without references', async () => {
  const observed = new Set<Element>()
  vi.stubGlobal('ResizeObserver', class {
    observe(target: Element) { observed.add(target) }
    unobserve(target: Element) { observed.delete(target) }
    disconnect() { observed.clear() }
  })
  try {
    await mount('plain draft')
    expect(observed.size).toBe(0)
  } finally { vi.unstubAllGlobals() }
})

async function pastePlainText(field: HTMLElement, text: string) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { items: [], getData: () => text } })
  await act(async () => { field.dispatchEvent(event) })
  expect(event.defaultPrevented).toBe(true)
}

it('keeps the visible ends of a large paste editable without rebuilding its middle on each selection or keystroke', async ({ task }) => {
  const { field, editor, changed } = await mount('end')
  const lines = 500, edits = 12
  const text = Array.from({ length: lines }, (_, i) => 'line ' + i).join('\n')
  await act(async () => { editor.commands.setTextSelection(1) })
  await pastePlainText(field, text)
  const after = editor.state.selection.from
  const toggle = () => field.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  const build = vi.spyOn(Decoration, 'node')
  const start = performance.now()
  for (let i = 0; i < edits; i++) {
    await act(async () => { editor.commands.setTextSelection(after + i) })
    await act(async () => { editor.commands.insertContent('!') })
  }
  const ms = performance.now() - start
  const rebuilt = build.mock.calls.filter(([, , attrs]) => attrs.class === 'composer-long-paste-hidden').length
  Object.assign(task.meta, { benchmark: { foldedPaste: { lines, edits, rebuilt, ms } } })
  expect(changed).toHaveBeenLastCalledWith(text + '!'.repeat(edits) + 'end')
  expect(rebuilt).toBe(0)
  await act(async () => { editor.commands.setTextSelection(3) })
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  await act(async () => { editor.commands.setTextSelection(20) })
  expect(toggle().getAttribute('aria-expanded')).toBe('true')
  expect(toggle().disabled).toBe(true)
  expect(toggle().title).toContain('Move the selection')
  await act(async () => { editor.commands.setTextSelection(after) })
  expect(toggle().disabled).toBe(false)
  expect(toggle().title).toBe('Collapse full text')
  await act(async () => toggle().click())
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  expect(changed).toHaveBeenCalledTimes(edits + 1)
})

it('keeps the fold control at the visible boundary while the caret moves in the suffix', async () => {
  const { field, editor } = await mount('')
  await pastePlainText(field, Array.from({ length: 500 }, (_, index) => `line ${index}`).join('\n'))
  const button = field.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  const widget = vi.spyOn(Decoration, 'widget')
  const suffix = editor.state.doc.content.size - 2
  await act(async () => { editor.commands.setTextSelection(suffix) })
  expect(widget).not.toHaveBeenCalled()
  expect(field.querySelector('button[aria-expanded]')).toBe(button)
  expect(button.getAttribute('aria-label')).toBe('View full text')
  expect(button.textContent).toBe('+498 lines')
  expect(button.title).toContain('498 lines hidden')
  expect(button.querySelector('svg')?.getAttribute('data-semantic-icon')).toBe('layout.expand-all')
  await act(async () => button.click())
  const collapse = field.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!
  expect(collapse.getAttribute('aria-label')).toBe('Collapse full text')
  expect(collapse.textContent).toBe('')
  expect(collapse.hasAttribute('aria-description')).toBe(false)
  expect(collapse.title).toBe(collapse.getAttribute('aria-label'))
  expect(collapse.querySelector('svg')?.getAttribute('data-semantic-icon')).toBe('layout.collapse-all')
  expect(editor.state.selection.from).toBe(suffix)
})

it('counts only the hidden lines when replacing a paste at the same boundary', async () => {
  const { field, editor, changed } = await mount('')
  const button = () => field.querySelector<HTMLButtonElement>('.composer-long-paste-toggle')!
  for (const count of [5, 4, 1]) {
    await act(async () => { editor.commands.selectAll() })
    const middle = count === 1 ? 'a'.repeat(320) : Array(count).fill('').join('\n')
    const body = '甲\n' + middle + '\n乙'
    await pastePlainText(field, body)
    const label = count === 1 ? '1 line' : count + ' lines'
    expect(button().textContent).toBe('+' + label)
    expect(button().getAttribute('aria-description')).toBe(label + ' hidden')
    expect(field.querySelectorAll('p.composer-long-paste-hidden')).toHaveLength(count)
    await act(async () => button().click())
    expect(button().textContent).toBe('')
    await act(async () => button().click())
    expect(button().textContent).toBe('+' + label)
    expect(documentDraft(editor.getJSON())).toBe(body)
    const copy = editor.view.serializeForClipboard(editor.state.doc.slice(0))
    expect(copy.text).toBe(body)
    expect(copy.dom.textContent).not.toContain('+' + label)
    expect(changed).toHaveBeenLastCalledWith(body)
  }
})

it('does not split a pasted grapheme or leave empty paragraphs between the visible ends', async () => {
  const { field, editor, changed } = await mount('')
  const word = '👩🏽‍💻'
  const text = 'a'.repeat(9) + word + 'b'.repeat(400)
  await pastePlainText(field, text)
  const hidden = field.querySelector<HTMLElement>('.composer-long-paste-hidden')!
  expect(field.querySelector('p')?.firstChild?.textContent).toBe('a'.repeat(9) + word)
  expect(hidden.textContent).toBe('b'.repeat(390))
  expect(field.querySelector('.composer-long-paste-toggle')?.textContent).toBe('…')
  await act(async () => { editor.commands.selectAll() })
  await pastePlainText(field, '甲\n\n\n\n\n乙')
  expect(field.querySelectorAll('p:not(.composer-long-paste-hidden)')).toHaveLength(2)
  expect(changed).toHaveBeenLastCalledWith('甲\n\n\n\n\n乙')
})

it.each([
  ['paragraphs', 'x\nb\nc\nd\ne\ny', 2],
  ['inline text', 'x'.repeat(320), 11]
] as const)('keeps the disclosure reachable when editing the last visible character in %s', async (_, text, edge) => {
  const { field, editor } = await mount('')
  await pastePlainText(field, text)
  const button = () => field.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  await act(async () => { editor.commands.deleteRange({ from: edge - 1, to: edge }) })
  expect(button()?.getAttribute('aria-expanded')).toBe('false')
  await act(async () => { editor.commands.insertContentAt(edge - 1, 'new') })
  expect(button().previousSibling?.textContent).toMatch(/new$/)
  await act(async () => button().click())
  expect(field.querySelector('.composer-long-paste-hidden')).toBeNull()
  expect(documentDraft(editor.getJSON())).toBe(text.slice(0, edge - 2) + 'new' + text.slice(edge - 1))
})

it('reveals the whole paste when joining the last visible line to the folded middle', async () => {
  const { field, editor, changed } = await mount('')
  await pastePlainText(field, 'a\nb\nc\nd\ne\nf')
  const button = () => field.querySelector<HTMLButtonElement>('button[aria-expanded]')
  await act(async () => button()!.click())
  await act(async () => {
    editor.view.dispatch(editor.state.tr.join(editor.state.doc.content.size - 3))
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)
  })
  if (button()) await act(async () => button()!.click())
  await act(async () => { editor.commands.insertContent('AFTER') })
  expect(changed).toHaveBeenLastCalledWith('a\nb\nc\nd\nefAFTER')
  expect(field.lastElementChild?.textContent).toContain('efAFTER')
  expect(field.lastElementChild?.classList.contains('composer-long-paste-hidden')).toBe(false)
})

it('selects only material candidates with & and mentions with @, preserving surrounding text and existing references', async () => {
  const agent = semantic.encodeSemanticReference({ kind: 'agent', token: '@same', label: 'Same', reference: 'amux://agent/actor' })
  const file = semantic.encodeSemanticReference({ kind: 'file', token: '&same', label: 'Same', reference: '@same.txt' })
  const changed = vi.fn()
  const query = vi.fn()
  const body = file + ' 开始 @same &same 结束'
  function Scene() {
    const [value, setValue] = useState(body)
    return <ClientUiProvider platform={platform}><ComposerCompletionEditor aria-label="Draft" placeholder="Message" disabled={false}
      value={value} onValueChange={next => { setValue(next); changed(next) }} onKeyDown={vi.fn()} onCompletionQuery={query}
      references={[{ id: 'actor', text: '@same', description: 'Mention actor', insertText: agent }]}
      materials={[{ id: 'file', text: '&same', description: 'Reference file', insertText: file }]} /></ClientUiProvider>
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<Scene />))
  const field = host.querySelector<HTMLElement & { editor: Editor }>('[role="textbox"]')!
  const editor = field.editor
  const options = () => [...document.querySelectorAll('[role="option"]')].map(node => node.textContent)
  const end = editor.state.doc.content.size - 1 - ' 结束'.length
  await act(async () => { editor.commands.setTextSelection(end - ' &same'.length) })
  expect(query).toHaveBeenLastCalledWith({ kind: 'reference', query: 'same' })
  expect(options()).toEqual(['@sameMention actor'])
  await act(async () => { editor.commands.setTextSelection(end) })
  expect(query).toHaveBeenLastCalledWith({ kind: 'material', query: 'same' })
  expect(options()).toEqual(['&sameReference file'])
  await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })) })
  expect(changed).toHaveBeenLastCalledWith(body.replace('&same', file))
  await act(async () => { editor.commands.undo() })
  expect(documentDraft(editor.getJSON())).toBe(body)
})
