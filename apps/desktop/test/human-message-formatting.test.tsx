// @vitest-environment happy-dom
import { matchesMessage } from '../src/renderer/src/components/human-context/MessageSearch'
import { expect, it, vi } from 'vitest'
import { feishuMessageParts } from '../../../packages/connectors/src/human/feishu-content'
import { api } from '../src/renderer/src/lib/api'
import { HumanMessage, messageLabel } from '../src/renderer/src/components/human-context/HumanMessage'
import { MatchTerm, messageLinks } from '../src/renderer/src/components/human-context/MessageContent'
import type { Message } from '../src/renderer/src/components/human-context/inboxPages'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const source = { adapterId:'sample', accountId:'reader', channelId:'chat' }
const row: Message = { id:'m', senderId:'sender', sequence:7, truncated:false, kind:'post', text:'', at:3 }
const view = (event: Message, term = '') => dom.render(<MatchTerm.Provider value={term}>
  <HumanMessage source={source} event={event} revision="v1" self={undefined} continuation={false} />
</MatchTerm.Provider>)

it('presents the same words differently according to the supplied roles and emphasis', async () => {
  const card: Message = { ...row, kind: 'card', text: '{}', parts: [
    { kind: 'text', text: 'Review', style: { role: 'title', tone: 'warning' } },
    { kind: 'text', text: '\nDetails', style: { role: 'subtitle' } },
    { kind: 'text', text: '\n───\n', style: { role: 'divider' } },
    { kind: 'text', text: 'First **draft**', format: 'markdown', style: { role: 'quote' } },
    { kind: 'text', text: '\nReview', style: { role: 'note', marks: ['italic', 'bold'] } }
  ] }
  const words = 'Review\nDetails\n───\nFirst draft\nReview'
  await view(card, 'review')
  const root = dom.container
  expect(root.querySelector('[role=heading][data-part-tone=warning] mark')?.textContent).toBe('Review')
  expect(root.querySelector('[data-part-role=subtitle]')?.textContent).toBe('\nDetails')
  expect(root.querySelector('[role=separator]')?.textContent).toBe('\n───\n')
  expect(root.querySelector('[data-part-role=quote] strong')?.textContent).toBe('draft')
  expect(root.querySelector('[data-part-role=note] em strong mark')?.textContent).toBe('Review')
  expect(messageLabel(card)).toBe(words)
  const plain: Message = { ...card, parts: [{ kind: 'text', text: words }] }
  await view(plain, 'review')
  expect(root.querySelector('[role=heading], [role=separator], em, [data-part-role]')).toBeNull()
  expect(root.querySelector('mark')?.textContent).toBe('Review')
  expect(messageLabel(plain)).toBe(words)
})

it('keeps inline code and callback labels inert and shares the displayed links with search and copy', async () => {
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const read = vi.spyOn(api.userContext, 'call')
  const sample = 'https://example.org/sample'
  const url = 'https://example.org/notes'
  const event: Message = { ...row, parts: [
    { kind: 'text', text: sample, style: { marks: ['code'] } },
    { kind: 'text', text: '\n' + sample, style: { role: 'action' } },
    { kind: 'text', text: '\nSee ' + url, style: { marks: ['italic'] } },
    { kind: 'link', text: 'Read', href: url + '/1', style: { role: 'action', marks: ['strike', 'underline'] } }
  ] }
  await view(event, 'sample')
  const root = dom.container
  expect(root.querySelector('code mark')?.textContent).toBe('sample')
  expect(root.querySelector('code [role=link], [data-part-role=action] button:not([role=link])')).toBeNull()
  expect(root.querySelector('[role=link] em')?.textContent).toBe(url)
  expect(root.querySelector('[data-part-role=action] [role=link] s u')?.textContent).toBe('Read')
  expect(Array.from(root.querySelectorAll('[role=link]'), link => link.getAttribute('title'))).toEqual([url, url + '/1'])
  expect(messageLinks(event).map(link => link.href)).toEqual([url, url + '/1'])
  expect(matchesMessage(event, 'notes/1', false)).toBe(true)
  expect(matchesMessage(event, 'sample', false)).toBe(true)
  expect(read).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  await dom.click('[data-part-role=action] [role=link]')
  expect(open).toHaveBeenCalledWith(url + '/1')
  await dom.click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith(sample + '\n' + sample + '\nSee ' + url + 'Read')
})

