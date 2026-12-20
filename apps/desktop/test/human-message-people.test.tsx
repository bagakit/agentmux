// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { HumanSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import type { DesktopContextMethod } from '../src/shared/contracts'
import { MessageTimeline } from '../src/renderer/src/components/human-context/MessageTimeline'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const source = { adapterId: 'fixture', accountId: 'account', channelId: 'chat' }
const item: HumanSource = { source, revision: 'v1', enabled: true, retention: 'full',
  coverage: 'partial', issue: null, collectedAt: null, more: false, range: null }
const avatarDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
type History = UserContextResultMap['context.history']
const row = { id: 'msg', at: 1000, sequence: 1, text: 'Hello', truncated: false, kind: 'text', senderId: 'writer' } as const
const profile = { senderId: 'writer', name: 'Maya', avatarDataUrl, observedAt: 1200 }
const detailed = { ...item, canReadRichHistory: 'detailed' } as const

function history(events: History['events'] = [row], people: History['people'] = [profile]) {
  return vi.spyOn(api.userContext, 'call').mockImplementation(async <M extends DesktopContextMethod,>(method: M, input: UserContextParamsMap[M]) => {
    if (method !== 'context.history') throw Error('Unexpected action ' + method)
    return { source, events, next: null, ...('rich' in input && input.rich && people.length && { people }) } as UserContextResultMap[M]
  })
}

