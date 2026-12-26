// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { HumanSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import type { DesktopContextMethod } from '../src/shared/contracts'
import { HumanContextSurface } from '../src/renderer/src/components/human-context/HumanContextSurface'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM } from './helpers/composer-dom-fixture'
import { deferred } from './helpers/deferred'

const dom = composerDOM()
type Page = UserContextResultMap['context.search']
type History = UserContextResultMap['context.history']
const first = { adapterId: 'slack', accountId: 'team-a', channelId: 'launch' }
const second = { ...first, accountId: 'team-b' }
const saved: HumanSource = { source: first, displayName: 'Design', revision: 'original', enabled: true,
  canReadRichHistory: 'detailed', canPreviewImages: true, retention: 'full', coverage: 'unknown',
  issue: null, collectedAt: null, more: false, range: null }
const elsewhere = { ...saved, source: second }
const year = new Date().getFullYear() - 1
const at = new Date(year, 3, 7, 12).getTime()
const cursor = { at, sequence: 18, revision: 'a'.repeat(64) }
const hit: Page['items'][number] = {
  ref: { source: second, sequence: 17 }, version: 'b'.repeat(64), at, senderId: 'artist', senderName: '林晓', displayName: 'Design',
  kind: 'post', field: 'body', snippet: '📎 海报与海报', start: 3, length: 2, mediaCount: 2
}
const other = { ...hit, ref: { source: first, sequence: 16 }, field: 'link' as const, snippet: 'local/海报', start: 6 }
const result: Page = { items: [hit], checked: 7, sourceCount: 2, next: null }
const message: History['events'][number] = { id: 'post', sequence: 17, at, text: '海报原文', kind: 'post',
  senderId: 'artist', senderName: '林晓', truncated: false }
const methods: DesktopContextMethod[] = []
const directory = vi.fn<(input: UserContextParamsMap['context.sources']) => Promise<UserContextResultMap['context.sources']>>()
const history = vi.fn<(input: UserContextParamsMap['context.history']) => Promise<History>>()
const search = vi.fn<(input: UserContextParamsMap['context.search']) => Promise<Page>>()
const item = vi.fn<(input: UserContextParamsMap['context.item']) => Promise<UserContextResultMap['context.item']>>()
const resource = vi.fn<(input: UserContextParamsMap['context.resource']) => Promise<UserContextResultMap['context.resource']>>()

const region = () => dom.container.querySelector<HTMLElement>('[aria-label="Search all saved chats"]')!
const results = () => region().querySelector<HTMLElement>('[aria-label="Message search results"]')!
const status = () => region().querySelector('[role=status]')!.textContent
const matches = () => [...results().querySelectorAll('button')]
const input = (label: string) => dom.container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
const keywords = 'Search messages in all saved chats'
const submit = () => dom.click('.hi-across-panel button[type=submit]')

