// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { HumanSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import type { DesktopContextMethod } from '../src/shared/contracts'
import { HumanInbox } from '../src/renderer/src/components/human-context/HumanInbox'
import { createReadingMemory, LocatedMessages, MessageTimeline } from '../src/renderer/src/components/human-context/MessageTimeline'
import { messageTimeline } from '../src/renderer/src/components/human-context/messageThreads'
import type { Message } from '../src/renderer/src/components/human-context/inboxPages'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'
import { deferred } from './helpers/deferred'

const dom = composerDOM()
const source = { adapterId: 'slack', accountId: 'U00001', channelId: 'C00001' }
const item: HumanSource = { source, revision: 'v1', enabled: true, retention: 'full',
  coverage: 'partial', issue: null, collectedAt: null, more: false, range: null }
const history = vi.fn<(input: UserContextParamsMap['context.history']) => Promise<UserContextResultMap['context.history']>>()
const body = vi.fn<() => UserContextResultMap['context.item']>()
const resource = vi.fn<(input: UserContextParamsMap['context.resource']) => Promise<UserContextResultMap['context.resource']>>()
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
  resource.mockReset()
  body.mockReset().mockReturnValue({ source, sequence: 9,
    event: { id: 'tail', text: '完整文字', at: 9000, kind: 'text', senderId: 'reader' } })
  vi.spyOn(api.userContext, 'call').mockImplementation(async <M extends DesktopContextMethod,>(method: M, input: UserContextParamsMap[M]) => {
    methods.push(method)
    if (method === 'context.resource') return await resource(input as UserContextParamsMap['context.resource']) as UserContextResultMap[M]
    if (method === 'context.history') return await history(input as UserContextParamsMap['context.history']) as UserContextResultMap[M]
    if (method === 'context.item') return body() as UserContextResultMap[M]
    throw Error('Unexpected action ' + method)
  })
})

it('orders by send time and uses the exact native root, with full thread context from a filtered hit', async () => {
  const first = row(root, 8, { threadId: root, text: '计划初稿', at: 1000, updatedAt: 14000 })
  const reply = row('tail', 9, { threadId: root, parentId: root, text: '批准', truncated: true })
  const other = row(String(2 ** 30) + '.000002', 3, { text: '不相关' })
  history.mockResolvedValue({ source, events: [reply, first, other], next: null })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(messages()).toEqual(['计划初稿', '不相关'])
  expect(dom.container.querySelector('.hi-open-thread')?.textContent).toContain('1 reply')
  expect(dom.container.querySelectorAll('.hi-open-thread')).toHaveLength(1)
  await write('批准')
  expect(dom.container.querySelector('button.hi-quote')?.textContent).toContain('计划初稿')
  expect(messages()).toEqual(['批准…'])
  const trigger = dom.container.querySelector('.hi-open-thread')
  await dom.click('.hi-open-thread')
  expect(messages('.hi-thread')).toEqual(['计划初稿', '批准…'])
  expect(trigger?.textContent).not.toContain('计划初稿')
  expect(trigger?.textContent).toContain('reader')
  expect(thread()?.textContent).not.toContain('不相关')
  expect(thread()?.querySelector('.hi-quote')).toBeNull()
  await dom.click('.hi-thread .hi-message button.hi-link')
  expect(messages('.hi-thread')).toEqual(['计划初稿', '完整文字'])
  expect(thread()?.querySelector('[aria-label="Back to messages"]')?.textContent).toBe('Messages')
  await dom.click('[aria-label="Back to messages"]')
  expect(thread()).toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(trigger?.textContent).toContain('计划初稿')
  expect(messages()).toEqual(['批准…'])
  expect(methods).toEqual(['context.history', 'context.item'])
})

it('collapses a native topic independently of quotes and still finds a nested reply', async () => {
  const head = row('origin', 1, {threadId:'separate'})
  const reply = row('one', 3, {threadId:'separate',parentId:head.id})
  const nested = row('two', 4, {threadId:'separate',parentId:reply.id})
  const quote = row('quote', 5, {parentId:'other'})
  history.mockResolvedValue({source,events:[quote,nested,reply,row('other',2),head],next:null})
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(messages()).toEqual(['message origin','message other','message quote'])
  expect(dom.container.querySelector('[data-message-id="origin"] .hi-open-thread')?.textContent).toContain('2 replies')
  await dom.click('[data-message-id="origin"] .hi-open-thread')
  expect(messages('.hi-thread')).toEqual(['message origin','message one','message two'])
  await dom.click('[aria-label="Back to messages"]')
  await write('two')
  expect(messages()).toEqual(['message two'])
  await write('')
  expect(messages()).toEqual(['message origin','message other','message quote'])
  expect(methods).toEqual(['context.history'])
})

it('keeps one accessible topic entry when only replies are paged, and replaces it with the root', async () => {
  const replies = [row('two',3,{threadId:root,parentId:'one'}),row('one',2,{threadId:root,parentId:root})]
  history.mockResolvedValueOnce({source,events:replies,next:2})
    .mockResolvedValueOnce({source,events:[row(root,1)],next:null})
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(messages()).toEqual([])
  expect(dom.container.querySelectorAll('.hi-log .hi-open-thread')).toHaveLength(1)
  expect(dom.container.querySelector('.hi-log .hi-open-thread')?.textContent).toContain('2 replies')
  await dom.click('.hi-log .hi-open-thread')
  expect(messages('.hi-thread')).toEqual(['message one','message two'])
  await dom.click('.hi-log .hi-earlier')
  expect(messages('.hi-thread')).toEqual(['message ' + root,'message one','message two'])
  expect(messages()).toEqual(['message ' + root])
  expect(dom.container.querySelectorAll('.hi-log .hi-open-thread')).toHaveLength(1)
  await dom.click('[aria-label="Back to messages"]')
  expect(document.activeElement).toBe(dom.container.querySelector('.hi-log .hi-open-thread'))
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

it('keeps bracketed notifications readable and puts the projected original in the message actions', async () => {
  const text = '[deploy] Release check'
  const original = '{"title":"Report"}'
  history.mockResolvedValue({source,next:null,events:[
    row('projected', 3, {kind:'card',text:original,parts:[{kind:'text',text:'Report'}]}),
    row('plain', 2, {kind:'other',text}),
    row('template', 1, {kind:'other',text:'{name} joined'})
  ]})
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(messages()).toEqual(['{name} joined',text,'Report'])
  const disclosure = dom.container.querySelector<HTMLDetailsElement>('details.hi-original')
  expect(disclosure?.open).toBe(false)
  expect(disclosure?.querySelector('summary')?.getAttribute('aria-label')).toBe('Original content')
  await dom.click('details.hi-original summary')
  expect(disclosure?.open).toBe(true)
  expect(disclosure?.querySelector('pre')?.textContent).toBe(original)
  await write('release')
  expect(messages()).toEqual([text])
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
  expect(messages()).toEqual(['Deleted message', '可读文件说明'])
  expect(dom.container.textContent).toContain('1 message loaded without saved text')
  expect(dom.container.querySelector('.hi-details')?.textContent).toContain('1 message loaded with saved text')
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
  expect(sender('T111:U111')).not.toBe('You')
  await dom.render(<MessageTimeline item={{ ...original, selfSenderId: 'U111' }} collected={false} />)
  expect(sender('U111')).toBe('You')
  expect(sender('T111:U111')).not.toBe('You')
  expect(dom.container.textContent).not.toContain('Edited')
  expect(history).toHaveBeenCalledWith({ source: chat, recent: true, bodies: true, order: 'sent', checkpoint:true, limit: 20 })
})

const metadata: HumanSource = { ...item, retention: 'metadata', coverage: 'unknown' }
const details = { retained: 'metadata' as const, text: '' }
const reviewButton = () => [...dom.container.querySelectorAll<HTMLButtonElement>('.hi-log button')]
  .find(button => button.textContent === 'Choose dates to import')

it('shows how many loaded messages match and clears only the Hook filter', async () => {
  const hook = { receiptId: 21, at: 7500, event: 'group', status: 'completed', subscriptionId: 'releases' } as const
  history.mockResolvedValue({ source, events: [
    row('ship', 5, { hooks: [hook] }), row('review', 4), row('discuss', 3), row('plan', 2), row('draft', 1)
  ], next: null })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  const toggle = '.hi-toolbar [aria-label="Hook matches"]'
  const filter = () => dom.container.querySelector(toggle)!
  const search = () => dom.container.querySelector<HTMLInputElement>('.hi-toolbar input')!
  const unfiltered = messages()
  expect(unfiltered).toHaveLength(5)
  await dom.click(toggle)
  expect(messages()).toEqual(['message ship'])
  expect(filter().getAttribute('aria-pressed')).toBe('true')
  expect(filter().textContent).toContain('1/5')
  expect(filter().getAttribute('title')).toBe('Clear Hook filter')
  expect(search().placeholder).toBe('Search Hook matches')
  await dom.click(toggle)
  expect(messages()).toEqual(unfiltered)
  expect(search().placeholder).toBe('Search 5 loaded messages')
  await write('plan')
  await dom.click(toggle)
  expect(filter().textContent).toContain('0/5')
  await dom.click(toggle)
  expect(search().value).toBe('plan')
  expect(messages()).toEqual(['message plan'])
  expect(methods).toEqual(['context.history'])
})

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
  expect(messages()).toHaveLength(0)
  expect(dom.container.querySelectorAll('.hi-log [role="article"] time')).toHaveLength(3)
  expect(dom.container.querySelector('.hi-hook')?.textContent).toContain('Batch #21')
  await dom.click('.hi-open-thread')
  expect(thread()?.textContent).toContain('Lee')
  expect(thread()?.textContent).toContain('releases')
  await dom.click('[aria-label="Back to messages"]')
  await dom.click('.hi-log button[aria-expanded="true"]')
  expect(messages()).toEqual([])
  await dom.click('.hi-toolbar [aria-pressed="false"]')
  expect(dom.container.querySelectorAll('.hi-log [role="article"]')).toHaveLength(1)
  expect(dom.container.querySelector('.hi-hook')?.textContent).toContain('Batch #21')
  await dom.click('.hi-toolbar [aria-pressed="true"]')
  await write('Lee')
  expect(dom.container.querySelectorAll('.hi-log [role="article"]')).toHaveLength(1)
  expect(dom.container.querySelector('.hi-log bdi')?.textContent).toBe('Lee')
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
  expect(dom.container.textContent).toContain('1 message loaded without saved text')
  expect(dom.container.querySelector<HTMLInputElement>('.hi-toolbar input')?.placeholder).toBe('Search this chat')
  await dom.click('.hi-earlier')
  expect(messages()).toEqual(['message older'])
  expect(dom.container.querySelector('.hi-details')?.textContent).toContain('1 message loaded with saved text')
  expect(dom.container.querySelector('.hi-details')?.textContent).toContain('1 message loaded without saved text')
  expect(dom.container.querySelector('.hi-kind')?.textContent).toContain('not saved')
  expect(reviewButton()?.disabled).toBe(false)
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
  expect(dom.container.textContent).toContain('1 message loaded without saved text')
  expect(reviewButton()).toBeUndefined()
  await dom.click('.hi-log button[aria-expanded="false"]')
  expect(dom.container.querySelector('.hi-log bdi')?.textContent).toBe('reader')
})

it('offers review of an unfinished page instead of promising a new date range', async () => {
  const onImport = vi.fn()
  history.mockResolvedValue({ source, events: [row('partial', 1, details)], next: null })
  await dom.render(<MessageTimeline item={{ ...metadata, coverage: 'partial', more:true }} collected={false} onImport={onImport} />)
  expect(reviewButton()).toBeUndefined()
  expect(dom.container.textContent).toContain('Review pending import')
  expect(onImport).not.toHaveBeenCalled()
})

it('explains missing bodies once when full collection failed, preserving the exact local records for review', async () => {
  history.mockResolvedValue({ source, next: null, events: [
    row('one', 1, details), row('two', 2, details), row('three', 3, { ...details, updatedAt: 4500 })
  ] })
  await dom.render(<MessageTimeline item={{ ...item, issue: 'Unconfirmed page' }} collected={false} />)
  expect(dom.container.textContent).toContain('3 messages loaded without saved text')
  expect(dom.container.textContent).toContain('3 messages loaded')
  expect(dom.container.textContent).not.toContain('Details only')
  expect(dom.container.querySelector('.hi-log [role="article"]')).toBeNull()
  expect(dom.container.querySelectorAll('.hi-log button')).toHaveLength(1)
  await dom.click('.hi-log button[aria-expanded="false"]')
  expect(dom.container.querySelectorAll('.hi-log [role="article"] time')).toHaveLength(3)
  expect(dom.container.textContent).toContain('Updated')
  expect(methods).toEqual(['context.history'])
})

