// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { api } from '../src/renderer/src/lib/api'
import { HumanMessage, messageLabel } from '../src/renderer/src/components/human-context/HumanMessage'
import { MatchTerm, messageLinks } from '../src/renderer/src/components/human-context/MessageContent'
import { matchesMessage } from '../src/renderer/src/components/human-context/MessageSearch'
import type { Message } from '../src/renderer/src/components/human-context/inboxPages'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const source = { adapterId:'sample', accountId:'reader', channelId:'chat' }
const message: Message = { id:'m', senderId:'sender', sequence:7, truncated:false, kind:'other', text:'{"archive":"raw"}', at:3 }
const render = (row: Message, term = '') => dom.render(<MatchTerm.Provider value={term}>
  <HumanMessage source={source} event={row} revision="v1" self={undefined} continuation={false} />
</MatchTerm.Provider>)
const body = () => dom.container.querySelector('.log-turn__text')!

it('keeps the authored card header and indexed actions distinct without changing text or executing callbacks', async () => {
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const get = vi.spyOn(api.userContext, 'call')
  const card: Message = { ...message, kind: 'card', parts: [
    { kind: 'text', text: 'Report', style: { role: 'title' } },
    { kind: 'text', text: '\n' },
    { kind: 'text', text: 'Review team', style: { role: 'subtitle' } },
    { kind: 'text', text: '\nFirst draft' },
    { kind: 'text', text: '\n' },
    { kind: 'link', href: 'https://example.org/review', text: 'Review', style: { role: 'action' } },
    { kind: 'text', text: '\n' },
    { kind: 'text', text: 'Delete', style: { role: 'action' } },
    { kind: 'text', text: '\n' },
    { kind: 'text', text: 'Notes', style: { role: 'action' } }
  ], presentation: { kind:'card', headerSize:3, tone:'purple', actions:[
    { index:5, appearance:'primary' }, { index:7, appearance:'danger' }
  ] } }
  await render(card, 'review')
  const heading = body().querySelector('.conversation-card-header')!
  expect(heading.getAttribute('data-part-tone')).toBe('purple')
  expect(heading.textContent).toBe('Report\nReview team')
  expect(heading.querySelector('mark')?.textContent).toBe('Review')
  expect(body().querySelector('.conversation-card-body')?.textContent).toMatch(/^First draft/)
  expect(body().querySelectorAll('.conversation-actions')).toHaveLength(1)
  expect(body().querySelectorAll('[data-action-appearance]')).toHaveLength(2)
  expect(body().querySelector('[data-action-appearance=primary] [role=link] mark')?.textContent).toBe('Review')
  expect(body().querySelector('[data-action-appearance=danger]')?.textContent).toBe('Delete')
  expect(body().querySelector('[data-action-appearance=danger] [aria-disabled=true]')?.getAttribute('title')).toBe('Read-only action')
  expect(body().querySelectorAll('button,[role=link]')).toHaveLength(1)
  expect(messageLinks(card).map(link => link.href)).toEqual(['https://example.org/review'])
  expect(open).not.toHaveBeenCalled()
  expect(get).not.toHaveBeenCalled()
  await dom.click('[role=link]')
  expect(open).toHaveBeenCalledExactlyOnceWith('https://example.org/review')
  await dom.click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith('Report\nReview team\nFirst draft\nReview\nDelete\nNotes')
})

it('keeps a legacy title in the card but never promotes a disclosure into its header', async () => {
  const card: Message = { ...message, kind:'card', parts:[
    {kind:'text', text:'Details', style:{role:'title', tone:'warning'}}, {kind:'text', text:'\nBody'}
  ] }
  await render(card)
  expect(body().querySelector('.conversation-card-header')?.textContent).toBe('Details')
  await render({ ...card, parts:[
    {kind:'text', text:'Details', style:{role:'title'}, disclosure:{size:1, expanded:false}}, {kind:'text', text:'\nBody'}
  ] })
  expect(body().querySelector('.conversation-card-header')).toBeNull()
  expect(body().querySelector('details summary')?.textContent).toBe('Details')
})

it('expands archived messages locally, never interpreting their text as markup, links or an additional search source', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const get = vi.spyOn(api.userContext, 'call')
  const lines = ['One', 'Two', '<img src=x>', 'https://example.org/private']
  const forwarded: Message = { ...message, parts:[{kind:'text', text:'Review'}], presentation:{
    kind:'forward', title:'Review', entries:lines.map((text, at) => ({author:'Maya', text, at})), total:9, truncated:true
  } }
  await render(forwarded, 'review')
  expect(body().querySelector('mark')?.textContent).toBe('Review')
  expect(body().querySelectorAll('li')).toHaveLength(3)
  expect(body().textContent).toContain('<img src=x>')
  expect(body().textContent).not.toContain('private')
  expect(body().textContent).toContain('4 of 9 saved')
  expect(body().querySelector('.hi-forward button')?.textContent).toBe('Show 1 more')
  await dom.click('.hi-forward button')
  expect(body().querySelectorAll('li')).toHaveLength(4)
  expect(body().querySelectorAll('time')).toHaveLength(4)
  expect(body().textContent).toContain('4 of 9 saved')
  expect(body().querySelector('a,img,[role=link]')).toBeNull()
  expect(get).not.toHaveBeenCalled()
  expect(matchesMessage(forwarded, 'private', false)).toBe(false)
  expect(messageLabel(forwarded)).toBe('Review')
  await dom.click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith(['Review',...lines.map(line => 'Maya: ' + line)].join('\n'))
})

