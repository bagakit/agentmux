import type { ContextMessagePart, ContextSignal } from '@agentmux/core'
import { isStructuredContextMessage, readContextContent } from '@agentmux/client-ui/agent-markdown'
import { afterEach, expect, it, vi } from 'vitest'
import { markdownReadingGrammar } from '../src/lib/markdown-source.js'
import * as tokens from '../src/lib/terminal-path-link.js'

vi.mock('react', () => { throw new Error('A context read loaded React') })
vi.mock('react/jsx-runtime', () => { throw new Error('A context read loaded JSX') })
vi.mock('react-dom', () => { throw new Error('A context read loaded React DOM') })

const message: ContextSignal = { id: 'message', senderId: 'author', at: 1, kind: 'text', text: '' }

afterEach(() => { vi.restoreAllMocks() })

it('preserves terminal punctuation boundaries while message prose keeps fullwidth target characters', () => {
  const url = 'https://example.org/r１２３'
  expect(tokens.terminalHttpLinkText(url)).toBe('https://example.org/r')
  expect(tokens.terminalHttpLinkText('HtTpS://例子.test/demo。')).toBe('HtTpS://例子.test/demo')
  expect(tokens.terminalHttpLinkText('https://例子.测试/文档')).toBeNull()
  expect(tokens.terminalHttpLinkText('https://example.org报告')).toBe('https://example.org')
  expect(tokens.trimTerminalUriPunctuation('file(name)[2]{v}}!')).toBe('file(name)[2]{v}')
  expect(readContextContent({ ...message, text: url }, undefined)?.links).toEqual([url])
})

it('reads unstructured notices and file captions literally without turning resource IDs into media', () => {
  const parse = vi.spyOn(markdownReadingGrammar, 'parse')
  for (const [kind, text] of [
    ['other', '[deploy] **发布** https://example.org/build。'],
    ['other', '{name} joined https://example.org/build'],
    ['file', '可读文件说明 https://example.org/build']
  ] as const) {
    for (const parts of [undefined, []]) {
      expect(readContextContent({ ...message, kind, text, resources: ['unused'] }, parts)).toEqual({
        text, links: ['https://example.org/build'], media: []
      })
    }
  }
  expect(parse).not.toHaveBeenCalled()
})

it('keeps structured originals out of plain message text and links, even when the projection is empty', () => {
  const payload = '{"callback":"https://example.org/private"}'
  for (const text of [` \n${payload}`, `[ ${payload}]`, `["hidden"]`, `[0,${payload}]`, '{"callback":']) {
    const original = { ...message, kind: 'other' as const, text }
    expect(readContextContent(original, undefined)).toBeUndefined()
    expect(readContextContent(original, [])).toBeUndefined()
    expect(readContextContent(original, [{ kind: 'text', text: '已选择' }])).toEqual({ text: '已选择', links: [], media: [] })
  }
  expect(readContextContent({ ...message, text: payload }, undefined)?.text).toBe(payload)
  expect(readContextContent({ ...message, kind: 'image' }, undefined)).toBeUndefined()
})

it('respects a projected directory caption without treating it as a selected original body', () => {
  const original = { ...message, kind: 'post' as const, text: '["内容"]' }
  expect(isStructuredContextMessage(original)).toBe(true)
  expect(isStructuredContextMessage({ ...original, projected: true })).toBe(false)
  expect(isStructuredContextMessage({ ...original, deleted: true })).toBe(false)
  expect(isStructuredContextMessage({ ...original, retained: 'metadata' })).toBe(false)
  const caption = { ...original, projected: true as const }
  expect(readContextContent(caption, undefined)).toBeUndefined()
})

it('preserves empty and literal text without Markdown work or a fallback to hidden structured data', () => {
  const parse = vi.spyOn(markdownReadingGrammar, 'parse')
  const text = '原文 **保留** https://example.org/a。https://example.org/task(2)).'
  expect(readContextContent(message, undefined)).toEqual({ text: '', links: [], media: [] })
  expect(readContextContent({ ...message, text }, undefined)).toEqual({
    text, links: ['https://example.org/a', 'https://example.org/task(2)'], media: []
  })
  const card = { ...message, kind: 'card' as const, text: '{"callback":"private","translations":["hidden"]}' }
  expect(readContextContent(card, undefined)).toBeUndefined()
  expect(readContextContent(card, [])).toBeUndefined()
  for (const state of [{ deleted: true }, { retained: 'metadata' }, { kind: 'document' }] as const) {
    expect(readContextContent({ ...card, ...state }, [{ kind: 'text', text: 'old' }])).toBeUndefined()
  }
  expect(parse).not.toHaveBeenCalled()
})

it('scans one complete prose run and checks the resource list once regardless of split or repeated positions', () => {
  const scan = vi.spyOn(tokens, 'terminalUriTokens')
  const hidden = vi.fn(() => '{"callback":"not selected"}')
  for (const count of [2, 64]) {
    scan.mockClear()
    const resources = vi.fn(() => ['visible', 'other'])
    const event: ContextSignal = { ...message, kind: 'post', get text() { return hidden() }, get resources() { return resources() } }
    const prose = '字'.repeat(count) + ' https://user@example.org/secret，https://example.org/ok'
    const parts: ContextMessagePart[] = [
      ...Array.from(prose, text => ({ kind: 'text' as const, text })),
      { kind: 'text', format: 'markdown', text: ' [标签](https://example.org/target)' },
      ...Array.from({ length: count }, () => ({ kind: 'video' as const, resourceId: 'visible', name: '片段' }))
    ]
    expect(readContextContent(event, parts)).toEqual({
      text: prose + '标签' + '片段'.repeat(count), links: ['https://example.org/ok', 'https://example.org/target'],
      media: Array.from({ length: count }, () => ({ kind: 'video', name: '片段' }))
    })
    expect(scan.mock.calls.map(([value]) => value.length)).toEqual([prose.length])
    expect(resources).toHaveBeenCalledOnce()
    expect(hidden).not.toHaveBeenCalled()
  }
})

it('reads every nested column once and keeps links, words and attachment positions separate', () => {
  const scan = vi.spyOn(tokens, 'terminalUriTokens')
  for (const count of [2, 64]) {
    scan.mockClear()
    const resources = vi.fn(() => ['visible'])
    const event: ContextSignal = { ...message, kind:'card', get resources() { return resources() } }
    const parts: ContextMessagePart[] = [{kind:'columns',sizes:Array(count).fill(4)}]
    for (let n = 0; n < count; n++) parts.push(
      {kind:'columns',sizes:[1,2]},
      {kind:'text',text:'https://example.org/'+n},
      {kind:'text',text:'附件'},
      {kind:'file',resourceId:'visible',name:'稿件'}
    )
    const links = Array.from({length:count}, (_, n) => 'https://example.org/'+n)
    expect(readContextContent(event,parts)).toEqual({
      text:links.map(link => link+'\n附件稿件').join('\n'), links,
      media:links.map(() => ({kind:'file',name:'稿件'}))
    })
    expect(scan.mock.calls.map(([value]) => value)).toEqual(links)
    expect(resources).toHaveBeenCalledOnce()
  }
})