async function type(label: string, value: string) {
  const field = input(label)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function select(label: string, option: string) {
  const field = dom.container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!
  const choice = [...field.options].find(entry => entry.textContent!.includes(option))
  expect(choice).toBeDefined()
  await act(async () => {
    field.value = choice!.value
    field.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function click(text: string) {
  const button = [...dom.container.querySelectorAll('button')].find(row => row.textContent === text)
  expect(button, text).toBeDefined()
  await act(async () => button!.click())
}

async function openSearch() {
  await dom.render(<HumanContextSurface />)
  await click('Search all saved messages')
  await type(keywords, '海报')
}

beforeEach(() => {
  useAppStore.setState({ mainSurface: 'human-context' })
  methods.length = 0
  directory.mockReset().mockImplementation(async ({ source }) => source
    ? { sources: [elsewhere], next: null } : { sources: [saved], next: first })
  history.mockReset().mockImplementation(async ({ source }) => ({ source, next: null, events: [message] }))
  item.mockReset()
  resource.mockReset()
  search.mockReset().mockResolvedValue(result)
  vi.spyOn(api.userContext, 'call').mockImplementation(async <Method extends DesktopContextMethod,>(
    method: Method, input: UserContextParamsMap[Method]
  ) => {
    methods.push(method)
    if (method === 'context.sources') return await directory(input as UserContextParamsMap['context.sources']) as UserContextResultMap[Method]
    if (method === 'context.search') return await search(input as UserContextParamsMap['context.search']) as UserContextResultMap[Method]
    if (method === 'context.history') return await history(input as UserContextParamsMap['context.history']) as UserContextResultMap[Method]
    if (method === 'context.item') return await item(input as UserContextParamsMap['context.item']) as UserContextResultMap[Method]
    if (method === 'context.resource') return await resource(input as UserContextParamsMap['context.resource']) as UserContextResultMap[Method]
    throw Error('Unexpected operation ' + method)
  })
})

it('keeps the directory and chat local until explicit search and sends exact sources and inclusive local dates', async () => {
  directory.mockResolvedValue({ sources: [saved, elsewhere], next: null })
  search.mockResolvedValue({ ...result, items: [hit, other] })
  await dom.render(<HumanContextSurface />)
  await type('Search saved conversations', 'Design')
  await dom.click('.hi-row')
  await type('Search loaded messages', ' 海报 ')
  expect(dom.container.querySelector('.hi-log mark')?.textContent).toBe('海报')
  const scope = dom.container.querySelector('select[aria-label="Message search scope"]')
  await select('Message search scope', 'All saved chats')
  expect(input(keywords).value).toBe(' 海报 ')
  await click('Filters')
  await type('From sender', ' 林晓 ')
  await select('Filter by conversation', 'team-b')
  await select('Filter by conversation', 'team-a')
  await select('Content type', 'Images')
  await type('From date', year + '-04-07')
  await type('To date', year + '-04-07')
  await dom.press('Enter', { isComposing: true }, input(keywords))
  expect(methods).toEqual(['context.sources', 'context.history'])
  await dom.press('Enter', {}, input(keywords))
  expect(search.mock.calls).toEqual([[{
    sources: [second, first], sender: '林晓', text: '海报', media: 'image',
    range: { from: new Date(year, 3, 7).getTime(), to: new Date(year, 3, 8).getTime() }
  }]])
  expect(matches().map(row => row.querySelector('mark')?.textContent)).toEqual(['海报', '海报'])
  expect(matches()[0]?.querySelectorAll('mark')).toHaveLength(1)
  expect(matches()[0]?.textContent).toContain('📎 海报与海报')
  expect(matches()[0]?.querySelector('mark')?.previousSibling?.textContent).toBe('📎 ')
  expect(matches()[0]?.textContent).toContain('林晓')
  expect(matches()[0]?.textContent).toContain('team-b')
  expect(matches()[0]?.textContent).toContain('2 attachments')
  expect(matches()[0]?.querySelector('time')?.title).toBe(new Date(at).toLocaleString())
  expect(matches()[1]?.textContent).toContain('team-a')
  expect(matches()[1]?.textContent).toContain('Link')
  await dom.press('Escape', {}, input(keywords))
  expect(region()).toBeNull()
  expect(document.activeElement).toBe(scope)
  expect(input('Search loaded messages').value).toBe(' 海报 ')
  expect(input('Search saved conversations').value).toBe('Design')
  expect(methods).toEqual(['context.sources', 'context.history', 'context.search'])
})

it('walks only one bounded search page per action, stops in flight and retries at the last confirmed position', async () => {
  const pending = deferred<Page>()
  search.mockResolvedValueOnce({ ...result, items: [], checked: 100, next: cursor })
    .mockReturnValueOnce(pending.promise).mockRejectedValueOnce(Error('Read interrupted')).mockResolvedValueOnce(result)
  await openSearch()
  expect(methods).toEqual(['context.sources'])
  await submit()
  expect(search.mock.calls).toEqual([[{ sources: 'all', text: '海报' }]])
  expect(status()).toContain('100 checked · 2 chats')
  expect(status()).toContain('More to check')
  expect(results().textContent).toContain('No matches yet')
  expect(region().textContent).not.toContain('End of saved history')
  await click('Continue search')
  await click('Stop')
  await act(async () => pending.resolve(result))
  expect(status()).toContain('Stopped')
  expect(matches()).toHaveLength(0)
  await click('Continue search')
  expect(region().querySelector('[role=alert]')?.textContent).toContain('Read interrupted')
  await click('Retry')
  expect(status()).toContain('1 match · 107 checked · 2 chats · End of saved history')
  expect(search.mock.calls.slice(1)).toEqual(Array(3).fill([{ sources: 'all', text: '海报', cursor }]))
  expect(methods).toEqual(['context.sources', ...Array(4).fill('context.search')])
})

it('counts unverified records inside checked once across retries and never claims complete coverage', async () => {
  search.mockResolvedValueOnce({ ...result, items: [], checked: 100, skipped: 3, next: cursor })
    .mockRejectedValueOnce(Error('Interrupted'))
    .mockResolvedValueOnce({ ...result, items: [], skipped: 2 })
    .mockResolvedValueOnce({ ...result, skipped: 1 })
  await openSearch()
  await submit()
  expect(status()).toContain('100 checked · 3 could not be verified')
  expect(status()).toContain('More to check')
  await click('Continue search')
  await click('Retry')
  expect(status()).toContain('107 checked · 5 could not be verified')
  expect(status()).toContain('Partial results')
  expect(region().textContent).not.toMatch(/End of saved history|No saved messages match|Continue search/)
  await click('Refresh results')
  expect(status()).toContain('1 match · 7 checked · 1 could not be verified')
  expect(status()).not.toContain('End of saved history')
  await type(keywords, '新词')
  expect(status()).not.toContain('7 checked')
  await click('Restore previous search')
  expect(status()).toContain('7 checked')
})

it('stops the hidden archive before resolving previews and leaves an explicit continuation', async () => {
  const pending = deferred<History>()
  history.mockResolvedValueOnce({ source: first, next: null, events: [message] })
    .mockReturnValueOnce(pending.promise)
  await dom.render(<HumanContextSurface />)
  await dom.click('.hi-row')
  await dom.click('.hi-open-archive')
  await click('Search all saved messages')
  await act(async () => pending.resolve({ source: first, next: 17, events: [{ ...message, truncated: true }] }))
  expect(item).not.toHaveBeenCalled()
  await dom.click('.hi-across [aria-label="Back to chat"]')
  expect(history).toHaveBeenCalledTimes(2)
  expect(dom.container.querySelector('.hi-archive')?.textContent).toContain('Stopped')
  await dom.click('.hi-archive .hi-search-summary button')
  expect(history).toHaveBeenCalledTimes(3)
  expect(history.mock.calls[2]).toEqual(history.mock.calls[1])
})

it('stops the original chat scan when the rail opens global search', async () => {
  const pending = deferred<History>()
  history.mockResolvedValueOnce({ source: first, events: [message], next: 17 }).mockReturnValueOnce(pending.promise)
  await dom.render(<HumanContextSurface />)
  await dom.click('.hi-row')
  await type('Search loaded messages', 'missing')
  await dom.click('[aria-label="Search earlier messages"]')
  await click('Search all saved messages')
  await act(async () => pending.resolve({ source: first, next: 12, events: [{ ...message, id: 'older', sequence: 12 }] }))
  expect(history).toHaveBeenCalledTimes(2)
  await dom.click('.hi-across [aria-label="Back to chat"]')
  expect(input('Search loaded messages').value).toBe('missing')
  await dom.click('[aria-label="Search earlier messages"]')
  expect(history.mock.calls[2]?.[0].after).toBe(12)
})

it('narrows to an off-page source without reading the directory and never mixes changed filters with an old cursor', async () => {
  search.mockResolvedValueOnce({ ...result, next: { ...cursor, sequence: 17 } })
    .mockRejectedValueOnce(Error('Try later'))
    .mockResolvedValueOnce({ items: [], checked: 2, sourceCount: 1, next: null })
  await openSearch()
  await submit()
  await click('Filters')
  await select('Filter by conversation', 'team-b')
  await type('From date', year + '-04-08')
  await type('To date', year + '-04-07')
  await submit()
  expect(region().textContent).toContain('Choose an end date')
  expect(search).toHaveBeenCalledTimes(1)
  expect(region().textContent).not.toContain('Continue search')
  await type('From date', '')
  await type('To date', '')
  await submit()
  expect(status()).toContain('Previous results')
  expect(matches()).toHaveLength(1)
  expect(search).toHaveBeenLastCalledWith({ sources: [second], text: '海报' })
  await click('Retry')
  expect(results().textContent).toContain('No saved messages match')
  expect(status()).toContain('2 checked · 1 chat · End of saved history')
  expect(methods).toEqual(['context.sources', 'context.search', 'context.search', 'context.search'])
})

it('discards superseded and hidden requests without re-running a query when the surface returns', async () => {
  const old = deferred<Page>()
  const hidden = deferred<Page>()
  search.mockReturnValueOnce(old.promise).mockResolvedValueOnce(result).mockReturnValueOnce(hidden.promise)
  await openSearch()
  await type(keywords, '旧词')
  await submit()
  await type(keywords, '海报')
  await submit()
  await act(async () => old.resolve({ ...result, items: [other] }))
  expect(matches()[0]?.textContent).toContain('team-b')
  await submit()
  await act(async () => { useAppStore.setState({ mainSurface: 'workbench' }) })
  await act(async () => hidden.resolve({ ...result, items: [other] }))
  await act(async () => { useAppStore.setState({ mainSurface: 'human-context' }) })
  expect(matches()[0]?.textContent).toContain('team-b')
  expect(search).toHaveBeenCalledTimes(3)
  await dom.click('[aria-label="Back to conversations"]')
  await click('Search all saved messages')
  expect(input(keywords).value).toBe('')
  expect(matches()).toHaveLength(0)
  expect(search).toHaveBeenCalledTimes(3)
})

it('appends same-time hits, preserves the old page across rejected cursors and replaces it only after refresh succeeds', async () => {
  const next = { ...cursor, sequence: 17 }
  search.mockResolvedValueOnce({ ...result, next }).mockResolvedValueOnce({ ...result, items: [other], next: { ...next, sequence: 16 } })
    .mockRejectedValueOnce(Object.assign(Error('Saved versions changed'), { code: 'INVALID_CONTROL_REQUEST' }))
    .mockRejectedValueOnce(Error('Unavailable')).mockResolvedValueOnce({ ...result, items: [other] })
  await openSearch()
  await submit()
  await click('Continue search')
  expect(search).toHaveBeenLastCalledWith({ sources: 'all', text: '海报', cursor: next })
  expect(matches()).toHaveLength(2)
  expect(status()).toContain('14 checked')
  await click('Continue search')
  expect(status()).toContain('Refresh needed')
  expect(region().textContent).not.toContain('Continue search')
  expect(region().textContent).toContain('Saved versions changed')
  await click('Refresh results')
  expect(region().textContent).toContain('Unavailable')
  expect(region().textContent).not.toContain('Continue search')
  expect(status()).toContain('Refresh needed')
  expect(matches()).toHaveLength(2)
  await click('Retry')
  expect(search).toHaveBeenLastCalledWith({ sources: 'all', text: '海报' })
  expect(matches()).toHaveLength(1)
  expect(matches()[0]?.textContent).toContain('team-a')
  expect(status()).toContain('7 checked')
})

it.each(['body', 'link'] as const)('reveals only the located folded %s without filtering the chat or using the new draft', async field => {
  const term = field === 'body' ? '海报' : 'poster'
  const folded = { ...message, parts: [
    { kind: 'text', text: '计划', style: { role: 'title' }, disclosure: { expanded: false, size: 2 } },
    { kind: 'text', format: 'markdown', text: '海**报**' },
    { kind: 'link', text: '原图', href: 'https://example.org/poster' }
  ] } satisfies History['events'][number]
  search.mockResolvedValue({ ...result, items: [{ ...hit, field, snippet: term, start: 0, length: term.length }] })
  history.mockResolvedValue({ source: second, next: null, events: [folded, { ...folded, sequence: 15, id: 'other' }] })
  await openSearch()
  await type(keywords, term)
  await submit()
  await type(keywords, '草稿')
  await dom.click('.hi-hit')
  const log = region().querySelector('.hi-log')!
  expect(log.querySelectorAll('[role=article]')).toHaveLength(2)
  expect(log.querySelector('[data-selected=true] details[open] [role=link]')?.textContent).toBe('原图')
  expect(log.querySelector('[data-selected=false] details[open]')).toBeNull()
  if (field === 'body') expect([...log.querySelectorAll('mark')].map(mark => mark.textContent).join('')).toBe(term)
  expect(input('Search loaded messages').value).toBe('')
  expect(resource).not.toHaveBeenCalled()
  await click('Back to saved results')
  expect(input(keywords).value).toBe('草稿')
})

it.each([
  [first, 'CONTROL_PERMISSION_DENIED', true],
  [first, 'CONTROL_UNAVAILABLE', false],
  [second, 'CONTROL_PERMISSION_DENIED', false]
] as const)('shares attachment withdrawal only for the exact source and definitive refusal %o %s', async (source, code, retired) => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:original')
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  directory.mockResolvedValue({ sources: [saved, elsewhere].map(({ canPreviewImages: _, ...row }) => row), next: null })
  history.mockImplementation(async ({ source }) => ({ source, next: null, events: [
    { ...message, resources: ['photo'], parts: [{ kind: 'image', resourceId: 'photo', name: 'poster.png' }] }
  ] }))
  resource.mockResolvedValueOnce({ source: first, sequence: 17, resourceId: 'photo', mimeType: 'image/png', base64: 'QWJj' })
    .mockRejectedValueOnce(Object.assign(Error('Cannot read attachment'), { code }))
  search.mockResolvedValue({ ...result, items: [{ ...hit, ref: { source, sequence: 17 } }] })
  await dom.render(<HumanContextSurface />)
  await dom.click('.hi-row')
  await dom.click('.hi-room .hi-resource [aria-expanded]')
  expect(dom.container.querySelector('.hi-room .hi-resource img')).not.toBeNull()
  await click('Search all saved messages')
  await type(keywords, '海报')
  await submit()
  await dom.click('.hi-hit')
  expect(resource).toHaveBeenCalledTimes(1)
  await dom.click('.hi-across [aria-label="Save poster.png"]')
  expect(resource).toHaveBeenLastCalledWith({ source, sequence: 17, resourceId: 'photo' })
  await click('Back to saved results')
  await dom.click('.hi-across [aria-label="Back to chat"]')
  expect(!!dom.container.querySelector('.hi-room .hi-resource img')).toBe(!retired)
  expect(revoke.mock.calls.flat()).toEqual(retired ? ['blob:original'] : [])
})

it('opens an unloaded namesake at the exact version once, then restores the selected hit, scroll, filters and focus', async ({ onTestFinished }) => {
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly notify: (entries: { target: Element; isIntersecting: boolean }[]) => void) {}
    observe(target: Element) { this.notify([{ target, isIntersecting: true }]) }
    unobserve() {}
    disconnect() {}
  })
  onTestFinished(() => { vi.unstubAllGlobals() })
  const reply = { ...message, text: '海', truncated: true, parentId: 'parent', threadId: 'parent' }
  const parent = { ...message, id: 'parent', sequence: 15, text: '前一版' }
  const followup = { ...reply, id: 'approval', sequence: 20, text: '确认使用第二版', truncated: false }
  history.mockResolvedValueOnce({ source: second, next: null, events: [reply, parent] })
    .mockResolvedValueOnce({ source: second, next: null, events: [followup, reply, parent] })
  item.mockResolvedValue({ source: second, sequence: 17,
    event: { id: reply.id, senderId: hit.senderId, at, kind: hit.kind, text: '海报完整正文', parentId: 'parent', threadId: 'parent', resources: ['poster'] },
    parts: [{ kind: 'text', text: '海报完整正文' }, { kind: 'image', resourceId: 'poster', name: 'poster.png' }] })
  await openSearch()
  await click('Filters')
  await type('From sender', '林晓')
  await submit()
  const row = matches()[0]!
  results().scrollTop = 93
  await act(async () => { row.focus(); row.click() })
  expect(directory.mock.calls.map(([request]) => request.source)).toEqual([undefined, second])
  expect(history.mock.calls).toEqual([[{ source: second, anchor: 17, newer:true, checkpoint:true, expectedVersion: hit.version, order: 'sent', recent: true, bodies: true, rich: 'detailed', limit: 20 }]])
  expect(item.mock.calls).toEqual([[{ source: second, sequence: 17, expectedVersion: hit.version, rich: 'detailed' }]])
  expect(region().querySelector('.hi-context-reader')?.textContent).toContain('team-b')
  expect(region().querySelector('[data-selected=true] [role=article]')?.textContent).toContain('海报完整正文')
  expect(region().querySelector('[data-selected=true] .hi-resource')).not.toBeNull()
  expect(region().querySelector('.hi-log')?.textContent).toContain('前一版')
  await dom.click('.hi-context-reader .hi-quote')
  const thread = region().querySelector<HTMLElement>('[aria-label="Message thread"]')!
  expect(thread.textContent).toContain('前一版')
  expect(thread.textContent).toContain(followup.text)
  expect(history).toHaveBeenLastCalledWith({ source: second, topicId: 'parent', order: 'sent', recent: true, bodies: true, rich: 'detailed', limit: 20 })
  await dom.press('Escape', {}, thread)
  expect(region().querySelector('[aria-label="Message thread"]')).toBeNull()
  await click('Back to saved results')
  expect(document.activeElement).toBe(row)
  expect(results().scrollTop).toBe(93)
  expect(input(keywords).value).toBe('海报')
  expect(input('From sender').value).toBe('林晓')
  expect(methods).toEqual(['context.sources', 'context.search', 'context.sources', 'context.history', 'context.item', 'context.history'])
})

