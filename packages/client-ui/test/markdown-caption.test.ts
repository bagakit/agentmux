import { expect, it, vi } from 'vitest'
import { markdownCaption, markdownHeadingText, parseAgentMarkdownDocument } from '../src/lib/agent-markdown.js'
import { markdownReadingGrammar } from '../src/lib/markdown-source.js'

it.each(['Alpha  \nBeta', '**Alpha<br>Beta**', '[Alpha<br>Beta](https://example.org)'])(
  'keeps word boundaries in a single-line caption for %s', source => {
    expect(markdownCaption(source)).toBe('Alpha Beta')
  }
)

it('distinguishes a heading break from adjacent text without changing existing anchors', () => {
  const source = '# Alpha<br>Beta\n\n# AlphaBeta\n\n# Alpha Beta'
  const { headings } = parseAgentMarkdownDocument(source)
  expect(headings.map(heading => heading.anchor)).toEqual(['alphabeta', 'alphabeta-1', 'alpha-beta'])
  expect(headings.map(markdownHeadingText)).toEqual(['Alpha Beta', 'AlphaBeta', 'Alpha Beta'])
  expect(markdownCaption(source)).toBe('Alpha Beta AlphaBeta Alpha Beta')
})

it('uses the caption or the first displayed row and parses each table only once', () => {
  const parse = vi.spyOn(markdownReadingGrammar, 'parse')
  try {
    const body = '<tbody><tr><td>42</td></tr></tbody>'
    const head = '<thead><tr><th>Cost<br>estimate</th><th>Owner</th></tr></thead>'
    expect(markdownCaption(`<table>${body}${head}</table>`)).toBe('Cost estimate Owner')
    expect(markdownCaption(`<table><caption>Final<br>report</caption>${body}${head}</table>`)).toBe('Final report')
    expect(markdownCaption(`<table>${body}</table>`)).toBe('42')
    expect(parse).toHaveBeenCalledTimes(3)
  } finally {
    parse.mockRestore()
  }
})
