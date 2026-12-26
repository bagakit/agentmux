// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type { HumanSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import { api } from '../src/renderer/src/lib/api'
import { MessageTimeline } from '../src/renderer/src/components/human-context/MessageTimeline'
import { matchesMessage } from '../src/renderer/src/components/human-context/MessageSearch'
import { readHistory } from '../src/renderer/src/components/human-context/inboxPages'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const source = { adapterId: 'sample', accountId: 'personal', channelId: 'design' }
const item: HumanSource = { source, revision: 'v1', enabled: true, retention: 'full', canReadRichHistory: 'structured',
  coverage: 'partial', issue: null, collectedAt: null, more: false, range: null }
type History = UserContextResultMap['context.history']
const post = { id: 'a', sequence: 5, kind: 'text', at: 1000, senderId: 'writer', text: 'Final draft', truncated: false } as const
const reply = { ...post, id: 'A', sequence: 6, at: 2000, parentId: post.id, text: 'Approved' }
const history: History = { source, events: [reply, post], next: null, reactions: [
  { messageId: post.id, reactions: [{ key: 'love', emoji: '❤️', label: 'Love', count: 4, self: true, names: ['Mina', '阿宁'] }] },
  { messageId: reply.id, reactions: [{ key: 'custom', label: 'Excellent', count: 2 }] }
] }
const request = { source, recent: true, bodies: true, order: 'sent' } satisfies UserContextParamsMap['context.history']
const list = (id: string, area = '.hi-log') =>
  dom.container.querySelector<HTMLElement>(area + ' [data-message-id="' + id + '"] [aria-label="Reactions"]')

