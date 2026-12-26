import type { ContextMessagePart, ContextSignal } from '@agentmux/core'
import { readContextContent } from '@agentmux/client-ui/agent-markdown'
import { ConversationParts, createConversationReader } from '@agentmux/client-ui/components/ConversationParts'
import * as terminalLinks from '@agentmux/client-ui/terminal-path-link'
import { Window } from 'happy-dom'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { messageLinks, projectedText } from '../../../apps/desktop/src/renderer/src/components/human-context/MessageContent'
import { markdownReadingGrammar } from '../src/lib/markdown-source.js'

vi.mock('../../../apps/desktop/src/renderer/src/lib/api', () => ({ api: {} }))

const card: ContextSignal = {
  id: 'message', senderId: 'author', at: 1, kind: 'card',
  text: '{"callback":"private","translations":["other language"],"image":"unused"}',
  resources: ['unused', 'doc', 'photo']
}
const reader = createConversationReader()

afterEach(() => { vi.restoreAllMocks() })

it('shares complete address checks and safe attachment labels with desktop copy and link search', () => {
  const boundary = vi.spyOn(terminalLinks, 'terminalHttpLinkText')
  const first = 'https://ａｂｃ．test/v１２３'
  const second = 'HtTpS://例子.test/task(2)'
  const parts: ContextMessagePart[] = [
    { kind: 'text', text: first + '，HtTpS://例' },
    { kind: 'text', text: '子.test/task(2)).中文', style: { marks: ['bold'] } },
    { kind: 'file', resourceId: 'doc', name: 'folder\\..\u202e报告.pdf' },
    { kind: 'image', resourceId: 'photo' }
  ]
  const row = { ...card, sequence: 1, truncated: false, parts }
  const text = `${first}，${second}).中文报告.pdf[image]`
  expect(readContextContent(card, parts)).toEqual({
    text, links: [first, second], media: [{ kind: 'file', name: '报告.pdf' }, { kind: 'image' }]
  })
  expect(boundary).toHaveBeenCalledTimes(2)
  boundary.mockClear()
  expect(projectedText(parts)).toBe(text)
  expect(messageLinks(row).map(link => link.href)).toEqual([first, second])
  expect(boundary).toHaveBeenCalledTimes(2)
})

it('exposes the same notice links on desktop and in context without opening structured originals', () => {
  const href = 'https://example.org/release'
  const notice = { ...card, sequence: 1, truncated: false, kind: 'other' as const, text: `[deploy] ${href}` }
  expect(messageLinks(notice).map(link => link.href)).toEqual([href])
  expect(readContextContent(notice, undefined)?.links).toEqual([href])
  expect(messageLinks({ ...notice, text: JSON.stringify([0, { callback: href }]) })).toEqual([])
  expect(messageLinks({ ...notice, truncated: true })).toEqual([])
})

it('reads across styled fragments and separates visible labels from complete link targets', () => {
  const parts: ContextMessagePart[] = [
    { kind: 'text', text: '验' },
    { kind: 'text', text: '收 ht', style: { marks: ['italic'] } },
    { kind: 'text', text: 'tps://example.', style: { tone: 'info' } },
    { kind: 'text', text: 'org/task，' },
    { kind: 'link', text: '排期', href: 'https://example.org/plan' },
    { kind: 'text', text: ' https://literal.test', format: 'literal' },
    { kind: 'text', text: ' https://button.test', style: { role: 'action' } },
    { kind: 'text', text: ' https://code.test', style: { marks: ['code'] } }
  ]
  const content = readContextContent(card, parts)
  expect(content).toEqual({
    text: '验收 https://example.org/task，排期 https://literal.test https://button.test https://code.test',
    links: ['https://example.org/task', 'https://example.org/plan'], media: []
  })
  expect(content?.text).toBe(reader(parts).text)
  expect(content?.links).toEqual(reader(parts).links.map(link => link.href))
})

