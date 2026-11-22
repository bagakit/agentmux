import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Editor } from '@tiptap/core'
import { afterEach, expect, it, vi } from 'vitest'
import { InlineComposer, documentDraft } from '../src/components/InlineComposer.js'
import { encodeSemanticReference } from '../src/lib/composer-semantic-reference.js'
import * as grammar from '../src/lib/markdown-source.js'
import { getMarkdownSourceHighlights } from '../src/lib/markdown-source-highlight.js'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'

vi.mock('../src/lib/markdown-source-highlight.js', async importOriginal => {
  const parser = await importOriginal<typeof import('../src/lib/markdown-source-highlight.js')>()
  return { ...parser, getMarkdownSourceHighlights: vi.fn(parser.getMarkdownSourceHighlights) }
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const platform = { bindComposerFocus: () => () => {} } as ClientUiPlatform
let root: Root | undefined
let host: HTMLDivElement | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

async function mount(original: string) {
  const changed = vi.fn(), selected = vi.fn(), keyDown = vi.fn()
  function Scene() {
    const [value, setValue] = useState(original)
    return <ClientUiProvider platform={platform}>
      <InlineComposer aria-label="Original draft" placeholder="Message" disabled={false} value={value}
        onValueChange={text => { changed(text); setValue(text) }}
        onSelectionChange={selected} onKeyDown={keyDown} />
    </ClientUiProvider>
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<Scene />))
  const field = host.querySelector<HTMLElement & { editor: Editor }>('[role="textbox"]')!
  const tokens = () => [...field.querySelectorAll<HTMLElement>('[data-markdown-token]')]
    .map(element => [element.dataset.markdownToken, element.textContent])
  return { field, editor: field.editor, changed, selected, keyDown, tokens }
}

it('skips the Markdown grammar for an original prose draft, including after undoing markup', async () => {
  const parse = vi.spyOn(grammar, 'parseMarkdownSource')
  const original = '恢复原草稿。 Keep the rest (as written).'
  const { field, editor, changed, tokens } = await mount(original)
  expect(documentDraft(editor.getJSON())).toBe(original)
  expect(tokens()).toEqual([])
  expect(parse).not.toHaveBeenCalled()

  const marked = original + ' **待办**'
  await act(async () => {
    editor.commands.setTextSelection(original.length + 1)
    editor.commands.insertContent(' **待办**')
  })
  expect(changed).toHaveBeenLastCalledWith(marked)
  expect(tokens()).toEqual([['emphasis', '**待办**']])
  expect(parse).toHaveBeenCalledWith(marked)

  parse.mockClear()
  await act(async () => editor.commands.undo())
  expect(field.editor).toBe(editor)
  expect(changed).toHaveBeenLastCalledWith(original)
  expect(documentDraft(editor.getJSON())).toBe(original)
  expect(tokens()).toEqual([])
  expect(parse).not.toHaveBeenCalled()
})

it('colors the original draft across paragraphs and encoded reference atoms', async () => {
  const reference = encodeSemanticReference({ token: '', kind: 'file', label: 'original file', reference: 'src/original.ts' })
  const heading = '# Heading', suffix = ' **原始🪶文字**'
  const original = heading + '\n\n' + reference + suffix + '\n- `literal`'
  const { field, editor, changed, tokens } = await mount(original)
  const expected = [['heading', heading], ['emphasis', suffix.trim()], ['list-marker', '-'], ['code', '`literal`']]
  expect(tokens()).toEqual(expected)
  const atom = field.querySelector('[data-tool-reference="file"]')!
  expect(atom.textContent).toContain('original file')
  expect(atom.closest('[data-markdown-token]')).toBeNull()
  expect(documentDraft(editor.getJSON())).toBe(original)
  expect(changed).not.toHaveBeenCalled()

  const parseCount = vi.mocked(getMarkdownSourceHighlights).mock.calls.length
  await act(async () => editor.commands.setTextSelection({ from: 1, to: heading.length + 1 }))
  const selection = editor.state.selection
  const copy = editor.view.someProp('clipboardTextSerializer')
  expect(copy?.(selection.content(), editor.view)).toBe(heading)
  expect(vi.mocked(getMarkdownSourceHighlights)).toHaveBeenCalledTimes(parseCount)
  expect(tokens()).toEqual(expected)

  await act(async () => editor.commands.insertContent('Plain title'))
  expect(tokens()).toEqual(expected.slice(1))
  expect(changed).toHaveBeenLastCalledWith(original.replace(heading, 'Plain title'))
  expect(field.querySelector('[data-tool-reference="file"]')).toBe(atom)
  await act(async () => editor.commands.undo())
  expect(tokens()).toEqual(expected)
  expect(documentDraft(editor.getJSON())).toBe(original)
})

it('preserves the input method event path and colors text past a soft line break', async () => {
  const { field, editor, selected, keyDown, changed, tokens } = await mount('plain')
  await act(async () => {
    field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
  })
  expect(selected).toHaveBeenLastCalledWith(expect.objectContaining({ composing: true }))
  expect(keyDown).not.toHaveBeenCalled()
  expect(changed).not.toHaveBeenCalled()
  await act(async () => { field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })) })

  await act(async () => {
    editor.commands.setTextSelection(6)
    editor.commands.setHardBreak()
    editor.commands.insertContent('> **组字**')
  })
  expect(tokens()).toEqual([['quote-marker', '>'], ['emphasis', '**组字**']])
  expect(documentDraft(editor.getJSON())).toBe('plain\n> **组字**')
})

