import { describe, expect, it } from 'vitest'
import { type NoteDocument, newNoteDocument, readNoteDocument, serializeNoteDocument, NOTE_SCHEMA } from '@agentmux/client-ui/note/note-document'
import { readLegacyNoteDocument } from '@agentmux/client-ui/note/note-legacy-document'
import { parseNoteWikiQuery } from '@agentmux/core/note-links'
describe('canonical Note content schema', () => {
  it('explicitly converts arbitrary former bound labels into readable editable queries without losing targets or occurrences', () => {
    const original = newNoteDocument('', 'legacy-note', 'legacy-block')
    original.content.content![0]!.content = [{ type: 'noteLink', attrs: { referenceId: 'original-reference', text: 'Literal [brackets] #', target: { noteId: 'original-target', blockId: 'exact-block' } } }]
    const raw = JSON.stringify(original), converted = readLegacyNoteDocument(raw)
    expect(converted.status).toBe('valid'); if (converted.status !== 'valid') throw Error(converted.message)
    const bytes = serializeNoteDocument(converted.note), read = readNoteDocument(bytes)
    expect(read.status).toBe('valid'); if (read.status !== 'valid') throw Error(read.message)
    const link = read.note.content.content![0]!.content![0]!
    expect(link.attrs).toMatchObject({ referenceId: 'original-reference', target: { noteId: 'original-target', blockId: 'exact-block' } })
    expect(parseNoteWikiQuery(link.attrs!.text)).toEqual({ status: 'valid', query: { page: 'Literal [brackets] #' } })
    expect(link.content![0]!.text).toBe(`[[${link.attrs!.text}]]`)
    expect(JSON.stringify(original)).toBe(raw)
  })
  it('keeps one body identity independent of its name and represents draft line breaks',()=>{
    const note=newNoteDocument('one\ntwo','note-id','block-id')
    expect(note).toEqual({schema:NOTE_SCHEMA,noteId:'note-id',content:{type:'doc',content:[{type:'paragraph',attrs:{blockId:'block-id'},content:[{type:'text',text:'one'},{type:'hardBreak'},{type:'text',text:'two'}]}]}})
    expect(readNoteDocument(serializeNoteDocument(note))).toEqual({status:'valid',note,unanchoredBlockCount:0})
  })
  it('reads typed reference occurrences and external unanchored blocks, but rejects duplicate IDs without altering raw',()=>{
    const note:NoteDocument={schema:NOTE_SCHEMA,noteId:'a',content:{type:'doc',content:[{type:'blockReference',attrs:{blockId:'b',referenceId:'ref-1',target:{noteId:'target-note',blockId:'target-block'},mode:'embed'}}]}}
    expect(readNoteDocument(serializeNoteDocument(note))).toEqual({status:'valid',note,unanchoredBlockCount:0})
    const header='---\nschema: agentmux.note.md.v1\nnote-id: a\n---\n\n'
    expect(readNoteDocument(header+'External paragraph\n')).toMatchObject({status:'valid',unanchoredBlockCount:1})
    const raw=header+'First ^duplicate\n\nSecond ^duplicate\n', result=readNoteDocument(raw)
    expect(result.status).toBe('invalid');if(result.status==='invalid')expect(result.raw).toBe(raw)
  })
  it.each([
    { type: 'unknownKind', attrs: { blockId: 'b' } },
    { type: 'paragraph', attrs: { blockId: 'b' }, content: [{ type: 'text', text: 42 }] },
    { type: 'paragraph', attrs: { blockId: 'b', unknown: 'keep me' } },
    { type: 'paragraph', attrs: { blockId: 'b' }, content: [{ type: 'text', text: 'a', marks: [{ type: 'unknownMark' }] }] },
    { type: 'paragraph', attrs: { blockId: 'b' }, content: [{ type: 'text', text: 'a', marks: [{ type: 'bold', unknownSource: 'preserve me' }] }] },
    { type: 'paragraph', attrs: { blockId: 'b' }, content: [{ type: 'heading', attrs: { blockId: 'c' } }] }
  ])('refuses to serialize unsupported editor content without repairing it: %j', node => {
    const note={schema:NOTE_SCHEMA,noteId:'n',content:{type:'doc',content:[node]}},original=JSON.stringify(note)
    expect(()=>serializeNoteDocument(note as never)).toThrow()
    expect(JSON.stringify(note)).toBe(original)
  })
})

it('round-trips a hand-written Recall card with ordinary surrounding Markdown and literal fences', () => {
  const raw = [
    '---', 'schema: agentmux.note.md.v1', 'note-id: "example"', '---', '',
    'Before the card.', '', ':::card{#method}', '', '## Method', '',
    'A paragraph.', '', '- A list', '', '```text', ':::', ':::card{#literal}', '```', '',
    ':::', '', 'After the card.', ''
  ].join('\n')
  const result = readNoteDocument(raw)
  if (result.status !== 'valid') throw new Error(result.message)
  expect(result.note.content.content?.map(block => block.type)).toEqual(['paragraph', 'noteCard', 'paragraph'])
  const card = result.note.content.content![1]!
  expect(card.attrs?.blockId).toBe('method')
  expect(card.content?.map(block => block.type)).toEqual(['heading', 'paragraph', 'bulletList', 'codeBlock'])
  const written = serializeNoteDocument(result.note)
  expect(written).toContain(':::card{#method}')
  expect(written).toContain('```text\n:::\n:::card{#literal}\n```')
  const readAgain = readNoteDocument(written)
  expect(readAgain.status === 'valid' && serializeNoteDocument(readAgain.note)).toBe(written)
  const repeated = raw + '\n:::card{#method}\n\nDuplicate.\n\n:::\n'
  const marker = ':::card{#method}', start = repeated.indexOf(marker)
  expect(readNoteDocument(repeated)).toMatchObject({
    status: 'invalid', raw: repeated, message: expect.stringMatching(/card ID.*unique/iu),
    sourceRange: { start, end: start + marker.length }
  })
})