it('shares the rich title, folded table cells, link order and highlights with the rendered reader', () => {
  const parse = vi.spyOn(markdownReadingGrammar, 'parse')
  const parts: ContextMessagePart[] = [
    { kind: 'text', text: '**本周** &amp; ', format: 'markdown', style: { role: 'title' },
      disclosure: { titleSize: 2, size: 2, expanded: false } },
    { kind: 'link', text: '计划', href: 'https://example.org/title', style: { role: 'title' } },
    { kind: 'text', text: '\n' },
    { kind: 'table', header: ['**项目**', '事项', '*状态*'], markdownColumns: [1, 2], rows: [
      ['**原文**', '交**付** [报告](https://example.org/report)', '`通过`'],
      ['[保留](https://literal.test)', '![图](https://image.test)', '[详情](https://example.org/detail)']
    ] }
  ]
  const content = readContextContent(card, parts)
  expect(content).toEqual({
    text: '本周 &计划\n**项目**\t事项\t*状态*\n**原文**\t交付 报告\t通过\n[保留](https://literal.test)\t图\t详情',
    links: ['https://example.org/title', 'https://example.org/report', 'https://example.org/detail'], media: []
  })
  const reading = reader(parts)
  expect(content?.text).toBe(reading.text)
  const view = new Window()
  try {
    const root = view.document.createElement('div')
    const open = vi.fn(async () => {})
    root.innerHTML = renderToStaticMarkup(<ConversationParts reading={reading} term="交付" openLink={open} renderResource={() => null} />)
    expect(root.querySelector('summary')?.textContent).toBe('本周 &计划')
    expect(Array.from(root.querySelectorAll('td mark'), mark => mark.textContent).join('')).toBe('交付')
    expect(Array.from(root.querySelectorAll('[role=link]'), link => link.getAttribute('title'))).toEqual(content?.links)
    expect(root.querySelector('img')).toBeNull()
    expect(open).not.toHaveBeenCalled()
    expect(parse).toHaveBeenCalledTimes(5)
  } finally { view.close() }
})

it('follows the displayed row and column order for Markdown and HTML tables without following inert targets', () => {
  const parts: ContextMessagePart[] = [
    { kind: 'text', format: 'markdown', text: '| 项目 | 状态 |\n| --- | --- |\n| [方案](https://example.org/plan) | **已定** |' },
    { kind: 'text', text: '\n' },
    { kind: 'text', format: 'markdown', text: '<table><caption>进度</caption>' +
      '<tbody><tr><td><a href="https://example.org/report">交付</a></td><td>验收</td></tr></tbody>' +
      '<thead><tr><th>第一列</th><th>第二列</th></tr></thead></table>' },
    { kind: 'text', text: '\n' },
    { kind: 'text', format: 'markdown', text: '[只读](file:///draft) `https://code.test`' }
  ]
  const content = readContextContent(card, parts)
  expect(content).toEqual({
    text: '项目\n状态\n方案\n已定\n进度\n第一列\n第二列\n交付\n验收\n只读 https://code.test',
    links: ['https://example.org/plan', 'https://example.org/report'], media: []
  })
  expect(content?.text).toBe(reader(parts).text)
})

it('finds and highlights details summaries in order without exposing closed bodies or their links', () => {
  const parts: ContextMessagePart[] = [{ kind: 'text', format: 'markdown', text: [
    '开头',
    '<details><summary>第<b>一</b><a href="https://example.org/one">节</a></summary>',
    '[隐藏](https://example.org/hidden)',
    '</details>',
    '<details open><summary>第<a href="https://example.org/two">二节</a></summary>',
    '[正文](https://example.org/body)',
    '</details>',
    '结尾'
  ].join('\n\n') }]
  const content = readContextContent(card, parts)
  expect(content).toEqual({
    text: '开头\n第一节\n第二节\n正文\n结尾',
    links: ['https://example.org/one', 'https://example.org/two', 'https://example.org/body'], media: []
  })
  const reading = reader(parts)
  expect(reading.text).toBe(content?.text)
  expect(reading.links.map(link => link.href)).toEqual(content?.links)
  expect(projectedText(parts)).toBe(content?.text)
  expect(messageLinks({ ...card, sequence: 1, truncated: false, parts }).map(link => link.href)).toEqual(content?.links)
  const view = new Window()
  try {
    const root = view.document.createElement('div')
    const open = vi.fn(async () => {})
    for (const term of ['第一节', '第二节', '正文', '结尾']) {
      root.innerHTML = renderToStaticMarkup(<ConversationParts reading={reading} term={term} openLink={open} renderResource={() => null} />)
      expect(Array.from(root.querySelectorAll('details'), panel => panel.open)).toEqual([false, true])
      expect(Array.from(root.querySelectorAll(term.endsWith('节') ? 'summary mark' : 'p mark'), mark => mark.textContent).join('')).toBe(term)
    }
    expect(open).not.toHaveBeenCalled()
  } finally { view.close() }
})

it('keeps every selected attachment position and checks the current resource list on each read', () => {
  const parts: ContextMessagePart[] = [
    { kind: 'image', resourceId: 'photo' }, { kind: 'text', text: '请看' },
    { kind: 'file', resourceId: 'doc', name: 'folder/报告.pdf' },
    { kind: 'audio', resourceId: 'stale', name: 'secret.mp3' },
    { kind: 'image', resourceId: 'photo' }
  ]
  const content = readContextContent(card, parts)
  expect(content).toEqual({
    text: '[image]请看报告.pdf[image]', links: [],
    media: [{ kind: 'image' }, { kind: 'file', name: '报告.pdf' }, { kind: 'image' }]
  })
  expect(content?.text).toBe(reader(parts.filter(part => !('resourceId' in part) || part.resourceId !== 'stale')).text)
  expect(readContextContent({ ...card, resources: [] }, parts)).toEqual({ text: '请看', links: [], media: [] })
  expect(readContextContent(card, [parts[3]!])).toBeUndefined()
})