it('shows full local text, matches its tail and retains real sender names in conversation and thread', async () => {
  const text = '很长的正文'.repeat(400) + '最后一句'
  const senderName = '李老师'
  history.mockResolvedValue({ source, next: null, events: [
    row('one', 1, { senderName, text }), row('two', 2, { senderName }),
    row('three', 3, { senderName, senderId: 'other' }), row('four', 4, { senderName, at: 330000, senderId: 'other' }),
    row(root, 340, { senderName }), row('reply', 350, { senderName: 'Lin', parentId: root })
  ] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(messages()[0]).toEqual(text)
  const title = senderName + ' · reader'
  expect(dom.container.querySelector('bdi[title="' + title + '"]')?.textContent).toBe(senderName)
  expect(dom.container.querySelectorAll('.hi-message[data-message-continuation="true"]')).toHaveLength(1)
  await write('最后一句')
  expect(messages()).toEqual([text])
  await write(senderName)
  expect(messages()).toHaveLength(5)
  expect(dom.container.querySelector('.hi-message[data-message-continuation="true"]')).toBeNull()
  await dom.click('.hi-open-thread')
  expect(thread()?.querySelector('bdi[title="' + title + '"]')?.textContent).toBe(senderName)
  expect(methods).toEqual(['context.history'])
})

it('opens only explicit web links from prose and projected parts without activating markup or partial URLs', async () => {
  const external = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const text = '看 https://example.invalid/roadmap。 file:///private http://user:pw@example.invalid javascript:alert(0)'
  history.mockResolvedValue({ source, next: null, events: [
    row('prose', 1, { text }),
    row('preview', 2, { text: 'https://example.invalid/incomplete', truncated: true }),
    row('card', 3, { kind: 'card', text: '{"card":true}', parts: [
      { kind: 'text', text: '<em>标题</em>\n' },
      { kind: 'link', text: '阅读', href: 'https://example.invalid/p' },
      { kind: 'link', text: '禁止', href: 'javascript:alert(1)' }
    ] })
  ] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(messages()[0]).toBe(text)
  expect(messages()[2]).toBe('<em>标题</em>\n阅读禁止')
  expect(dom.container.querySelector('em, iframe, img, a')).toBeNull()
  expect(dom.container.querySelectorAll('[role="link"]')).toHaveLength(2)
  expect(external).not.toHaveBeenCalled()
  await dom.click('[role="link"]')
  await dom.click('[role="link"][title="https://example.invalid/p"]')
  expect(external.mock.calls).toEqual([['https://example.invalid/roadmap'], ['https://example.invalid/p']])
  await write('阅读')
  expect(messages()).toEqual(['<em>标题</em>\n阅读禁止'])
  expect(methods).toEqual(['context.history'])
})

it('requires an explicit action to read the selected version and save a file with a safe leaf name', async () => {
  const input = { source, sequence: 7, resourceId: 'a' }
  const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const object = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local')
  resource.mockResolvedValue({ ...input, mimeType: 'application/octet-stream', base64: 'QWJj' })
  history.mockResolvedValue({ source, next: null, events: [
    row('file', 7, { kind: 'file', text: '预算', resources: ['a'],
      parts: [{ kind: 'file', resourceId: 'a', name: '../报表.pdf' }] })
  ] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(messages()[0]).not.toContain('预算')
  expect(messages()[0]).toContain('报表.pdf')
  expect(resource).not.toHaveBeenCalled()
  await dom.click('[aria-label="Save 报表.pdf"]')
  expect(resource).toHaveBeenCalledWith(input)
  expect(save).toHaveBeenCalledTimes(1)
  expect(save.mock.contexts[0]).toMatchObject({ download: '报表.pdf', href: 'blob:local' })
  expect(object.mock.calls[0]?.[0]).toMatchObject({ type: 'application/octet-stream', size: 3 })
  expect(methods).toEqual(['context.history', 'context.resource'])
})

it('keeps images inert until requested, rejects active formats and supports retry and release', async () => {
  const object = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo')
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const input = { source, sequence: 4, resourceId: 'p' }
  const image = { ...input, mimeType: 'image/png', base64: 'QWJj' }
  resource.mockRejectedValueOnce(Error('Attachment unavailable')).mockResolvedValueOnce({ ...image, mimeType: 'image/svg+xml' })
    .mockResolvedValueOnce(image)
  history.mockResolvedValue({ source, next: null, events: [
    row('photo', 4, { kind: 'image', text: '{"key":"private"}', resources: ['p'], parts: [{ kind: 'image', resourceId: 'p' }] })
  ] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(messages()[0]).not.toContain('private')
  expect(dom.container.querySelector('details pre')?.textContent).toContain('private')
  const view = () => dom.click('.hi-resource [aria-expanded]')
  expect(dom.container.querySelector('img')).toBeNull()
  expect(resource).not.toHaveBeenCalled()
  await view()
  expect(dom.container.querySelector('[role="alert"]')?.textContent).toContain('Attachment unavailable')
  await view()
  expect(dom.container.querySelector('img')).toBeNull()
  expect(object).not.toHaveBeenCalled()
  expect(dom.container.querySelector('[role="alert"]')?.textContent).toContain('Preview unavailable')
  await view()
  expect(dom.container.querySelector('img')?.getAttribute('src')).toBe('blob:photo')
  expect(object.mock.calls[0]?.[0]).toMatchObject({ type: 'image/png' })
  await view()
  expect(revoke).toHaveBeenCalledWith('blob:photo')
  expect(dom.container.querySelector('img')).toBeNull()
  expect(resource.mock.calls).toEqual([[input], [input], [input]])
})

it.each([['audio', 'audio/ogg'], ['video', 'video/mp4']] as const)('only creates a %s player on request and releases it on leaving the message', async (kind, mimeType) => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:media')
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  resource.mockResolvedValue({ source, sequence: 5, resourceId: 'clip', mimeType, base64: 'QWJj' })
  history.mockResolvedValue({ source, next: null, events: [
    row('media', 5, { kind, text: '片段', resources: ['clip'], parts: [{ kind, resourceId: 'clip' }] })
  ] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(resource).not.toHaveBeenCalled()
  expect(dom.container.querySelector(kind)).toBeNull()
  await dom.click('.hi-resource [aria-expanded]')
  expect(dom.container.querySelector(kind + '[controls]:not([autoplay])')?.getAttribute('src')).toBe('blob:media')
  await write('absent')
  expect(revoke).toHaveBeenCalledWith('blob:media')
})

it('loads an over-budget card by its original sequence, using the local parts rather than raw markup', async () => {
  history.mockResolvedValue({ source, next: null, events: [
    row('tail', 9, { kind: 'card', truncated: true, text: '{"first":"https://example.invalid/chopped' })
  ] })
  body.mockReturnValueOnce({ source, sequence: 9,
    event: { kind: 'card', id: 'tail', senderId: 'reader', at: 9000, text: '{"body":"raw"}' },
    parts: [{ kind: 'text', text: '报告\n' }, { kind: 'link', href: 'https://example.invalid/report', text: '打开' }] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(dom.container.querySelector('[role="link"]')).toBeNull()
  await dom.click('.hi-message button.hi-link')
  expect(api.userContext.call).toHaveBeenCalledWith('context.item', { source, sequence: 9 })
  expect(messages()).toEqual(['报告\n打开'])
  expect(dom.container.querySelector('[role="link"]')?.getAttribute('title')).toBe('https://example.invalid/report')
  await dom.click('.hi-message button.hi-link')
  expect(dom.container.querySelector('[role="link"]')).toBeNull()
  expect(methods).toEqual(['context.history', 'context.item'])
})

it('completes an explicit save even when a filter hides its row', async () => {
  const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:save')
  let finish!: (value: UserContextResultMap['context.resource']) => void
  resource.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  history.mockResolvedValue({ source, next: null, events: [
    row('old', 7, { kind: 'file', text: '附件', resources: ['a'], parts: [{ kind: 'file', resourceId: 'a', name: 'a.pdf' }] })
  ] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await dom.click('[aria-label="Save a.pdf"]')
  await write('absent')
  await act(async () => finish({ source, sequence: 7, resourceId: 'a', mimeType: 'application/octet-stream', base64: 'QWJj' }))
  expect(save).toHaveBeenCalledTimes(1)
  expect(save.mock.contexts[0]).toMatchObject({ download: 'a.pdf' })
  expect(resource).toHaveBeenCalledTimes(1)
})

it('looks through at most three saved pages per request, resumes at the shared cursor and stops on the first thread hit', async () => {
  const reply = row('latest', 101, { threadId: root, parentId: root })
  history.mockResolvedValueOnce({ source, next: 101, events: [reply] })
  for (const start of [100, 80, 60]) {
    history.mockResolvedValueOnce({ source, next: start - 19,
      events: Array.from({ length: 20 }, (_, i) => row('other-' + (start - i), start - i)) })
  }
  history.mockResolvedValueOnce({ source, next: 40, events: [row('previous', 40, { threadId: root, parentId: root })] })
    .mockResolvedValueOnce({ source, next: null, events: [row(root, 1)] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await dom.click('.hi-open-thread')
  expect(thread()?.textContent).toContain('Find earlier replies')
  expect(history).toHaveBeenCalledTimes(1)
  await dom.click('.hi-thread .hi-earlier')
  expect(history.mock.calls.map(([input]) => input.after)).toEqual([undefined, 101, 81, 61])
  expect(thread()?.textContent).toContain('No replies in the last 3 pages checked.')
  expect(messages('.hi-thread')).toEqual(['message latest'])
  await dom.click('.hi-thread .hi-earlier')
  expect(history).toHaveBeenCalledTimes(5)
  expect(history).toHaveBeenLastCalledWith({ source, recent: true, bodies: true, order: 'sent', limit: 20, after: 41, beforeAt: 41000 })
  expect(messages('.hi-thread')).toEqual(['message previous', 'message latest'])
  expect(thread()?.textContent).not.toContain('No replies')
  await dom.click('.hi-log .hi-earlier')
  expect(history).toHaveBeenLastCalledWith({ source, recent: true, bodies: true, order: 'sent', limit: 20, after: 40, beforeAt: 40000 })
  expect(messages('.hi-thread')).toEqual(['message ' + root, 'message previous', 'message latest'])
  expect(thread()?.querySelector('.hi-earlier')).toBeNull()
  expect(messages()).toHaveLength(61)
  expect(history.mock.calls.every(([input]) => input.limit === 20)).toBe(true)
  expect(methods).toEqual(Array(6).fill('context.history'))
})

it('keeps each successful page if looking for a thread root fails and retries only the failed local cursor', async () => {
  history.mockResolvedValueOnce({ source, next: 4, events: [row('tail', 4, { parentId: 'head' })] })
    .mockResolvedValueOnce({ source, next: 3, events: [row('other', 3)] })
    .mockRejectedValueOnce(Error('Local read failed'))
    .mockResolvedValueOnce({ source, next: 2, events: [row('head', 2)] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await dom.click('.hi-open-thread')
  await dom.click('.hi-thread .hi-earlier')
  expect(thread()?.querySelector('[role="alert"]')?.textContent).toContain('Local read failed')
  expect(messages()).toEqual(['message other', 'message tail'])
  expect(messages('.hi-thread')).toEqual(['message tail'])
  await dom.click('.hi-thread [role="alert"] button')
  expect(history.mock.calls.map(([input]) => input.after)).toEqual([undefined, 4, 3, 3])
  expect(messages('.hi-thread')).toEqual(['message head', 'message tail'])
  expect(messages()).toEqual(['message head', 'message other', 'message tail'])
})

it('retires a thread search on close without discarding the local page already requested', async () => {
  let finish!: (page: UserContextResultMap['context.history']) => void
  history.mockResolvedValueOnce({ source, next: 3, events: [row('tail', 3, { parentId: 'head' })] })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await dom.click('.hi-open-thread')
  await dom.click('.hi-thread .hi-earlier')
  await dom.click('[aria-label="Back to messages"]')
  await act(async () => finish({ source, next: 2, events: [row('other', 2)] }))
  expect(thread()).toBeNull()
  expect(messages()).toEqual(['message other', 'message tail'])
  expect(history).toHaveBeenCalledTimes(2)
  expect(methods).toEqual(['context.history', 'context.history'])
})

// Happy DOM has no layout engine. Give each actual rendered card a fixed
// height and clamp scrollTop as in Chromium. Count the layout reads as well.
function laidOutLog() {
  const positions = new WeakMap<HTMLElement, number>()
  const height = 40
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(120)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.querySelectorAll('[data-message-id]').length * height
  })
  vi.spyOn(HTMLElement.prototype, 'scrollTop', 'get').mockImplementation(function (this: HTMLElement) {
    return positions.get(this) ?? 0
  })
  vi.spyOn(HTMLElement.prototype, 'scrollTop', 'set').mockImplementation(function (this: HTMLElement, value: number) {
    positions.set(this, Math.max(0, Math.min(this.scrollHeight - this.clientHeight, value)))
  })
  const reads = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const card = this.closest('[data-message-id]')
    if (!card) return new DOMRect(0, 0, 500, 120)
    const view = card.closest('[role="region"]')!
    return new DOMRect(0, [...card.parentElement!.children].indexOf(card) * height - view.scrollTop, 500, height)
  })
  const log = () => dom.container.querySelector<HTMLElement>('.hi-log')!
  const scroll = (top: number, view = log()) => act(async () => {
    view.scrollTop = top
    view.dispatchEvent(new Event('scroll'))
  })
  return { log, scroll, reads }
}

it('settles a seven-message legacy page without treating publication as another read', async () => {
  const events = Array.from({length:7},(_,i)=>row(String(7-i),7-i))
  const render = () => dom.render(<MessageTimeline item={item} collected={false}/>)
  history.mockResolvedValueOnce({source,events,next:null}).mockRejectedValue(Error('Unexpected repeat'))
  await render()
  await render()
  expect(messages()).toEqual(events.map(r=>r.text).reverse())
  expect(history).toHaveBeenCalledOnce()
  expect(dom.container.querySelector('.hi-log [role=alert],.hi-log .hi-info[role=status]')).toBeNull()
})

it('checks only the head and the changed interval of a loaded chat and reopens every page after a checkpoint gap', async () => {
  const render = (liveKey:number) => dom.render(<MessageTimeline item={item} collected={false} liveKey={liveKey} />)
  const data = Array.from({length:60},(_,i)=>row(String(60-i),60-i))
  const changes = [undefined, null, {from:61000,to:61000}, {from:18000,to:18000}, {from:18500,to:18500}, undefined]
  let step = 0
  history.mockImplementation(async input => {
    const start = input.after === undefined ? 0 : data.findIndex(r=>r.sequence===input.after)+1
    const events = data.slice(start,start+20)
    const changed = changes[step]
    return {source,events,next:start+20<data.length ? events.at(-1)!.sequence : null,
      ...(start && input.checkpoint ? {checkpoint:'a'.repeat(64),changed:null} : !start &&
        {checkpoint:String(step).repeat(64), ...(changed !== undefined && {changed})})}
  })
  await render(step)
  expect(history.mock.calls[0]?.[0].checkpoint).toBe(true)
  await dom.click('.hi-earlier')
  await dom.click('.hi-earlier')
  expect(messages()).toHaveLength(60)
  async function check(count:number) {
    history.mockClear()
    await render(++step)
    expect(history.mock.calls[0]?.[0].checkpoint).toBe(String(step-1).repeat(64))
    expect(history).toHaveBeenCalledTimes(count)
  }
  await check(1)
  data.unshift(row('61',61))
  await check(1)
  expect(messages().at(-1)).toBe('message 61')
  const position = data.findIndex(r=>r.id==='18')
  data[position] = row('18',62,{at:18000,edited:true,text:'Edited original'})
  await check(2)
  expect(history.mock.calls[1]?.[0].checkpoint).toBe('3'.repeat(64))
  expect(messages()).toContain('Edited original')
  expect(messages()).not.toContain('message 18')
  data.splice(position,0,row('late',63,{at:18500,text:'Late arrival'}))
  await check(2)
  expect(messages()).toContain('Late arrival')
  expect(messages()).toContain('Edited original')
  await check(3)
  expect(messages()).toEqual(data.slice(0,60).map(r=>r.text).reverse())
})

it('keeps the verified window when a second edit races a targeted read and retries from the original checkpoint', async () => {
  const render = (liveKey:number) => dom.render(<MessageTimeline item={item} collected={false} liveKey={liveKey} />)
  const rows = (end:number) => Array.from({length:20},(_,i)=>row(String(end-i),end-i))
  const head = {source,events:rows(40),next:21,checkpoint:'a'.repeat(64)}
  const tail = {source,events:rows(20),next:null}
  const changed = {from:17000,to:17000}
  const fresh = {...head,checkpoint:'b'.repeat(64),changed}
  const pending = deferred<UserContextResultMap['context.history']>()
  const revised = {...tail,events:[row('17',41,{at:17000,text:'Revised'}),...tail.events.slice(4)]}
  history.mockResolvedValueOnce(head).mockResolvedValueOnce(tail).mockResolvedValueOnce(fresh)
    .mockReturnValueOnce(pending.promise).mockResolvedValueOnce(fresh)
    .mockResolvedValueOnce({...revised,checkpoint:'d'.repeat(64),changed:null})
  await render(0)
  await dom.click('.hi-earlier')
  await render(1)
  expect(history.mock.calls.at(-1)?.[0]).toMatchObject({after:18,checkpoint:fresh.checkpoint})
  await act(async()=>pending.resolve({...revised,checkpoint:'c'.repeat(64),changed}))
  expect(messages()).toHaveLength(40)
  expect(messages()).toContain('message 17')
  expect(dom.container.querySelector('.hi-log [role=alert]')).not.toBeNull()
  await render(2)
  expect(history.mock.calls[4]?.[0].checkpoint).toBe(head.checkpoint)
  expect(messages()).toContain('Revised')
  expect(messages()).not.toContain('message 17')
})

it('continues a located chat towards newer messages while pinning the bottom and retaining the earlier page', async () => {
  const {log,scroll} = laidOutLog()
  const pending = deferred<UserContextResultMap['context.history']>()
  let first = true
  const rows = (end:number) => Array.from({length:10},(_,i)=>row(String(end-i),end-i))
  const anchor = {id:'25',sequence:25}
  const render = (liveKey:number) => dom.render(<LocatedMessages anchor={anchor} item={item} liveKey={liveKey}
    collected={false} back={vi.fn()} />)
  history.mockImplementation(async input => {
    if (input.after) return {source,events:rows(20),next:null}
    if (input.newer === true) return {source,events:rows(30),next:21,newer:{at:30000,sequence:30}}
    if (input.newer?.sequence === 30) {
      if (first) return pending.promise
      return {source,events:rows(40),next:null,newer:{at:40000,sequence:40}}
    }
    if (input.newer?.sequence === 40) return {source,events:[row('41',41)],next:null,newer:null}
    throw Error('Missing edge')
  })
  await render(0)
  expect(log().scrollTop).toBe(80)
  await scroll(220)
  expect(history.mock.calls[1]?.[0]).toMatchObject({source,anchor:25,newer:{at:30000,sequence:30}})
  await scroll(280)
  expect(history).toHaveBeenCalledTimes(2)
  first = false
  await act(async () => pending.resolve({source,events:rows(40),next:null,newer:{at:40000,sequence:40}}))
  expect(log().scrollTop).toBe(280)
  expect(messages().at(-1)).toBe('message 40')
  await dom.click('.hi-earlier')
  expect(history.mock.calls[2]?.[0]).toMatchObject({source,after:21,beforeAt:21000})
  expect(log().scrollTop).toBe(680)
  await render(1)
  expect(messages()).toEqual(Array.from({length:30},(_,i)=>'message ' + (i+11)))
  expect(log().scrollTop).toBe(680)
  await dom.click('.hi-newer')
  expect(history.mock.calls.at(-1)?.[0]).toMatchObject({anchor:25,newer:{at:40000,sequence:40}})
  expect(messages().at(-1)).toBe('message 41')
  expect(dom.container.querySelector('.hi-newer')).toBeNull()
})

it('keeps the initially clamped viewport in place when opening newer messages without scrolling', async () => {
  const {log} = laidOutLog()
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(280)
  const rows = (end:number) => Array.from({length:10},(_,i)=>row(String(end-i),end-i))
  history.mockResolvedValueOnce({source,events:rows(30),next:21,newer:{at:30000,sequence:30}})
    .mockResolvedValueOnce({source,events:rows(40),next:null,newer:null})
  await dom.render(<LocatedMessages anchor={{id:'28',sequence:28}} item={item} collected={false} back={vi.fn()} />)
  expect(log().scrollTop).toBe(120)
  await dom.click('.hi-newer')
  expect(messages().at(-1)).toBe('message 40')
  expect(log().scrollTop).toBe(120)
})

it('retries the same newer edge after a failure without replacing a located chat', async () => {
  const anchor = {id:'25',sequence:25}
  const newer = {at:25000,sequence:25}
  history.mockResolvedValueOnce({source,events:[row('25',25)],next:25,newer})
    .mockRejectedValueOnce(Error('Delayed history'))
    .mockResolvedValueOnce({source,events:[row('26',26)],next:null,newer:null})
  await dom.render(<LocatedMessages anchor={anchor} item={item} collected={false} back={vi.fn()} />)
  await dom.click('.hi-newer')
  expect(messages()).toEqual(['message 25'])
  expect(dom.container.querySelector('.hi-log [role=alert]')?.textContent).toContain('Delayed history')
  await dom.click('.hi-log [role=alert] button')
  expect(history.mock.calls[1]).toEqual(history.mock.calls[2])
  expect(messages()).toEqual(['message 25','message 26'])
  expect(dom.container.querySelector('.hi-earlier')).not.toBeNull()
})

it('pages upward once, pins the visible card across inserts on either side, and follows the tail only when requested', async () => {
  const { log, scroll } = laidOutLog()
  const events = Array.from({ length: 10 }, (_, i) => row('entry-' + (10 - i), 10 - i))
  const earlier = [row('inserted-below', 51, { at: 9500 }), row('older', 50, { at: 50 })]
  const refreshed = [row('fresh', 52), ...events, ...earlier]
  let finish!: (page: UserContextResultMap['context.history']) => void
  history.mockResolvedValueOnce({ source, events, next: 1 })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce({ source, events: refreshed, next: null })
    .mockResolvedValueOnce({ source, events: [row('more', 53), ...refreshed], next: null })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(log().scrollTop).toBe(280)
  await scroll(95)
  expect(history).toHaveBeenCalledTimes(1)
  await scroll(55)
  expect(history).toHaveBeenLastCalledWith({ source, recent: true, bodies: true, order: 'sent', limit: 20, after: 1, beforeAt: 1000 })
  await scroll(45)
  expect(history).toHaveBeenCalledTimes(2)
  await act(async () => finish({ source, events: earlier, next: null }))
  expect(log().scrollTop).toBe(85)
  expect(dom.container.querySelector('.conversation-latest-button')?.textContent).toBe('Latest')
  await dom.click('[aria-label="Refresh messages"]')
  expect(log().scrollTop).toBe(85)
  await dom.click('[aria-label="New messages"]')
  expect(log().scrollTop).toBe(400)
  await dom.render(<MessageTimeline item={item} collected />)
  expect(log().scrollTop).toBe(440)
  expect(dom.container.querySelector('.conversation-latest-button')).toBeNull()
})

it('restores the same reading offset from local pages with no per-scroll scan of the loaded history', async () => {
  const { log, scroll, reads } = laidOutLog()
  const memory = createReadingMemory()
  const events = Array.from({ length: 20 }, (_, i) => row('entry-' + (40 - i), 40 - i))
  const older = Array.from({ length: 20 }, (_, i) => row('entry-' + (20 - i), 20 - i))
  history.mockResolvedValueOnce({ source, events, next: 21 }).mockResolvedValueOnce({ source, events: older, next: null })
    .mockResolvedValueOnce({ source, events, next: 21 }).mockResolvedValueOnce({ source, events: older, next: null })
  const open = () => dom.render(<MessageTimeline item={item} memory={memory} collected={false} />)
  await open()
  await dom.click('.hi-earlier')
  await scroll(155)
  reads.mockClear()
  await scroll(127)
  expect(reads.mock.calls.length).toBeLessThanOrEqual(9)
  await dom.render(null)
  await open()
  expect(history.mock.calls.map(([input]) => input.after)).toEqual([undefined, 21, undefined, 21])
  expect(log().scrollTop).toBe(127)
  expect(messages()).toHaveLength(40)
})

it('restores the search, Hook filter and thread from fresh local rows only for the same source revision', async () => {
  const memory = createReadingMemory()
  const hit = { receiptId: 21, at: 7500, event: 'group', status: 'completed', subscriptionId: 'releases' } as const
  const active = (text: string) => row('match', 2, { parentId: root, text, hooks: [hit] })
  const alternate = { ...source, accountId: 'other' }
  history.mockResolvedValueOnce({ source, events: [row(root, 1), active('主题 旧正文')], next: null })
    .mockResolvedValueOnce({ source: alternate, events: [row('other', 3)], next: null })
    .mockResolvedValueOnce({ source, events: [row('new', 4)], next: 4 })
    .mockResolvedValueOnce({ source, events: [row(root, 1), active('主题 新正文')], next: null })
    .mockResolvedValueOnce({ source, events: [row('new', 4)], next: 4 })
  const open = (current: HumanSource, key: string) => dom.render(<MessageTimeline item={current} key={key} memory={memory} collected={false} />)
  const field = () => dom.container.querySelector<HTMLInputElement>('[aria-label="Search loaded messages"]')!
  await open(item, 'a')
  await write('主题')
  await dom.click('.hi-toolbar [aria-pressed="false"]')
  await dom.click('.hi-open-thread')
  await open({ ...item, source: alternate }, 'b')
  expect(field().value).toBe('')
  expect(thread()).toBeNull()
  expect(messages()).toEqual(['message other'])
  await open(item, 'a')
  expect(field().value).toBe('主题')
  expect(dom.container.querySelector('.hi-toolbar [aria-pressed="true"]')).not.toBeNull()
  expect(messages()).toEqual(['主题 新正文'])
  expect(messages('.hi-thread')).toEqual(['message ' + root, '主题 新正文'])
  await dom.press('Escape', {}, thread()!)
  expect(thread()).toBeNull()
  await open({ ...item, revision: 'v2' }, 'different-revision')
  expect(field().value).toBe('')
  expect(messages()).toEqual(['message new'])
  expect(history).toHaveBeenCalledTimes(5)
})

it('stops seeking a deep thread after three local pages and lets the reader continue from that cursor', async () => {
  const memory = createReadingMemory()
  history.mockResolvedValueOnce({ source, events: [row('deep', 2, { parentId: root })], next: null })
  for (const sequence of [6, 5, 4, 3]) history.mockResolvedValueOnce({ source, events: [row('near-' + sequence, sequence)], next: sequence })
  history.mockResolvedValueOnce({ source, events: [row('deep', 2, { parentId: root }), row(root, 1)], next: null })
  const open = () => dom.render(<MessageTimeline item={item} memory={memory} collected={false} />)
  await open()
  await dom.click('.hi-open-thread')
  await dom.render(null)
  await open()
  expect(history.mock.calls.map(([input]) => input.after)).toEqual([undefined, undefined, 6, 5, 4])
  expect(dom.container.textContent).toContain('Reading position not found yet')
  expect(thread()).toBeNull()
  await dom.click('.hi-earlier')
  expect(history.mock.calls.at(-1)?.[0].after).toBe(3)
  expect(messages('.hi-thread')).toEqual(['message ' + root, 'message deep'])
})

it('requires a new matching Host read for every save and releases a preview when access is lost', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:preview').mockReturnValue('blob:new')
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const input = { source, sequence: 4, resourceId: 'p' }
  const image = { ...input, mimeType: 'image/png', base64: 'QWJj' }
  resource.mockResolvedValueOnce(image).mockResolvedValueOnce({ ...image, base64: 'YQ==' })
    .mockRejectedValueOnce(Object.assign(Error('Resource withdrawn'), { code: 'CONTROL_PERMISSION_DENIED' })).mockResolvedValueOnce({ ...image, sequence: 5 })
    .mockResolvedValueOnce(image)
  history.mockResolvedValue({ source, next: null, events: [
    row('photo', 4, { kind: 'image', resources: ['p'], parts: [{ kind: 'image', resourceId: 'p', name: 'p.png' }] })
  ] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  const download = () => dom.click('[aria-label="Save p.png"]')
  await dom.click('.hi-resource [aria-expanded]')
  expect(dom.container.querySelector('img')?.getAttribute('src')).toBe('blob:preview')
  await download()
  expect(save).toHaveBeenCalledTimes(1)
  expect(vi.mocked(URL.createObjectURL).mock.calls[1]?.[0]).toMatchObject({ type: 'application/octet-stream', size: 1 })
  await download()
  expect(save).toHaveBeenCalledTimes(1)
  expect(dom.container.querySelector('img')).toBeNull()
  expect(revoke).toHaveBeenCalledWith('blob:preview')
  expect(dom.container.querySelector('[role="alert"]')?.textContent).toContain('Resource withdrawn')
  await download()
  expect(save).toHaveBeenCalledTimes(1)
  expect(dom.container.querySelector('[role="alert"]')?.textContent).toContain('no longer matches')
  await download()
  expect(save).toHaveBeenCalledTimes(2)
  expect(resource.mock.calls).toEqual(Array(5).fill([input]))
})

it('retires an open preview and drops an in-flight save on a source revision change', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:old')
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const image = { source, sequence: 4, resourceId: 'p', mimeType: 'image/png', base64: 'QWJj' }
  let finish!: (result: typeof image) => void
  resource.mockResolvedValueOnce(image).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  history.mockResolvedValue({ source, next: null, events: [
    row('photo', 4, { kind: 'image', resources: ['p'], parts: [{ kind: 'image', resourceId: 'p', name: 'p.png' }] })
  ] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await dom.click('.hi-resource [aria-expanded]')
  await dom.click('[aria-label="Save p.png"]')
  await dom.render(<MessageTimeline item={{ ...item, revision: 'v2', enabled: false }} collected={false} />)
  expect(revoke).toHaveBeenCalledWith('blob:old')
  expect(dom.container.querySelector('img')).toBeNull()
  await act(async () => finish(image))
  expect(save).not.toHaveBeenCalled()
})

it('retires the exact preview in the stream when the same attachment is denied from a thread', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:stream').mockReturnValueOnce('blob:other')
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const image = { source, sequence: 4, resourceId: 'p', mimeType: 'image/png', base64: 'QWJj' }
  resource.mockResolvedValueOnce(image).mockResolvedValueOnce({ ...image, sequence: 6 }).mockRejectedValueOnce(Object.assign(Error('Resource withdrawn'), { code: 'CONTROL_PERMISSION_DENIED' }))
  const photo = { kind: 'image', resources: ['p'], parts: [{ kind: 'image', resourceId: 'p', name: 'p.png' }] } satisfies Partial<Message>
  history.mockResolvedValue({ source, next: null, events: [
    row('photo', 4, { ...photo, parentId: root }), row('other', 6, photo)
  ] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await dom.click('[data-message-id="photo"] .hi-resource [aria-expanded]')
  await dom.click('[data-message-id="other"] .hi-resource [aria-expanded]')
  await dom.click('.hi-open-thread')
  await dom.click('.hi-thread [aria-label="Save p.png"]')
  expect(save).not.toHaveBeenCalled()
  expect(dom.container.querySelector('[data-message-id="photo"] img')).toBeNull()
  expect(dom.container.querySelector('[data-message-id="other"] img')?.getAttribute('src')).toBe('blob:other')
  expect(revoke).toHaveBeenCalledWith('blob:stream')
  expect(revoke).not.toHaveBeenCalledWith('blob:other')
})

it('bounds navigation history without retaining message bodies and keeps evicted conversations readable', async () => {
  const memory = createReadingMemory()
  const key = (id: string) => JSON.stringify([source.adapterId, source.accountId, id])
  const open = (channelId: string) => dom.render(<MessageTimeline key={channelId} memory={memory}
    item={{ ...item, source: { ...source, channelId } }} collected={false} />)
  history.mockImplementation(async ({ source }) => ({ source, events: [row('private-id', 9, { text: 'private body' })], next: null }))
  for (let i = 0; i < 33; i++) {
    await open(String(i))
    await write('private')
  }
  await open('0')
  expect(memory.restore(key('0'), item.revision)).toBeUndefined()
  expect(memory.restore(key('1'), item.revision)?.query).toBe('private')
  expect(JSON.stringify(memory.restore(key('32'), item.revision))).not.toContain('private body')
  expect(messages()).toEqual(['private body'])
  expect(history).toHaveBeenCalledTimes(34)
})

const searchKey = (key: string) => act(async () => {
  dom.container.querySelector<HTMLInputElement>('[aria-label="Search loaded messages"]')!
    .dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
})

it('seeks past sparse pages, shows a matching message among its neighbours and returns to the same result', async () => {
  history.mockResolvedValueOnce({ source, events: [row('latest', 90)], next: 90 })
    .mockResolvedValueOnce({ source, events: [row('gap', 80)], next: 80 })
    .mockResolvedValueOnce({ source, events: [row('answer', 104, { at: 70000 }), row('before', 69)], next: 69 })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await write('answer')
  expect(history).toHaveBeenCalledTimes(1)
  await searchKey('Enter')
  expect(history.mock.calls.map(([r]) => [r.beforeAt, r.after])).toEqual([[undefined, undefined], [90000,90], [80000,80]])
  expect(messages()).toEqual(['message answer'])
  await dom.click('[aria-label="Show in chat"]')
  expect(messages()).toEqual(['message before', 'message answer', 'message gap', 'message latest'])
  expect(dom.container.querySelector('.hi-log [data-selected=true]')?.getAttribute('data-message-id')).toBe('answer')
  await dom.click('[aria-label="Back to results"]')
  expect(messages()).toEqual(['message answer'])
  await searchKey('Escape')
  expect(messages()).toHaveLength(4)
  expect(methods).toEqual(Array(3).fill('context.history'))
})

it('limits one search to five pages and resumes a failed Hook search at exactly the saved cursor', async () => {
  const hit = { receiptId: 21, at: 7500, event: 'group', status: 'completed', subscriptionId: 'releases' } as const
  history.mockImplementation(async ({ after = 9 }) => ({ source, events: [row('record', after - 1, { id: String(after) })], next: after - 1 }))
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await dom.click('.hi-toolbar [aria-pressed="false"]')
  await dom.click('[aria-label="Search earlier messages"]')
  expect(history).toHaveBeenCalledTimes(6)
  expect(messages()).toHaveLength(0)
  history.mockRejectedValueOnce(Error('Read failed')).mockResolvedValueOnce({ source, events: [row('hit', 2, { hooks: [hit] })], next: null })
  await dom.click('[aria-label="Search earlier messages"]')
  expect(dom.container.textContent).toContain('Read failed')
  await dom.click('.hi-stream [role="alert"] button')
  expect(history.mock.calls.slice(-2).map(([r]) => r.after)).toEqual([3,3])
  expect(messages()).toEqual(['message hit'])
  expect(dom.container.querySelector('.hi-log [data-selected=true]')?.getAttribute('data-message-id')).toBe('hit')
  expect(dom.container.querySelector('[aria-label="Search earlier messages"]')).toBeNull()
})

it('stops an earlier search on an edit and never advances from the stale term', async () => {
  let finish!: (page: UserContextResultMap['context.history']) => void
  history.mockResolvedValueOnce({ source, events: [row('current', 10)], next: 10 })
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await write('earlier')
  await searchKey('Enter')
  await write('current')
  await act(async () => finish({ source, events: [row('other', 9)], next: 9 }))
  expect(messages()).toEqual(['message current'])
  expect(history).toHaveBeenCalledTimes(2)
})

it('shows only available text, preserving link targets and metadata-only Hook records when revealing context', async () => {
  const hit = { receiptId: 3, at: 9000, event: 'group', status: 'completed', subscriptionId: 'team' } as const
  history.mockResolvedValueOnce({ source, next: null, events: [
    row('link', 7, { parts: [{ kind: 'link', href: 'https://example.org/a?b=1', text: 'Final report' }] }),
    row('missing', 6, { ...details, hooks: [hit] })
  ] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await write('REPORT')
  expect(dom.container.querySelector('[role=link] mark')?.textContent).toBe('report')
  expect(dom.container.querySelector('[role=link]')?.getAttribute('title')).toBe('https://example.org/a?b=1')
  expect(dom.container.textContent).toContain('Partial text')
  await write('example.org')
  expect(messages()).toEqual(['Final report'])
  await write('')
  await dom.click('.hi-toolbar [aria-pressed="false"]')
  await dom.click('[aria-label="Show in chat"]')
  expect(dom.container.querySelector('.hi-log [data-selected=true] .hi-hook')).not.toBeNull()
  expect(messages()).toContain('Final report')
  await searchKey('Escape')
  expect(dom.container.querySelector('.hi-toolbar [aria-pressed="true"]')).not.toBeNull()
  expect(dom.container.querySelectorAll('.hi-log [role=article]')).toHaveLength(1)
  expect(methods).toEqual(['context.history'])
})

it('locates a newly read match even when a legacy Host paginates by change time', async () => {
  history.mockRejectedValueOnce(Object.assign(Error('Unsupported checkpoint'), { code: 'INVALID_CONTROL_REQUEST' }))
    .mockRejectedValueOnce(Object.assign(Error('Unsupported order'), { code: 'INVALID_CONTROL_REQUEST' }))
    .mockResolvedValueOnce({ source, events: [row('old-hit', 10, { at: 1000 })], next: 10 })
    .mockResolvedValueOnce({ source, events: [row('new-hit', 5, { at: 2000 })], next: null })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await write('hit')
  await searchKey('Enter')
  expect(messages()).toEqual(['message old-hit', 'message new-hit'])
  expect(dom.container.querySelector('.hi-log [data-selected=true]')?.getAttribute('data-message-id')).toBe('new-hit')
  expect(history).toHaveBeenLastCalledWith({ source, recent: true, limit: 20, after: 10 })
})

it('checks older saved links by sender, reads a truncated version, and returns to the same results', async () => {
  const version = row('deep', 9, {senderName:'Jules', text:'link', truncated:true})
  const url = 'https://example.org/notes'
  history.mockImplementation(async request => request.anchor ? {
    source,events:[row('next',10),version,row('previous',8)],next:null
  } : request.after ? {source,events:[version],next:null} : {source,events:[row('latest',21)],next:21})
  body.mockReturnValue({source,sequence:9,event:{
    id:version.id,senderId:'reader',senderName:'Jules',text:'Notes '+url,kind:'text',at:9000
  }})
  await dom.render(<MessageTimeline item={item} collected={false}/>)
  await dom.click('.hi-open-archive')
  const field = dom.container.querySelector<HTMLInputElement>('[aria-label="From sender"]')!
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field, 'JULES')
    field.dispatchEvent(new Event('input',{bubbles:true}))
  })
  await dom.click('.hi-archive-tabs button:nth-child(4)')
  expect(dom.container.querySelector('.hi-archive-results')?.textContent).toContain('example.org')
  expect(dom.container.querySelector('.hi-archive-results')?.textContent).not.toContain('latest')
  expect(history.mock.calls.at(-1)?.[0]).toMatchObject({after:21,beforeAt:21000})
  await dom.click('.hi-archive-results .hi-show-chat')
  expect(history.mock.calls.at(-1)?.[0]).toMatchObject({anchor:9,source})
  expect(dom.container.querySelector('.hi-context-reader')?.textContent).toContain('previous')
  await dom.click('.hi-context-reader .hi-search-summary button')
  expect(field.value).toBe('JULES')
  expect(dom.container.querySelector('.hi-archive-results')?.textContent).toContain('example.org')
  expect(methods.every(method => method === 'context.history' || method === 'context.item')).toBe(true)
})

const detailed = { ...item, canReadRichHistory: 'detailed' } satisfies HumanSource
const picture = row('picture', 36, { at: 2000, senderId: 'artist', kind: 'post', resources: ['sketch'], parts: [
  { kind: 'text', text: 'Original draft', style: { marks: ['bold'] } },
  { kind: 'image', resourceId: 'sketch', name: 'draft.png' }
] })
const referenceReads = () => history.mock.calls.map(([request]) => request).filter(request => request.referencesOf !== undefined)

it('keeps a withdrawn parent retired across sibling quotes and reopening an earlier reply', async () => {
  const first = row('first', 41, { parentId: picture.id })
  const second = row('second', 42, { parentId: picture.id })
  const removed = row(picture.id, 43, { at: picture.at, text: '', deleted: true })
  history.mockImplementation(async request => {
    if (request.referencesOf === first.sequence) return { source, events: [first, picture], next: null }
    if (request.referencesOf === second.sequence) return { source, events: [second, removed], next: null }
    return { source, events: [second, first], next: 41 }
  })
  await dom.render(<MessageTimeline item={detailed} collected={false} />)
  await dom.click('[data-message-id="first"] .hi-quote')
  expect(thread()?.querySelector('.hi-resource')?.textContent).toContain('draft.png')
  await dom.click('[data-message-id="second"] .hi-quote')
  expect(messages('.hi-thread')).toEqual(['Deleted message', 'message first', 'message second'])
  await dom.click('[aria-label="Back to messages"]')
  await dom.click('[data-message-id="first"] .hi-quote')
  expect(thread()?.querySelector('.hi-resource')).toBeNull()
  expect(thread()?.textContent).toContain('The parent message was deleted.')
  expect(messages('.hi-thread')).toEqual(['Deleted message', 'message first', 'message second'])
  await dom.click('[aria-label="Back to messages"]')
  const quotes = [...dom.container.querySelectorAll('.hi-log .hi-quote')]
  expect(quotes.map(quote => quote.textContent)).toEqual(Array(2).fill(expect.stringContaining('Deleted message')))
  expect(referenceReads().map(request => request.referencesOf)).toEqual([41, 42])
  expect(history).toHaveBeenCalledTimes(3)
  expect(resource).not.toHaveBeenCalled()
})

it.each([false, true])('keeps a conflicting parent out of the thread before and after paging it into chat (own handle %s)', async ownHandle => {
  const first = row('first', 41, { parentId: picture.id, threadId: 'alpha' })
  const second = row('second', 42, { parentId: picture.id, threadId: 'beta' })
  const parent = ownHandle ? { ...picture, threadId: 'beta' } : picture
  history.mockImplementation(async request => {
    if (request.referencesOf) return { source, events: [first, parent], next: null }
    if (request.topicId) return { source, events: [first], next: null }
    if (request.after) return { source, events: [parent], next: null }
    return { source, events: [second, first], next: 41 }
  })
  await dom.render(<MessageTimeline item={detailed} collected={false} />)
  await dom.click('[data-message-id="first"] .hi-quote')
  function checkThread() {
    expect(messages('.hi-thread')).toEqual(['message first'])
    expect(thread()?.textContent).toContain('Thread root not identified')
    expect(thread()?.querySelector('.hi-resource')).toBeNull()
    expect(dom.container.querySelector('.hi-log [data-message-id="first"] .hi-quote')?.textContent).toContain('Original draft')
  }
  checkThread()
  expect(messages()).toEqual([])
  expect(dom.container.querySelectorAll('.hi-log .hi-open-thread')).toHaveLength(2)
  await dom.click('.hi-log .hi-earlier')
  checkThread()
  expect(dom.container.querySelector('.hi-log .hi-resource')).not.toBeNull()
  expect(referenceReads()).toHaveLength(1)
  expect(history.mock.calls.filter(([request]) => request.topicId)).toHaveLength(1)
})

it.each(['chat', 'thread'])('retains a full %s body when a topic page returns the same version truncated', async origin => {
  const reply = row('reply', 41, { threadId: 'topic', parentId: picture.id })
  const full = { ...picture, threadId: 'topic', text: JSON.stringify({ content: 'x'.repeat(300) }) }
  const preview = row(full.id, full.sequence, { at: full.at, kind: full.kind, senderId: full.senderId,
    threadId: full.threadId, text: full.text.slice(0, 240), truncated: true, resources: ['sketch'] })
  let topicReads = 0
  history.mockImplementation(async request => {
    if (request.topicId) {
      topicReads++
      return { source, events: [reply, origin === 'thread' && topicReads === 1 ? full : preview], next: null }
    }
    if (request.after) return { source, events: [origin === 'chat' ? full : preview], next: null }
    return { source, events: [reply], next: 41 }
  })
  await dom.render(<MessageTimeline item={detailed} collected={false} />)
  await dom.click('.hi-log .hi-earlier')
  await dom.click('.hi-open-thread')
  expect(thread()?.querySelector('.hi-resource')?.textContent).toContain('draft.png')
  await dom.click('[aria-label="Back to messages"]')
  await dom.click('.hi-open-thread')
  expect(thread()?.querySelector('.hi-resource')?.textContent).toContain('draft.png')
  await dom.click('[aria-label="Back to messages"]')
  expect(dom.container.querySelector('.hi-log .hi-resource')?.textContent).toContain('draft.png')
  expect(dom.container.querySelector('.hi-log .hi-open-thread')?.textContent).toContain('1 reply')
  expect(topicReads).toBe(2)
  expect(referenceReads()).toHaveLength(0)
  expect(methods).toEqual(Array(4).fill('context.history'))
})

it.each(['detailed','structured'] as const)('reads one %s parent across pages for an opened reply without a thread handle and keeps it out of chat', async rich => {
  const reply = row('reply', 9, { parentId: picture.id })
  history.mockImplementation(async request => {
    if (request.referencesOf) return { source, events: [reply, picture], next: null,
      people: [{ senderId: picture.senderId, name: 'Casey', observedAt: 1 }] }
    if (request.after) return { source, events: [row('gap', 5)], next: 5 }
    return { source, events: [reply, row('nearby', 8)], next: 8 }
  })
  await dom.render(<MessageTimeline item={{...detailed,canReadRichHistory:rich}} collected={false} />)
  expect(history).toHaveBeenCalledTimes(1)
  await dom.click('.hi-quote')
  expect(referenceReads()).toEqual([{ source, recent: true, order: 'sent', bodies: true, rich, referencesOf: 9,
    ...(rich === 'structured' && { reactions: true, presentation: 'identified' }) }])
  expect(thread()?.querySelector('[aria-label="View profile · Casey"]')).not.toBeNull()
  expect(thread()?.querySelector('[data-message-id="picture"]')?.textContent).toContain('Original draft')
  expect(thread()?.querySelector('.hi-resource')?.textContent).toContain('draft.png')
  expect(dom.container.querySelector('.hi-log .hi-quote')?.textContent).toContain('Casey')
  expect(dom.container.querySelector('.hi-log')?.textContent).not.toContain('Original draft')
  expect(messages()).toEqual(['message nearby', 'message reply'])
  expect(resource).not.toHaveBeenCalled()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:sketch')
  resource.mockResolvedValue({ source, sequence: picture.sequence, resourceId: 'sketch', mimeType: 'image/png', base64: 'AQ==' })
  await dom.click('.hi-thread .hi-resource [aria-expanded]')
  expect(resource.mock.calls).toEqual([[{ source, sequence: picture.sequence, resourceId: 'sketch' }]])
  expect(thread()?.querySelector('img')?.getAttribute('src')).toBe('blob:sketch')
  await dom.click('.hi-log .hi-earlier')
  expect(history.mock.calls.at(-1)?.[0]).toEqual({ source, recent: true, order: 'sent', bodies: true,
    rich, ...(rich === 'structured' && { reactions: true, presentation: 'identified' }), limit: 20, after: 8, beforeAt: 8000 })
  expect(history).toHaveBeenCalledTimes(3)
  expect(messages()).toEqual(['message gap', 'message nearby', 'message reply'])
  await dom.click('[aria-label="Back to messages"]')
  const quote = dom.container.querySelector('.hi-log .hi-quote')
  expect(quote?.textContent).toContain('Casey')
  expect(quote?.textContent).toContain('Original draft')
  expect(dom.container.querySelector('.hi-log [data-message-id="picture"], .hi-log .hi-resource')).toBeNull()
  expect(resource).toHaveBeenCalledTimes(1)
  await dom.click('.hi-quote')
  expect(thread()?.querySelector('.hi-resource')).not.toBeNull()
  expect(referenceReads()).toHaveLength(1)
})

it('restores an exact parent position without spending the earlier chat cursor', async () => {
  const memory = createReadingMemory()
  const reply = row('reply', 9, { parentId: picture.id })
  memory.remember(JSON.stringify([source.adapterId, source.accountId, source.channelId]), {
    revision: detailed.revision, query: '', hooks: false, expanded: false, selected: reply.id,
    stream: undefined, thread: { id: picture.id, offset: 0 }, filteredHit: undefined
  })
  history.mockImplementation(async request => {
    if (request.referencesOf) return { source, events: [reply, picture], next: null }
    if (request.after) return { source, events: [row('gap', 5)], next: null }
    return { source, events: [reply], next: 9 }
  })
  await dom.render(<MessageTimeline item={detailed} collected={false} memory={memory} />)
  expect(thread()?.querySelector('.hi-resource')).not.toBeNull()
  expect(messages()).toEqual(['message reply'])
  expect(history.mock.calls.map(([request]) => request.after)).toEqual([undefined, undefined])
})

it('keeps exact references separate from both cursors and the open topic import', async () => {
  const reply = row('reply', 45, { parentId: 'direct', threadId: 'root' })
  const direct = row('direct', 2, { threadId: 'root', parentId: 'root' })
  const original = row('root', 1)
  const topic = deferred<UserContextResultMap['context.history']>()
  history.mockImplementation(async request => {
    if (request.referencesOf) return { source, events: [reply, direct, original], next: null }
    if (request.topicId) return request.after ? { source, events: [direct, original], next: null } : topic.promise
    return { source, events: [reply, row('nearby', 44)], next: 44 }
  })
  await dom.render(<MessageTimeline item={{ ...detailed, canCollectTopic: true }} collected={false} />)
  await dom.click('.hi-quote')
  expect(messages('.hi-thread')).toEqual(['message root', 'message direct', 'message reply'])
  expect(dom.container.querySelector('.hi-log .hi-quote')?.textContent).toContain('message direct')
  await act(async () => topic.resolve({ source, events: [reply, row('middle', 22, { threadId: 'root' })], next: 22 }))
  expect(thread()?.textContent).toContain('Import replies')
  await dom.click('.hi-topic-lookup button')
  expect(history.mock.calls.at(-1)?.[0]).toMatchObject({ topicId: 'root', after: 22, beforeAt: 22000 })
  expect(messages('.hi-thread')).toEqual(['message root', 'message direct', 'message middle', 'message reply'])
  expect(messages()).toEqual(['message nearby'])
  expect(referenceReads()).toHaveLength(1)
  expect(methods).toEqual(Array(4).fill('context.history'))
})

it('keeps the exact root and the newest parent when a topic page overlaps the reference read', async () => {
  const reply = row('reply', 45, { parentId: picture.id, threadId: 'root' })
  const direct = { ...picture, threadId: 'root' }
  const original = row('root', 1)
  const topic = deferred<UserContextResultMap['context.history']>()
  history.mockImplementation(async request => {
    if (request.referencesOf) return { source, events: [reply, direct, original], next: null }
    if (request.topicId) return topic.promise
    return { source, events: [reply], next: 45 }
  })
  await dom.render(<MessageTimeline item={detailed} collected={false} />)
  await dom.click('.hi-quote')
  expect(thread()?.querySelector('.hi-resource')).not.toBeNull()
  const removed = row(direct.id, 46, { at: direct.at, threadId: 'root', deleted: true, text: '' })
  await act(async () => topic.resolve({ source, events: [reply, removed], next: 46 }))
  expect(messages('.hi-thread')).toEqual(['message root', 'Deleted message', 'message reply'])
  expect(thread()?.querySelector('.hi-resource')).toBeNull()
  expect(messages()).toEqual([])
  await dom.click('[aria-label="Back to messages"]')
  expect(dom.container.querySelector('.hi-log .hi-quote')?.textContent).toContain('Deleted message')
  expect(dom.container.textContent).not.toContain('Original draft')
  expect(history).toHaveBeenCalledTimes(3)
})

it('waits for the refreshed chat before looking up a new selected version', async () => {
  const reply = row('reply', 9, { parentId: picture.id })
  const changed = row(reply.id, 11, { parentId: 'another' })
  let current = reply
  history.mockImplementation(async request => ({ source, events: request.referencesOf
    ? [current, current === reply ? picture : row('another', 3)] : [current], next: null }))
  await dom.render(<MessageTimeline item={detailed} collected={false} refreshKey={1} />)
  await dom.click('.hi-quote')
  current = changed
  await dom.render(<MessageTimeline item={{ ...detailed, revision: 'updated' }} collected={false} refreshKey={2} />)
  expect(referenceReads().map(request => request.referencesOf)).toEqual([9, 11])
  expect(messages('.hi-thread')).toEqual(['message another', 'message reply'])
  expect(thread()?.querySelector('.hi-resource')).toBeNull()
  await dom.click('[aria-label="Back to messages"]')
  expect(dom.container.querySelector('.hi-log .hi-quote')?.textContent).toContain('message another')
  expect(dom.container.textContent).not.toContain('Original draft')
})

it('stops at a missing parent and never probes a standalone thread handle or an already loaded parent', async () => {
  const handle = 'opaque'
  const reply = row('reply', 9, { parentId: 'missing', threadId: handle })
  const head = row('head', 7, { threadId: handle })
  const events = [reply, row('known', 8, { parentId: head.id, threadId: handle }), head]
  history.mockImplementation(async request => ({ source, events: request.referencesOf ? [reply] : events, next: null }))
  await dom.render(<MessageTimeline item={detailed} collected={false} />)
  expect(messages()).toEqual(['message head'])
  await write('message')
  await dom.click('[data-message-id="head"] .hi-open-thread')
  await dom.click('[data-message-id="known"] .hi-open-thread')
  expect(history).toHaveBeenCalledTimes(2)
  await dom.click('[data-message-id="reply"] .hi-open-thread')
  await dom.render(<MessageTimeline item={{ ...detailed }} collected={false} />)
  expect(thread()?.textContent).toContain('Parent message not found in saved history')
  expect(thread()?.textContent).toContain('Thread root not identified')
  expect(referenceReads().map(request => request.referencesOf)).toEqual([reply.sequence])
  expect(history).toHaveBeenCalledTimes(3)
})

it('keeps a verified root and the original chat cursor through a failed retry for a missing parent', async () => {
  const reply = row('reply', 9, { parentId: 'missing', threadId: 'root' })
  history.mockImplementation(async request => {
    if (request.topicId) throw Error('Topic page unavailable')
    if (!request.referencesOf) return { source, events: [reply], next: 9 }
    if (referenceReads().length === 1) return { source, events: [reply, row('root', 2)], next: null }
    throw Error('Parent read interrupted')
  })
  await dom.render(<MessageTimeline item={detailed} collected={false} />)
  await dom.click('.hi-quote')
  expect(messages('.hi-thread')).toEqual(['message root', 'message reply'])
  await dom.click('.hi-thread [role=status] button')
  expect(messages('.hi-thread')).toEqual(['message root', 'message reply'])
  expect(thread()?.textContent).toContain('Parent read interrupted')
  expect(thread()?.textContent).toContain('Retry thread')
  expect(thread()?.textContent).toContain('Find earlier replies')
  expect(history.mock.calls.every(([request]) => request.after === undefined)).toBe(true)
})

it.each([true,'styled'] as const)('skips exact reads on %s sources and when the selected reply was deleted', async rich => {
  const reply = row('reply', 8, { parentId: 'missing' })
  history.mockResolvedValueOnce({ source, events: [reply], next: null })
    .mockResolvedValueOnce({ source, events: [{ ...reply, deleted: true, text: '' }], next: null })
  await dom.render(<MessageTimeline item={{ ...item, canReadRichHistory: rich }} collected={false} />)
  await dom.click('.hi-quote')
  expect(messages('.hi-thread')).toEqual(['message reply'])
  expect(referenceReads()).toEqual([])
  await dom.render(null)
  await dom.render(<MessageTimeline item={detailed} collected={false} />)
  await dom.click('.hi-quote')
  expect(messages('.hi-thread')).toEqual(['Deleted message'])
  expect(thread()?.querySelector('[role=status]')?.textContent).toContain('reply was deleted')
  expect(history).toHaveBeenCalledTimes(2)
})

it('shows a failed parent read locally, preserves the healthy topic page and retries only the reference', async () => {
  const reply = row('reply', 9, { parentId: 'direct', threadId: 'opaque' })
  const sibling = row('sibling', 5, { threadId: 'opaque' })
  const direct = row('direct', 2, { deleted: true, text: '' })
  history.mockImplementation(async request => {
    if (request.topicId) return { source, events: [reply, sibling], next: 5 }
    if (!request.referencesOf) return { source, events: [reply], next: 9 }
    if (referenceReads().length === 1) throw Error('Local archive unavailable')
    return { source, events: [reply, direct], next: null }
  })
  await dom.render(<MessageTimeline item={detailed} collected={false} />)
  await dom.click('.hi-quote')
  expect(thread()?.querySelector('[role=alert]')?.textContent).toContain('Local archive unavailable')
  expect(thread()?.textContent).toContain('Earlier thread messages')
  expect(messages('.hi-thread')).toEqual(['message sibling', 'message reply'])
  await dom.click('.hi-thread [role=alert] button')
  expect(thread()?.querySelector('[role=alert]')).toBeNull()
  expect(messages('.hi-thread')).toEqual(['Deleted message', 'message sibling', 'message reply'])
  expect(thread()?.textContent).toContain('Earlier thread messages')
  expect(referenceReads().map(request => request.referencesOf)).toEqual([9, 9])
  expect(history).toHaveBeenCalledTimes(4)
  expect(resource).not.toHaveBeenCalled()
})

it('refreshes an invalid reply by its current version and ignores a superseded picture', async () => {
  const stale = deferred<UserContextResultMap['context.history']>()
  const first = row('reply', 9, { parentId: picture.id })
  const changed = row(first.id, 11, { parentId: 'new', text: 'Updated reply' })
  let current = first
  history.mockImplementation(async request => {
    if (!request.referencesOf) return { source, events: [current], next: null }
    if (request.referencesOf === first.sequence) return stale.promise
    if (referenceReads().length === 2) throw Object.assign(Error('Version unavailable'), { code: 'INVALID_CONTROL_REQUEST' })
    return { source, events: [changed, row('new', 3)], next: null }
  })
  await dom.render(<MessageTimeline item={detailed} collected={false} />)
  await dom.click('.hi-quote')
  current = changed
  await dom.click('[aria-label="Refresh messages"]')
  expect(thread()?.querySelector('[role=alert]')?.textContent).toMatch(/refresh messages/i)
  expect(messages('.hi-thread')).toEqual(['Updated reply'])
  await act(async () => stale.resolve({ source, events: [first, picture], next: null }))
  expect(thread()?.querySelector('.hi-resource')).toBeNull()
  await dom.click('.hi-thread [role=alert] button')
  expect(referenceReads().map(request => request.referencesOf)).toEqual([9, 11, 11])
  expect(messages('.hi-thread')).toEqual(['message new', 'Updated reply'])
  expect(messages()).toEqual(['Updated reply'])
  expect(thread()?.querySelector('[role=alert]')).toBeNull()
})

it('drops late references across a selection within the same topic and an account switch with matching IDs', async () => {
  const prior = deferred<UserContextResultMap['context.history']>()
  const pending = deferred<UserContextResultMap['context.history']>()
  const first = row('first', 9, { parentId: picture.id, threadId: 'topic' })
  const second = row('second', 10, { parentId: 'other', threadId: 'topic' })
  const account = { ...source, accountId: 'another' }
  history.mockImplementation(async request => {
    if (!request.referencesOf) return { source: request.source, events: [second, first], next: null }
    if (request.source.accountId === account.accountId) return { source: account, events: [second, row('other', 2)], next: null }
    return request.referencesOf === first.sequence ? prior.promise : pending.promise
  })
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ sources: [detailed, { ...detailed, source: account }], next: null })
  await dom.render(<HumanInbox />)
  const open = (index: number) => act(async () => dom.container.querySelectorAll<HTMLButtonElement>('.hi-row')[index]!.click())
  await open(0)
  await write('message')
  await dom.click('[data-message-id="first"] .hi-quote')
  await dom.click('[data-message-id="second"] .hi-quote')
  await act(async () => prior.resolve({ source, events: [first, picture], next: null }))
  expect(thread()?.querySelector('.hi-resource')).toBeNull()
  await open(1)
  await write('message')
  await dom.click('[data-message-id="second"] .hi-quote')
  await act(async () => pending.resolve({ source, events: [second, row('other', 3, { text: 'Private' })], next: null }))
  expect(referenceReads().map(request => [request.source, request.referencesOf])).toEqual([[source, 9], [source, 10], [account, 10]])
  expect(messages('.hi-thread')).toEqual(['message other', 'message first', 'message second'])
  expect(dom.container.textContent).not.toContain('Private')
})

it('keeps located History references off the automatic image path while previewing the same parent in chat', async ({ onTestFinished }) => {
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly notify: (entries: { target: Element; isIntersecting: boolean }[]) => void) {}
    observe(target: Element) { this.notify([{ target, isIntersecting: true }]) }
    unobserve() {}
    disconnect() {}
  })
  onTestFinished(() => { vi.unstubAllGlobals() })
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:thumbnail')
  const reply = row('reply', 9, { parentId: picture.id })
  history.mockImplementation(async request => ({ source, events: request.referencesOf ? [reply, picture] : [reply], next: null }))
  resource.mockResolvedValue({ source, sequence: picture.sequence, resourceId: 'sketch', purpose: 'preview', mimeType: 'image/png', base64: 'AQ==' })
  await dom.render(<MessageTimeline item={{ ...detailed, canPreviewImages: true }} collected={false} />)
  await dom.click('.hi-open-archive')
  await dom.click('.hi-archive-results .hi-show-chat')
  await dom.click('.hi-context-reader .hi-quote')
  expect(dom.container.querySelector('.hi-context-reader .hi-thread .hi-resource')).not.toBeNull()
  expect(resource).not.toHaveBeenCalled()
  await dom.click('.hi-context-reader .hi-search-summary button')
  await dom.click('.hi-archive .hi-toolbar button')
  await dom.click('.hi-quote')
  expect(resource.mock.calls).toEqual([[{ source, sequence: picture.sequence, resourceId: 'sketch', purpose: 'preview' }]])
  expect(thread()?.querySelector('[data-thumbnail] img')?.getAttribute('src')).toBe('blob:thumbnail')
  expect(messages()).toEqual(['message reply'])
})

it('reads independent thread pages without changing the room cursor or calling a platform', async () => {
  const reply = row('reply',45,{parentId:'root',threadId:'root'})
  history.mockImplementation(async request=> request.topicId ?
    request.after ? {source,events:[row('root',1)],next:null} :
      {source,events:[reply,row('middle',22,{threadId:'root'})],next:22} :
    {source,events:[reply,row('unrelated',44)],next:44})
  await dom.render(<MessageTimeline item={item} collected={false}/>)
  await dom.click('.hi-open-thread')
  await dom.click('.hi-topic-lookup button')
  expect(messages('.hi-thread')).toContain('message middle')
  await dom.click('.hi-topic-lookup button')
  expect(history.mock.calls.at(-1)?.[0]).toMatchObject({source,topicId:'root',after:22,beforeAt:22000})
  expect(messages('.hi-thread')).toEqual(['message root','message middle','message reply'])
  expect(messages()).toEqual(['message unrelated'])
  await dom.click('.hi-thread [aria-label="Back to messages"]')
  await dom.click('.hi-open-thread')
  expect(messages('.hi-thread')).toEqual(['message root','message middle','message reply'])
  expect(methods).toEqual(['context.history','context.history','context.history'])
})

it('requires an explicit import for a verified thread, preserves the original page after failure, then rereads locally',async()=>{
  const known = row('known',11,{threadId:'opaque'})
  const collect = vi.fn<(input:UserContextParamsMap['context.collect'])=>Promise<UserContextResultMap['context.collect']>>()
    .mockRejectedValueOnce(Error('Topic page unavailable'))
    .mockResolvedValueOnce({...item,canCollectTopic:true,topicPage:{anchor:11,received:2,written:1,more:false}})
  vi.spyOn(api.userContext,'call').mockImplementation(async <M extends DesktopContextMethod,>(method:M,input:UserContextParamsMap[M])=>{
    if (method==='context.collect') return await collect(input as UserContextParamsMap['context.collect']) as UserContextResultMap[M]
    if (method!=='context.history') throw Error('Unexpected action '+method)
    const extra = row('extra',20,{threadId:'opaque'})
    return { source,events:'topicId' in input ? [extra,known] : [known],next:null } as UserContextResultMap[M]
  })
  await dom.render(<MessageTimeline item={{...item,canCollectTopic:true}} collected={false}/>)
  await dom.click('.hi-open-thread')
  expect(collect).not.toHaveBeenCalled()
  await dom.click('.hi-topic-lookup button')
  expect(thread()?.querySelector('[role=alert]')?.textContent).toContain('Topic page unavailable')
  expect(messages('.hi-thread')).toEqual(['message known'])
  await dom.click('.hi-topic-lookup button')
  expect(collect).toHaveBeenCalledTimes(2)
  for (const [request] of collect.mock.calls) expect(request).toEqual({source,expectedRevision:item.revision,topic:{anchor:11}})
  expect(thread()?.textContent).toContain('2 received')
  expect(messages('.hi-thread')).toEqual(['message known','message extra'])
  await dom.click('.hi-thread [aria-label="Back to messages"]')
  expect(messages()).toEqual(['message known'])
  await dom.click('.hi-open-thread')
  expect(messages('.hi-thread')).toEqual(['message known','message extra'])
  expect(collect).toHaveBeenCalledTimes(2)
})

it('replaces the opened topic after import, including direct replies without a thread handle', async () => {
  const known = row('known', 60, { threadId: 'root' })
  const direct = row('direct', 41, { parentId: 'root' })
  history.mockResolvedValueOnce({ source, events: [known], next: 60 })
    .mockResolvedValueOnce({ source, events: [known, direct], next: 41 })
    .mockResolvedValueOnce({ source, events: [row('retired', 21, { threadId: 'root' })], next: 21 })
    .mockResolvedValueOnce({ source, events: [known, row('replacement', 50, { threadId: 'root' })], next: 50 })
    .mockResolvedValueOnce({ source, events: [row('middle', 31, { parentId: 'root' })], next: 31 })
  await dom.render(<MessageTimeline item={{ ...detailed, canCollectTopic: true }} collected={false} />)
  await dom.click('.hi-open-thread')
  await dom.click('.hi-topic-lookup button')
  expect(messages('.hi-thread')).toEqual(['message retired', 'message direct', 'message known'])
  vi.mocked(api.userContext.call).mockResolvedValueOnce({
    ...item, canCollectTopic: true, topicPage: { anchor: 60, received: 2, written: 2, more: false }
  })
  await dom.click('.hi-topic-lookup button:last-child')
  expect(history.mock.calls.at(-1)?.[0]).toMatchObject({ topicId: 'root', after: 50, beforeAt: 50000 })
  expect(messages('.hi-thread')).toEqual(['message middle', 'message replacement', 'message known'])
})

it('opens saved history from a profile by exact sender across name changes and clears the identity', async () => {
  history.mockResolvedValue({ source, next: null,
    people: [{ senderId: 'reader', name: 'Maya', observedAt: 100 }],
    events: [row('latest', 3, { senderName: 'Maya' }), row('namesake', 2, { senderName: 'Maya', senderId: 'Reader' }),
      row('previous', 1, { senderName: 'Mei' })] })
  await dom.render(<MessageTimeline item={{ ...item, canReadRichHistory: true }} collected={false} />)
  await dom.click('[aria-label="View profile · Maya"]')
  const from = document.querySelector<HTMLButtonElement>('.hi-profile-card button')!
  await act(async () => from.click())
  expect(document.querySelector('.hi-profile-card')).toBeNull()
  expect(messages('.hi-archive-results')).toEqual(['message latest', 'message previous'])
  await dom.click('[aria-label="Clear sender · Maya"]')
  expect(messages('.hi-archive-results')).toContain('message namesake')
  expect(new Set(methods)).toEqual(new Set(['context.history']))
})

it.each(['You', '我'])('resolves the sender filter %s from the confirmed account only', async alias => {
  history.mockResolvedValue({ source, next: null, events: [row('local', 2), row('namesake', 1, { senderName: alias, senderId: 'other' })] })
  await dom.render(<MessageTimeline item={{ ...item, selfSenderId: 'reader' }} collected={false} />)
  await dom.click('.hi-open-archive')
  const field = dom.container.querySelector<HTMLInputElement>('[aria-label="From sender"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, alias)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await dom.click('.hi-archive-search button[type="submit"]')
  expect(messages('.hi-archive-results')).toEqual(['message local'])
})

it('ignores unrelated truncated messages before reading full bodies without losing page progress', async () => {
  const local = row('local', 1, { senderName: 'Maya' })
  const others = Array.from({ length: 19 }, (_, i) => row(String(i), 20 - i, { senderId: 'others', truncated: true }))
  history.mockResolvedValue({ source, next: null, people: [{senderId:'reader', name:'Maya', observedAt:100}], events: [...others, local] })
  await dom.render(<MessageTimeline item={{...item, canReadRichHistory:true}} collected={false} />)
  await dom.click('[aria-label="View profile · Maya"]')
  await act(async () => document.querySelector<HTMLButtonElement>('.hi-profile-card button')!.click())
  expect(dom.container.querySelector('.hi-archive .hi-search-summary')?.textContent).toContain('1 match · 20 checked')
  expect(messages('.hi-archive-results')).toEqual(['message local'])
  expect(body).not.toHaveBeenCalled()
})

it('refreshes the visible archive and located messages for a live change without losing the filter', async () => {
  let text = 'First version'
  history.mockImplementation(async () => ({ source, events: [row('original', 1, { text })], next: null }))
  const render = (liveKey: number) => dom.render(<MessageTimeline item={item} collected={false} liveKey={liveKey} />)
  await render(0)
  await dom.click('.hi-open-archive')
  const filter = dom.container.querySelector<HTMLInputElement>('[aria-label="Search saved messages"]')!
  filter.focus()
  const count = history.mock.calls.length
  text = 'Changed elsewhere'
  await render(1)
  expect(history).toHaveBeenCalledTimes(count + 1)
  expect(dom.container.querySelector('.hi-archive-results')?.textContent).toContain(text)
  expect(document.activeElement).toBe(filter)
  await dom.click('.hi-archive-results .hi-show-chat')
  text = 'Current original'
  await render(2)
  expect(dom.container.querySelector('.hi-context-reader')?.textContent).toContain(text)
})

const archiveSummary = '.hi-archive .hi-search-summary'
const archiveAction = archiveSummary + ' button'
const archiveResults = '.hi-archive-results'
const archiveStatus = () => dom.container.querySelector(archiveSummary)!.textContent
const renderArchive = (liveKey: number, revision = item.revision) =>
  dom.render(<MessageTimeline item={{ ...item, revision }} collected={false} liveKey={liveKey}/>)

it('keeps a stopped archive stopped even before its first page arrives', async () => {
  const slow = Promise.withResolvers<UserContextResultMap['context.history']>()
  history.mockResolvedValueOnce({ source, events: [], next: null }).mockReturnValueOnce(slow.promise)
    .mockResolvedValue({ source, events: [row('current', 2)], next: null })
  await renderArchive(0)
  await dom.click('.hi-open-archive')
  await dom.click(archiveAction)
  expect(archiveStatus()).toContain('Search earlier')
  await renderArchive(1, 'new')
  await act(async () => slow.resolve({ source, events: [row('obsolete', 1)], next: null }))
  expect(history).toHaveBeenCalledTimes(2)
  expect(messages(archiveResults)).toEqual([])
  expect(archiveStatus()).not.toContain('End of saved history')
  await dom.click(archiveAction)
  expect(messages(archiveResults)).toEqual(['message current'])
  expect(history).toHaveBeenCalledTimes(3)
})

it('rechecks a stopped archive only through its last page, preserves the visible message and resumes there', async () => {
  const { scroll } = laidOutLog()
  const slow = Promise.withResolvers<UserContextResultMap['context.history']>()
  const events = Array.from({ length: 10 }, (_, i) => row('entry-' + (10 - i), 10 - i))
  history.mockResolvedValueOnce({ source, events: [], next: null })
    .mockResolvedValueOnce({ source, events, next: 1 })
    .mockReturnValueOnce(slow.promise)
    .mockImplementation(async request => request.after
      ? { source, events: [row('earlier', 20, { at: 1 })], next: null }
      : { source, events: [row('fresh', 11, { at: 10000 }), ...events], next: 1 })
  await renderArchive(0)
  await dom.click('.hi-open-archive')
  await dom.click(archiveAction)
  const view = dom.container.querySelector<HTMLElement>(archiveResults)!
  await scroll(85, view)
  await renderArchive(1, 'new')
  await act(async () => slow.resolve({ source, events: [row('obsolete', 99)], next: null }))
  expect(archiveStatus()).toContain('11 checked')
  expect(archiveStatus()).toContain('Search earlier')
  expect(messages(archiveResults)[0]).toBe('message fresh')
  expect(dom.container.querySelector(archiveResults)).toBe(view)
  expect(view.scrollTop).toBe(125)
  expect(history.mock.calls.map(([request]) => request.after)).toEqual([undefined, undefined, 1, undefined])
  await dom.click(archiveAction)
  expect(history).toHaveBeenLastCalledWith(expect.objectContaining({ after: 1, beforeAt: 1000 }))
  expect(messages(archiveResults).at(-1)).toBe('message earlier')
  expect(archiveStatus()).toContain('End of saved history')
})

it('combines live changes during an archive search without restarting its budget or extending it on recheck', async () => {
  const slow = Promise.withResolvers<UserContextResultMap['context.history']>()
  const first = Array.from({ length: 19 }, (_, index) => row('saved-' + index, 30 - index))
  history.mockResolvedValueOnce({ source, events: [], next: null })
    .mockResolvedValueOnce({ source, events: first, next: 12 })
    .mockReturnValueOnce(slow.promise)
    .mockResolvedValueOnce({ source, events: [row('changed', 35, { at: 30000 })], next: 35 })
    .mockResolvedValueOnce({ source, events: [row('previous', 11)], next: 11 })
    .mockResolvedValueOnce({ source, events: [row('end', 1)], next: null })
  await renderArchive(0)
  await dom.click('.hi-open-archive')
  await renderArchive(1)
  await renderArchive(2)
  expect(history).toHaveBeenCalledTimes(3)
  expect(archiveStatus()).toContain('19 matches')
  await act(async () => slow.resolve({ source, events: [row('previous', 11)], next: 11 }))
  expect(history.mock.calls.map(([request]) => request.after)).toEqual([undefined, undefined, 12, undefined, 35])
  expect(archiveStatus()).toContain('Search earlier')
  expect(messages(archiveResults)).toEqual(['message changed', 'message previous'])
  await dom.click(archiveAction)
  expect(history).toHaveBeenLastCalledWith(expect.objectContaining({ after: 11, beforeAt: 11000 }))
  expect(archiveStatus()).toContain('End of saved history')
})

it('keeps checked archive pages through a transient failure, retries only the check and retires invalid versions', async () => {
  const events = [row('first', 8)]
  const page = { source, events, next: 8 }
  const checked = { source, events: [row('earlier', 6)], next: null }
  history.mockResolvedValueOnce({ source, events: [], next: null })
    .mockResolvedValueOnce(page).mockResolvedValueOnce(checked)
    .mockResolvedValueOnce({ ...page, events: [row('replacement', 8)] }).mockRejectedValueOnce(Error('Connection interrupted'))
    .mockResolvedValueOnce(page).mockResolvedValueOnce({ ...checked, events: [row('updated', 7)] })
    .mockRejectedValueOnce(Object.assign(Error('This version is no longer available'), { code: 'INVALID_CONTROL_REQUEST' }))
  await renderArchive(0)
  await dom.click('.hi-open-archive')
  await renderArchive(1)
  expect(archiveStatus()).toContain('Connection interrupted')
  expect(messages(archiveResults)).toEqual(['message first', 'message earlier'])
  await dom.click(archiveAction)
  expect(messages(archiveResults)).toEqual(['message first', 'message updated'])
  expect(archiveStatus()).toContain('End of saved history')
  await renderArchive(2)
  expect(messages(archiveResults)).toEqual([])
  expect(archiveStatus()).toContain('This version is no longer available')
  expect(history.mock.calls.map(([request]) => request.after)).toEqual([undefined, undefined, 8, undefined, 8, undefined, 8, undefined])
})

it('reconciles the visible archive only after returning from a live location and keeps the result position', async () => {
  const { scroll } = laidOutLog()
  const events = Array.from({ length: 8 }, (_, index) => row('entry-' + index, 8 - index))
  history.mockResolvedValueOnce({ source, events: [], next: null })
    .mockResolvedValueOnce({ source, events, next: null })
    .mockResolvedValueOnce({ source, events, next: null })
    .mockResolvedValueOnce({ source, events: [events[0]!], next: null })
    .mockResolvedValueOnce({ source, events: [row('new', 10), ...events], next: null })
  await renderArchive(0)
  await dom.click('.hi-open-archive')
  const view = dom.container.querySelector<HTMLElement>(archiveResults)!
  await scroll(90, view)
  await dom.click('.hi-archive-results .hi-show-chat')
  await renderArchive(1)
  expect(history.mock.calls.map(([request]) => request.anchor)).toEqual([undefined, undefined, 8, 8])
  expect(messages('.hi-context-reader')).toEqual(['message entry-0'])
  await dom.click('.hi-context-reader .hi-search-summary button')
  expect(messages(archiveResults)[0]).toBe('message new')
  expect(history).toHaveBeenCalledTimes(5)
  expect(dom.container.querySelector(archiveResults)).toBe(view)
  expect(view.scrollTop).toBe(130)
})

it('pins a full archive page to its checked interval and resumes after the original timestamp tie', async () => {
  const { scroll } = laidOutLog()
  const events = Array.from({ length: 20 }, (_, i) => row('saved-' + i, 40 - i))
  const earlier = row('same millisecond', 19, { at: 21000, truncated: true })
  const incoming = [row('new', 41), ...events, earlier]
  history.mockResolvedValueOnce({ source, events: [], next: null })
    .mockResolvedValueOnce({ source, events, next: 21 })
    .mockImplementation(async ({ after, range }) => {
      if (after) return { source, events: [{ ...earlier, truncated: false }], next: null }
      const batch = incoming.filter(event => !range || event.at < range.to && event.at >= range.from)
      return { source, events: batch.slice(0, 20), next: batch.length > 20 ? batch[19]!.sequence : null }
    })
  await renderArchive(0)
  await dom.click('.hi-open-archive')
  const view = dom.container.querySelector<HTMLElement>(archiveResults)!
  await scroll(650, view)
  await renderArchive(1)
  expect(history).toHaveBeenCalledTimes(3)
  expect(messages(archiveResults).at(-1)).toBe('message saved-19')
  expect(view.scrollTop).toBe(650)
  expect(archiveStatus()).toContain('20 checked')
  expect(archiveStatus()).toContain('Search earlier')
  expect(body).not.toHaveBeenCalled()
  await dom.click(archiveAction)
  expect(history).toHaveBeenLastCalledWith({ source, order: 'sent', limit: 20, recent: true, bodies: true, after: 21, beforeAt: 21000 })
  expect(messages(archiveResults).at(-1)).toBe('message same millisecond')
})

it.each([null, 21])('preserves a full archive page if another window adds a hit inside the checked dates (cursor %s)', async next => {
  const events = Array.from({ length: 20 }, (_, i) => row('saved-' + i, 40 - i))
  const inserted = row('imported', 41, { at: events[1]!.at })
  history.mockResolvedValueOnce({ source, events: [], next: null })
    .mockResolvedValueOnce({ source, events, next })
    .mockResolvedValueOnce({ source, events: [events[0]!, inserted, ...events.slice(1, -1)], next: 22 })
    .mockResolvedValueOnce({ source, events: [row('earlier', 20)], next: null })
  await renderArchive(0)
  await dom.click('.hi-open-archive')
  expect(archiveStatus()).toContain(next ? 'Search earlier' : 'End of saved history')
  await renderArchive(1)
  expect(messages(archiveResults).at(-1)).toBe('message saved-19')
  expect(archiveStatus()).toContain('Search again')
  expect(archiveStatus()).not.toContain('Retry')
  expect(history).toHaveBeenCalledTimes(3)
  if (next) {
    await dom.click(archiveAction)
    expect(history).toHaveBeenLastCalledWith(expect.objectContaining({ after: 21, beforeAt: 21000 }))
    expect(messages(archiveResults).at(-1)).toBe('message earlier')
  } else expect(archiveStatus()).not.toContain('Search earlier')
})

it('keeps the bottom of the first archive page in view when loading 20 earlier hits', async () => {
  const { scroll } = laidOutLog()
  const events = Array.from({ length: 40 }, (_, i) => row('saved-' + i, 40 - i))
  history.mockResolvedValueOnce({ source, events: [], next: null })
    .mockResolvedValueOnce({ source, events: events.slice(0, 20), next: 21 })
    .mockResolvedValueOnce({ source, events: events.slice(20), next: null })
  await renderArchive(0)
  await dom.click('.hi-open-archive')
  const view = dom.container.querySelector<HTMLElement>(archiveResults)!
  await scroll(view.scrollHeight, view)
  const bottom = view.scrollHeight - view.clientHeight
  expect(view.scrollTop).toBe(bottom)
  expect(archiveStatus()).toContain('Search earlier')
  await dom.click(archiveAction)
  expect(messages(archiveResults)).toHaveLength(40)
  expect(view.scrollTop).toBe(bottom)
  expect(archiveStatus()).toContain('End of saved history')
})

it('retires an archive media preview on a retention change and keeps it through ordinary updates', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:archive')
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  history.mockResolvedValue({ source, next: null, events: [picture] })
  resource.mockResolvedValue({ source, sequence: picture.sequence, resourceId: 'sketch', mimeType: 'image/png', base64: 'QWJj' })
  await renderArchive(0)
  await dom.click('.hi-open-archive')
  await dom.click('.hi-archive-tabs button:nth-child(2)')
  await dom.click('.hi-archive-results .hi-resource [aria-expanded]')
  const image = () => dom.container.querySelector('.hi-archive-results img')
  expect(image()?.getAttribute('src')).toBe('blob:archive')
  await renderArchive(1, 'new progress')
  expect(image()?.getAttribute('src')).toBe('blob:archive')
  expect(revoke).not.toHaveBeenCalledWith('blob:archive')
  await dom.render(<MessageTimeline item={{ ...item, revision: 'policy', retention: 'metadata' }} collected={false} liveKey={2} />)
  expect(image()).toBeNull()
  expect(revoke).toHaveBeenCalledWith('blob:archive')
  expect(resource).toHaveBeenCalledOnce()
})

it.each([false, true])('keeps a failed archive check retryable after explicit continuation (retry %s)', async retry => {
  const events = Array.from({ length: 20 }, (_, i) => row('saved-' + i, 40 - i))
  const first = { source, events, next: 21 }
  const earlier = { source, events: [row('earlier', 20)], next: null }
  history.mockResolvedValueOnce({ source, events: [], next: null }).mockResolvedValueOnce(first)
    .mockRejectedValueOnce(Error('Check interrupted'))
  if (retry) history.mockRejectedValueOnce(Error('Continuation interrupted'))
  history.mockResolvedValueOnce(earlier)
    .mockResolvedValueOnce({ ...first, events: [row('updated', 40), ...events.slice(1)] }).mockResolvedValueOnce(earlier)
  await renderArchive(0)
  await dom.click('.hi-open-archive')
  await renderArchive(1)
  expect(archiveStatus()).toContain('Check interrupted')
  const actions = [...dom.container.querySelectorAll<HTMLButtonElement>(archiveAction)]
  await act(async () => actions.find(button => button.textContent === 'Search earlier')!.click())
  if (retry) {
    expect(archiveStatus()).toContain('Check interrupted')
    expect(archiveStatus()).toContain('Continuation interrupted')
    const retryButton = [...dom.container.querySelectorAll<HTMLButtonElement>(archiveAction)]
      .find(button => button.textContent === 'Retry search')
    await act(async () => retryButton!.click())
    expect(archiveStatus()).not.toContain('Continuation interrupted')
  }
  expect(messages(archiveResults).at(-1)).toBe('message earlier')
  expect(archiveStatus()).toContain('Check interrupted')
  expect(archiveStatus()).toContain('Retry')
  await dom.click(archiveAction)
  expect(archiveStatus()).not.toContain('Check interrupted')
  expect(messages(archiveResults)[0]).toBe('message updated')
  expect(messages(archiveResults).at(-1)).toBe('message earlier')
  expect(history.mock.calls.map(([request]) => request.after)).toEqual([undefined, undefined, undefined, 21, ...(retry ? [21] : []), undefined, 21])
})

it('pauses the old archive query during edits and restores its results, cursor and reading position', async () => {
  const { scroll } = laidOutLog()
  const slow = Promise.withResolvers<UserContextResultMap['context.history']>()
  const events = Array.from({ length: 8 }, (_, index) => row('note-' + index, 8 - index))
  history.mockResolvedValueOnce({ source, events, next: 1 })
    .mockResolvedValueOnce({ source, events, next: 1 }).mockReturnValueOnce(slow.promise)
    .mockResolvedValueOnce({ source, events: [row('older', 10, { at: 1 })], next: null })
    .mockResolvedValueOnce({ source, events: [], next: null })
  await renderArchive(0)
  await dom.click('.hi-open-archive')
  const view = dom.container.querySelector<HTMLElement>(archiveResults)!
  await scroll(90, view)
  const edit = (selector: string, value: string) => act(async () => {
    const input = dom.container.querySelector<HTMLInputElement>('.hi-archive-search ' + selector)!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await edit('[aria-label="Search saved messages"]', 'older')
  expect(archiveStatus()).toContain('Restore previous filters')
  expect(view.closest('[hidden]')).not.toBeNull()
  await act(async () => slow.resolve({ source, events: [row('late', 20, { at: 1 })], next: 20 }))
  expect(history).toHaveBeenCalledTimes(3)
  await dom.click(archiveAction)
  expect(archiveStatus()).toContain('8 checked')
  expect(view.closest('[hidden]')).toBeNull()
  expect(view.scrollTop).toBe(90)
  await dom.click(archiveAction)
  expect(history).toHaveBeenLastCalledWith(expect.objectContaining({ after: 1, beforeAt: 1000 }))
  expect(messages(archiveResults).at(-1)).toBe('message older')
  await edit('[aria-label="From sender"]', 'someone else')
  expect(view.closest('[hidden]')).not.toBeNull()
  await edit('[aria-label="From sender"]', '')
  expect(view.closest('[hidden]')).toBeNull()
  const year = new Date().getFullYear() - 1
  await edit('input[type=date]', year + '-01-01')
  expect(view.closest('[hidden]')).not.toBeNull()
  expect(history).toHaveBeenCalledTimes(4)
  await dom.click('.hi-archive-search button[type=submit]')
  expect(history.mock.calls.at(-1)?.[0].range?.from).toBe(new Date(year, 0, 1).getTime())
  expect(history.mock.calls.at(-1)?.[0].after).toBeUndefined()
})

it.each(['chat', 'thread'])('lets only the in-flight %s search page finish after hiding the reader', async mode => {
  const slow = Promise.withResolvers<UserContextResultMap['context.history']>()
  const reply = row('reply', 9, { parentId: 'absent' })
  history.mockResolvedValueOnce({ source, events: [reply], next: 9 }).mockReturnValueOnce(slow.promise)
  const render = (hidden: boolean) => dom.render(<MessageTimeline item={item} hidden={hidden} collected={false} />)
  await render(false)
  if (mode === 'thread') {
    await dom.click('.hi-quote')
    await dom.click('.hi-thread .hi-earlier')
  } else {
    await write('absent')
    await searchKey('Enter')
  }
  await render(true)
  await act(async () => slow.resolve({ source, events: [row('other', 8)], next: 8 }))
  await render(false)
  expect(history).toHaveBeenCalledTimes(2)
  history.mockResolvedValueOnce({ source, events: [row('absent', 7)], next: null })
  await dom.click(mode === 'thread' ? '.hi-thread .hi-earlier' : '[aria-label="Search earlier messages"]')
  expect(history).toHaveBeenLastCalledWith(expect.objectContaining({ after: 8, beforeAt: 8000 }))
  expect(messages(mode === 'thread' ? '.hi-thread' : '.hi-log')).toContain('message absent')
})

const topicButton = '.hi-context-reader .hi-topic-lookup button'
const topicReads = () => history.mock.calls.flatMap(([input]) => input.topicId ? [input.after] : [])

it.each(['same', 'retained', 'replaced'] as const)('checks the original before restoring a thread displaced to chat page two (%s)', async version => {
  const { scroll } = laidOutLog()
  const chat = deferred<UserContextResultMap['context.history']>()
  const check = deferred<UserContextResultMap['context.history']>()
  const reply = (id: number) => row('reply-' + id, id, { threadId: 'opaque' })
  const replies = (end: number) => Array.from({ length: 20 }, (_, i) => reply(end - i))
  let updated = false
  history.mockImplementation(async request => {
    if (request.topicId) {
      if (updated && request.after === undefined) return check.promise
      const events = replies((request.after ?? 61) - 1)
      return { source, events, next: events.at(-1)!.sequence === 1 ? null : events.at(-1)!.sequence }
    }
    if (request.after !== undefined) return chat.promise
    const events = Array.from({ length: 20 }, (_, i) => {
      const id = (updated ? 80 : 79) - i
      return id === 60 ? reply(id) : row('chat-' + id, id)
    })
    return { source, events, next: events.at(-1)!.sequence }
  })
  const render = () => dom.render(<MessageTimeline item={detailed} liveKey={updated ? 1 : 0} collected={false} />)
  await render()
  await dom.click('.hi-open-thread')
  await dom.click('.hi-topic-lookup button')
  await scroll(85, thread()!.querySelector<HTMLElement>('.hi-thread-log')!)
  updated = true
  await render()
  expect(history.mock.calls.at(-1)?.[0]).toMatchObject({ after: 61, beforeAt: 61000 })
  expect(thread()).toBeNull()
  expect(topicReads()).toEqual([undefined, 41])
  const events = replies(60)
  if (version === 'retained') events[0] = { ...reply(60), retained: 'metadata', text: '' }
  if (version === 'replaced') events[0] = { ...reply(60), sequence: 81, text: 'New version' }
  await act(async () => chat.resolve({ source, events, next: 41 }))
  if (version !== 'same') {
    expect(messages('.hi-thread')).not.toContain('message reply-21')
    expect(messages('.hi-thread')).not.toContain('message reply-60')
    await act(async () => check.resolve({ source, events, next: null }))
    expect(topicReads()).toEqual([undefined, 41, undefined])
    expect(messages('.hi-thread')).not.toContain('message reply-21')
    return
  }
  expect(messages('.hi-thread')).toHaveLength(40)
  await act(async () => check.resolve({ source, events: replies(60), next: 41 }))
  expect(topicReads()).toEqual([undefined, 41, undefined, 41])
  expect(thread()?.querySelector('[data-message-id="reply-23"]')?.getBoundingClientRect().top).toBe(-5)
  await dom.click('.hi-topic-lookup button')
  expect(history.mock.calls.at(-1)?.[0]).toMatchObject({ topicId: 'opaque', after: 21, beforeAt: 21000 })
  expect(history.mock.calls.filter(([input]) => !input.topicId).map(([input]) => input.after)).toEqual([undefined, undefined, 61])
})

async function openLocatedTopic(newReplies = 0) {
  const reply = (id: number) => row('reply-' + id, id, { threadId: 'opaque' })
  let changed = false
  history.mockImplementation(async request => {
    if (!request.topicId) {
      if (request.anchor === undefined) return { source, events: [reply(60)], next: null }
      const events = [reply(60), row('neighbor', 200, { at: 59500 })]
      if (changed) events.unshift(newReplies ? reply(61) : row('unrelated', 62))
      return { source, events, next: 200 }
    }
    const end = request.beforeAt === undefined ? 60 + (changed ? newReplies : 0) : request.beforeAt / 1000 - 1
    const events = Array.from({ length: Math.min(20, end) }, (_, offset) => reply(end - offset))
    const tail = events.at(-1)!
    if (changed && !newReplies && end > 20) {
      tail.sequence += 100
      tail.text = 'edited ' + tail.id
    }
    return { source, events, next: end > 20 ? tail.sequence : null }
  })
  const render = (liveKey: number, hidden = false) => dom.render(
    <MessageTimeline item={detailed} liveKey={liveKey} collected={false} hidden={hidden} />)
  await render(0)
  await dom.click('.hi-open-archive')
  await dom.click('.hi-archive-results .hi-show-chat')
  await dom.click('.hi-context-reader .hi-open-thread')
  await dom.click(topicButton)
  expect(topicReads()).toEqual([undefined, 41])
  expect(messages('.hi-thread')).toHaveLength(40)
  changed = true
  return render
}

it('seeks a displaced reply with the thread cursor and restores its offset without paging chat', async () => {
  const { scroll } = laidOutLog()
  const render = await openLocatedTopic(1)
  const view = thread()!.querySelector<HTMLElement>('.hi-thread-log')!
  await scroll(5, view)
  await render(1)
  expect(topicReads()).toEqual([undefined, 41, undefined, 42, 22])
  expect(history.mock.calls.at(-1)?.[0]).toMatchObject({ topicId: 'opaque', after: 22, beforeAt: 22000 })
  expect(view.querySelector('[data-message-id="reply-21"]')?.getBoundingClientRect().top).toBe(-5)
  expect(history.mock.calls.some(([input]) => !input.topicId && input.after !== undefined)).toBe(false)
  await dom.click(topicButton)
  expect(history.mock.calls.at(-1)?.[0]).toMatchObject({ topicId: 'opaque', after: 2, beforeAt: 2000 })
})

it('stops at three extra thread pages and leaves the remaining cursor for the reader', async () => {
  const { scroll } = laidOutLog()
  const render = await openLocatedTopic(61)
  await scroll(5, thread()!.querySelector<HTMLElement>('.hi-thread-log')!)
  await render(1)
  await render(1)
  expect(topicReads()).toEqual([undefined, 41, undefined, 102, 82, 62, 42])
  expect(thread()?.textContent).toContain('Load earlier thread messages to continue')
  await dom.click(topicButton)
  expect(history.mock.calls.at(-1)?.[0]).toMatchObject({ topicId: 'opaque', after: 22, beforeAt: 22000 })
  expect(thread()?.textContent).not.toContain('Load earlier thread messages to continue')
  expect(history.mock.calls.some(([input]) => !input.topicId && input.after !== undefined)).toBe(false)
})

it('rechecks a located thread to its opened depth with fresh objects and cursors without scanning chat', async () => {
  const { scroll } = laidOutLog()
  const render = await openLocatedTopic()
  const view = thread()!.querySelector<HTMLElement>('.hi-thread-log')!
  await scroll(85, view)
  await render(1)
  await render(1)
  expect(messages('.hi-context-reader .hi-log')).toContain('message unrelated')
  expect(thread()?.querySelector('.hi-thread-log')).toBe(view)
  expect(view.scrollTop).toBe(85)
  expect(messages('.hi-thread')).toHaveLength(40)
  expect(messages('.hi-thread')[0]).toBe('edited reply-21')
  expect(topicReads()).toEqual([undefined, 41, undefined, 141])
  await dom.click(topicButton)
  expect(history.mock.calls.at(-1)?.[0]).toMatchObject({ source, topicId: 'opaque', after: 121, beforeAt: 21000 })
  expect(messages('.hi-thread')).toHaveLength(60)
  expect(history.mock.calls.some(([input]) => !input.topicId && input.after !== undefined)).toBe(false)
})

it('reopens the full indexed thread in the same chat and continues at its third page', async () => {
  await openLocatedTopic()
  await dom.click('.hi-thread [aria-label="Back to messages"]')
  await dom.click('.hi-context-reader .hi-open-thread')
  expect(messages('.hi-thread')).toHaveLength(40)
  expect(topicReads()).toEqual([undefined, 41, undefined, 141])
  await dom.click(topicButton)
  expect(history.mock.calls.at(-1)?.[0]).toMatchObject({ topicId: 'opaque', after: 121, beforeAt: 21000 })
  expect(messages('.hi-thread')).toHaveLength(60)
})

it('honors an earlier thread page overtaken by a chat update and ignores its late response', async () => {
  const render = await openLocatedTopic()
  const pending = deferred<UserContextResultMap['context.history']>()
  history.mockReturnValueOnce(pending.promise)
  await dom.click(topicButton)
  await render(1)
  expect(topicReads()).toEqual([undefined, 41, 21, undefined, 141, 121])
  expect(messages('.hi-thread')).toHaveLength(60)
  await act(async () => pending.resolve({ source, events: [row('stale', 17, { threadId: 'opaque' })], next: null }))
  expect(messages('.hi-thread')).toHaveLength(60)
  expect(messages('.hi-thread')).not.toContain('message stale')
})

it('keeps the complete thread through a failed check and retries a failed earlier page separately', async () => {
  const render = await openLocatedTopic()
  history.mockRejectedValueOnce(Error('Earlier page unavailable'))
  await dom.click(topicButton)
  expect(thread()?.textContent).toContain('Earlier page unavailable')
  const read = history.getMockImplementation()!
  history.mockImplementationOnce(read).mockImplementationOnce(read).mockRejectedValueOnce(Error('Check interrupted'))
  await render(1)
  expect(thread()?.textContent).toContain('Check interrupted')
  expect(messages('.hi-thread')).toHaveLength(40)
  expect(messages('.hi-thread')).toContain('message reply-41')
  await dom.click(topicButton)
  expect(thread()?.textContent).toContain('Earlier page unavailable')
  expect(messages('.hi-thread')).toContain('edited reply-21')
  await dom.click(topicButton)
  expect(thread()?.querySelector('[role=alert]')).toBeNull()
  expect(messages('.hi-thread')).toHaveLength(60)
  expect(topicReads()).toEqual([undefined, 41, 21, undefined, 141, undefined, 141, 121])
})

it('stops an unfinished topic check while hidden and reconciles once on return', async () => {
  const render = await openLocatedTopic()
  const pending = deferred<UserContextResultMap['context.history']>()
  const read = history.getMockImplementation()!
  history.mockImplementationOnce(read).mockReturnValueOnce(pending.promise)
  await render(1)
  await render(1, true)
  const first = await read({ source, topicId: 'opaque', recent: true, order: 'sent', bodies: true, limit: 20 })
  await act(async () => pending.resolve(first))
  expect(topicReads()).toEqual([undefined, 41, undefined])
  await render(1)
  expect(topicReads()).toEqual([undefined, 41, undefined, undefined, 141])
  expect(messages('.hi-thread')[0]).toBe('edited reply-21')
})

it('keeps the located thread mounted and reconciles only collection progress shown to the reader', async () => {
  const events = [row('reply', 9, { parentId: 'original' }), row('original', 8)]
  history.mockImplementation(async () => ({ source, events: [...events], next: null }))
  const render = (n: number, collecting = true) => dom.render(<MessageTimeline item={{ ...item, revision: 'step' + n }}
    collected={!collecting} collecting={collecting} readingRevision={collecting ? 'step1' : undefined} />)
  await render(1)
  await dom.click('.hi-open-archive')
  await dom.click('.hi-archive-results .hi-show-chat')
  await dom.click('.hi-context-reader .hi-quote')
  const topic = thread()
  expect(topic).not.toBeNull()
  for (let n = 2; n <= 25; ++n) await render(n)
  expect(history).toHaveBeenCalledTimes(3)
  await render(26, false)
  expect(history.mock.calls.map(([request]) => request.anchor)).toEqual([undefined, undefined, 9, 9])
  expect(thread()).toBe(topic)
  expect(messages('.hi-context-reader .hi-thread')).toContain('message original')
})

it('retries a temporary location failure but retires an invalid version and checks the original results', async () => {
  const page = { source, events: [row('original', 9)], next: null }
  history.mockResolvedValueOnce(page).mockResolvedValueOnce(page).mockResolvedValueOnce(page)
    .mockRejectedValueOnce(Error('Connection interrupted'))
    .mockRejectedValueOnce(Object.assign(Error('No longer current'), { code: 'INVALID_CONTROL_REQUEST' }))
    .mockResolvedValueOnce({ source, events: [row('replacement', 10)], next: null })
  await renderArchive(0)
  await dom.click('.hi-open-archive')
  await dom.click('.hi-archive-results .hi-show-chat')
  await renderArchive(1)
  expect(messages('.hi-context-reader')).toContain('message original')
  await dom.click('.hi-context-reader [role=alert] button')
  expect(messages('.hi-context-reader')).toEqual([])
  expect(dom.container.querySelector('.hi-context-reader')?.textContent).toContain('Refresh saved results')
  await dom.click('.hi-context-reader .hi-search-summary button')
  expect(messages(archiveResults)).toEqual(['message replacement'])
  expect(history.mock.calls.map(([request]) => request.anchor)).toEqual([undefined, undefined, 9, 9, 9, undefined])
})

it.each(['CONTROL_PROTOCOL_ERROR', 'UNKNOWN_READ_FAILURE'])('retains verified results and the exact location on %s until the Host refuses the read', async code => {
  const page = { source, events: [row('original', 9)], next: null }
  const interrupted = Object.assign(Error('Read interrupted'), { code })
  const denied = Object.assign(Error('Access denied'), { code: 'CONTROL_PERMISSION_DENIED' })
  history.mockResolvedValueOnce(page).mockResolvedValueOnce(page)
    .mockRejectedValueOnce(interrupted).mockResolvedValueOnce(page)
  await renderArchive(0)
  await dom.click('.hi-open-archive')
  await renderArchive(1)
  expect(archiveStatus()).toContain('Retry check')
  expect(messages(archiveResults)).toEqual(['message original'])
  await dom.click(archiveAction)
  expect(archiveStatus()).toContain('End of saved history')

  history.mockResolvedValueOnce(page).mockRejectedValueOnce(interrupted)
    .mockResolvedValueOnce({ ...page, events: [...page.events, row('older', 8)] })
  await dom.click('.hi-archive-results .hi-show-chat')
  await renderArchive(2)
  expect(messages('.hi-context-reader')).toEqual(['message original'])
  expect(dom.container.querySelector('.hi-context-reader [role=alert]')?.textContent).toContain('Read interrupted')
  await dom.click('.hi-context-reader [role=alert] button')
  expect(messages('.hi-context-reader')).toEqual(['message older', 'message original'])

  history.mockRejectedValueOnce(denied).mockRejectedValueOnce(denied)
  await renderArchive(3)
  expect(messages('.hi-context-reader')).toEqual([])
  await dom.click('.hi-context-reader .hi-search-summary button')
  expect(archiveStatus()).toContain('Access denied')
  expect(messages(archiveResults)).toEqual([])
  expect(history.mock.calls.map(([request]) => request.anchor)).toEqual([undefined, undefined, undefined, undefined, 9, 9, 9, 9, undefined])
})

it('keeps the same anchor on a previous Host and stops offering unsupported newer pages', async () => {
  const anchor = {id:'25',sequence:25}
  const earlier = {source,events:[row('25',25)],next:25}
  history.mockImplementation(async input => {
    if (input.checkpoint || input.newer) throw Object.assign(Error('Unsupported field'), {code:'INVALID_CONTROL_REQUEST'})
    return earlier
  })
  const render = (liveKey:number) => dom.render(<LocatedMessages anchor={anchor} item={item}
    collected={false} back={vi.fn()} liveKey={liveKey}/>)
  await render(0)
  await render(1)
  expect(history.mock.calls.map(([{anchor,newer,checkpoint}])=>[anchor,newer,checkpoint])).toEqual([
    [25,true,true],[25,true,undefined],[25,undefined,undefined],[25,undefined,undefined]])
  expect(messages()).toEqual(['message 25'])
  expect(dom.container.querySelector('.hi-newer')).toBeNull()
  expect(dom.container.querySelector('.hi-earlier')).not.toBeNull()
})

it('lets the same result open after a rejected location and a temporary check failure', async () => {
  const page = { source, events: [row('original', 9)], next: null }
  history.mockResolvedValueOnce(page).mockResolvedValueOnce(page)
    .mockRejectedValueOnce(Object.assign(Error('Unsupported checkpoint'), { code: 'INVALID_CONTROL_REQUEST' }))
    .mockRejectedValueOnce(Object.assign(Error('Unsupported field'), { code: 'INVALID_CONTROL_REQUEST' }))
    .mockRejectedValueOnce(Object.assign(Error('Unsupported location'), { code: 'INVALID_CONTROL_REQUEST' }))
    .mockRejectedValueOnce(Error('Check interrupted')).mockResolvedValue(page)
  await renderArchive(0)
  await dom.click('.hi-open-archive')
  await dom.click('.hi-archive-results .hi-show-chat')
  await dom.click('.hi-context-reader .hi-search-summary button')
  expect(archiveStatus()).toContain('Check interrupted')
  expect(messages(archiveResults)).toEqual(['message original'])
  await dom.click(archiveAction)
  await dom.click('.hi-archive-results .hi-show-chat')
  expect(messages('.hi-context-reader')).toEqual(['message original'])
  expect(history.mock.calls.map(([request]) => request.anchor)).toEqual([undefined, undefined, 9, 9, 9, undefined, undefined, 9])
})

it('lands on the requested thread preview once and leaves a later reader scroll alone', async () => {
  const { scroll } = laidOutLog()
  const events = Array.from({ length: 17 }, (_, i) => row('reply-' + (18 - i), 18 - i, { threadId: root, parentId: root }))
  history.mockResolvedValue({ source, next: null, events: [...events, row(root, 1, { threadId:root })] })
  const render = (liveKey:number) => dom.render(<MessageTimeline item={item} collected={false} liveKey={liveKey} />)
  await render(0)
  const preview = '.hi-log .conversation-thread-preview__reply'
  await dom.click(preview)
  const view = thread()!.querySelector<HTMLElement>('.hi-thread-log')!
  const selected = view.querySelector<HTMLElement>('[data-selected=true]')!
  expect(selected.getAttribute('data-message-id')).toBe('reply-14')
  expect(selected.getBoundingClientRect().top).toBeGreaterThanOrEqual(0)
  expect(selected.getBoundingClientRect().bottom).toBeLessThanOrEqual(view.clientHeight)
  await scroll(45, view)
  await render(1)
  expect(view.scrollTop).toBe(45)
  await dom.click(preview)
  expect(selected.getBoundingClientRect().bottom).toBeLessThanOrEqual(view.clientHeight)
  await dom.click('.hi-log .hi-open-thread')
  expect(thread()!.querySelector<HTMLElement>('.hi-thread-log')!.scrollTop).toBe(0)
})

it('keeps the matched tail visible when opening a truncated History result in chat', async () => {
  const preview = row('tail', 9, { text: '完整', truncated: true })
  history.mockResolvedValue({ source, events: [preview], next: null })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await dom.click('.hi-open-archive')
  const term = dom.container.querySelector<HTMLInputElement>('[aria-label="Search saved messages"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(term,'文字')
    term.dispatchEvent(new Event('input',{bubbles:true}))
  })
  await dom.click('.hi-archive-search button[type=submit]')
  expect(dom.container.querySelector('.hi-archive-results mark')?.textContent).toBe('文字')
  await dom.click('.hi-archive-results .hi-show-chat')
  expect(dom.container.querySelector('.hi-context-reader .log-turn__text')?.textContent).toContain('完整文字')
  expect(dom.container.querySelector('.hi-context-reader mark')?.textContent).toBe('文字')
  expect(methods.every(method => method === 'context.history' || method === 'context.item')).toBe(true)
})