async function typeIn(label: string, value: string) {
  const input = dom.container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const messages = (area: string) => [...dom.container.querySelectorAll(area + ' [role="article"] .log-turn__text')]
  .map(node => node.textContent)
const card = () => document.querySelector<HTMLElement>('.hi-profile-card')!
const fromSender = () => act(async () => card().querySelector<HTMLButtonElement>('button')!.click())

it('keeps the original signature on the message and shows the saved name, alias and role together', async () => {
  const call = history([{ ...row, senderName: 'Earlier name' }], [{ ...profile, alternateName: 'May Lin', jobTitle: 'Editor' }])
  await dom.render(<MessageTimeline item={detailed} collected={false} />)
  expect(dom.container.querySelector('.hi-profile-trigger')?.textContent).toBe('Earlier name')
  await dom.click('[aria-label="View profile · Earlier name"]')
  expect(card().querySelector('strong')?.textContent).toBe('Maya')
  expect(card().textContent).toContain('On this message · Earlier name')
  expect(card().textContent).toContain('Alias · May Lin')
  expect(card().textContent).toContain('Editor')
  expect(card().textContent).toContain('Last observed')
  expect(call).toHaveBeenCalledExactlyOnceWith('context.history', expect.objectContaining({ source, rich: 'detailed' }))
})

it('searches signatures, names and aliases locally and excludes unrelated senders before reading bodies', async () => {
  const events: History['events'] = [{ ...row, sequence: 2, at: 2000, id: 'other', senderId: 'Writer', text: 'Other message' },
    { ...row, senderName: 'Before' }]
  const call = history(events, [{ ...profile, alternateName: 'May.Lin', jobTitle: 'Editor' }])
  await dom.render(<MessageTimeline item={detailed} collected={false} />)
  for (const term of ['BEFORE', 'maya', 'MAY.LIN']) {
    await typeIn('Search loaded messages', term)
    expect(messages('.hi-log')).toEqual(['Hello'])
  }
  await typeIn('Search loaded messages', 'Editor')
  expect(messages('.hi-log')).toEqual([])
  expect(call).toHaveBeenCalledOnce()
  await typeIn('Search loaded messages', 'may.lin')
  await dom.click('.hi-open-archive')
  expect(messages('.hi-archive-results')).toEqual(['Hello'])
  await typeIn('Search saved messages', '')
  events[0] = { ...events[0]!, truncated: true }
  await typeIn('From sender', 'MAY.LIN')
  await dom.click('.hi-archive-search button[type="submit"]')
  expect(messages('.hi-archive-results')).toEqual(['Hello'])
  expect(call).toHaveBeenCalledTimes(3)
})

it('uses the exact author even for matching aliases in saved results', async () => {
  const events = [
    { ...row, sequence: 3, at: 3000, id: 'latest', senderName: 'New', text: 'Later' },
    { ...row, sequence: 2, at: 2000, id: 'other', senderId: 'Writer', text: 'Namesake' },
    { ...row, senderName: 'Old' }
  ]
  history(events, [{ ...profile, alternateName: 'May' }, { ...profile, senderId: 'Writer', alternateName: 'May' }])
  await dom.render(<MessageTimeline item={detailed} collected={false} />)
  await dom.click('.hi-open-archive')
  await typeIn('Search saved messages', 'Later')
  await dom.click('.hi-archive-search button[type="submit"]')
  expect(messages('.hi-archive-results')).toEqual(['Later'])
  await dom.click('.hi-archive-results [aria-label="View profile · New"]')
  await fromSender()
  expect(document.querySelector('.hi-profile-card')).toBeNull()
  expect(messages('.hi-archive-results')).toEqual(['Later', 'Hello'])
  await dom.click('[aria-label="Clear sender · New"]')
  expect(messages('.hi-archive-results')).toContain('Namesake')
})

it.each([
  { signature: 'Writer', people: [{ senderId: 'writer', name: 'Writer', observedAt: row.at }] },
  { signature: '', people: [{ senderId: 'writer', observedAt: row.at }] },
  { signature: 'Writer', people: [] }
])('can find an author with only local evidence and does not invent a profile for $people', async ({ signature, people }) => {
  const events = [{ ...row, sequence: 2, at: 2000, id: 'other', senderId: 'Writer', text: 'Namesake' },
    { ...row, ...(signature && { senderName: signature }) }]
  const call = history(events, people)
  await dom.render(<MessageTimeline item={{ ...item, canReadRichHistory: 'styled' }} collected={false} />)
  await dom.click('[data-message-id="msg"] .hi-profile-trigger')
  expect(card().textContent).toContain(signature ? 'On this message' : 'No profile details')
  expect(card().textContent).not.toContain('Last observed')
  expect(card().textContent).toContain('fixture · writer')
  expect(call).toHaveBeenCalledOnce()
  await fromSender()
  expect(messages('.hi-archive-results')).toEqual(['Hello'])
  expect(call).toHaveBeenCalledTimes(2)
})

it('shows an alias without a name while keeping excluded messages out of the profile surface', async () => {
  history([
    { ...row, sequence: 5, at: 5000, id: 'deleted', deleted: true, text: '' },
    { ...row, sequence: 4, at: 4000, id: 'metadata', retained: 'metadata', text: '' },
    { ...row, sequence: 3, at: 3000, id: 'document', kind: 'document', text: '' },
    { ...row, sequence: 2, at: 2000, id: 'service', senderId: 'system' }, row
  ], [{ senderId: 'writer', alternateName: 'Alias only', observedAt: 1200 }])
  await dom.render(<MessageTimeline item={detailed} collected={false} />)
  expect(dom.container.querySelectorAll('.hi-profile-trigger')).toHaveLength(1)
  await dom.click('[aria-label="View profile · Alias only"]')
  expect(card().textContent).toContain('Alias only')
  expect(card().textContent).not.toContain('On this message')
})

it('opens a sender profile from local history with no additional lookups', async () => {
  const call = history()
  await dom.render(<MessageTimeline item={{ ...item, canReadRichHistory: true }} collected={false} />)
  expect(dom.container.querySelector('.hi-sender-avatar img')?.getAttribute('src')).toBe(avatarDataUrl)
  await dom.click('[aria-label="View profile · Maya"]')
  expect(document.querySelector('.hi-profile-card')?.textContent).toContain('fixture · writer')
  expect(document.querySelector('.hi-profile-card img')?.getAttribute('src')).toBe(avatarDataUrl)
  expect(call).toHaveBeenCalledTimes(1)
})

it('keeps readable initials and a plain sender label with an older Host', async () => {
  const call = history()
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(dom.container.querySelector('.hi-sender-avatar')?.textContent).toBe('WR')
  expect(dom.container.querySelector('.hi-profile-trigger')).toBeNull()
  expect(call).toHaveBeenCalledTimes(1)
})

it('keeps the available photo on the first visible author when earlier pages extend a message group', async () => {
  const later = { ...row, id: 'later', at: 2000, sequence: 2, text: 'Next' }
  const call = history([row], [{ senderId: profile.senderId, name: profile.name, observedAt: profile.observedAt }])
  call.mockResolvedValueOnce({ source, events: [later], people: [profile], next: 2 })
  await dom.render(<MessageTimeline item={detailed} collected={false} />)
  await dom.click('.hi-log .hi-earlier')
  expect(messages('.hi-log')).toEqual(['Hello', 'Next'])
  const first = dom.container.querySelector('[data-message-id="msg"]')!
  expect(first.querySelector('.hi-sender-avatar img')?.getAttribute('src')).toBe(avatarDataUrl)
  expect(dom.container.querySelector('[data-message-id="later"] [data-message-continuation="true"]')).not.toBeNull()
  await dom.click('[data-message-id="msg"] .hi-profile-trigger')
  expect(card().querySelector('img')?.getAttribute('src')).toBe(avatarDataUrl)
  expect(call).toHaveBeenCalledTimes(2)
})

it('uses a photo from a loaded reply page for the exact author without decorating withheld rows or namesakes', async () => {
  const reply = { ...row, parentId: row.id }
  const call = history([row], [profile])
  call.mockResolvedValueOnce({ source, events: [
    { ...reply, id: 'removed', at: 4000, sequence: 4, deleted: true, text: '' },
    { ...reply, id: 'other', at: 3000, sequence: 3, senderId: 'Writer', senderName: 'Maya' },
    { ...reply, id: 'reply', at: 2000, sequence: 2, text: 'Reply' }
  ], next: 2 })
  await dom.render(<MessageTimeline item={detailed} collected={false} />)
  await dom.click('.hi-log .hi-earlier')
  const photos = (id: string) => dom.container.querySelectorAll('[data-message-id="' + id + '"] .hi-sender-avatar img')
  expect(photos('reply')).toHaveLength(1)
  expect(photos('other')).toHaveLength(0)
  expect(photos('removed')).toHaveLength(0)
  expect(dom.container.querySelector('.hi-open-thread img')?.getAttribute('src')).toBe(avatarDataUrl)
  await dom.click('.hi-log [data-message-id="reply"] .hi-quote')
  expect(dom.container.querySelectorAll('.hi-thread .hi-sender-avatar img')).toHaveLength(2)
  expect(call).toHaveBeenCalledTimes(2)
})

it.each(['styled', 'structured'] as const)('preserves only confirmed mentions in the %s message and its inert quote', async rich => {
  const call = history([
    { ...row, id: 'reply', sequence: 2, at: 2000, parentId: row.id, senderId: 'other', text: '@Maya' },
    { ...row, text: 'See @_user_1 and @Maya', parts: [
      { kind: 'link', text: 'See', href: 'https://example.org' },
      { kind: 'text', text: ' @Maya and ' },
      { kind: 'text', text: '@Maya', style: { role: 'mention' } }
    ] }
  ])
  await dom.render(<MessageTimeline item={{ ...item, canReadRichHistory: rich }} collected={false} />)
  const mention = '[data-part-role="mention"]'
  const quote = dom.container.querySelector('.hi-quote')!
  expect(quote.textContent).toBe('Maya · See @Maya and @Maya')
  expect(quote.querySelector('button, a, [role="link"]')).toBeNull()
  expect(quote.querySelectorAll(mention)).toHaveLength(1)
  expect(quote.querySelector(mention)?.previousSibling?.textContent).toContain('@Maya and ')
  expect(dom.container.querySelectorAll('.hi-log .log-turn__text ' + mention)).toHaveLength(1)
  await dom.click('.hi-quote')
  expect(quote.textContent).toBe('Maya')
  expect(dom.container.querySelector('.hi-thread ' + mention)?.textContent).toBe('@Maya')
  await dom.click('[aria-label="Back to messages"]')
  expect(quote.querySelector(mention)?.textContent).toBe('@Maya')
  expect(call).toHaveBeenCalledOnce()
})
