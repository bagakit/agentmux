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
  expect(messages()).toEqual(['Deleted message', '可读文件说明'])
  expect(dom.container.textContent).toContain('Message text unavailable')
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
  expect(history).toHaveBeenCalledWith({ source: chat, recent: true, bodies: true, limit: 20 })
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
  expect(dom.container.textContent).toContain('1 message loaded')
  await dom.click('.hi-earlier')
  expect(messages()).toEqual(['message older'])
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
  expect(dom.container.textContent).toContain('Message text unavailable')
  expect(reviewButton()).toBeUndefined()
  await dom.click('.hi-log button[aria-expanded="false"]')
  expect(dom.container.querySelector('.hi-log bdi')?.textContent).toBe('reader')
})

it('offers review of an unfinished page instead of promising a new date range', async () => {
  const onImport = vi.fn()
  history.mockResolvedValue({ source, events: [row('partial', 1, details)], next: null })
  await dom.render(<MessageTimeline item={{ ...metadata, coverage: 'partial' }} collected={false} onImport={onImport} />)
  expect(reviewButton()).toBeUndefined()
  expect(dom.container.textContent).toContain('Review pending import')
  expect(onImport).not.toHaveBeenCalled()
})

it('explains missing bodies once when full collection failed, preserving the exact local records for review', async () => {
  history.mockResolvedValue({ source, next: null, events: [
    row('one', 1, details), row('two', 2, details), row('three', 3, { ...details, updatedAt: 4500 })
  ] })
  await dom.render(<MessageTimeline item={{ ...item, issue: 'Unconfirmed page' }} collected={false} />)
  expect(dom.container.textContent).toContain('Message text unavailable')
  expect(dom.container.textContent).toContain('3 messages loaded')
  expect(dom.container.textContent).not.toContain('Details only')
  expect(dom.container.querySelector('.hi-log [role="article"]')).toBeNull()
  expect(dom.container.querySelectorAll('.hi-log button')).toHaveLength(1)
  await dom.click('.hi-log button[aria-expanded="false"]')
  expect(dom.container.querySelectorAll('.hi-log [role="article"] time')).toHaveLength(3)
  expect(dom.container.textContent).toContain('Edited')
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
  expect(dom.container.querySelector('bdi[title="reader"]')?.textContent).toBe(senderName)
  expect(dom.container.querySelectorAll('.hi-message[data-message-continuation="true"]')).toHaveLength(1)
  await write('最后一句')
  expect(messages()).toEqual([text])
  await write(senderName)
  expect(messages()).toHaveLength(5)
  expect(dom.container.querySelector('.hi-message[data-message-continuation="true"]')).toBeNull()
  await dom.click('.hi-open-thread')
  expect(thread()?.querySelector('bdi[title="reader"]')?.textContent).toBe(senderName)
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

it('drops a late attachment result when its message is no longer open', async () => {
  const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  let finish!: (value: UserContextResultMap['context.resource']) => void
  resource.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  history.mockResolvedValue({ source, next: null, events: [
    row('old', 7, { kind: 'file', text: '附件', resources: ['a'], parts: [{ kind: 'file', resourceId: 'a', name: 'a.pdf' }] })
  ] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await dom.click('[aria-label="Save a.pdf"]')
  await write('absent')
  await act(async () => finish({ source, sequence: 7, resourceId: 'a', mimeType: 'application/octet-stream', base64: 'QWJj' }))
  expect(save).not.toHaveBeenCalled()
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
  expect(history).toHaveBeenLastCalledWith({ source, recent: true, bodies: true, limit: 20, after: 41 })
  expect(messages('.hi-thread')).toEqual(['message previous', 'message latest'])
  expect(thread()?.textContent).not.toContain('No replies')
  await dom.click('.hi-log .hi-earlier')
  expect(history).toHaveBeenLastCalledWith({ source, recent: true, bodies: true, limit: 20, after: 40 })
  expect(messages('.hi-thread')).toEqual(['message ' + root, 'message previous', 'message latest'])
  expect(thread()?.querySelector('.hi-earlier')).toBeNull()
  expect(messages()).toHaveLength(63)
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