it('shows only the original message reactions in chat and thread, with known names inline and no misleading controls', async () => {
  const call = vi.spyOn(api.userContext, 'call').mockResolvedValue(history)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(call).toHaveBeenCalledExactlyOnceWith('context.history', { ...request, rich: 'structured', reactions: true, presentation: 'identified', checkpoint:true, limit: 20 })
  const mine = list(post.id)!
  expect(mine.textContent).toBe('❤️Mina, 阿宁+2')
  expect(mine.querySelector('[role="img"]')?.getAttribute('aria-label')).toContain('4 people, including you')
  expect(mine.querySelector('[role="img"]')?.getAttribute('aria-label')).toContain('Mina, 阿宁')
  expect(list(reply.id)?.textContent).toBe('Excellent2')
  for (const target of [mine, list(reply.id)!]) expect(target.querySelector('button,summary,[role="button"],a')).toBeNull()
  await dom.click('.hi-log [data-message-id="a"] [aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith(post.text)
  expect(dom.container.querySelector('.hi-quote')?.textContent).not.toContain('Mina')
  await dom.click('.hi-quote')
  expect(list(post.id, '.hi-thread')?.textContent).toContain('❤️Mina, 阿宁+2')
  expect(list(reply.id, '.hi-thread')?.textContent).toBe('Excellent2')
  expect(call).toHaveBeenCalledOnce()
})

it('renders unfamiliar labels and names as literal text and excludes them from message search', async () => {
  const label = '<img src=x>' + '长'.repeat(50)
  const name = '<a href="https://example.invalid">link</a>'
  vi.spyOn(api.userContext, 'call').mockResolvedValue({ ...history, reactions: [
    { messageId: post.id, reactions: [{ key: 'party', count: 1, label, names: [name] }] }
  ] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  const row = list(post.id)!
  expect(row.textContent).toContain(label)
  expect(row.textContent).toContain(name)
  expect(row.querySelector('a,img')).toBeNull()
  expect(list(reply.id)).toBeNull()
  const actual = (await readHistory(request, 'structured')).events.find(event => event.id === post.id)!
  expect(matchesMessage(actual, post.text, false)).toBe(true)
  for (const term of ['长长', 'example.invalid', 'party']) expect(matchesMessage(actual, term, false)).toBe(false)
})

it('expands only additional saved names for the selected group and distinguishes unobserved people', async () => {
  const names = ['安', '贝', '同名', '同名', 'Eva', 'Fox', '七']
  const call = vi.spyOn(api.userContext, 'call').mockResolvedValue({ source, next: null, events: [post], reactions: [
    { messageId: post.id, reactions: [
      { key: 'one', label: 'Clap', emoji: '👏', count: 9, names },
      { key: 'two', label: 'More applause', emoji: '👏', count: 1, self: true }
    ] }
  ] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  const view = list(post.id)!
  expect(view.textContent).toBe('👏安, 贝, 同名, 同名, Eva+4👏You')
  const more = '.hi-log [aria-label="Reactions"] button'
  await dom.click(more)
  expect(view.textContent).toContain('Fox, 七+2')
  expect(view.querySelector('button')?.getAttribute('aria-expanded')).toBe('true')
  await dom.press('Escape', {}, view.querySelector<HTMLButtonElement>('button')!)
  expect(view.textContent).not.toContain('Fox')
  expect(call).toHaveBeenCalledOnce()
})

it('keeps the same page on a Host predating both checkpoints and identified mentions', async () => {
  const call = vi.spyOn(api.userContext, 'call').mockRejectedValueOnce({code:'INVALID_CONTROL_REQUEST'})
    .mockRejectedValueOnce({code:'INVALID_CONTROL_REQUEST'}).mockResolvedValueOnce(history)
  await readHistory({...request,checkpoint:true}, 'structured')
  const page = {...request,rich:'structured',reactions:true}
  expect(call.mock.calls).toEqual([
    ['context.history',{...page,checkpoint:true,presentation:'identified'}],
    ['context.history',{...page,presentation:'identified'}],
    ['context.history',{...page,presentation:'expanded'}]
  ])
})

it('retains compact layouts on a Host that only rejects child layouts', async () => {
  const call = vi.spyOn(api.userContext, 'call').mockRejectedValueOnce({ code:'INVALID_CONTROL_REQUEST' })
    .mockRejectedValueOnce({ code:'INVALID_CONTROL_REQUEST' }).mockResolvedValueOnce(history)
  await readHistory(request, 'structured')
  expect(call.mock.calls.map(([,input]) => 'presentation' in input && input.presentation)).toEqual(['identified', 'expanded', true])
})

it('keeps reactions when a Host only rejects presentation', async () => {
  const call = vi.spyOn(api.userContext, 'call').mockRejectedValueOnce({ code: 'INVALID_CONTROL_REQUEST' })
    .mockRejectedValueOnce({ code: 'INVALID_CONTROL_REQUEST' }).mockRejectedValueOnce({ code: 'INVALID_CONTROL_REQUEST' }).mockResolvedValueOnce(history)
  const result = await readHistory(request, 'structured')
  expect(call.mock.calls).toEqual([
    ['context.history', { ...request, rich: 'structured', reactions: true, presentation: 'identified' }],
    ['context.history', { ...request, rich: 'structured', reactions: true, presentation: 'expanded' }],
    ['context.history', { ...request, rich: 'structured', reactions: true, presentation: true }],
    ['context.history', { ...request, rich: 'structured', reactions: true }]
  ])
  expect(result.events.find(event => event.id === post.id)?.reactions).toEqual(history.reactions![0]!.reactions)
})

it('retries the exact structured page without reactions only on explicit old Host refusal', async () => {
  const page = { ...request, after: 8, beforeAt: 1000, topicId: 'conversation' }
  const call = vi.spyOn(api.userContext, 'call').mockRejectedValueOnce({ code: 'INVALID_CONTROL_REQUEST' })
    .mockRejectedValueOnce({ code: 'INVALID_CONTROL_REQUEST' })
    .mockRejectedValueOnce({ code: 'INVALID_CONTROL_REQUEST' })
    .mockRejectedValueOnce({ code: 'INVALID_CONTROL_REQUEST' })
    .mockResolvedValueOnce({ source, events: [post], next: 5, people: [{ senderId: post.senderId, name: 'Maya', observedAt: 1000 }] })
  const result = await readHistory(page, 'structured')
  expect(call.mock.calls).toEqual([
    ['context.history', { ...page, rich: 'structured', reactions: true, presentation: 'identified' }],
    ['context.history', { ...page, rich: 'structured', reactions: true, presentation: 'expanded' }],
    ['context.history', { ...page, rich: 'structured', reactions: true, presentation: true }],
    ['context.history', { ...page, rich: 'structured', reactions: true }],
    ['context.history', { ...page, rich: 'structured' }]
  ])
  expect(result).toMatchObject({ events: [{ ...post, person: { name: 'Maya' } }], next: 5 })
})

it.each(['CONTROL_PERMISSION_DENIED', 'CONTROL_PROTOCOL_ERROR', 'CONTROL_UNAVAILABLE'])('does not renegotiate on %s', async code => {
  const call = vi.spyOn(api.userContext, 'call').mockRejectedValue({ code })
  await expect(readHistory(request, 'structured')).rejects.toMatchObject({ code })
  expect(call).toHaveBeenCalledOnce()
})

it('does not invent a state or retry when the Host omits reactions or explicitly returns none', async () => {
  const call = vi.spyOn(api.userContext, 'call').mockResolvedValue({ ...history, reactions: [{ messageId: reply.id, reactions: [] }] })
  const { events } = await readHistory(request, 'structured')
  expect(events[0]?.reactions).toEqual([])
  expect(events[1]?.reactions).toBeUndefined()
  expect(call).toHaveBeenCalledOnce()
})

it('does not ask older formats or non-body reads for reactions', async () => {
  const call = vi.spyOn(api.userContext, 'call').mockResolvedValue({ source, events: [post], next: null })
  await readHistory(request, 'detailed')
  await readHistory({ source, recent: true })
  expect(call.mock.calls).toEqual([['context.history', { ...request, rich: 'detailed' }], ['context.history', { source, recent: true }]])
})

it('refreshes and clears a late reaction without changing the saved message or source revision', async () => {
  const initial = { source, events: [post], next: null }
  const call = vi.spyOn(api.userContext, 'call').mockResolvedValue(initial)
  const render = (liveKey: number) => dom.render(<MessageTimeline item={item} liveKey={liveKey} collected={false} />)
  await render(1)
  const original = dom.container.querySelector('.hi-log [data-message-id="a"]')
  expect(original?.textContent).toContain(post.text)
  expect(list(post.id)).toBeNull()
  call.mockResolvedValue({ ...initial, reactions: [history.reactions![0]!] })
  await render(2)
  expect(list(post.id)?.textContent).toContain('❤️Mina, 阿宁+2')
  call.mockResolvedValue(initial)
  await render(3)
  expect(list(post.id)).toBeNull()
  expect(dom.container.querySelector('.hi-log [data-message-id="a"]')).toBe(original)
  expect(call).toHaveBeenCalledTimes(3)
})

it('exposes only unfolded, active chat and thread scroll regions', async () => {
  const call = vi.spyOn(api.userContext, 'call').mockResolvedValue(history)
  const view = (hidden = false) => dom.render(<MessageTimeline item={item} collected={false} hidden={hidden} />)
  const targets = () => Array.from(dom.container.querySelectorAll('[data-app-page-viewport]'), node =>
    [node.getAttribute('data-app-page-viewport'), node.getAttribute('aria-label')])
  const main = ['main', 'Saved messages']
  await view()
  expect(targets()).toEqual([main])
  await dom.click('.hi-quote')
  expect(targets()).toEqual([main, ['thread', 'Thread messages']])
  await view(true)
  expect(targets()).toEqual([])
  await dom.render(<div />)
  call.mockResolvedValue({ source, events: [{ ...post, text: '', retained: 'metadata' }], next: null })
  await view()
  expect(targets()).toEqual([])
  await dom.click('.hi-log button[aria-expanded="false"]')
  expect(targets()).toEqual([main])
})
