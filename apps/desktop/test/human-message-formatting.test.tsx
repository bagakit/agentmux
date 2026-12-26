// @vitest-environment happy-dom
import { fixtureEpoch, fixtureDayLabel, fixtureClock } from '../../../test/fixture-values.mjs'
import { matchesMessage } from '../src/renderer/src/components/human-context/MessageSearch'
import { expect, it, vi } from 'vitest'
import { createConversationReader } from '@agentmux/client-ui/components/ConversationParts'
import * as terminalLinks from '@agentmux/client-ui/terminal-path-link'
import { feishuMessageParts, feishuMessagePresentation } from '../../../packages/connectors/src/human/feishu-content'
import { feishuReplyCard } from '../../../packages/connectors/src/adapters/feishu/reply-card'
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

function highlighted(selector: string) {
  return Array.from(dom.container.querySelectorAll(selector + ' mark'), mark => mark.textContent).join('')
}

it('uses the same literal case-insensitive match for filtering and highlighting styled text', async () => {
  const event: Message = { ...row, parts: [
    { kind: 'text', text: 'İ Σ' },
    { kind: 'text', text: '.A+', style: { marks: ['underline'] } }
  ] }
  await view(event, 'ς.a+')
  expect(highlighted('.log-turn__text')).toBe('Σ.A+')
  expect(matchesMessage(event, 'ς.a+', false)).toBe(true)
  expect(matchesMessage(event, 'ς.a+', true)).toBe(false)
  expect(matchesMessage(event, 'ς.a*', false)).toBe(false)
})

it('opens and highlights the same complete address with and without native post emphasis', async () => {
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const href = 'https://example.org.test/report'
  for (const styled of [false, true]) {
    const content = [[{ tag: 'text', text: 'Read https://example.org' },
      { tag: 'text', text: '.test/report', ...(styled && { style: ['bold'] }) }, { tag: 'text', text: '。' }]]
    const post = { ...row, text: JSON.stringify({ zh_cn: { content } }) }
    const event = { ...post, parts: feishuMessageParts(post, 'styled')! }
    expect(matchesMessage(event, 'org.test', false)).toBe(true)
    await view(event, 'org.test')
    await dom.click('[role=link]')
    expect.soft(open).toHaveBeenLastCalledWith(href)
    expect.soft(messageLinks(event)).toEqual([{ kind: 'link', href, text: href }])
    expect.soft(highlighted('[role=link]')).toBe('org.test')
    expect.soft(dom.container.querySelector('[role=link] strong')?.textContent).toBe(styled ? '.test/report' : undefined)
    await dom.click('[aria-label="Copy message"]')
    expect(copy).toHaveBeenLastCalledWith('Read ' + href + '。')
  }
})

it('keeps both addresses around a prose comma across native emphasis, search and copy', async () => {
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const first = 'https://a.test/one'
  const second = 'https://b.test/two'
  const content = [[{ tag: 'text', text: first + '，' }, { tag: 'text', text: second, style: ['bold'] }]]
  const post = { ...row, text: JSON.stringify({ zh_cn: { content } }) }
  const event = { ...post, parts: feishuMessageParts(post, 'styled')! }
  const term = 'one，https://b'
  await view(event, term)
  const links = messageLinks(event)
  expect(links.map(link => link.href)).toEqual([first, second])
  expect(matchesMessage({ ...event, parts: links }, 'b.test', false)).toBe(true)
  expect(highlighted('.log-turn__text')).toBe(term)
  expect(highlighted('[role=link] strong')).toBe('https://b')
  expect(Array.from(dom.container.querySelectorAll('[role=link]'), link => link.textContent)).toEqual([first, second])
  expect(open).not.toHaveBeenCalled()
  await dom.click('[role=link][title="' + second + '"]')
  expect(open).toHaveBeenCalledExactlyOnceWith(second)
  await dom.click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith(first + '，' + second)
})

it('preserves fullwidth letters, digits and halfwidth kana in complete message targets', async () => {
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const first = 'https://ａｂｃ．test/v１２３'
  const second = 'https://ｶﾀｶﾅ.test/ｶﾞｲﾄﾞ'
  const event: Message = { ...row, parts: [
    { kind: 'text', text: first + '，https://ｶﾀ' },
    { kind: 'text', text: 'ｶﾅ.test/ｶﾞｲﾄﾞ。https://a.test１２', style: { marks: ['italic'] } },
    { kind: 'text', text: '@b.test/private' }
  ] }
  await view(event, '１２３，https://ｶﾀｶﾅ')
  expect(messageLinks(event).map(link => link.href)).toEqual([first, second])
  expect(highlighted('.log-turn__text')).toBe('１２３，https://ｶﾀｶﾅ')
  expect(Array.from(dom.container.querySelectorAll('[role=link]'), link => link.textContent)).toEqual([first, second])
  for (const href of [first, second]) {
    const target = new URL(href).href
    await dom.click('[role=link][title="' + target + '"]')
    expect(open).toHaveBeenLastCalledWith(target)
  }
})

