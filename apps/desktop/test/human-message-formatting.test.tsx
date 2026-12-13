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
