import { expect, it } from 'vitest'
import { projectMarkdownSections } from '../src/project-markdown-sections.js'

it('keeps offsets in the original Markdown and uses only root headings as boundaries', () => {
  const first = 'Title and **bold**\r\n===\r\n'
  const child = '## [Text](a) and `code` ![alt](b) ###\r\n~~~\r\n# fake\r\n~~~\r\n> ## quoted\r\n'
  const final = '# Title and bold\r\nBody'
  const source = '\uFEFF' + first + child + final
  const sections = projectMarkdownSections(source)
  expect(sections.map(({heading, line, start, end}) => [heading, line, source.slice(start, end)])).toEqual([
    ['Title and bold', 1, first + child], ['Text and code alt', 3, child], ['Title and bold', 8, final],
  ])
})
it('does not create a phantom link for an empty heading or a fenced Markdown example', () => {
  expect(projectMarkdownSections('# Start\ntext\n#\n```md\n# Example\n```')).toEqual([
    {heading:'Start', start:0, end:13, line:1},
  ])
})