it('checks each complete target once across dense punctuation and split credentials', () => {
  const scan = vi.spyOn(terminalLinks, 'terminalUriTokens')
  const check = vi.fn(terminalLinks.terminalHttpLinkText)
  const read = createConversationReader(check, part => part.kind)
  for (const count of [4, 128]) {
    scan.mockClear()
    check.mockClear()
    const urls = Array.from({ length: count }, (_, index) => 'https://a.test/' + index + '?next=https://b.test/path')
    const text = 'https://a.test@b.test/private。' + urls.join('、')
    const parts: NonNullable<Message['parts']> = [
      { kind: 'text', text: 'https://a.test' },
      { kind: 'text', text: '@b.test/private。ht', style: { marks: ['bold'] } },
      { kind: 'text', text: urls.join('、').slice(2) }
    ]
    expect(read(parts).links.map(link => link.href)).toEqual(urls)
    expect(read(parts).text).toBe(text)
    expect(scan.mock.calls.reduce((total, [input]) => total + input.length, 0)).toBe(text.length)
    expect(check.mock.calls.flat()).toEqual(['https://a.test@b.test/private', ...urls])
  }
})

it('joins split schemes and words without crossing literal, code, action or authored link boundaries', async () => {
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const href = 'https://example.org/report'
  const event: Message = { ...row, kind: 'text', parts: [
    { kind: 'text', text: 'Re' },
    { kind: 'text', text: 'ad ht', style: { marks: ['italic'] } },
    { kind: 'text', text: 'tps://example.', style: { tone: 'success' } },
    { kind: 'text', text: 'org/report' },
    { kind: 'link', text: '.test', href: 'https://example.org/explicit' },
    { kind: 'text', text: ' https://example.org/literal', format: 'literal', style: { marks: ['bold'] } },
    { kind: 'text', text: ' https://', style: { marks: ['code'] } },
    { kind: 'text', text: 'example.org/code https://' },
    { kind: 'text', text: 'example.org/action', style: { role: 'action' } }
  ] }
  await view(event, 'read http')
  expect(highlighted('.log-turn__text')).toBe('Read http')
  expect(dom.container.querySelector('[role=link] em')?.textContent).toBe('ht')
  expect(dom.container.querySelector('[data-part-tone=success]')?.textContent).toBe('tps://example.')
  expect(dom.container.querySelector('.md, code [role=link], strong [role=link]')).toBeNull()
  expect(dom.container.querySelectorAll('[role=link]')).toHaveLength(2)
  expect(messageLinks(event).map(link => link.href)).toEqual([href, 'https://example.org/explicit'])
  await dom.click('[role=link]')
  expect(open).toHaveBeenCalledWith(href)
  const across = 'report.test https'
  expect(matchesMessage(event, across, false)).toBe(true)
  await view(event, across)
  expect(highlighted('.log-turn__text')).toBe(across)
  await dom.click('[role=link][title="https://example.org/explicit"]')
  expect(open).toHaveBeenLastCalledWith('https://example.org/explicit')
  await dom.click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith('Read ' + href + '.test https://example.org/literal https://example.org/code https://example.org/action')
})

it('does not open a safe-looking prefix of a styled credential URL or lose the next link', async () => {
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const event: Message = { ...row, parts: [
    { kind: 'text', text: 'https://example.org' },
    { kind: 'text', text: '@example.net/private ', style: { marks: ['underline'] } },
    { kind: 'text', text: 'https://example.org/public' }
  ] }
  await view(event, 'org@example')
  expect(highlighted('.log-turn__text')).toBe('org@example')
  expect(messageLabel(event)).toBe('https://example.org@example.net/private https://example.org/public')
  expect(messageLinks(event).map(link => link.href)).toEqual(['https://example.org/public'])
  expect(dom.container.querySelectorAll('[role=link]')).toHaveLength(1)
  await dom.click('[role=link]')
  expect(open).toHaveBeenCalledExactlyOnceWith('https://example.org/public')
})

it('keeps one authored heading around prose and a link across emphasis', async () => {
  const event: Message = { ...row, parts: [
    { kind: 'text', text: 'Plan https://example.', style: { role: 'title' } },
    { kind: 'text', text: 'org/plan', style: { role: 'title', marks: ['bold'] } },
    { kind: 'text', text: '\nNotes' }
  ] }
  await view(event, 'example.org')
  expect(dom.container.querySelectorAll('[role=heading]')).toHaveLength(1)
  expect(dom.container.querySelector('[role=heading]')?.textContent).toBe('Plan https://example.org/plan')
  expect(highlighted('[role=heading] [role=link]')).toBe('example.org')
})

