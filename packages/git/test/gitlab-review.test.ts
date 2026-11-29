import { expect, it } from 'vitest'
import { readGitLabReview } from '../src/gitlab-review.js'
import { reviewTarget } from '../src/review-target.js'

const url = 'https://reviews.example/team/project/-/merge_requests/3'
const target = reviewTarget('reviews.example/team/project', url)
const author = { username: 'alice' }
const mr = { web_url: url, id: 74, iid: 3, project_id: 8, target_project_id: 8, title: 'Original',
  author, state: 'opened', sha: 'a'.repeat(40), source_branch: 'topic', target_branch: 'main' }
const before = { noteable_type: 'MergeRequest', noteable_id: mr.id, system: false, author, body: 'before' }
const missing = { ...before, author: null, body: 'unverified' }
const after = { ...before, body: 'after', author: { username: 'sam' } }

async function read(page: unknown) {
  const reads: string[] = []
  const result = await readGitLabReview({ async run(command, args) {
    reads.push(command + ' ' + args.at(-1))
    return { exitCode: 0, stdout: JSON.stringify(reads.length === 1 ? mr : page), stderr: '' }
  } }, target)
  const path = 'glab projects/team%2Fproject/merge_requests/3'
  expect(reads).toEqual([path, path + '/discussions?per_page=20'])
  expect(result.title).toBe(mr.title)
  return result.feedback
}

it('keeps confirmed notes in order across missing authors and other invalid content, then retries cleanly', async () => {
  const page = await read([{ notes: [before, missing, after] }, { notes: [{ ...before, body: null }] }])
  expect(page).toEqual({ partial: true, clipped: false, notes: [
    { author: 'alice', body: 'before', resolved: null, position: null },
    { author: 'sam', body: 'after', resolved: null, position: null }
  ] })
  const retried = await read([{ notes: [before, { ...missing, author }, after] }])
  expect(retried?.notes.map(note => note.body)).toEqual(['before', 'unverified', 'after'])
  expect(retried?.partial).toBeUndefined()
})

it('keeps the page unknown when ownership or structure fails, even alongside good notes', async () => {
  for (const bad of [{ ...missing, noteable_id: 7 }, { ...before, noteable_type: 'Issue' }, { ...before, system: null }, null]) {
    expect(await read([{ notes: [before, missing, bad, after] }])).toBeNull()
  }
  expect(await read([{ notes: [before] }, { notes: null }])).toBeNull()
  expect(await read(Array(21).fill({ notes: [before] }))).toBeNull()
})

it('distinguishes no verified feedback from a confirmed empty page', async () => {
  const system = { ...missing, system: true }
  expect(await read([{ notes: [system, missing] }])).toBeNull()
  expect(await read([{ notes: [system] }])).toEqual({ clipped: false, notes: [] })
})

it('reports clipping independently of partial content for both page and note limits', async () => {
  for (const [page, count] of [
    [Array(20).fill({ notes: [missing, before] }), 20],
    [[{ notes: [missing, ...Array(81).fill(after)] }], 80]
  ] as const) {
    const result = await read(page)
    expect(result).toMatchObject({ partial: true, clipped: true })
    expect(result?.notes).toHaveLength(count)
  }
})

it('checks ownership and discussion structure even beyond the visible note limit', async () => {
  const full = { notes: Array(81).fill(before) }
  expect(await read([full, { notes: [{ ...missing, noteable_id: mr.id + 1 }] }])).toBeNull()
  expect(await read([full, { notes: null }])).toBeNull()
})

it('uses the exact old and new paths and never assigns a head commit to an unverified base', async () => {
  const base = 'b'.repeat(40), head = 'c'.repeat(40)
  const position = { old_path: 'before.ts', new_path: 'after.ts', head_sha: head, old_line: 9 }
  const result = await read([{ notes: [
    { ...before, position: { ...position, base_sha: base } },
    { ...before, position },
    { ...after, position: { ...position, new_line: 8, base_sha: base } }
  ] }])
  expect(result?.notes.map(note => note.position)).toEqual([
    { path: 'before.ts', line: 9, side: 'old', headOid: head, commitOid: base },
    { path: 'before.ts', line: 9, side: 'old', headOid: head, commitOid: null },
    { path: 'after.ts', line: 8, side: 'new', headOid: head, commitOid: head }
  ])
})

it('keeps each verified body when its line path fails without borrowing the other side', async () => {
  for (const path of [undefined, null, '', '/abs', './file', 'src/../file', 'src//file', 'src/', 'bad\0path']) {
    const old = { old_path: path, new_path: 'other.ts', old_line: 4 }
    const current = { new_path: path, old_path: 'other.ts', old_line: 4, new_line: 5 }
    const page = await read([{ notes: [before, { ...before, body: 'old', position: old },
      { ...after, body: 'new', position: current }, after] }])
    expect(page).toMatchObject({ partial: true, clipped: false, notes: [
      { body: 'before' }, { body: 'old', author: 'alice', position: null },
      { body: 'new', author: 'sam', position: null }, { body: 'after' }
    ] })
  }
  expect(await read([{ notes: [{ ...before, position: 'broken' }] }])).toMatchObject({
    partial: true, notes: [{ body: before.body, position: null }]
  })
})