it.each<[string, History]>([
  ['wrong source', { source: first, next: null, events: [message] }],
  ['replacement', { source: second, next: null, events: [{ ...message, sequence: 19 }] }]
])('keeps the original result visible on %s and retries the same saved version', async (_, page) => {
  history.mockResolvedValueOnce(page)
  await openSearch()
  await submit()
  await act(async () => matches()[0]!.click())
  expect(region().querySelector('.hi-context-reader')).toBeNull()
  expect(region().querySelector('[role=alert]')?.textContent).toContain('Could not open this saved version')
  expect(matches()[0]?.textContent).toContain(hit.snippet)
  await click('Retry')
  expect(history.mock.calls.map(([request]) => [request.source, request.anchor])).toEqual([[second, 17], [second, 17]])
  expect(region().querySelector('.hi-context-reader')?.textContent).toContain(message.text)
  expect(search).toHaveBeenCalledTimes(1)
})

it('offers a fresh search for a confirmed withdrawal instead of retrying a retired version', async () => {
  history.mockResolvedValueOnce({ source: second, next: null, events: [{ ...message, deleted: true, text: '' }] })
  await openSearch()
  await submit()
  await dom.click('.hi-hit')
  expect(status()).toContain('Refresh needed')
  expect(region().textContent).not.toMatch(/Try again|Retry|End of saved history/)
  expect(matches()[0]?.textContent).toContain(hit.snippet)
  await click('Refresh results')
  expect(history).toHaveBeenCalledTimes(1)
  expect(search).toHaveBeenCalledTimes(2)
})