it('warms the original editor without replacing its initial saved draft', async () => {
  const original = '第一行 🪶\nSecond line\n最后一行', late = original + '，刚恢复'
  const mounted: string[] = [], replacements: Array<{ before: string; after: string }> = []
  let duringOpening: (() => void) | undefined
  const mountEditor = Editor.prototype.mount
  vi.spyOn(Editor.prototype, 'mount').mockImplementation(function (this: Editor, element) {
    mounted.push(documentDraft(this.getJSON()))
    this.on('transaction', ({ transaction }) => {
      if (transaction.docChanged) replacements.push({ before: documentDraft(transaction.before.toJSON()), after: documentDraft(transaction.doc.toJSON()) })
    })
    const result = mountEditor.call(this, element)
    const publishLate = duringOpening
    duringOpening = undefined
    publishLate?.()
    return result
  })
  const changed = vi.fn(), selected = vi.fn(), keyDown = vi.fn()
  let publishDraft: (value: string) => void
  function Scene({ active, autoFocus }: { active: boolean; autoFocus: boolean }) {
    const [value, setValue] = useState('Old saved draft')
    publishDraft = setValue
    return <ClientUiProvider platform={platform}>
      <InlineComposer active={active} autoFocus={autoFocus} aria-label="Draft" placeholder="Message" disabled={false} value={value}
        onValueChange={draft => { changed(draft); setValue(draft) }} onSelectionChange={selected} onKeyDown={keyDown} />
    </ClientUiProvider>
  }
  host = document.createElement('div')
  document.body.append(host)
  const outside = host.appendChild(document.createElement('button'))
  outside.focus()
  const slot = host.appendChild(document.createElement('div'))
  root = createRoot(slot)
  await act(async () => root!.render(<Scene active={false} autoFocus={false} />))
  expect(slot.querySelector('.composer__editor-fallback')?.textContent).toBe('Old saved draft')
  expect(mounted).toEqual([])

  await act(async () => {
    publishDraft(original)
    duringOpening = () => publishDraft(late)
    root!.render(<Scene active autoFocus={false} />)
  })
  const field = slot.querySelector<HTMLElement & { editor: Editor }>('[role="textbox"]')!, editor = field.editor
  expect(replacements, 'Only a real draft arriving during opening may replace the already initialized original').toEqual([{ before: original, after: late }])
  expect(mounted).toEqual([original])
  expect(documentDraft(editor.getJSON())).toBe(late)
  expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 1)
  expect(document.activeElement).toBe(outside)
  expect(changed).not.toHaveBeenCalled()

  const range = { from: 2, to: editor.state.doc.firstChild!.nodeSize + 7 }
  await act(async () => {
    editor.view.focus()
    editor.commands.setTextSelection(range)
  })
  expect(editor.state.doc.textBetween(range.from, range.to, '\n')).toBe('一行 🪶\nSecond')
  await act(async () => root!.render(<Scene active={false} autoFocus={false} />))
  await act(async () => root!.render(<Scene active autoFocus />))
  expect(slot.querySelector('[role="textbox"]')).toBe(field)
  expect(mounted).toEqual([original])
  expect(editor.state.selection).toMatchObject(range)
  expect(document.activeElement).toBe(field)

  await act(async () => { editor.commands.insertContent('继续编辑') })
  expect(changed).toHaveBeenLastCalledWith('第继续编辑 line\n最后一行，刚恢复')
  await act(async () => { editor.commands.undo() })
  expect(documentDraft(editor.getJSON())).toBe(late)
  expect(editor.state.selection).toMatchObject(range)
  expect(editor.can().undo()).toBe(false)

  await act(async () => {
    field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
  })
  expect(selected).toHaveBeenCalledWith(expect.objectContaining({ composing: true }))
  expect(keyDown).not.toHaveBeenCalled()
  await act(async () => { field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })) })
})
