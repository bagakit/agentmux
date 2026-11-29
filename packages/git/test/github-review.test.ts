import { expect, it } from 'vitest'
import { readGitHubReview } from '../src/github-review.js'
import { reviewTarget } from '../src/review-target.js'

const project = 'reviews.example/team/tools'
const target = reviewTarget(project, 'https://' + project + '/pull/17')
const page = (nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false } })
const author = { login: 'sam' }
const thread = (body: string, path: unknown, diffSide = 'RIGHT') => ({
  path, line: 9, diffSide, isResolved: true, isOutdated: false, comments: page([{ author, body }])
})

async function read(threads: unknown[]) {
  const pullRequest = { url: target.url, number: target.number, title: 'Keep original', author, state: 'OPEN', body: '',
    headRefOid: 'a'.repeat(40), headRefName: 'topic', baseRefName: 'main', comments: page([]), reviews: page([]), reviewThreads: page(threads) }
  const commands: string[] = []
  const result = await readGitHubReview({ async run(command) {
    commands.push(command)
    const data = { repository: { url: 'https://' + project, pullRequest } }
    return { exitCode: 0, stdout: JSON.stringify({ data }), stderr: '' }
  } }, target)
  expect(commands).toEqual(['gh'])
  return result.feedback
}

it('retains the body without a link when either side has an unusable path, then accepts a repaired page', async () => {
  const before = thread('before', 'docs/old name.md', 'LEFT')
  const after = thread('after', 'docs/new name.md')
  for (const path of [undefined, null, '', '/abs', './file', 'src/../file', 'src//file', 'src/', 'bad\0path']) {
    const result = await read([before, thread('old', path, 'LEFT'), thread('new', path), after])
    expect(result).toMatchObject({ partial: true, clipped: false, notes: [
      { body: 'before', position: { path: before.path, side: 'old', commitOid: null } },
      { body: 'old', author: 'sam', resolved: true, position: null },
      { body: 'new', author: 'sam', resolved: true, position: null },
      { body: 'after', position: { path: after.path, side: 'new', commitOid: 'a'.repeat(40) } }
    ] })
  }
  const repaired = await read([before, after])
  expect(repaired?.partial).toBeUndefined()
  expect(repaired?.notes).toHaveLength(2)
})

it('keeps an outdated comment without inventing a revision from a malformed original commit', async () => {
  const result = await read([{ ...thread('old', 'file.ts'), isOutdated: true, originalLine: 5,
    comments: page([{ author, body: 'old', path: 'file.ts', originalLine: 5, originalCommit: 'broken' }]) }])
  expect(result).toMatchObject({ partial: true, notes: [{ body: 'old', outdated: true,
    position: { path: 'file.ts', line: 5, side: 'new', headOid: null, commitOid: null } }] })
})