it('keeps card runs actionable only for the complete prose URL when emphasis falls back to literal labels', async () => {
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const href = 'https://example.org/notes'
  const label = 'https://example.org/label'
  for (const size of [2, 1050]) {
    const prefix = Array.from({ length: size }, () => ({ tag: 'text', text: 'x', style: ['italic'] }))
    const elements = [[...prefix, { tag: 'text', text: ' ht' }, { tag: 'text', text: 'tps://example.', style: ['bold'] },
      { tag: 'text', text: 'org/notes ' }, { tag: 'button', text: { tag: 'plain_text', content: label } },
      { tag: 'text', text: ' ' }, { tag: 'code_span', content: label }]]
    const card = { ...row, kind: 'card' as const, text: JSON.stringify({ elements }) }
    const event = { ...card, parts: feishuMessageParts(card, 'styled')! }
    await view(event, 'https')
    expect(highlighted('[role=link]')).toBe('https')
    expect(dom.container.querySelectorAll('[role=link]')).toHaveLength(1)
    expect(messageLinks(event).map(link => link.href)).toEqual([href])
    expect(matchesMessage(event, '/label', false)).toBe(true)
    await dom.click('[role=link]')
    expect(open).toHaveBeenLastCalledWith(href)
    await dom.click('[aria-label="Copy message"]')
    expect(copy).toHaveBeenLastCalledWith('x'.repeat(size) + ' ' + href + ' ' + label + ' ' + label)
  }
})

it('finds and opens only the visible links of a captured HTML table in display order', async () => {
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const text = '<table><caption><a href="https://example.org/summary">Re<strong>port</strong></a></caption>' +
    '<tr><th>Owner</th></tr><tr><td><a href="https://example.org/team">Design</a></td></tr></table>'
  const event: Message = { ...row, parts: [{ kind: 'text', text, format: 'markdown' }] }
  await view(event, 'report')
  expect(highlighted('caption [role=link]')).toBe('Report')
  expect(messageLabel(event)).toBe('Report\nOwner\nDesign')
  expect(matchesMessage(event, 'report', false)).toBe(true)
  expect(matchesMessage(event, '/summary', false)).toBe(true)
  expect(matchesMessage(event, '<caption>', false)).toBe(false)
  expect(messageLinks(event).map(link => link.text)).toEqual(['Report', 'Design'])
  await dom.click('caption [role=link]')
  expect(open).toHaveBeenCalledWith('https://example.org/summary')
  await dom.click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith('Report\nOwner\nDesign')
})

it('reads Markdown cells from a native reply card through search, links and the clipboard', async () => {
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const body = feishuReplyCard('| 项目 | 进度 |\n|---|---|\n| **报告** | [计划](https://example.org/plan) |')
  const card = { ...row, kind: 'card' as const, text: JSON.stringify(body) }
  const event = { ...card, parts: feishuMessageParts(card, 'styled')! }
  await view(event, '计划')
  expect(dom.container.querySelector('td [role=link] mark')?.textContent).toBe('计划')
  expect(dom.container.querySelector('td strong')?.textContent).toBe('报告')
  expect(messageLinks(event)).toEqual([{ kind: 'link', text: '计划', href: 'https://example.org/plan' }])
  expect(matchesMessage(event, 'example.org/plan', false)).toBe(true)
  expect(matchesMessage(event, '**报告**', false)).toBe(false)
  expect(messageLabel(event)).toBe('项目\t进度\n报告\t计划')
  await dom.click('td [role=link]')
  expect(open).toHaveBeenCalledWith('https://example.org/plan')
  await dom.click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith('项目\t进度\n报告\t计划')
})

it('keeps plain columns and headings literal while reading only the declared Markdown column', async () => {
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const event: Message = { ...row, kind: 'card', parts: [{
    kind: 'table', header: ['Name', '[Owner](https://example.org/header)'], markdownColumns: [1],
    rows: [['**draft** https://example.org/plain', '[Re**view**](https://example.org/target)'],
      ['**draft**', '`sample` [private](https://user@example.org/secret)']]
  }] }
  const words = 'Name\t[Owner](https://example.org/header)\n**draft** https://example.org/plain\tReview\n**draft**\tsample private'
  await view(event, 'review')
  expect(highlighted('td [role=link]')).toBe('Review')
  expect(dom.container.querySelector('th [role=link], td:first-child strong, td:first-child [role=link]')).toBeNull()
  expect(dom.container.querySelectorAll('[role=link]')).toHaveLength(1)
  expect(dom.container.querySelector('td code')?.textContent).toBe('sample')
  expect(messageLinks(event)).toEqual([{ kind: 'link', text: 'Review', href: 'https://example.org/target' }])
  expect(matchesMessage(event, 'review', false)).toBe(true)
  expect(matchesMessage(event, '/target', false)).toBe(true)
  expect(matchesMessage(event, '/secret', false)).toBe(false)
  expect(messageLabel(event)).toBe(words)
  await dom.click('[role=link]')
  expect(open).toHaveBeenCalledWith('https://example.org/target')
  await dom.click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith(words)
})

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

