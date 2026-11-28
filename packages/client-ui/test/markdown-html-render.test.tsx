// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentMarkdown } from '../src/components/AgentMarkdown.js'
import { MarkdownRemoteImage } from '../src/components/MarkdownRemoteImage.js'
import { MarkdownExcerpt } from '../src/components/MarkdownExcerpt.js'
import { parseAgentMarkdown } from '../src/lib/agent-markdown.js'
// The component's own parser import is wrapped so tests can count real parses of the rendered content.
const parses = vi.hoisted(() => ({ document: 0, blocks: 0 }))
vi.mock('../src/lib/agent-markdown.js', async original => {
  const actual = await original<typeof import('../src/lib/agent-markdown.js')>()
  return { ...actual,
    parseAgentMarkdown: (source: string) => { parses.blocks++; return actual.parseAgentMarkdown(source) },
    parseAgentMarkdownDocument: (source: string) => { parses.document++; return actual.parseAgentMarkdownDocument(source) } }
})
import { markdownImageReferences } from '../src/lib/conversation-image-references.js'
import { conversationReplyPreview } from '../src/lib/conversation-reply-preview.js'
import { conversationFiles } from '../src/lib/conversation-files.js'
import { mountThemeRuntime, updateThemeSelection } from '../src/theme/runtime.js'
import { ReadingFindBodies } from '../src/lib/reading-find-body.js'
import { ConversationBodyWork } from '../src/lib/conversation-body-work.js'
import { ConversationBodyWorkContext } from '../src/components/ConversationProgressiveBody.js'
import { ClientUiProvider } from '../src/platform.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const WORKSPACE = '/workspace/repo'
let container: HTMLDivElement, root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})
async function render(node: ReactNode) { await act(async () => root.render(node)) }
function element<T extends HTMLElement = HTMLElement>(selector: string, scope: ParentNode = container): T {
  const match = scope.querySelector<T>(selector)
  expect(match, `Mounted Markdown element ${selector}`).not.toBeNull()
  return match!
}
function all<T extends HTMLElement = HTMLElement>(selector: string, scope: ParentNode = container): T[] {
  return Array.from(scope.querySelectorAll<T>(selector))
}
async function click(target: HTMLElement) {
  await act(async () => target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
}
const workspaceImage = (path: string, alt: string) => <img data-workspace-image={path} alt={alt} />

describe('README HTML subset rendering', () => {
  it('retains both image dimensions and height-only sizing through the original port', async () => {
    await render(<AgentMarkdown documentMode workspaceRoot={WORKSPACE} sourcePath="docs/README.md" renderWorkspaceImage={workspaceImage}
      content={'<img src="hero.webp" width="120" height="30"><img src="hero.webp" height="30"><img src="hero.webp" width="72%" height="50%">'} />)
    const frames = all<HTMLElement>('.md-image-frame')
    expect(frames).toHaveLength(3)
    expect(frames.map(frame => [frame.style.width, frame.style.height, frame.style.getPropertyValue('--md-image-height'), frame.style.getPropertyValue('--md-image-width')]))
      .toEqual([['120px', '30px', '30px', '100%'], ['', '30px', '30px', 'auto'], ['72%', '50%', '50%', '100%']])
    expect(all('img[data-workspace-image]')).toHaveLength(3)
    expect(all('img[height], img[width]')).toHaveLength(0)
  })

  it('keeps rejected link labels inert while ordinary bare file paths remain actionable', async () => {
    const openWorkspaceFile = vi.fn(), openHttpLink = vi.fn()
    await render(<AgentMarkdown documentMode workspaceRoot={WORKSPACE} sourcePath="README.md" openWorkspaceFile={openWorkspaceFile} openHttpLink={openHttpLink}
      content={'<a href="javascript:alert(1)"><b>docs/guide.md</b></a> <a href="data:text/html,x">docs/data.md</a> <a href="../../outside.md">docs/escape.md</a>\n\nBare docs/ordinary.md'} />)
    expect(all<HTMLAnchorElement>('a.md-link--file').map(link => link.textContent)).toEqual(['docs/ordinary.md'])
    expect(container.textContent).toContain('docs/guide.md')
    await click(element('a.md-link--file'))
    expect(openWorkspaceFile).toHaveBeenCalledWith('docs/ordinary.md', undefined, expect.anything())
    expect(openWorkspaceFile).toHaveBeenCalledTimes(1)
    expect(openHttpLink).not.toHaveBeenCalled()
  })

  it('keeps object-looking rejected labels inert with the real Host renderer installed', async () => {
    await render(<ClientUiProvider platform={{ copyText: async () => true, overlayContainer: () => container,
      bindComposerFocus: () => () => {}, renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null,
      renderIcon: () => null, renderObjectLink: reference => <button data-object-uri={reference.uri}>object</button> }}>
      <AgentMarkdown content={'**Lead**\n\n<a href="javascript:alert(1)">amux://agent/label</a>\n\namux://agent/bare'} />
    </ClientUiProvider>)
    expect(all<HTMLElement>('[data-object-uri]').map(button => button.dataset.objectUri)).toEqual(['amux://agent/bare'])
    expect(container.textContent).toContain('amux://agent/label')
  })

  it('keeps rejected link labels in deferred find and out of the image gallery', async () => {
    const path = '/home/user/.agentmux/pasted/label.png'
    const content = 'Lead. '.repeat(400) + `\n\n<a href="javascript:alert(1)">${path}</a>`
    expect(markdownImageReferences(content, parseAgentMarkdown(content), false, () => true)).toEqual([])
    const readers: (() => readonly string[])[] = []
    const registry = { register(body: { read(): readonly string[] }) { readers.push(() => body.read()); return () => {} } }
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
    const work = new ConversationBodyWork(), readPastedImage = vi.fn(async () => { throw new Error('A literal label must not request an image') })
    try {
      await render(<ReadingFindBodies.Provider value={registry}><ConversationBodyWorkContext.Provider value={{ work, active: true }}>
        <AgentMarkdown documentMode content={content} readPastedImage={readPastedImage} /></ConversationBodyWorkContext.Provider></ReadingFindBodies.Provider>)
      expect(readers).toHaveLength(1)
      expect(readers[0]!().join('\n')).toContain(path)
      expect(readPastedImage).not.toHaveBeenCalled()
    } finally { work.disconnect() }
  })

  it('keeps table width work linear in the number of authored cells', async () => {
    const parse = vi.spyOn(Number, 'parseFloat'), samples: number[] = []
    try {
      for (const columns of [8, 16]) {
        parse.mockClear()
        // Both samples mount a fresh table, including the same visibility effects.
        await render(<AgentMarkdown key={columns} documentMode content={`<table><tr>${'<td width="3%">cell</td>'.repeat(columns)}</tr></table>`} />)
        const cells = all<HTMLTableCellElement>('td')
        expect(cells).toHaveLength(columns)
        expect(cells.map(cell => Number(cell.style.width.slice(0, -1)))).toEqual(Array(columns).fill(100 / columns))
        const authoredReads = parse.mock.calls.filter(([value]) => value === '3%').length
        expect(authoredReads).toBeGreaterThan(0)
        samples.push(authoredReads)
      }
      expect(samples).toHaveLength(2)
      expect(samples[1]!).toBeLessThanOrEqual(samples[0]! * 2.5)
    } finally { parse.mockRestore() }
  })

  it('renders alignment, authored size and inline marks without any author attribute reaching the DOM', async () => {
    await render(<AgentMarkdown documentMode workspaceRoot={WORKSPACE} sourcePath="docs/README.md" renderWorkspaceImage={workspaceImage}
      content={'<div align="center">\n\n<img src="hero.webp" alt="Hero" width="72%" onerror="steal()" style="position:fixed">\n\n<b>Bold</b> H<sub>2</sub>O x<sup>2</sup> <kbd>Ctrl</kbd>\n\n</div>'} />)
    expect(element('.md-container').getAttribute('data-align')).toBe('center')
    const frame = element('.md-image-frame')
    expect(frame.style.width).toBe('72%')
    expect(element('[data-workspace-image]', frame).getAttribute('data-workspace-image')).toBe('docs/hero.webp')
    expect(all('sub.md-sub')).toHaveLength(1)
    expect(all('sup.md-sup')).toHaveLength(1)
    expect(all('kbd.md-kbd')).toHaveLength(1)
    expect(container.innerHTML).not.toMatch(/onerror|steal|position:\s*fixed/u)
    expect(container.textContent).not.toMatch(/<\/?(?:div|img|sub|sup|kbd|b)\b/u)
  })

  it('routes HTML links through the same Host destinations as Markdown links', async () => {
    const openHttpLink = vi.fn(), openWorkspaceFile = vi.fn()
    await render(<AgentMarkdown documentMode workspaceRoot={WORKSPACE} sourcePath="docs/README.md" openHttpLink={openHttpLink} openWorkspaceFile={openWorkspaceFile}
      content={'<a href="https://example.com/x">web</a> <a href="guide.md">file</a> <a href="javascript:alert(1)">script</a> <a href="../../outside.md">escape</a>'} />)
    const actions = all<HTMLElement>('.md-link')
    expect(actions.map(action => action.textContent)).toEqual(['web', 'file'])
    await click(actions[0]!)
    expect(openHttpLink).toHaveBeenCalledWith('https://example.com/x', expect.anything())
    await click(actions[1]!)
    expect(openWorkspaceFile).toHaveBeenCalledWith('docs/guide.md', undefined, expect.anything())
    expect(container.querySelector('a[href]')).toBeNull()
    expect(container.textContent).toContain('script')
    expect(openHttpLink).toHaveBeenCalledTimes(1); expect(openWorkspaceFile).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('escape')
  })

  it('renders an HTML link inside a Markdown link label as text, so one click opens one destination', async () => {
    const openHttpLink = vi.fn()
    await render(<AgentMarkdown documentMode openHttpLink={openHttpLink} content={'[outer <a href="https://inner.example">inner</a>](https://outer.example)'} />)
    const links = all<HTMLAnchorElement>('a[role="link"]')
    expect(links).toHaveLength(1)
    expect(links[0]!.querySelector('a, button')).toBeNull()
    expect(links[0]!.textContent).toBe('outer inner')
    await click(links[0]!)
    expect(openHttpLink.mock.calls.map(call => call[0])).toEqual(['https://outer.example/'])
  })

  it('opens another file for a heading link in a document, never outside the root and never in conversations', async () => {
    const openWorkspaceFile = vi.fn()
    const content = '[Setup](guide.md#setup) [Escape](../../outside.md#x) [Weird](a.md#b#c) <a href="design/spec.md#%E7%A9%BA%E9%97%B4">Spec</a>'
    await render(<AgentMarkdown documentMode workspaceRoot={WORKSPACE} sourcePath="docs/README.md" openWorkspaceFile={openWorkspaceFile} content={content} />)
    const buttons = all<HTMLAnchorElement>('a.md-link--authored')
    expect(buttons.map(button => button.textContent)).toEqual(['Setup', 'Spec'])
    await click(buttons[0]!); await click(buttons[1]!)
    expect(openWorkspaceFile.mock.calls.map(call => call[0])).toEqual(['docs/guide.md', 'docs/design/spec.md'])
    await render(<AgentMarkdown workspaceRoot={WORKSPACE} sourcePath="docs/README.md" openWorkspaceFile={openWorkspaceFile} content={'[Setup](guide.md#setup) text'} />)
    expect(container.querySelector('a.md-link--file')).toBeNull()
  })

  it('shows the picture variant that matches the App appearance and switches in place', async () => {
    const release = mountThemeRuntime(window, { appAppearance: 'dark' })
    try {
      const content = '<picture>\n  <source media="(prefers-color-scheme: dark)" srcset="arch-dark.svg">\n  <img src="arch-light.svg" alt="Architecture" width="100%">\n</picture>'
      parses.blocks = 0
      await render(<AgentMarkdown documentMode workspaceRoot={WORKSPACE} sourcePath="README.md" renderWorkspaceImage={workspaceImage} content={content} />)
      expect(element('[data-workspace-image]').getAttribute('data-workspace-image')).toBe('arch-dark.svg')
      expect(parses.blocks).toBe(1)
      await act(async () => { updateThemeSelection({ appAppearance: 'light' }) })
      expect(element('[data-workspace-image]').getAttribute('data-workspace-image')).toBe('arch-light.svg')
      expect(element('[data-workspace-image]').getAttribute('alt')).toBe('Architecture')
      // The appearance swaps the address in place; the document is not parsed again.
      expect(parses.blocks).toBe(1)
    } finally { release() }
  })

  it('renders layout tables as cards and data tables with headers, keeping Markdown inside cells', async () => {
    await render(<AgentMarkdown documentMode content={'<table>\n<tr>\n<td width="40%" valign="top">\n\n**Card** with `code`\n\n</td>\n<td>Second</td>\n</tr>\n</table>\n\n<table><tr><th>Name</th></tr><tr><td>Value</td></tr></table>'} />)
    const [layout, data] = all<HTMLTableElement>('table.md-html-table')
    expect(layout!.classList.contains('md-html-table--layout')).toBe(true)
    expect(layout!.getAttribute('role')).toBe('presentation')
    const cell = element<HTMLTableCellElement>('td.md-html-cell', layout!)
    // A row whose only authored width is 40% keeps it; the other cell takes the rest.
    expect(cell.style.width).toBe('40%')
    expect(cell.getAttribute('data-valign')).toBe('top')
    expect(element('strong', cell).textContent).toBe('Card')
    expect(element('code', cell).textContent).toBe('code')
    expect(data!.classList.contains('md-html-table--layout')).toBe(false)
    expect(element('th', data!).textContent).toBe('Name')
  })

  it('reads layout card percentages as proportions so 33% x 3 fills the column', async () => {
    await render(<AgentMarkdown documentMode content={'<table><tr><td width="33%">a</td><td width="33%">b</td><td width="33%">c</td></tr></table>\n\n<table><tr><td width="50%">d</td><td width="60%">e</td></tr></table>'} />)
    const [thirds, overflow] = all<HTMLTableElement>('table.md-html-table--layout')
    expect(all<HTMLTableCellElement>('td', thirds!).map(cell => cell.style.width)).toEqual(['33.333%', '33.333%', '33.333%'])
    // Authored widths that already overflow stay exactly as written.
    expect(all<HTMLTableCellElement>('td', overflow!).map(cell => cell.style.width)).toEqual(['50%', '60%'])
  })

  it('names every alert type by icon and text, not by color alone', async () => {
    const types = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']
    await render(<AgentMarkdown documentMode content={types.map(type => `> [!${type}]\n> Body ${type}`).join('\n\n')} />)
    const alerts = all('.md-alert')
    expect(alerts.map(alert => alert.getAttribute('data-alert-type'))).toEqual(types.map(type => type.toLowerCase()))
    expect(alerts.map(alert => element('.md-alert__title', alert).textContent)).toEqual(['Note', 'Tip', 'Important', 'Warning', 'Caution'])
    const icons = alerts.map(alert => element('.md-alert__title [data-semantic-icon]', alert).getAttribute('data-semantic-icon'))
    expect(new Set(icons).size).toBe(5)
    expect(icons.every(icon => icon?.startsWith('editor.markdown-alert-'))).toBe(true)
    expect(container.textContent).not.toContain('[!')
  })

  it('offers deferred find only the readable text: closed details bodies and summaries are excluded like the DOM walker', async () => {
    const readers: (() => readonly string[])[] = []
    const registry = { register(body: { read(): readonly string[] }) { readers.push(() => body.read()); return () => {} } }
    // Only a heavy body defers to the find registry, so the fixture is long like a real README.
    const content = 'Lead. '.repeat(400) + '\n\n<details>\n<summary>Summary</summary>\n\nClosed body\n\n</details>\n\n<details open>\n<summary>Shown</summary>\n\nOpen body\n\n</details>\n\n> [!NOTE]\n> Alert body\n\n<table><tr><td>Cell text</td></tr></table>'
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
    const work = new ConversationBodyWork()
    try {
      await render(<ReadingFindBodies.Provider value={registry}><ConversationBodyWorkContext.Provider value={{ work, active: true }}>
        <AgentMarkdown documentMode content={content} /></ConversationBodyWorkContext.Provider></ReadingFindBodies.Provider>)
      expect(readers).toHaveLength(1)
      expect(readers[0]!().slice(1)).toEqual(['Open body', 'Note', 'Alert body', 'Cell text'])
    } finally { work.disconnect() }
  })

  it('opens details only through its own disclosure and keeps the summary readable', async () => {
    await render(<AgentMarkdown documentMode content={'<details>\n<summary>More</summary>\n\nHidden body\n\n</details>'} />)
    const details = element<HTMLDetailsElement>('details.md-details')
    expect(details.open).toBe(false)
    expect(element('summary', details).textContent).toBe('More')
    expect(details.textContent).toContain('Hidden body')
  })

  it('keeps conversation surfaces on their own boundaries: no remote fetch, compact body', async () => {
    await render(<AgentMarkdown content={'**Hi** <img src="https://img.shields.io/badge/x" alt="Badge"> <sub>small</sub>'} />)
    expect(container.querySelector('img')).toBeNull()
    expect(element('.md-image-attachment--unavailable').textContent).toContain('Badge')
    expect(element('sub.md-sub').textContent).toBe('small')
    expect(container.querySelector('.md-document')).toBeNull()
  })

  it('loads a remote HTTPS image lazily without a referrer and falls back to the author text', async () => {
    await render(<><MarkdownRemoteImage href="https://img.shields.io/badge/a" alt="Badge" /><MarkdownRemoteImage href="http://insecure.example/a.png" alt="Plain" /></>)
    const image = element<HTMLImageElement>('img.md-remote-image')
    expect(image.getAttribute('loading')).toBe('lazy')
    expect(image.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(container.textContent).toContain('Plain')
    expect(element('[data-markdown-remote-image="pending"]').textContent).toContain('Badge')
    expect(image.getAttribute('aria-hidden')).toBe('true')
    await act(async () => { image.dispatchEvent(new Event('load')) })
    expect(container.textContent).not.toContain('Badge')
    expect(image.getAttribute('aria-hidden')).toBeNull()
    expect(image.alt).toBe('Badge')
    await render(<MarkdownRemoteImage href="https://images.example/next.png" alt="Next" />)
    expect(element('[data-markdown-remote-image="pending"]').textContent).toContain('Next')
    await act(async () => { element('img.md-remote-image').dispatchEvent(new Event('error')) })
    expect(container.querySelector('img')).toBeNull()
    expect(element('[data-markdown-remote-image="failed"]').textContent).toContain('Next')
  })

  it('gives every derived projection the text and images inside the new nodes', () => {
    const source = '> [!TIP]\n> Tip with ![pasted](/home/user/.agentmux/pasted/a.png) and `src/app.ts`\n\n<div align="center">\n\nCentered text\n\n</div>\n\n<table><tr><td>Cell <code>lib/util.ts</code></td></tr></table>'
    const blocks = parseAgentMarkdown(source)
    expect(conversationReplyPreview(source)).toBe('Tip with pasted and src/app.ts')
    const files = conversationFiles([{ kind: 'text', text: source }] as never, WORKSPACE).map(file => file.reference.path)
    expect(files).toEqual(expect.arrayContaining(['src/app.ts', 'lib/util.ts']))
    expect(markdownImageReferences(source, blocks, false, () => false, { readOnlyImages: true }).map(reference => reference.path)).toContain('/home/user/.agentmux/pasted/a.png')
  })

  it('reads new nodes in compact excerpts instead of mislabelling them', async () => {
    await render(<MarkdownExcerpt content={'> [!NOTE]\n> Remember <kbd>Enter</kbd>\n\n<div align="center">Middle</div>'} />)
    expect(container.querySelector('del')).toBeNull()
    expect(container.textContent).toContain('Remember Enter')
    expect(container.textContent).toContain('Middle')
  })
})

describe('Markdown document reading layout', () => {
  it('projects the Host value and reports each change without parsing again', async () => {
    const onChange = vi.fn()
    const layout = { value: { width: 'standard', typeface: 'sans', fontSize: 13 }, fontSizes: { min: 12, max: 20, default: 13 }, onChange } as const
    await render(<AgentMarkdown documentMode content={'# Title\n\nBody'} readingLayout={layout} />)
    const document = element('.md-document')
    expect(document.getAttribute('data-reading-width')).toBe('standard')
    expect(document.style.getPropertyValue('--md-reading-size')).toBe('13px')
    await click(element('button[aria-label="Reading layout"]'))
    await click(element('[role="radio"][data-option="wide"]'))
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'width', width: 'wide' })
    await click(element('[role="radio"][data-option="serif"]'))
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'typeface', typeface: 'serif' })
    await click(element('button[aria-label="Larger text"]'))
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'font-size-step', step: 1 })
    parses.document = 0; parses.blocks = 0
    await render(<AgentMarkdown documentMode content={'# Title\n\nBody'} readingLayout={{ ...layout, value: { width: 'full', typeface: 'serif', fontSize: 20 } }} />)
    expect(element('.md-document').getAttribute('data-reading-typeface')).toBe('serif')
    expect(element<HTMLButtonElement>('button[aria-label="Larger text"]').disabled).toBe(true)
    // A new layout value only changes attributes on the same document; the content is not parsed again.
    expect(parses.document + parses.blocks).toBe(0)
  })

  it('is keyboard operable: arrows move within a choice and Escape returns focus to Aa', async () => {
    const onChange = vi.fn()
    const layout = { value: { width: 'standard', typeface: 'sans', fontSize: 13 }, fontSizes: { min: 12, max: 20, default: 13 }, onChange } as const
    await render(<AgentMarkdown documentMode content={'# Title\n\nBody'} readingLayout={layout} />)
    const trigger = element<HTMLButtonElement>('button[aria-label="Reading layout"]')
    await act(async () => { trigger.focus(); trigger.click() })
    const standard = element<HTMLButtonElement>('[role="radio"][data-option="standard"]')
    await act(async () => { standard.focus(); standard.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'width', width: 'wide' })
    expect(document.activeElement?.getAttribute('data-option')).toBe('wide')
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    // The dialog restores focus after its close transition, as the Contents outline does.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); await new Promise(resolve => requestAnimationFrame(() => resolve(null))) })
    expect(container.ownerDocument.querySelector('.md-reading__popover')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('is absent outside interactive documents', async () => {
    const layout = { value: { width: 'standard', typeface: 'sans', fontSize: 13 }, fontSizes: { min: 12, max: 20, default: 13 }, onChange: vi.fn() } as const
    await render(<><AgentMarkdown content={'# Title'} readingLayout={layout} /><AgentMarkdown documentMode readOnly content={'# Title'} readingLayout={layout} /></>)
    expect(container.querySelector('button[aria-label="Reading layout"]')).toBeNull()
    expect(container.querySelector('[data-reading-width]')).toBeNull()
  })
})

describe('root README preview', () => {
  for (const [name, other, locale] of [['README.md', 'README.zh-CN.md', ''], ['README.zh-CN.md', 'README.md', '.zh-CN']] as const) {
    it(`navigates from ${name} and displays its localized diagram in both themes`, async () => {
      const openWorkspaceFile = vi.fn(), openHttpLink = vi.fn()
      const release = mountThemeRuntime(window, { appAppearance: 'light' })
      try {
        await render(<AgentMarkdown documentMode outline workspaceRoot={WORKSPACE} sourcePath={name} renderWorkspaceImage={workspaceImage}
          renderImage={(href, alt) => href.startsWith('https:') ? <MarkdownRemoteImage href={href} alt={alt} /> : undefined}
          openHttpLink={openHttpLink} openWorkspaceFile={openWorkspaceFile} content={readFileSync(join(ROOT, name), 'utf8')} />)
        const prose = element('.md-document').cloneNode(true) as HTMLElement
        all('pre, code', prose).forEach(code => code.remove())
        expect(prose.textContent).not.toMatch(/<\/?(?:div|p|img|picture|source|table|tr|td|sub|br|b)\b[^>]*>|\[!NOTE\]/u)
        const hero = element('.md-container[data-align="center"]')
        expect(element<HTMLImageElement>('img[data-workspace-image]', hero).alt).not.toBe('')
        const badges = all<HTMLImageElement>('img.md-remote-image', hero)
        expect(badges).not.toHaveLength(0)
        for (const badge of badges) expect(badge.alt).not.toBe('')
        const links = all<HTMLButtonElement>('button.md-link[title^="#"]', hero)
        expect(links).not.toHaveLength(0)
        for (const link of links) {
          const anchor = decodeURIComponent(link.title.slice(1))
          await click(link)
          expect(document.activeElement?.getAttribute('data-md-anchor')).toBe(anchor)
        }
        expect(openWorkspaceFile).not.toHaveBeenCalled()

        await click(element(`a.md-link--authored[title="${other}"]`, hero))
        await click(element('a.md-link--authored[title="packages/core/README.md"]'))
        const manifests = all<HTMLAnchorElement>('a.md-link--authored[title^="packages/core/vendor/ctxmux/"][title$="/manifest.json"]')
        expect(manifests).not.toHaveLength(0)
        for (const link of manifests) await click(link)
        expect(openWorkspaceFile.mock.calls.map(call => call[0])).toEqual([other, 'packages/core/README.md', ...manifests.map(link => link.title)])
        expect(openHttpLink).not.toHaveBeenCalled()

        for (const theme of ['light', 'dark'] as const) {
          if (theme === 'dark') await act(async () => { updateThemeSelection({ appAppearance: theme }) })
          const diagrams = all<HTMLImageElement>('[data-workspace-image^="docs/assets/readme/architecture-"]')
          expect(diagrams.map(image => image.dataset.workspaceImage)).toEqual([`docs/assets/readme/architecture-${theme}${locale}.svg`])
        }
      } finally { release() }
    })
  }
})