it('rechecks the visible namesake only and returns to the same expired hit when its original is gone', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  directory.mockResolvedValue({ sources: [saved, elsewhere], next: null })
  await dom.render(<HumanContextSurface />)
  await dom.click('.hi-row')
  await click('Search all saved messages')
  await type(keywords, '海报')
  await submit()
  await dom.click('.hi-hit')
  const notify = watch.mock.calls[0]![0]
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const changed = async (source: typeof first) => {
      for (let count = 0; count < 4; count++) notify({ kind: 'collection', source })
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    }
    await changed(first)
    expect(history).toHaveBeenCalledTimes(2)
    history.mockRejectedValueOnce(Error('Local read interrupted'))
    await changed(second)
    expect(region().querySelector('.hi-context-reader')?.textContent).toContain('Local read interrupted')
    expect(region().querySelector('.hi-log')?.textContent).toContain(message.text)
    history.mockResolvedValueOnce({ source: second, next: null, events: [{ ...message, truncated: true }] })
    item.mockResolvedValueOnce({ source: second, sequence: 17, event: { ...message, text: '海报完整正文' } })
    await dom.click('.hi-context-reader [role=alert] button')
    expect(region().querySelector('.hi-log')?.textContent).toContain('海报完整正文')
    history.mockRejectedValueOnce(Object.assign(Error('Original retired'), { code: 'INVALID_CONTROL_REQUEST' }))
    await changed(second)
    expect(history.mock.calls.slice(2).map(([request]) => [request.source, request.anchor])).toEqual(Array(3).fill([second, 17]))
    expect(region().querySelector('.hi-context-reader')).toBeNull()
    expect(status()).toContain('Refresh needed')
    expect(region().querySelector('[role=alert]')?.textContent).toMatch(/refresh/i)
    expect(region().textContent).not.toMatch(/End of saved history|Try again|Retry/)
    expect(document.activeElement).toBe(matches()[0])
    expect(input(keywords).value).toBe('海报')
    expect(search).toHaveBeenCalledTimes(1)
    await dom.click('.hi-across [aria-label="Back to chat"]')
    expect(history).toHaveBeenLastCalledWith(expect.objectContaining({ source: first }))
  } finally { vi.useRealTimers() }
})