it('reads a structured card in its original columns and keeps code and form labels inert during search and copy', async () => {
  const open = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const read = vi.spyOn(api.userContext, 'call')
  const href = 'https://example.org/review'
  const code = 'const review = "https://example.org/raw"'
  const text = JSON.stringify({ body: { elements: [
    { tag: 'heading', level: 2, content: '发布计划' },
    { tag: 'column_set', columns: [
      { tag: 'column', weight: 2, elements: [
        { tag: 'person', name: '林晓' }, { tag: 'emoji', key: 'OK' },
        { tag: 'text_tag', color: 'purple', text: { tag: 'plain_text', content: '已确认' } },
        { tag: 'markdown', content: '[Review](' + href + ')' }
      ] },
      { tag: 'column', weight: 1, elements: [
        { tag: 'code_block', language: 'ts', content: code },
        { tag: 'input', placeholder: { tag: 'plain_text', content: '填写备注' }, value: 'private' }
      ] }
    ] }
  ] } })
  const card = { ...row, kind: 'card' as const, text }
  const event = { ...card, parts: feishuMessageParts(card, 'structured')! }
  expect(matchesMessage(event, 'review', false)).toBe(true)
  await view(event, 'review')
  const body = dom.container.querySelector('.log-turn__text')!
  expect(body.querySelector('[role=heading][aria-level="2"]')?.textContent).toBe('发布计划')
  const columns = body.querySelectorAll('.conversation-column')
  expect(columns).toHaveLength(2)
  expect(columns[0]!.querySelector('[data-part-role=person]')?.textContent).toBe('林晓')
  const emoji = columns[0]!.querySelector('[data-part-role=emoji]')?.textContent
  expect(emoji).toBeTruthy()
  expect(columns[0]!.querySelector('[data-part-role=tag][data-part-tone=purple]')?.textContent).toBe('已确认')
  expect(columns[0]!.querySelector('[role=link] mark')?.textContent).toBe('Review')
  expect(columns[1]!.querySelector('pre[data-language=ts] code mark')?.textContent).toBe('review')
  expect(columns[1]!.querySelector('[data-part-role=action]')?.textContent).toBe('填写备注')
  expect(columns[1]!.querySelector('input, button, [role=link]')).toBeNull()
  expect(messageLinks(event).map(link => link.href)).toEqual([href])
  expect(open).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
  await dom.click('.conversation-column [role=link]')
  expect(open).toHaveBeenCalledExactlyOnceWith(href)
  await dom.click('[aria-label="Copy message"]')
  const words = copy.mock.calls[0]![0]
  expect(words).toContain(emoji!)
  expect(words).toContain(code)
  expect(words).toContain('填写备注')
  expect(words).not.toContain('private')
  expect(words.indexOf('已确认')).toBeLessThan(words.indexOf(code))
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

it('renders a shared event through the same card reader, keeps copy searchable and exposes the untouched original', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const text = JSON.stringify({summary:'Team hour',start_time:String(fixtureEpoch(20817, 36000)),end_time:String(fixtureEpoch(20817, 39600)),start_timezone:'Asia/Shanghai'})
  const saved = {...row,kind:'other' as const,nativeType:'share_calendar_event',text}
  const parts = feishuMessageParts(saved,'structured')!
  const event = {...saved,parts,presentation:feishuMessagePresentation(saved,parts)!}
  await view(event,fixtureClock(18, 0))
  expect(matchesMessage(event,fixtureClock(18, 0),false)).toBe(true)
  expect(highlighted('.conversation-card-body')).toBe(fixtureClock(18, 0))
  expect(dom.container.querySelector('.conversation-card-header [role=heading]')?.textContent).toBe('Team hour')
  expect(dom.container.querySelector('.log-turn__text')?.textContent).not.toContain(String(fixtureEpoch(20817, 36000)))
  await dom.click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledExactlyOnceWith(`Calendar event\nTeam hour\nTime  ${fixtureDayLabel(20817)} · ${fixtureClock(18, 0)}–${fixtureClock(19, 0)} (GMT+8)`)
  expect(dom.container.querySelector('.hi-original pre')?.textContent).toBe(text)
})
