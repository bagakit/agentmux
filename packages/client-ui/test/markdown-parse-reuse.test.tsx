const { fixturePath: _reshape_fixturePath } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { markdownReadingGrammar } from '../src/lib/markdown-source.js'

import { AgentMarkdown, ConversationFormattedText, readConversationMarkdown } from '../src/components/AgentMarkdown.js'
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