it.each(['chat','contact'] as const)('shows an inert %s reference, preserving the original and guarding private details', async kind => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const row: Message = { ...message, presentation: { kind, title:'Design', description:'<button>Join</button>' } }
  await render(row, 'design')
  expect(body().querySelector('[data-reference="'+kind+'"] mark')?.textContent).toBe('Design')
  expect(body().textContent).toContain('<button>Join</button>')
  expect(body().querySelector('button,[role=link]')).toBeNull()
  expect(dom.container.querySelector('details pre')?.textContent).toBe(message.text)
  await dom.click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith('Design\n<button>Join</button>')
  for (const withheld of [{ deleted:true as const }, { retained:'metadata' as const }, { truncated:true }]) {
    await render({ ...row, ...withheld })
    expect(dom.container.textContent).not.toContain('Design')
    expect(dom.container.querySelector('[aria-label="Copy message"]')).toBeNull()
  }
})

it.each([false, true])('negotiates only the requested full message and ignores the preview presentation (older Host %s)', async older => {
  const row: Message = { ...message, truncated: true, rich: 'structured', presentation: { kind: 'chat', title: 'Stale preview' } }
  const input = { source, sequence: row.sequence, rich: 'structured' }
  const full = { source, sequence: row.sequence, event: { id: row.id, kind: 'other' as const, text: row.text, at: row.at, senderId: row.senderId } }
  const call = vi.spyOn(api.userContext, 'call')
  if (older) call.mockRejectedValueOnce({ code: 'INVALID_CONTROL_REQUEST' }).mockResolvedValueOnce(full)
  else call.mockResolvedValueOnce({ ...full, presentation: { kind: 'chat', title: 'Full version' } })
  await render(row)
  expect(call).not.toHaveBeenCalled()
  await dom.click('.hi-link')
  expect(call.mock.calls).toEqual([
    ['context.item', { ...input, presentation: true }],
    ...(older ? [['context.item', input]] : [])
  ])
  expect(dom.container.textContent).not.toContain('Stale preview')
  if (older) expect(dom.container.querySelector('[data-reference]')).toBeNull()
  else expect(dom.container.querySelector('[data-reference=chat]')?.textContent).toContain('Full version')
  expect(dom.container.querySelector('details pre')?.textContent).toBe(message.text)
  await dom.click('.hi-link')
  expect(dom.container.querySelector('[data-reference]')).toBeNull()
})

it('keeps partial previews explicit without inventing a total or an unavailable remote action', async () => {
  const entry = { text: 'First\nSecond\nThird' }
  await render({ ...message, presentation: { kind: 'forward', entries: [entry], truncated: true } })
  expect(body().textContent).toContain('Partial history')
  expect(body().querySelector('button')?.textContent).toBe('Expand')
  await dom.click('.hi-forward button')
  expect(body().querySelector('li')?.textContent).toBe(entry.text)
  await render({ ...message, presentation: { kind: 'forward', title: 'Review', entries: [] } })
  expect(body().textContent).toContain('Review')
  expect(body().textContent).not.toContain('0 of')
  expect(body().querySelector('button')).toBeNull()
})

it('leaves an explicitly headerless title in place and groups only indexed actions inside the right column', async () => {
  const row: Message = { ...message, kind: 'card', parts: [
    { kind: 'text', text: 'Title', style: { role: 'title' } },
    { kind: 'text', text: '\n' },
    { kind: 'columns', sizes: [1, 3] },
    { kind: 'text', text: 'Left' },
    { kind: 'text', text: 'Right' },
    { kind: 'text', text: '\n' },
    { kind: 'link', href: 'javascript:void(0)', text: 'Inspect', style: { role: 'action' } }
  ], presentation: { kind: 'card', headerSize: 0, actions: [{ index: 6, appearance: 'default' }] } }
  await render(row, 'Inspect')
  expect(body().querySelector('.conversation-card-header')).toBeNull()
  expect(body().querySelector('.conversation-card-body [role=heading]')?.textContent).toBe('Title')
  expect(body().querySelector('.conversation-column:first-child')?.textContent).toBe('Left')
  expect(body().querySelector('.conversation-column:last-child [aria-disabled=true] mark')?.textContent).toBe('Inspect')
  expect(body().querySelector('button,a,[role=link]')).toBeNull()
  expect(messageLinks(row)).toEqual([])
  await render({ ...row, presentation: { kind: 'card', headerSize: 1 } })
  expect(body().querySelector('.conversation-card-header')?.textContent).toBe('Title')
  expect(body().querySelector('.conversation-actions')).toBeNull()
})
