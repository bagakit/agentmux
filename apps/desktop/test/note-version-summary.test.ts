import { expect, it, vi } from 'vitest'
import { noteContentSchema } from '@agentmux/client-ui/note/note-content-schema'
import * as codec from '@agentmux/client-ui/note/note-document'
import { summarizeNoteVersion } from '../src/renderer/src/lib/note-version-summary'

const noteId = 'history-note'
function note(body: string, title?: string) {
  return codec.serializeNoteDocument(codec.newNoteDocument(body, noteId, 'internal-anchor', title))
}
function source(markdown: string) {
  return `---\nschema: agentmux.note.md.v1\nnote-id: "${noteId}"\n---\n\n${markdown}\n`
}
function compare(beforeContent: string | null, content: string | null) {
  return summarizeNoteVersion({ noteId, beforeContent, content, status: 'committed', operation: content === null ? 'delete' : 'edit' })
}

it('shows a real saved title and paragraph change in the original direction without exposing internal Markdown', () => {
  const summary = compare(note('Meet at nine', 'Team plans'), note('Meet at ten', 'Workshop plans'))
  expect(summary).toEqual({
    headline: 'Title changed · Team → Workshop',
    changes: [{ label: 'Title', before: 'Team plans', after: 'Workshop plans' }, { label: 'Text', before: 'Meet at nine', after: 'Meet at ten' }]
  })
  expect(compare(note('Keep this'), note('Keep this', 'New title')).changes).toEqual([{ label: 'Title', after: 'New title' }])
  expect(compare(note('Keep this', 'Previous title'), note('Keep this')).changes).toEqual([{ label: 'Title', before: 'Previous title' }])
})

it('distinguishes absent files from empty or unavailable text and shows just the available side', () => {
  const body = note('Read the invitation', 'Workshop')
  expect(compare(null, body)).toEqual({ headline: 'New note · Workshop', changes: [{ label: 'Title', after: 'Workshop' }, { label: 'Text', after: 'Read the invitation' }] })
  expect(compare(body, null)).toEqual({ headline: 'Note removal · Workshop', changes: [{ label: 'Title', before: 'Workshop' }, { label: 'Text', before: 'Read the invitation' }] })
  expect(compare(note(''), note('Added text')).changes).toEqual([{ label: 'Text', after: 'Added text' }])
  for (const invalid of ['', null, 'Private broken Markdown', source('First ^duplicate\n\nSecond ^duplicate'), note('Foreign body').replace(noteId, 'other-note')]) {
    expect(compare(invalid, invalid === null ? null : body)).toEqual({ headline: 'Text comparison unavailable', changes: [] })
  }
  expect(compare(body, '')).toEqual({ headline: 'Text comparison unavailable', changes: [] })
})

it('extracts a changed paragraph from the Note codec including unanchored text, cards and nested lists', () => {
  const body = (value: string) => source(`Same opening ^lead\n\n:::card{#card-address}\n\n## Travel\n\n- **${value}**\n- [Map](https://example.test)\n\n:::\n\nSame ending`)
  expect(compare(body('乘地铁'), body('步行'))).toEqual({ headline: 'Text changed · 乘地铁 → 步行', changes: [{ label: 'Text', before: '乘地铁', after: '步行' }] })
})

it('isolates additions and removals while keeping untouched adjacent paragraphs out of the summary', () => {
  const before = source('Opening ^lead\n\nClosing ^end')
  const after = source('Opening ^lead\n\nA new stop ^stop\n\nClosing ^end')
  expect(compare(before, after)).toEqual({ headline: 'Text added · A new stop', changes: [{ label: 'Text', after: 'A new stop' }] })
  expect(compare(after, before)).toEqual({ headline: 'Text removed · A new stop', changes: [{ label: 'Text', before: 'A new stop' }] })
})

it('distinguishes identical bytes from anchor, link and formatting changes without inventing textual edits', () => {
  const before = source('Read [the note](https://example.test) ^one')
  expect(compare(before, before)).toEqual({ headline: 'Identical file contents', changes: [] })
  for (const after of [before.replace('^one', '^two'), before.replace('.test', '.org'), before.replace('Read', '**Read**')]) {
    expect(compare(before, after)).toEqual({ headline: 'Source changed without a readable text difference', changes: [] })
  }
})

it('shows two separated changes as excerpts rather than a guessed count of changed lines', () => {
  const before = source('One\n\nSame\n\nTwo\n\nSame\n\nThree')
  const after = source('First\n\nSame\n\nSecond\n\nSame\n\nThird')
  expect(compare(before, after)).toEqual({ headline: 'Text changed · First', changes: [
    { label: 'Text', before: 'One', after: 'First' }, { label: 'Text', before: 'Three', after: 'Third' }
  ] })
})

it('keeps the actual edit visible in both list and detail without splitting a grapheme or copying the whole text', () => {
  const body = (value: string) => note('👩🏽‍💻'.repeat(120) + value + '结束'.repeat(200))
  const summary = compare(body('北门'), body('南门'))
  expect(summary.headline).toBe('Text changed · 北门 → 南门')
  expect(summary.changes[0]?.before).toContain('北门')
  expect(summary.changes[0]?.after).toContain('南门')
  expect(JSON.stringify(summary).replaceAll('👩🏽‍💻', '')).not.toMatch(/[👩🏽‍💻\uD800-\uDFFF]/u)
  expect(JSON.stringify(summary).length).toBeLessThan(400)
})

