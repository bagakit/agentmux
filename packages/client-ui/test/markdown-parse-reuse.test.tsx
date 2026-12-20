const { fixturePath: _reshape_fixturePath } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { markdownReadingGrammar } from '../src/lib/markdown-source.js'

import { AgentMarkdown, ConversationFormattedText, readConversationMarkdown } from '../src/components/AgentMarkdown.js'
import { ConversationParts, createConversationReader } from '../src/components/ConversationParts.js'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'

let root: Root, container: HTMLDivElement
const platform: ClientUiPlatform = { copyText: async () => true, overlayContainer: () => document.body, bindComposerFocus: () => () => {},
  renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
beforeEach(() => {
  vi.spyOn(markdownReadingGrammar, 'parse')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
async function render(node: ReactNode) { await act(async () => root.render(<ClientUiProvider platform={platform}>{node}</ClientUiProvider>)) }
function action(text: string) {
  const found = [...container.querySelectorAll<HTMLElement>('button,[role=link]')].find(node => node.textContent === text)
  expect(found, 'Actual current action ' + text).toBeDefined(); return found!
}

describe('current per-instance Markdown grammar result', () => {
  it('keeps unchanged syntax while every click uses the latest Host callback and path context', async () => {
    const calls: unknown[] = [], content = '[Web](https://example.com) [File](./a.ts:9:2)\n\n![Image](./a.png)'
    for (const [generation, sourcePath] of [[0, 'docs/guide.md'], [1, 'notes/guide.md']] as const) {
      await render(<AgentMarkdown content={content} documentMode sourcePath={sourcePath} workspaceRoot={_reshape_fixturePath("private/repo")}
        openHttpLink={url => calls.push({ generation, url })} openWorkspaceFile={(path, location) => calls.push({ generation, path, location })}
        renderWorkspaceImage={(path, alt) => <span data-image="">{generation}:{path}:{alt}</span>} />)
    }
    expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-image]')?.textContent).toBe('1:notes/a.png:Image')
    await act(async () => { action('Web').click(); action('File').click() })
    expect(calls).toEqual([{ generation: 1, url: 'https://example.com/' }, { generation: 1, path: 'notes/a.ts', location: { line: 9, column: 2 } }])
    await render(<AgentMarkdown content="# Fresh content" />)
    expect(container.textContent).toBe('Fresh content'); expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(2)
  })

  it('changes grammar only for effective plain, block or outline parsing while presentation remains current', async () => {
    await render(<AgentMarkdown content="See <https://example.com>" />)
    expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(0); expect(container.querySelector('[title]')).toBeNull()
    await render(<AgentMarkdown content="See <https://example.com>" inputMode />)
    expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(1); expect(container.querySelector('.md-input [title]')?.textContent).toBe('https://example.com')
    await render(<AgentMarkdown content="See <https://example.com>" />)
    expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(1); expect(container.textContent).toBe('See <https://example.com>')
    await render(<AgentMarkdown content="# Heading" inputMode />)
    expect(container.querySelector('.md-heading')?.textContent).toBe('# Heading'); expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(2)
    await render(<AgentMarkdown content="# Heading" documentMode inputMode />)
    expect(container.querySelector('h1')?.textContent).toBe('Heading'); expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(2)
    await render(<AgentMarkdown content="# Heading" documentMode outline />)
    expect(container.querySelector('.md-outline__trigger')).not.toBeNull(); expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(3)
    await render(<AgentMarkdown content="# Heading" documentMode outline readOnly />)
    expect(container.querySelector('.md-outline__trigger')).toBeNull(); expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(4)
    await render(<AgentMarkdown content="Fresh plain text." />)
    expect(container.textContent).toBe('Fresh plain text.'); expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(4)
  })

  it('keeps equal content independent across instances and re-parses after unmount', async () => {
    const content = '# Independent'
    await render(<><AgentMarkdown content={content} /><AgentMarkdown content={content} /></>)
    expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(2)
    await render(null)
    await render(<AgentMarkdown content={content} />)
    expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(3); expect(container.textContent).toBe('Independent')
  })
})

it('parses an original native message once across highlighting, copying and link discovery', async () => {
  const part = { format:'markdown' as const, text:'**Brief [link](https://example.org/brief)**' }
  const open = vi.fn(async (_href: string) => {})
  expect(readConversationMarkdown(part).text).toBe('Brief link')
  for (let pass = 0; pass < 5; pass++) {
    await render(<ConversationFormattedText part={part} openLink={open} decorateText={word => <mark data-pass={pass}>{word}</mark>} />)
    expect(container.querySelector<HTMLElement>('strong mark')?.dataset.pass).toBe(String(pass))
    expect(readConversationMarkdown(part).links).toEqual([{ href:'https://example.org/brief', text:'link' }])
  }
  expect(open).not.toHaveBeenCalled()
  expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(1)
  await act(async () => action('link').click())
  expect(open).toHaveBeenCalledWith('https://example.org/brief')
  await render(<ConversationFormattedText part={{ ...part, text:'**New**' }} openLink={open} />)
  expect(container.textContent).toBe('New')
  expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(2)
})

it('keeps inert image labels and formulas readable without mounting a Capsule or fetching an image', async () => {
  const part = { format:'markdown' as const, text:'![report](amux://capsule/123456789ABC)\n\n![chart](https://example.org/pixel) with $x+y$' }
  const open = vi.fn(async () => {})
  await render(<ConversationFormattedText part={part} openLink={open} decorateText={text => <mark>{text}</mark>} />)
  expect(container.querySelector('img,[role=link],[data-capsule-embed]')).toBeNull()
  expect([...container.querySelectorAll('.md-image-attachment mark')].map(node => node.textContent)).toEqual(['report', 'chart'])
  expect(container.querySelector('.md-math')?.textContent).toBe('$x+y$')
  expect(readConversationMarkdown(part).text).toBe('report\nchart with $x+y$')
  expect(readConversationMarkdown(part).links).toEqual([])
  expect(open).not.toHaveBeenCalled()
})

it('reads the caption and links in the displayed order of an HTML table', async () => {
  const part = { format: 'markdown' as const, text: [
    '<table><caption><a href="https://example.org/summary">Report</a> summary</caption>',
    '<tbody><tr><td><a href="https://example.org/details">Details</a></td></tr></tbody>',
    '<thead><tr><th>Title</th></tr></thead></table>'
  ].join('') }
  const open = vi.fn(async (_href: string) => {})
  await render(<ConversationFormattedText part={part} openLink={open} />)
  expect(container.querySelector('table')?.textContent).toBe('Report summaryTitleDetails')
  expect(readConversationMarkdown(part).text).toBe('Report summary\nTitle\nDetails')
  expect(readConversationMarkdown(part).links).toEqual([
    { text: 'Report', href: 'https://example.org/summary' },
    { text: 'Details', href: 'https://example.org/details' }
  ])
  await act(async () => action('Report').click())
  expect(open).toHaveBeenCalledWith('https://example.org/summary')
  expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(1)
})

it('reuses each declared Markdown cell across reading, rendering and callback changes', async () => {
  const part = {
    header: ['*Key*', '**Value**'], markdownColumns: [1],
    rows: [['**plain**', '**one**\n\n- [two](https://example.org/second)'], ['three', '`four`']]
  }
  const calls: string[] = []
  for (const pass of ['first', 'next']) {
    await render(<ConversationFormattedText part={part} openLink={async href => { calls.push(pass + href) }} />)
    expect(container.querySelector('th strong, td:first-child strong')).toBeNull()
    expect(container.querySelector('td strong')?.textContent).toBe('one')
    expect(container.querySelector('td li [role=link]')?.textContent).toBe('two')
    expect(readConversationMarkdown(part).text).toBe('*Key*\t**Value**\n**plain**\tone\ntwo\nthree\tfour')
    expect(readConversationMarkdown(part).links).toEqual([{ text: 'two', href: 'https://example.org/second' }])
  }
  expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(2)
  await act(async () => action('two').click())
  expect(calls).toEqual(['nexthttps://example.org/second'])
  await render(<ConversationFormattedText part={{ ...part, rows: [['**plain**', '*updated*']] }} openLink={async () => {}} />)
  expect(container.querySelector('td em')?.textContent).toBe('updated')
  expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(3)
})

it('reads rich titles and keeps folded attachment views unmounted until the body is requested', async () => {
  const read = createConversationReader(token => token, part => part.name!)
  const style = {role:'title' as const}
  const href = 'https://example.org/plan'
  const reading = read([
    {kind:'text',format:'markdown',text:`**本周** [计划](${href}) &amp; 数字`,style,disclosure:{size:1,expanded:false}},
    {kind:'text',text:'\nInside\n'},
    {kind:'link',href,text:'范围',style,disclosure:{titleSize:2,size:200,expanded:false}},
    {kind:'text',text:'说明',style},
    ...Array.from({length:200},(_,index) => ({kind:'file' as const,resourceId:String(index),name:`asset-${index}.pdf`}))
  ])
  const open = vi.fn(async () => {})
  const resource = vi.fn((_part: unknown, label: ReactNode) => <span data-asset="">{label}</span>)
  const display = (term: string) => render(<ConversationParts reading={reading} term={term} openLink={open} renderResource={resource} />)
  await display('')
  expect(reading.text).toContain('本周 计划 & 数字\nInside\n范围说明asset-0.pdf')
  expect(reading.links.map(link => link.href)).toEqual([href,href])
  expect(container.querySelector('summary strong')?.textContent).toBe('本周')
  expect(container.querySelectorAll('summary')[1]?.textContent).toBe('范围说明')
  await act(async () => action('计划').click())
  expect(open).toHaveBeenCalledWith(href)
  await display('数字')
  expect(container.querySelector('summary mark')?.textContent).toBe('数字')
  expect(resource).not.toHaveBeenCalled()
  await display('asset-129')
  expect(container.querySelectorAll('[data-asset]')).toHaveLength(200)
  expect(container.querySelector('[data-asset] mark')?.textContent).toBe('asset-129')
  await display('')
  expect(container.querySelectorAll('[data-asset]')).toHaveLength(0)
  await act(async () => container.querySelectorAll('summary')[1]!.click())
  expect(container.querySelectorAll('[data-asset]')).toHaveLength(200)
  expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(1)
})

it('aligns a phrase once across title, emoji and emphasis without breaking the destination or highlight', async () => {
  const href = 'https://example.org/report'
  const reading = createConversationReader()([
    { kind: 'text', text: '报告', style: { role: 'title', level: 3, align: 'center' } },
    { kind: 'text', text: '📊', style: { role: 'emoji', align: 'center' } },
    { kind: 'text', text: ' https://example.', style: { align: 'center' } },
    { kind: 'text', text: 'org/report', style: { align: 'center', marks: ['bold'] } }
  ])
  const open = vi.fn(async () => {})
  await render(<ConversationParts reading={reading} term="告📊" openLink={open} renderResource={() => null} />)
  const line = container.querySelectorAll('[data-part-align=center]')
  expect(line).toHaveLength(1)
  expect(line[0]!.querySelector('[aria-level="3"] mark')?.textContent).toBe('告')
  expect(line[0]!.querySelector('[data-part-role=emoji] mark')?.textContent).toBe('📊')
  expect(line[0]!.querySelector('[role=link] strong')?.textContent).toBe('org/report')
  await act(async () => action(href).click())
  expect(open).toHaveBeenCalledExactlyOnceWith(href)
})

it('reads weighted columns in order and reveals only the matching folded content', async () => {
  const href = 'https://example.org/brief'
  const reading = createConversationReader()([
    { kind: 'columns', sizes: [1, 4], weights: [1, 2] },
    { kind: 'text', text: 'Brief', style: { role: 'title', level: 2, align: 'right' } },
    { kind: 'text', text: 'Details', style: { role: 'title' }, disclosure: { size: 3, expanded: false } },
    { kind: 'columns', sizes: [1, 1] },
    { kind: 'text', text: '[Summary](' + href + ')', format: 'markdown' },
    { kind: 'image', resourceId: 'sample', name: 'proof.png' },
    { kind: 'text', text: 'End' }
  ])
  const open = vi.fn(async () => {})
  const image = vi.fn((_part: unknown, label: ReactNode) => <span data-picture="">{label}</span>)
  const display = (term: string) => render(<ConversationParts reading={reading} term={term} openLink={open} renderResource={image} />)
  await display('')
  const columns = container.querySelectorAll<HTMLElement>('.conversation-columns > .conversation-column')
  expect(Array.from(columns, col => col.textContent)).toEqual(['Brief', 'Details'])
  expect(Array.from(columns, col => col.style.flexGrow)).toEqual(['1', '2'])
  expect(columns[0]!.querySelector('[role=heading][aria-level="2"][data-part-align=right]')?.textContent).toBe('Brief')
  expect(container.textContent).toBe('BriefDetailsEnd')
  expect(image).not.toHaveBeenCalled()
  await display('proof')
  expect(columns[1]!.querySelector('details[open] [data-picture] mark')?.textContent).toBe('proof')
  expect(Array.from(columns[1]!.querySelectorAll('.conversation-column'), col => col.textContent)).toEqual(['Summary', 'proof.png'])
  expect(open).not.toHaveBeenCalled()
  await act(async () => action('Summary').click())
  expect(open).toHaveBeenCalledExactlyOnceWith(href)
  await display('')
  expect(container.textContent).toBe('BriefDetailsEnd')
  await act(async () => columns[1]!.querySelector('summary')!.click())
  expect(columns[1]!.querySelector('[data-picture]')?.textContent).toBe('proof.png')
  expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(1)
})

it('reveals a match inside nested sections and restores the original fold without losing attachment text', async () => {
  const read = createConversationReader(token=>token, part=>part.name ?? part.kind)
  const title = (text:string, size:number) => ({kind:'text' as const,text,style:{role:'title' as const},disclosure:{size,expanded:false}})
  const reading = read([title('Launch',4),title('Files',2),{kind:'text',text:'请看'},
    {kind:'file',resourceId:'doc',name:'报告.pdf'},{kind:'image',resourceId:'photo'},
    title('Other',1),{kind:'link',text:'Unrelated',href:'https://example.org/other-report'}])
  const display = (term:string) => render(<ConversationParts reading={reading} term={term}
    openLink={vi.fn()} renderResource={(part,label)=><span data-resource={part.resourceId}>{label}</span>} />)
  const states = () => Array.from(container.querySelectorAll('details'), panel => panel.open)
  await display('')
  expect(states()).toEqual([false,false])
  expect(reading.text).toContain('请看报告.pdf[image]')
  await display('看报告')
  expect(states()).toEqual([true,true,false])
  expect([...container.querySelectorAll('mark')].map(mark=>mark.textContent).join('')).toBe('看报告')
  await display('[image]')
  expect(states()).toEqual([true,false,false])
  expect(container.querySelector('[data-resource="photo"] mark')?.textContent).toBe('[image]')
  await display('')
  expect(states()).toEqual([false,false])
  await display('other-report')
  expect(states()).toEqual([false,true])
  await display('')
  await act(async () => container.querySelector('summary')!.click())
  expect(states()).toEqual([true,false,false])
  await display('Unrelated')
  expect(states()).toEqual([true,false,true])
  await display('')
  expect(states()).toEqual([true,false,false])
})

it('scans each complete address once per projection and reuses the same Markdown during search', async () => {
  const address = vi.fn((token: string) => token)
  const read = createConversationReader(address, part => part.kind)
  const open = vi.fn(async (_href: string) => {})
  const shared = { kind: 'text' as const, text: ' **Shared** [report](https://example.org/target)', format: 'markdown' as const }
  for (const count of [4, 40]) {
    address.mockClear()
    const urls = Array.from({ length: count }, (_, index) => 'https://example.org/' + index)
    const parts = [...Array.from(urls.join(' '), (text, index) => ({
      kind: 'text' as const, text, ...(index % 2 && { style: { tone: 'info' as const } })
    })), shared]
    for (const term of ['org/', 'shared report', '']) {
      const reading = read(parts)
      expect(reading.links.map(link => link.href)).toEqual([...urls, 'https://example.org/target'])
      expect(reading.text).toBe(urls.join(' ') + 'Shared report')
      await render(<ConversationParts reading={reading} term={term} openLink={open} renderResource={() => null} />)
      expect(container.querySelectorAll('[role=link]')).toHaveLength(count + 1)
      const marked = Array.from(container.querySelectorAll('mark'), mark => mark.textContent).join('')
      expect(marked).toBe(term === 'org/' ? term.repeat(count) : term ? 'Shared report' : '')
    }
    expect(address.mock.calls.flat()).toEqual(urls)
    expect(markdownReadingGrammar.parse).toHaveBeenCalledTimes(1)
    await act(async () => action(urls.at(-1)!).click())
    expect(open).toHaveBeenLastCalledWith(urls.at(-1))
  }
})