it('rejects a replacement delivered by the thread even when the native message ID still matches', async () => {
  const original = { ...message, threadId: 'topic', parentId: 'root' }
  const newer = { ...message, id: 'next', sequence: 19, at: at + 1 }
  const root = { ...message, id: 'root', sequence: 15 }
  history.mockResolvedValueOnce({ source: second, next: null, events: [newer, original, root] })
    .mockResolvedValueOnce({ source: second, next: null, events: [{ ...original, sequence: 23, text: 'replacement' }] })
  await openSearch()
  await submit()
  await dom.click('.hi-hit')
  await dom.click('.hi-context-reader .hi-quote')
  expect(history.mock.calls[1]?.[0].topicId).toBe('topic')
  expect(region().textContent).not.toContain('replacement')
  expect(region().querySelector('.hi-context-reader')).toBeNull()
  expect(status()).toContain('Refresh needed')
  expect(matches()[0]?.textContent).toContain(hit.snippet)
  await click('Refresh results')
  expect(status()).toContain('End of saved history')
})

it('revalidates a located version on return without replaying the search', async () => {
  await openSearch()
  await submit()
  await dom.click('.hi-hit')
  await act(async () => { useAppStore.setState({ mainSurface: 'workbench' }) })
  expect(history).toHaveBeenCalledTimes(1)
  history.mockRejectedValueOnce(Object.assign(Error('Original retired'), { code: 'INVALID_CONTROL_REQUEST' }))
  await act(async () => { useAppStore.setState({ mainSurface: 'human-context' }) })
  expect(history.mock.calls.map(([request]) => request.anchor)).toEqual([17, 17])
  expect(status()).toContain('Refresh needed')
  expect(search).toHaveBeenCalledTimes(1)
})

