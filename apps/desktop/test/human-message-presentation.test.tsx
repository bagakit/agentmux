// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { api } from '../src/renderer/src/lib/api'
import { HumanMessage, messageLabel } from '../src/renderer/src/components/human-context/HumanMessage'
import { MatchTerm, messageLinks } from '../src/renderer/src/components/human-context/MessageContent'
import { matchesMessage } from '../src/renderer/src/components/human-context/MessageSearch'
import { readHistory, type Message } from '../src/renderer/src/components/human-context/inboxPages'
import { act } from 'react'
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
  if (older) call.mockRejectedValueOnce({ code: 'INVALID_CONTROL_REQUEST' })
    .mockRejectedValueOnce({ code: 'INVALID_CONTROL_REQUEST' }).mockRejectedValueOnce({ code: 'INVALID_CONTROL_REQUEST' }).mockResolvedValueOnce(full)
  else call.mockResolvedValueOnce({ ...full, presentation: { kind: 'chat', title: 'Full version' } })
  await render(row)
  expect(call).not.toHaveBeenCalled()
  await dom.click('.hi-link')
  expect(call.mock.calls).toEqual([
    ['context.item', { ...input, presentation: 'identified' }],
    ...(older ? [['context.item', { ...input, presentation: 'expanded' }],
      ['context.item', { ...input, presentation: true }], ['context.item', input]] : [])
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

it('expands a local forward tree with shared cards and quotes but no attachment reads or automatic navigation', async () => {
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const get = vi.spyOn(api.userContext, 'call')
  const row: Message = {...message,presentation:{kind:'forward',title:'Handoff',entries:[
    {author:'Ari',text:'Review'},
    {author:'Bea',text:'Draft\nSpec',replyTo:0,parts:[{kind:'text',text:'Draft',style:{role:'title'}},
      {kind:'link',text:'Spec',href:'https://example.org/spec'}, {kind:'text',text:'Image not saved',format:'literal',style:{role:'note'}}],
      card:{kind:'card',headerSize:1,tone:'teal'}},
    {author:'Kai',text:'Notes',forward:{kind:'forward',title:'Notes',entries:[{text:'Status',replyTo:null,truncated:true}]}}
  ]}}
  await render(row)
  expect(body().querySelector('.conversation-card')).toBeNull()
  await dom.click('.hi-forward > .hi-forward-footer button')
  expect(body().querySelector('.conversation-card-header')?.textContent).toBe('Draft')
  expect(body().querySelector('blockquote')?.textContent).toContain('Ari: Review')
  expect(body().querySelector('.hi-forward .hi-forward')?.textContent).toContain('Original message unavailable')
  expect(body().textContent).toContain('Partial message')
  expect(body().querySelector('img,video,audio')).toBeNull()
  expect(open).not.toHaveBeenCalled()
  expect(get).not.toHaveBeenCalled()
  await dom.click('.hi-forward [role=link]')
  expect(open).toHaveBeenCalledExactlyOnceWith('https://example.org/spec')
  await dom.click('[aria-label="Copy message"]')
  expect(copy.mock.calls[0]?.[0]).toContain('Status')
  expect(copy.mock.calls[0]?.[0]).toContain('Image not saved')
  expect(messageLinks(row)).toEqual([])
})

it('opens only the native mention under the pointer, keeps search and copy exact and reuses the local author filter', async () => {
  const copy = vi.spyOn(api.ui,'writeClipboardText').mockResolvedValue(undefined)
  const find = vi.fn()
  const hit = (mentionId?:string) => ({kind:'text' as const,text:'@Kai',style:{role:'mention' as const,...(mentionId && {mentionId})}})
  const read = vi.spyOn(api.userContext,'call').mockResolvedValue({source,next:null,events:[
    {...message,kind:'post',mentions:['peer','second'],parts:[hit('peer'),hit('second'),hit(),{kind:'text',text:' @Kai'}]},
    {...message,id:'old',sequence:6,deleted:true,text:'',senderId:'peer'}
  ],people:[{senderId:'peer',name:'Alice',jobTitle:'Design',observedAt:42}]})
  const {events} = await readHistory({source,recent:true,bodies:true},'structured')
  await dom.render(<MatchTerm.Provider value="Kai">
    <HumanMessage source={source} event={events[0]!} revision="v1" self={undefined} continuation={false} findSender={find} />
  </MatchTerm.Provider>)
  const triggers = body().querySelectorAll<HTMLButtonElement>('button[aria-haspopup=dialog]')
  expect(triggers).toHaveLength(2)
  expect(triggers[0]?.querySelector('mark')?.textContent).toBe('Kai')
  await act(async () => triggers[0]!.click())
  const card = document.querySelector('.hi-profile-card')!
  expect(card.textContent).toContain('Alice')
  expect(card.querySelector('.hi-sender-avatar')?.textContent).toBe('AL')
  expect(card.textContent).toContain('Design')
  expect(card.querySelector('code')?.textContent).toBe('peer')
  await act(async () => card.querySelector('button')!.click())
  expect(find).toHaveBeenCalledWith('peer','Kai')
  await act(async () => triggers[1]!.click())
  expect(document.querySelector('.hi-profile-card code')?.textContent).toBe('second')
  expect(document.querySelector('.hi-profile-card')?.textContent).not.toContain('Alice')
  await dom.click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith('@Kai@Kai@Kai @Kai')
  await render(events[1]!)
  expect(dom.container.textContent).toContain('Alice')
  expect(body().textContent).toBe('Deleted message')
  expect(read).toHaveBeenCalledOnce()
})

it('keeps native mention labels out of automatic URLs and nested disclosure controls', async () => {
  const name = '@Kai https://example.org/literal'
  const hit = {kind:'text',text:name,style:{role:'mention',mentionId:'peer'}} as const
  const row: Message = {...message,kind:'card',mentions:['peer'],parts:[
    {kind:'text',text:'Details ',style:{role:'title'},disclosure:{titleSize:2,size:2,expanded:true}},hit,
    hit,{kind:'text',text:' https://example.org/brief'}
  ]}
  await render(row)
  expect(body().querySelector('summary')?.textContent).toContain(name)
  expect(body().querySelector('summary button')).toBeNull()
  expect(body().querySelectorAll('.hi-mention-trigger')).toHaveLength(1)
  expect(body().querySelector('.hi-mention-trigger')?.textContent).toBe(name)
  expect(messageLinks(row).map(link => link.href)).toEqual(['https://example.org/brief'])
})

it('keeps emoji labels searchable and copyable while exposing a named visual glyph', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const row: Message = {...message,kind:'post',parts:[
    {kind:'text',text:'[Smile]',style:{role:'emoji',glyph:'🙂'}},
    {kind:'text',text:'[Wave]',style:{role:'emoji',glyph:'👋'}},
    {kind:'text',text:'[Unknown]',style:{role:'emoji'}}
  ]}
  await render(row)
  expect(body().querySelector('[role=img][aria-label="[Smile]"]')?.textContent).toBe('🙂')
  expect(body().textContent).toContain('👋[Unknown]')
  await dom.click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith('[Smile][Wave][Unknown]')
  await render(row,'smile')
  expect(body().querySelector('mark')?.textContent).toBe('Smile')
  expect(body().textContent).toContain('👋')
})

it('draws only the matching emoji run in a forward preview without activating links or rewriting copy', async () => {
  const copy = vi.spyOn(api.ui,'writeClipboardText').mockResolvedValue(undefined)
  const icon = {kind:'text',text:'[Wave]',style:{role:'emoji',glyph:'👋'}} as const
  const row: Message = {...message,presentation:{kind:'forward',title:'Team',entries:[
    {text:'[Wave] [Wave]\nPlan',parts:[{kind:'text',text:'[Wave] '},icon,{kind:'text',text:'\n'},
      {kind:'link',text:'Plan',href:'https://example.org/plan'}]},
    {text:'[Wave]…',parts:[icon,{kind:'text',text:' Long'}]},
    {text:'[Wave]'}
  ]}}
  await render(row)
  const lines = Array.from(body().querySelectorAll('.hi-forward li')).map(node=>node.textContent)
  expect(lines).toEqual(['[Wave] 👋\nPlan','[Wave]…','[Wave]'])
  expect(body().querySelectorAll('[role=img]')).toHaveLength(1)
  expect(body().querySelector('a,[role=link]')).toBeNull()
  await dom.click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith('Team\n[Wave] [Wave]\nPlan\n[Wave] Long\n[Wave]')
})