it('avoids parsing oversized previews and parses each side of an ordinary event once', () => {
  const parse = vi.spyOn(codec, 'readNoteDocument')
  try {
    const ordinary = note('Small change')
    const large = source('Long paragraph '.repeat(6000))
    expect(compare(large, ordinary)).toEqual({ headline: 'Version too large for a text summary', changes: [] })
    expect(compare(ordinary, large).changes).toEqual([])
    expect(parse).not.toHaveBeenCalled()
    expect(compare(ordinary, note('Real change')).changes).toEqual([{ label: 'Text', before: 'Small change', after: 'Real change' }])
    expect(parse).toHaveBeenCalledTimes(2)
  } finally { parse.mockRestore() }
})

it('isolates only the changed words in a list row and preserves the complete nearby wording in details', () => {
  const oldText = '五位读者中，有四位希望回到上次阅读的位置。下周回访。'
  const newText = '五位读者中，有四位希望回到上次阅读的位置。周五回访。'
  expect(compare(note(oldText), note(newText))).toEqual({
    headline: 'Text changed · 下周 → 周五', changes: [{ label: 'Text', before: oldText, after: newText }]
  })
  expect(compare(note('Call at noon'), note('Call again at noon')).headline).toBe('Text added · again')
  expect(compare(note('Meet 👩🏽‍💻 here'), note('Meet 👩🏽‍🚀 here')).headline).toBe('Text changed · 👩🏽‍💻 → 👩🏽‍🚀')
})

it('does not pair different block identities or a rearranged passage as a word substitution', () => {
  const before = source('Opening ^lead\n\nOld paragraph ^old\n\nClosing ^end')
  const after = source('Opening ^lead\n\nNew paragraph ^new\n\nClosing ^end')
  expect(compare(before, after)).toEqual({ headline: 'Text changed · New paragraph',
    changes: [{ label: 'Text', before: 'Old paragraph', after: 'New paragraph' }] })
  expect(compare(source('One\n\nTwo'), source('Two\n\nOne')).headline).not.toContain('→')
})

it('reports an unavailable summary when the Markdown schema cannot project an event', () => {
  const before = note('Original'), after = note('Revised')
  // The decoder validates through the same schema. Fail the later text projection only.
  const original = codec.readNoteDocument(before), revised = codec.readNoteDocument(after)
  const parse = vi.spyOn(codec, 'readNoteDocument').mockReturnValueOnce(original).mockReturnValueOnce(revised)
  const project = vi.spyOn(noteContentSchema, 'nodeFromJSON').mockImplementation(() => { throw Error('No projection') })
  try {
    expect(compare(before, after)).toEqual({ headline: 'Text comparison unavailable', changes: [] })
    expect(project).toHaveBeenCalled()
  } finally { project.mockRestore(); parse.mockRestore() }
})

it('keeps dates, amounts and whole words legible instead of showing a misleading fragment', () => {
  for (const [before, after] of [['15', '17'], ['2026-12-15', '2026-12-17'], ['1,500.75', '1,800.75'], ['Tuesday', 'Thursday']] as const) {
    expect(compare(note('Next visit ' + before + '.'), note('Next visit ' + after + '.')).headline).toBe('Text changed · ' + before + ' → ' + after)
  }
  const body = note('Revisit on Friday')
  expect(compare(null, body).headline).toBe('New note · Revisit on Friday')
  expect(compare(body, null).headline).toBe('Note removal · Revisit on Friday')
  expect(compare(note(''), body).headline).toBe('Text added · Revisit on Friday')
  expect(compare(body, note('')).headline).toBe('Text removed · Revisit on Friday')
})

it('keeps a short Chinese word around the single character that changed', () => {
  const prefix = '五位读者中，有四位希望回到上次阅读的位置。'
  expect(compare(note(prefix + '周五回访。'), note(prefix + '周三回访。')).headline).toBe('Text changed · 周五 → 周三')
})

it('summarizes an isolated inline addition or removal without duplicating the rest of the sentence', () => {
  const before = '五位读者中，有四位希望回到上次阅读的位置。'
  const after = before + '下周回访。'
  expect(compare(note(before), note(after))).toEqual({
    headline: 'Text added · 下周回访。', changes: [{ label: 'Text', before, after }]
  })
  expect(compare(note(after), note(before)).headline).toBe('Text removed · 下周回访。')
  expect(compare(note('15'), note('150')).headline).toBe('Text changed · 15 → 150')
  expect(compare(note('Called Bob'), note('Call Bob')).headline).toBe('Text changed · Called Bob → Call Bob')
  expect(compare(note('👋'), note('👋🏽')).headline).toBe('Text changed · 👋 → 👋🏽')
})

it('only identifies a new note for a committed edit without a before body', () => {
  const event = { noteId, beforeContent: null, content: note('Draft') }
  for (const facts of [
    {}, { status: 'committed' }, { operation: 'edit' }, { operation: 'restore', status: 'committed' },
    { operation: 'edit', status: 'not-applied' }, { operation: 'edit', status: 'prepared' }, { operation: 'edit', status: 'unconfirmed' }
  ] as const) {
    expect(summarizeNoteVersion({ ...event, ...facts })).toEqual({
      headline: 'No prior text available · Draft', changes: [{ label: 'Text', after: 'Draft' }]
    })
  }
  expect(summarizeNoteVersion({ ...event, content: note(''), status: 'not-applied', operation: 'edit' }).headline).toBe('No prior text available')
})