it('refreshes an off-page source policy and retires its preview while keeping the chat', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:off-page')
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const photo = { ...message, resources: ['photo'], parts: [{ kind: 'image' as const, resourceId: 'photo', name: 'poster.png' }] }
  history.mockResolvedValue({ source: second, next: null, events: [photo] })
  resource.mockResolvedValue({ source: second, sequence: 17, resourceId: 'photo', mimeType: 'image/png', base64: 'QWJj' })
  await openSearch()
  await submit()
  await dom.click('.hi-hit')
  await dom.click('.hi-across .hi-resource [aria-expanded]')
  expect(region().querySelector('.hi-resource img')).not.toBeNull()
  directory.mockImplementation(async ({ source }) => source
    ? { sources: [{ ...elsewhere, revision: 'disabled', enabled: false }], next: null } : { sources: [saved], next: first })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const notify = watch.mock.calls[0]![0]
    notify({ kind: 'source', source: second })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(revoke).toHaveBeenCalledWith('blob:off-page')
    expect(region().querySelector('.hi-resource img')).toBeNull()
    expect(region().querySelector('.hi-context-reader')).not.toBeNull()
    expect(resource).toHaveBeenCalledTimes(1)
  } finally { vi.useRealTimers() }
})

it('does not point-read a truncated version when the recheck became hidden', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  await openSearch()
  await submit()
  await dom.click('.hi-hit')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const pending = deferred<History>()
    history.mockReturnValueOnce(pending.promise)
    watch.mock.calls[0]![0]({ kind: 'collection', source: second })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(history).toHaveBeenCalledTimes(2)
    await act(async () => { useAppStore.setState({ mainSurface: 'workbench' }) })
    await act(async () => pending.resolve({ source: second, next: null, events: [{ ...message, truncated: true }] }))
    expect(item).not.toHaveBeenCalled()
    expect(resource).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it('focuses the next page and restores a recycled hit at its measured offset after reflow', async () => {
  const height = 58
  let shift = 0
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.matches('.hi-archive-results') ? 232 : height
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(500)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return Number.parseFloat((this.firstElementChild as HTMLElement | null)?.style.height ?? '') || 0
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const row = this.closest<HTMLElement>('[data-index]')
    const view = row?.closest<HTMLElement>('.hi-archive-results')
    const top = row && view ? Number(row.dataset.index) * height - view.scrollTop + shift : 0
    return new DOMRect(0, top, 500, height)
  })
  async function scroll(top: number) {
    await act(async () => {
      results().scrollTop = top
      results().dispatchEvent(new Event('scroll'))
    })
  }
  for (let page = 0; page < 10; page++) {
    const items = Array.from({ length: 10 }, (_, index) => {
      const sequence = 100 - page * 10 - index
      return { ...hit, ref: { source: second, sequence }, snippet: '海报 ' + sequence, start: 0 }
    })
    search.mockResolvedValueOnce({ ...result, checked: 10, items, next: page < 9 ? { ...cursor, sequence: items.at(-1)!.ref.sequence } : null })
  }
  const pending = deferred<History>()
  history.mockReturnValueOnce(pending.promise)
  await openSearch()
  await submit()
  for (let page = 1; page < 10; page++) await click('Continue search')
  expect(document.activeElement?.closest('[data-index]')?.getAttribute('data-index')).toBe('90')
  await scroll(83 * height - 25)
  const original = results().querySelector<HTMLButtonElement>('[data-index="83"] button')!
  expect(original.textContent).toContain('海报 17')
  await act(async () => original.click())
  await scroll(0)
  expect(original.isConnected).toBe(false)
  await act(async () => pending.resolve({ source: second, next: null, events: [message] }))
  shift = 94
  await click('Back to saved results')
  const restored = results().querySelector<HTMLButtonElement>('[data-index="83"] button')!
  expect(document.activeElement).toBe(restored)
  expect(restored.getBoundingClientRect().top).toBe(25)
  expect(matches().length).toBeLessThan(40)
  expect(search).toHaveBeenCalledTimes(10)
  expect(history).toHaveBeenCalledTimes(1)
})

