import { afterEach, expect, it, vi } from 'vitest'
import { inspectNoteCardSource, readNoteDocument, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
import { attachRecallSourceMarkers } from '../src/renderer/src/lib/recall-source-markers'

const header = '---\nschema: agentmux.note.md.v1\nnote-id: original-note\n---\n\n'
const card = ':::card{#thought}\n\n## An idea\n\n> Original quote.\n>\n> ^quotation-paragraph\n\nOriginal link. ^source-link\n\n:::'
const original = header + card + '\n'

afterEach(() => vi.useRealTimers())

it('locates the same card delimiters as the Note reader with CRLF and an original header', () => {
  const raw = '\uFEFF' + original.replace(/\n/gu, '\r\n')
  const { cards, issues } = inspectNoteCardSource(raw)
  expect(issues).toEqual([])
  expect(cards).toHaveLength(1)
  const [found] = cards
  expect(raw.slice(found!.opening.start, found!.opening.end)).toBe(':::card{#thought}')
  expect(raw.slice(found!.closing.start, found!.closing.end)).toBe(':::')
  expect(readNoteDocument(raw)).toMatchObject({ status: 'valid', note: { content: { content: [{ type: 'noteCard', attrs: { blockId: found!.id } }] } } })
})

it('marks malformed boundaries but leaves literal code and quoted example fences readable', () => {
  const example = '```md\n:::card{#literal}\n\n:::\n```\n\n> :::card{#quoted}\n>\n> :::\n\n'
  const broken = inspectNoteCardSource(header + example + ':::card{#thought}\nA missing blank line.\n\n:::')
  expect(broken.cards).toEqual([])
  expect(broken.issues.map(issue => issue.message)).toEqual([
    'Leave a blank line before and after this Recall card marker.'
  ])
  expect(readNoteDocument(header + example)).toMatchObject({ status: 'valid' })
  expect(readNoteDocument(header + example + ':::card{#thought}\nA missing blank line.\n\n:::')).toMatchObject({
    status: 'invalid', message: broken.issues[0]!.message, sourceRange: { start: broken.issues[0]!.start, end: broken.issues[0]!.end }
  })
  expect(inspectNoteCardSource(header + '\n:::\n').issues).toEqual([])
  expect(inspectNoteCardSource(header + ':::card{#\n\nPlain text.').issues[0]?.message).toContain('Start the ID')
  expect(inspectNoteCardSource(header + ':::card{#open}\n\nPlain text.').issues[0]?.message).toContain('Close this Recall card')
  expect(inspectNoteCardSource(header + card + '\n\n' + card).issues.map(issue => issue.message))
    .toEqual(Array(2).fill('This Recall card ID occurs more than once in this Note. Keep each original card ID unique.'))
  expect(inspectNoteCardSource(header + ':::card{#outer}\n\n' + card + '\n\n:::').issues[0]?.message).toContain('before opening another')
})

it('locates an orphan inside a card and the second occurrence of a duplicated block anchor', () => {
  const orphan = ('\uFEFF' + header + 'Before the card.\n\n:::card{#thought}\n\n^orphan\n\n:::\n').replace(/\n/gu, '\r\n')
  const orphanRead = readNoteDocument(orphan)
  expect(orphanRead).toMatchObject({ status: 'invalid', raw: orphan, message: expect.stringContaining('Place it after the block it identifies'),
    sourceRange: { start: orphan.indexOf('^orphan'), end: orphan.indexOf('^orphan') + '^orphan'.length } })

  const duplicate = header + 'First paragraph.\n\n^repeat\n\nSecond paragraph.\n\n^repeat\n'
  const duplicateRead = readNoteDocument(duplicate, { locateSource: true })
  expect(duplicateRead).toMatchObject({ status: 'invalid', raw: duplicate, message: expect.stringContaining('^repeat is duplicated'),
    sourceRange: { start: duplicate.lastIndexOf('^repeat'), end: duplicate.lastIndexOf('^repeat') + '^repeat'.length } })
})

it('locates an invalid YAML field and round trips a literal caret line as prose', () => {
  const invalid = header.replace('---\n\n', 'title: ""\n---\n\n')
  const checked = readNoteDocument(invalid)
  expect(checked).toMatchObject({ status: 'invalid', sourceRange: { start: invalid.indexOf('""'), end: invalid.indexOf('""') + 2 } })
  const unsupported = header.replace('---\n\n', 'tags: [research]\n---\n\n')
  expect(readNoteDocument(unsupported)).toMatchObject({ status: 'invalid', message: expect.stringContaining('"tags"'),
    sourceRange: { start: unsupported.indexOf('tags'), end: unsupported.indexOf('tags') + 'tags'.length } })
  const marker = '<!--amux-code-language:ts-->'
  expect(readNoteDocument(original + '\n' + marker)).toMatchObject({ status: 'invalid',
    sourceRange: { start: original.length + 1, end: original.length + 1 + marker.length } })
  const literal = readNoteDocument(header + '\\^literal\n')
  expect(literal).toMatchObject({ status: 'valid', note: { content: { content: [{ content: [{ text: '^literal' }] }] } } })
  if (literal.status === 'valid') expect(readNoteDocument(serializeNoteDocument(literal.note))).toEqual(literal)
})

it('publishes the exact removed addresses on the editing model and clears the warning when restored', () => {
  vi.useFakeTimers()
  let source = original, visible = true, onChange = () => {}
  const clear = vi.fn(), highlights = vi.fn(), setModelMarkers = vi.fn()
  const model = { isDisposed: () => false, getValue: () => source, getPositionAt: (offset: number) => {
    const lines = source.slice(0, offset).split('\n')
    return { lineNumber: lines.length, column: lines.at(-1)!.length + 1 }
  }, onDidChangeContent: (refresh: () => void) => { onChange = refresh; return { dispose: vi.fn() } } }
  const editor = { getModel: () => model, createDecorationsCollection: () => ({ set: highlights, clear }) }
  const monaco = { editor: { setModelMarkers }, MarkerSeverity: { Warning: 4, Error: 8 } }
  const binding = attachRecallSourceMarkers(editor as never, monaco as never, () => original, () => visible)!
  vi.runOnlyPendingTimers()
  expect(highlights.mock.lastCall?.[0]).toHaveLength(2)
  expect(setModelMarkers.mock.lastCall).toEqual([model, 'agentmux.recall-card', []])

  source = original.replace('>\n> ^quotation-paragraph\n', '').replace(' ^source-link', '')
  onChange()
  vi.runOnlyPendingTimers()
  expect(setModelMarkers.mock.lastCall?.[2]).toMatchObject([{
    startLineNumber: 6, message: 'This edit removes saved block addresses from the Note: #quotation-paragraph, #source-link.'
  }])
  expect(highlights.mock.lastCall?.[0]).toHaveLength(2)

  source = original.replace(/\n:::\n$/u, '\n')
  onChange()
  vi.runOnlyPendingTimers()
  expect(highlights.mock.lastCall?.[0]).toHaveLength(0)
  expect(setModelMarkers.mock.lastCall?.[2]).toMatchObject([{ startLineNumber: 6, message: 'Close this Recall card with ::: on its own paragraph.' }])

  source = original.replace('\n:::\n', '\nTwo new unanchored sentences.\n\n:::\n')
  onChange()
  vi.runOnlyPendingTimers()
  expect(setModelMarkers.mock.lastCall?.[2]).toEqual([])
  expect(highlights.mock.lastCall?.[0]).toHaveLength(2)

  source = header + 'Other notes are still here. ^other-notes\n'
  onChange()
  vi.runOnlyPendingTimers()
  expect(setModelMarkers.mock.lastCall?.[2]).toMatchObject([{ message: 'This edit removes the saved Recall card address #thought.' }])

  source = header + 'An already anchored block. ^original\n\n^stray\n'
  onChange()
  vi.runOnlyPendingTimers()
  expect(setModelMarkers.mock.lastCall?.[2]).toEqual([expect.objectContaining({ startLineNumber: 8, startColumn: 1,
    endLineNumber: 8, endColumn: 7, severity: 8, message: expect.stringContaining('already has anchor ^original') })])
  source = original
  onChange()
  vi.runOnlyPendingTimers()
  expect(setModelMarkers.mock.lastCall?.[2]).toEqual([])
  visible = false
  binding.refresh()
  expect(clear).toHaveBeenCalledTimes(1)
  binding.dispose()
})
