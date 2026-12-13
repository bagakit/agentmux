// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { HumanSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import type { DesktopContextMethod } from '../src/shared/contracts'
import { MessageTimeline } from '../src/renderer/src/components/human-context/MessageTimeline'
import { messageTimeline } from '../src/renderer/src/components/human-context/messageThreads'
import type { Message } from '../src/renderer/src/components/human-context/inboxPages'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const source = { adapterId: 'slack', accountId: 'U00001', channelId: 'C00001' }
const item: HumanSource = { source, revision: 'v1', enabled: true, retention: 'full',
  coverage: 'partial', issue: null, collectedAt: null, more: false, range: null }
const history = vi.fn<(input: UserContextParamsMap['context.history']) => Promise<UserContextResultMap['context.history']>>()
const methods: string[] = []
function row(id: string, sequence: number, fields: Partial<Message> = {}): Message {
  return { id, at: sequence * 1000, sequence, text: 'message ' + id, truncated: false,
    kind: 'text', senderId: 'reader', ...fields }
}
const thread = () => dom.container.querySelector<HTMLElement>('aside[aria-label="Message thread"]')
const messages = (target = '.hi-log') => [...dom.container.querySelectorAll(target + ' [role="article"] .log-turn__text')]
  .map(text => text.textContent)
const root = String(2 ** 30) + '.000001'
const write = (query: string) => act(async () => {
  const node = dom.container.querySelector<HTMLInputElement>('[aria-label="Search loaded messages"]')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, query)
  node.dispatchEvent(new Event('input', { bubbles: true }))
})

beforeEach(() => {
  methods.length = 0
  history.mockReset()
  vi.spyOn(api.userContext, 'call').mockImplementation(async <M extends DesktopContextMethod,>(method: M, input: UserContextParamsMap[M]) => {
    methods.push(method)
    if (method === 'context.history') return await history(input as UserContextParamsMap['context.history']) as UserContextResultMap[M]
    if (method === 'context.item') return { source, sequence: 9,
      event: { id: 'tail', text: '完整文字', at: 9000, kind: 'text', senderId: 'reader' } } as UserContextResultMap[M]
    throw Error('Unexpected action ' + method)
  })
})

it('orders by send time and uses the exact native root, with full thread context from a filtered hit', async () => {
  const first = row(root, 8, { threadId: root, text: '计划初稿', at: 1000, updatedAt: 14000 })
  const reply = row('tail', 9, { threadId: root, parentId: root, text: '批准', truncated: true })
  const other = row(String(2 ** 30) + '.000002', 3, { text: '不相关' })
  history.mockResolvedValue({ source, events: [reply, first, other], next: null })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(messages()).toEqual(['计划初稿', '不相关', '批准…'])
  expect(dom.container.querySelector('.hi-open-thread')?.textContent).toContain('1 reply')
  expect(dom.container.querySelector('button.hi-quote')?.textContent).toContain('计划初稿')
  expect(dom.container.querySelectorAll('.hi-open-thread')).toHaveLength(2)
  await write('批准')
  expect(messages()).toEqual(['批准…'])
  const trigger = dom.container.querySelector('.hi-open-thread')
  await dom.click('.hi-open-thread')
  expect(messages('.hi-thread')).toEqual(['计划初稿', '批准…'])
  expect(thread()?.textContent).not.toContain('不相关')
  expect(thread()?.querySelector('.hi-quote')).toBeNull()
  await dom.click('.hi-thread .hi-message button.hi-link')
  expect(messages('.hi-thread')).toEqual(['计划初稿', '完整文字'])
  await dom.click('[aria-label="Back to messages"]')
  expect(thread()).toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(messages()).toEqual(['批准…'])
  expect(methods).toEqual(['context.history', 'context.item'])
})

it('keeps the original thread open through a failed page and finds an older parent on explicit retry', async () => {
  const tail = row('nested', 12, { parentId: 'direct' })
  const direct = row('direct', 11, { parentId: 'original' })
  history.mockResolvedValueOnce({ source, events: [tail, direct], next: 11 })
    .mockRejectedValueOnce(Error('Page unavailable'))
    .mockResolvedValueOnce({ source, events: [row('unrelated', 10), row('original', 7)], next: null })
    .mockResolvedValueOnce({ source, events: [row('unrelated', 10)], next: null })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await dom.click('.hi-open-thread')
  expect(thread()?.textContent).toContain('Thread root not identified')
  expect(thread()?.textContent).toContain('2 replies loaded')
  expect(methods).toEqual(['context.history'])
  await dom.click('.hi-thread .hi-earlier')
  expect(thread()?.querySelector('[role="alert"]')?.textContent).toContain('Page unavailable')
  await dom.click('.hi-thread [role="alert"] button')
  expect(history.mock.calls.map(([input]) => input.after)).toEqual([undefined, 11, 11])
  expect(thread()?.textContent).not.toContain('Thread root not identified')
  expect(messages('.hi-thread')).toEqual(['message original', 'message direct', 'message nested'])
  expect(thread()?.querySelector('.hi-earlier')).toBeNull()
  await dom.click('[aria-label="Refresh messages"]')
  expect(thread()).toBeNull()
  expect(messages()).toEqual(['message unrelated'])
  expect(methods).toEqual(Array(4).fill('context.history'))
})