it('retains a saved hit and its original when the sent time exceeds the calendar range', async () => {
  const at = Number.MAX_SAFE_INTEGER
  search.mockResolvedValue({ ...result, items: [{ ...hit, at }] })
  history.mockResolvedValue({ source: second, next: null, events: [{ ...message, at }] })
  await openSearch()
  await submit()
  expect(matches()[0]!.textContent).toContain('Time unknown')
  await act(async () => matches()[0]!.click())
  expect(region().querySelector('.hi-context-reader')?.textContent).toContain('Time unknown')
  expect(region().querySelector('[data-selected=true]')?.textContent).toContain(message.text)
})

it('never opens a mismatched full message or follows a cancelled lookup into history', async () => {
  const lookup = deferred<UserContextResultMap['context.sources']>()
  directory.mockResolvedValueOnce({ sources: [saved], next: null }).mockReturnValueOnce(lookup.promise)
  history.mockResolvedValue({ source: second, next: null, events: [{ ...message, truncated: true }] })
  item.mockResolvedValue({ source: second, sequence: 19, event: { ...message, text: 'wrong version' } })
  await openSearch()
  await submit()
  await act(async () => matches()[0]!.click())
  await click('Stop')
  await act(async () => lookup.resolve({ sources: [elsewhere], next: null }))
  expect(history).not.toHaveBeenCalled()
  await act(async () => matches()[0]!.click())
  expect(item).toHaveBeenCalledTimes(1)
  expect(region().querySelector('.hi-context-reader')).toBeNull()
  expect(region().textContent).not.toContain('wrong version')
  expect(matches()).toHaveLength(1)
})