it('requests the negotiated format on expansion and retains the original when no projection exists', async () => {
  const text = '{"label":"https://example.org/private"}'
  const event = { id: row.id, kind: 'card' as const, at: row.at, senderId: row.senderId, text }
  const full = { source, sequence: row.sequence, event }
  const read = vi.spyOn(api.userContext, 'call')
    .mockResolvedValueOnce({ ...full, parts: [{ kind: 'text', text: 'Summary', style: { role: 'title' } }] })
    .mockResolvedValueOnce(full)
  for (const rich of ['styled', true] as const) {
    await view({ ...row, ...event, text: text.slice(0, 15), truncated: true, rich })
    expect(dom.container.querySelector('pre, [role=link], [role=heading]')).toBeNull()
    await dom.click('.hi-link')
    expect(read).toHaveBeenLastCalledWith('context.item', { source, sequence: row.sequence, rich })
    expect(dom.container.querySelector('pre')?.textContent).toBe(text)
    expect(dom.container.querySelector('[role=link]')).toBeNull()
    if (rich === 'styled') expect(dom.container.querySelector('[role=heading]')?.textContent).toBe('Summary')
    else expect(dom.container.querySelector('details[open] pre')?.textContent).toBe(text)
    await dom.click('.hi-link')
  }
})

it('reads a card through the connector and the shared message DOM, preserving markup and exact link labels', async () => {
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const text = JSON.stringify({body:{elements:[
    {tag:'markdown',content:'**Read [review](https://example.org/brief)** and `review`\n\n- review one\n- two'},
    {tag:'table',columns:[{name:'A'},{name:'B'}],rows:[{A:'**review**',B:0,private:'secret'}]},
    {tag:'button',text:{tag:'plain_text',content:'Agree'},value:{action:'secret'}}
  ]}})
  const card = {...row, kind:'card' as const, text}
  const message = {...card, parts:feishuMessageParts(card)!}
  expect(matchesMessage(message,'example.org/brief',false)).toBe(true)
  await view(message, 'review')
  const root = dom.container
  expect(root.querySelector('strong [role=link] mark')?.textContent).toBe('review')
  expect(root.querySelector('code mark')?.textContent).toBe('review')
  expect(root.querySelectorAll('ul li')).toHaveLength(2)
  expect(root.querySelector('td mark')?.textContent).toBe('review')
  expect(root.querySelector('td')?.textContent).toBe('**review**')
  expect(root.querySelector('td strong')).toBeNull()
  expect(root.querySelectorAll('[role=link]')).toHaveLength(1)
  expect(open).not.toHaveBeenCalled()
  expect(messageLinks(message)).toEqual([{kind:'link',text:'review',href:'https://example.org/brief'}])
  await dom.click('[role=link]')
  expect(open).toHaveBeenCalledWith('https://example.org/brief')
  await dom.click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith(messageLabel(message))
  expect(messageLabel(message)).toContain('Read review and review')
  expect(messageLabel(message)).toContain('A\tB\n**review**\t0')
  expect(messageLabel(message)).not.toContain('secret')
  await view(message, 'two')
  expect(root.querySelector('li mark')?.textContent).toBe('two')
  expect(root.querySelector('strong mark')).toBeNull()
})

it('keeps native code literal and does not promote ordinary text to rich content', async () => {
  const sample = '**literal** [review](https://example.invalid/)'
  const post = {...row, text:JSON.stringify({content:[
    [{tag:'md',text:'**real**'}], [{tag:'code_block',text:sample}], [{tag:'text',text:'**not rich**'}]
  ]})}
  const message = {...post,parts:feishuMessageParts(post)!}
  await view(message, 'review')
  expect(dom.container.querySelector('pre code mark')?.textContent).toBe('review')
  expect(dom.container.querySelector('pre code')?.textContent).toBe(sample)
  expect(dom.container.querySelector('.md strong')?.textContent).toBe('real')
  expect(dom.container.textContent).toContain('**not rich**')
  expect(messageLinks(message)).toEqual([])
  await view({...row, kind:'text', text:'**literal** <em>still literal</em>'})
  expect(dom.container.querySelector('.md,em')).toBeNull()
  expect(dom.container.textContent).toContain('**literal** <em>still literal</em>')
})

it('never mounts navigation, images or active embeds from captured markup, including inside code', async () => {
  const read = vi.spyOn(api.userContext, 'call')
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const get = vi.spyOn(globalThis, 'fetch')
  const content = [
    '[local](file:///tmp/f) [action](amux://agent/example) [x](javascript:alert(1))',
    '[member](https://member@example.org/secret) ![image](https://example.org/file)',
    '<img src="https://example.org/pixel" onerror="oops()">',
    '<script>alert(1)</script>',
    '```mermaid\nhttps://example.org/in-code\n```'
  ].join('\n\n')
  const post = {...row,text:JSON.stringify({content:[[{tag:'md',text:content}]]})}
  const message = {...post,parts:feishuMessageParts(post)!}
  await view(message)
  expect(dom.container.querySelector('a,[role=link],img,script,iframe,object,svg[onload],[data-capsule-embed]')).toBeNull()
  expect(dom.container.querySelector('pre code')?.textContent).toContain('https://example.org/in-code')
  expect(messageLinks(message)).toEqual([])
  expect(get).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
})