it('parses only nonempty Markdown cells once as literal columns and attachment occurrences grow', () => {
  const parse = vi.spyOn(markdownReadingGrammar, 'parse')
  for (const count of [2, 64]) {
    parse.mockClear()
    const literals = Array<string>(count).fill('**literal**')
    const parts: ContextMessagePart[] = [
      { kind: 'table', header: ['Header', ...literals], markdownColumns: [0], rows: [['**cell**', ...literals], ['', ...literals]] },
      ...Array.from({ length: count }, () => ({ kind: 'file' as const, resourceId: 'doc', name: 'note' }))
    ]
    const content = readContextContent(card, parts)
    expect(content?.text).toBe('Header' + '\t**literal**'.repeat(count) + '\ncell' + '\t**literal**'.repeat(count) +
      '\n' + '\t**literal**'.repeat(count) + 'note'.repeat(count))
    expect(content?.media).toHaveLength(count)
    expect(reader(parts).text).toBe(content?.text)
    expect(parse).toHaveBeenCalledTimes(1)
  }
})

it('uses the block layout once while preserving structural line breaks in copy and search', () => {
  const br = { kind:'text',text:'\n' } as const
  const parts: ContextMessagePart[] = [
    { kind:'text',text:'标题',style:{role:'title'},disclosure:{size:6,expanded:false} },
    br, { kind:'columns',sizes:[1,1] }, { kind:'text',text:'第一列' }, { kind:'text',text:'第二列' }, br, { kind:'text',text:'尾注' }
  ]
  const reading = reader(parts)
  expect(reading.text).toBe('标题\n第一列\n第二列\n尾注')
  const html = renderToStaticMarkup(<ConversationParts reading={reading} term="第二列" openLink={async () => {}} renderResource={() => null} />)
  const view = new Window()
  try {
    const root = view.document.createElement('div')
    root.innerHTML = html
    expect(root.querySelector('details[open] mark')?.textContent).toBe('第二列')
    expect(root.querySelector('summary')?.nextSibling?.textContent).toBe('第一列第二列')
    expect(root.querySelector('.conversation-columns')?.nextSibling?.textContent).toBe('尾注')
  } finally { view.close() }
})

it('keeps adjacent aligned captions distinct and consumes just one leading disclosure break', () => {
  const parts: ContextMessagePart[] = [
    {kind:'text',text:'夏日放映',style:{role:'title',align:'center'}},
    {kind:'text',text:'露天剧场',style:{role:'note',align:'center'}},
    {kind:'text',text:'联络',style:{role:'title'},disclosure:{size:1,expanded:true}},
    {kind:'text',text:'\n联系前台'}
  ]
  const reading = reader(parts)
  const html = renderToStaticMarkup(<ConversationParts reading={reading} openLink={async () => {}} renderResource={() => null} />)
  const view = new Window()
  try {
    const root = view.document.createElement('div')
    root.innerHTML = html
    expect(Array.from(root.querySelectorAll('[data-part-align="center"]'), item => item.textContent)).toEqual(['夏日放映','露天剧场'])
    expect(root.querySelector('summary')?.nextSibling?.textContent).toBe('联系前台')
    expect(reading.text).toContain('联络\n联系前台')
  } finally { view.close() }
})

it('leaves structural gaps around adjacent sections in search and copy only, including rich summaries', () => {
  const title = {role:'title'} as const
  const br = {kind:'text',text:'\n'} as const
  const parts: ContextMessagePart[] = [
    {kind:'text',text:'Brief',style:title}, br,
    {kind:'text',text:'**Batch A**',format:'markdown',style:title,disclosure:{size:1,expanded:false}},
    {kind:'text',text:'\nOne'}, br,
    {kind:'text',text:'Batch B',style:title,disclosure:{size:1,expanded:false}},
    {kind:'text',text:'\nTwo'}, {kind:'text',text:'\nFooter\n\nKeep this gap'}
  ]
  const reading = reader(parts, {kind:'card',headerSize:1})
  expect(reading.text).toBe('Brief\nBatch A\nOne\nBatch B\nTwo\nFooter\n\nKeep this gap')
  const html = renderToStaticMarkup(<ConversationParts reading={reading} term="Two" openLink={async () => {}} renderResource={() => null} />)
  const view = new Window()
  try {
    const root = view.document.createElement('div')
    root.innerHTML = html
    const [first, second] = root.querySelectorAll('details')
    expect(first!.querySelector('summary strong')?.textContent).toBe('Batch A')
    expect(first!.textContent).not.toContain('One')
    expect(first!.nextSibling).toBe(second)
    expect(second!.querySelector('mark')?.textContent).toBe('Two')
    expect(second!.nextSibling?.textContent).toBe('Footer\n\nKeep this gap')
  } finally { view.close() }
})
