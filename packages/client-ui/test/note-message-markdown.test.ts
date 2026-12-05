// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { recallCardBlocks } from '@agentmux/core/notebook-observation'
import { newNoteDocument, noteBlocksFromMessageMarkdown, readNoteDocument, recallCardNoteBlock, serializeNoteDocument } from '../src/note/note-document.js'
import { noteKnowledge } from '../src/note/note-knowledge.js'

const card = {
  id: 'decision', title: 'Review', routeHostId: 'route',
  reference: { hostId: 'host', agentSessionId: 'session', source: {
    kind: 'native' as const, providerId: 'provider', nativeSessionId: 'thread', recordId: 'message'
  } }
}

function save(message: string) {
  const note = newNoteDocument('', 'original', 'thought')
  const blocks = noteBlocksFromMessageMarkdown(message)
  if (!blocks) throw new Error('Expected structured Markdown')
  note.content.content = [recallCardNoteBlock(card, 'thought', blocks)]
  const content = serializeNoteDocument(note)
  const read = readNoteDocument(content)
  if (read.status !== 'valid') throw new Error(read.message)
  const occurrences = recallCardBlocks(read.note.content)
  expect(occurrences).toMatchObject([{ card, blockId: 'thought' }])
  const body = occurrences[0]!.body!
  note.content.content = [recallCardNoteBlock(card, 'thought', body)]
  expect(serializeNoteDocument(note)).toBe(content)
  return { body, content }
}

it.each([
  ['**重点**', 'bold'], ['_斜体_', 'italic'], ['~~旧结论~~', 'strike'], ['`命令`', 'code'],
  ['[指南](https://example.org/guide)', 'link']
])('keeps inline-only Markdown %s through a saved card round trip', (text, mark) => {
  expect(save(text!).body[0]?.content?.[0]?.marks?.[0]?.type).toBe(mark)
})

it('preserves the sections on both sides of a web link and leaves adjacent prose outside a bare URL', () => {
  const { body } = save('## 标题\n\n请**先检查** [文档](https://example.org/doc)。\n\n- https://example.org，请核实\n\n```ts\nconst a = "[[样本]]"\n```')
  expect(body.map(block => block.type)).toEqual(['heading', 'paragraph', 'bulletList', 'codeBlock'])
  expect(body[1]?.content).toContainEqual(expect.objectContaining({ text: '先检查', marks: [{ type: 'bold' }] }))
  expect(body[1]?.content?.find(node => node.text === '文档')?.marks?.[0]?.attrs?.href).toBe('https://example.org/doc')
  expect(body[2]?.content?.[0]?.content?.[0]?.content).toMatchObject([
    { text: 'https://example.org', marks: [{ type: 'link', attrs: { href: 'https://example.org' } }] }, { text: '，请核实' }
  ])
})

it('keeps Note directives, foreign addresses, non-web links and embedded resources inert inside a formatted message', () => {
  const quoted = ['[[原话]]', '^other', '::note-include{target="note:other" path="other.recall.md"}',
    '[来源](amux://recall-card/other)', '[其他](note:other)', '![附件](https://example.org/img.png)', '<script>example</script>']
  const { body, content } = save(['## 记录', ...quoted, '> **结束**'].join('\n\n'))
  expect(body[0]?.type).toBe('heading')
  expect(body.at(-1)?.type).toBe('blockquote')
  expect(body.slice(1, -1).map(block => block.content?.map(part => part.text).join(''))).toEqual(quoted)
  expect(body.every(block => !block.attrs?.blockId)).toBe(true)
  for (const block of body.slice(1, -1)) for (const part of block.content ?? []) {
    expect(part.type).toBe('text')
    expect(part.marks?.some(mark => mark.type === 'link')).not.toBe(true)
  }
  const path = 'original.recall.md'
  expect(noteKnowledge([{ location: { workspaceId: 'workspace', path }, document: { path, revision: 'saved', content } }]).references).toEqual([])
})

it('preserves supported equations and tables without interpreting escapes as emphasis', () => {
  const { body } = save('\\*\\*字面\\*\\* 和 $a+b$\n\n| 列 |\n| --- |\n| **值** |')
  expect(body[0]?.content).toMatchObject([{ text: '**字面** 和 ' }, { type: 'noteMathInline', attrs: { latex: 'a+b' } }])
  expect(body[1]?.type).toBe('table')
  expect(noteBlocksFromMessageMarkdown('\\*\\*字面\\*\\*')).toBeNull()
})

it.each(['- # Heading', '- > Quoted item', '>', '**Use `npm` first**', '[run `test`](https://example.org)'])('keeps a non-editable message block %s literal between supported blocks', source => {
  const { body } = save(['**Before**', source, '## After'].join('\n\n'))
  expect(body[0]?.content?.[0]?.marks).toEqual([{ type: 'bold' }])
  expect(body[1]).toMatchObject({ type: 'noteRawBlock', attrs: { format: 'markdown', source } })
  expect(noteBlocksFromMessageMarkdown(source)).toBeNull()
  expect(body[2]?.type).toBe('heading')
})