it('uses an independent thread handle without inferring an unseen root or merging conflicting parent references', async () => {
  const handle = 'opaque-topic'
  const events = [
    row('last', 9, { threadId: handle, parentId: 'quoted' }),
    row('other', 8, { threadId: 'elsewhere', parentId: 'quoted' }),
    row('first', 7, { threadId: handle }),
    row('quoted', 6)
  ]
  const room = { ...source, adapterId: 'feishu-cli' }
  history.mockResolvedValue({ source: room, events, next: null })
  await dom.render(<MessageTimeline item={{ ...item, source: room }} collected={false} />)
  await dom.click('.hi-open-thread')
  expect(thread()?.textContent).toContain('2 messages loaded')
  expect(thread()?.textContent).toContain('Thread root not identified')
  expect(messages('.hi-thread')).toEqual(['message first', 'message last'])
  expect(methods).toEqual(['context.history'])
})

it('keeps structured messages, attachments and long sender IDs as local disclosure only', async () => {
  const senderId = 'person_synthetic_reference_999'
  const text = JSON.stringify({ title: '内部', url: 'https://example.invalid/image.png', body: '<img src="x">' })
  history.mockResolvedValue({ source, next: null, events: [
    row('card', 4, { senderId, text, kind: 'card', resources: ['ref'] }),
    row('file', 3, { text: '可读文件说明', kind: 'file' }),
    row('deleted', 2, { deleted: true, text: '' }),
    row('restricted', 1, { retained: 'metadata', text: '' })
  ] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(messages()).toEqual(['Metadata only', 'Deleted message', '可读文件说明'])
  expect(dom.container.textContent).not.toContain(senderId)
  expect(dom.container.querySelector('bdi[title="' + senderId + '"]')).not.toBeNull()
  const original = dom.container.querySelector('details')!
  expect(original.open).toBe(false)
  expect(original.textContent).toContain(text)
  expect(dom.container.querySelector('img, a, iframe')).toBeNull()
  expect(methods).toEqual(['context.history'])
})

it('requires an explicit parent chain to identify the head of an opaque thread', () => {
  const threadId = 'topic'
  const first = row('origin', 2, { threadId })
  const second = row('reply', 3, { threadId, parentId: first.id })
  const unlinked = row('unlinked', 1, { threadId })
  expect(messageTimeline([second, first]).byMessage.get(second.id)?.root).toBe(first)
  expect(messageTimeline([second, first, unlinked]).byMessage.get(second.id)?.root).toBeUndefined()
})

it('resolves a long chain iteratively without including unrelated messages', () => {
  const count = 12000
  const rows = Array.from({ length: count }, (_, index) => row(String(index), index + 1, { parentId: String(index + 1) }))
  const end = row(String(count), count + 1)
  const { byMessage } = messageTimeline([...rows, end, row('different', count + 2)])
  expect(byMessage.get('0')?.root).toBe(end)
  expect(byMessage.get('0')?.replies).toBe(count)
  expect(byMessage.get('0')).toBe(byMessage.get(String(count)))
  expect(byMessage.has('different')).toBe(false)
})

it('identifies the reader using the connector sender identity without changing the archive key or guessing ID suffixes', async () => {
  const chat = { ...source, accountId: 'T111:U111' }
  const original = { ...item, source: chat }
  history.mockResolvedValue({ source: chat, events: [
    row('one', 1, { senderId: 'U111', updatedAt: 1000 }),
    row('two', 2, { senderId: 'T111:U111' })
  ], next: null })
  await dom.render(<MessageTimeline item={original} collected={false} />)
  const sender = (id: string) => dom.container.querySelector('bdi[title="' + id + '"]')?.textContent
  expect(sender('U111')).toBe('U111')
  await dom.render(<MessageTimeline item={{ ...original, selfSenderId: 'U111' }} collected={false} />)
  expect(sender('U111')).toBe('You')
  expect(sender('T111:U111')).not.toBe('You')
  expect(dom.container.textContent).not.toContain('Edited')
  expect(history).toHaveBeenCalledWith({ source: chat, recent: true, limit: 20 })
})

const metadata: HumanSource = { ...item, retention: 'metadata', coverage: 'unknown' }
const details = { retained: 'metadata' as const, text: '' }
const reviewButton = () => [...dom.container.querySelectorAll<HTMLButtonElement>('.hi-log button')]
  .find(button => button.textContent === 'Choose dates to import')

it('explains a details-only page once and reveals exact Hook and thread records without a platform read', async () => {
  const onImport = vi.fn()
  const hit = { receiptId: 21, at: 7500, event: 'group', status: 'completed', subscriptionId: 'releases' } as const
  history.mockResolvedValue({ source, events: [
    row('reply', 6, { ...details, parentId: root, senderId: 'Lee', hooks: [hit] }),
    row(root, 5, details),
    row('other', 4, details)
  ], next: null })
  const render = (collecting: boolean) => dom.render(<MessageTimeline item={metadata} collected={false}
    onImport={onImport} collecting={collecting} />)
  await render(true)
  expect(messages()).toEqual([])
  expect(dom.container.textContent).toContain('3 messages loaded')
  expect(dom.container.textContent).toContain('1 with Hook activity')
  expect(reviewButton()?.disabled).toBe(true)
  await render(false)
  expect(onImport).not.toHaveBeenCalled()
  await act(async () => reviewButton()!.click())
  expect(onImport).toHaveBeenCalledTimes(1)
  await dom.click('.hi-log button[aria-expanded="false"]')
  expect(messages()).toHaveLength(3)
  expect(dom.container.querySelector('.hi-hook')?.textContent).toContain('Batch #21')
  await dom.click('.hi-open-thread')
  expect(thread()?.textContent).toContain('Lee')
  expect(thread()?.textContent).toContain('releases')
  await dom.click('[aria-label="Back to messages"]')
  await dom.click('.hi-log button[aria-expanded="true"]')
  expect(messages()).toEqual([])
  await dom.click('.hi-toolbar [aria-pressed="false"]')
  expect(messages()).toEqual(['Metadata only'])
  expect(dom.container.querySelector('.hi-hook')?.textContent).toContain('Batch #21')
  await dom.click('.hi-toolbar [aria-pressed="true"]')
  await write('Lee')
  expect(messages()).toEqual(['Metadata only'])
  await write('absent')
  expect(dom.container.textContent).toContain('No matches')
  await write('')
  expect(messages()).toEqual([])
  expect(methods).toEqual(['context.history'])
})

it('keeps earlier pages reachable and immediately surfaces saved text in a mixed archive', async () => {
  history.mockResolvedValueOnce({ source, events: [row('latest', 7, details)], next: 7 })
    .mockResolvedValueOnce({ source, events: [row('older', 6)], next: null })
  await dom.render(<MessageTimeline item={metadata} collected={false} onImport={vi.fn()} />)
  expect(dom.container.textContent).toContain('1 message loaded')
  await dom.click('.hi-earlier')
  expect(messages()).toEqual(['message older', 'Metadata only'])
  expect(reviewButton()).toBeUndefined()
  expect(methods).toEqual(['context.history', 'context.history'])
})

it.each([
  [row('doc', 1, { ...details, kind: 'document' }), 'Document edited'],
  [row('removed', 1, { ...details, deleted: true }), 'Deleted message']
] as const)('does not hide non-chat or removed records: %s', async (event, expected) => {
  history.mockResolvedValue({ source, events: [event], next: null })
  await dom.render(<MessageTimeline item={metadata} collected={false} onImport={vi.fn()} />)
  expect(messages()).toEqual([expected])
  expect(reviewButton()).toBeUndefined()
})

it('keeps the details visible when the source is paused and no import is available', async () => {
  history.mockResolvedValue({ source, events: [row('paused', 1, details)], next: null })
  await dom.render(<MessageTimeline item={{ ...metadata, enabled: false }} collected={false} />)
  expect(messages()).toEqual(['Metadata only'])
  expect(reviewButton()).toBeUndefined()
})

it('offers review of an unfinished page instead of promising a new date range', async () => {
  const onImport = vi.fn()
  history.mockResolvedValue({ source, events: [row('partial', 1, details)], next: null })
  await dom.render(<MessageTimeline item={{ ...metadata, coverage: 'partial' }} collected={false} onImport={onImport} />)
  expect(reviewButton()).toBeUndefined()
  expect(dom.container.textContent).toContain('Review pending import')
  expect(onImport).not.toHaveBeenCalled()
})
