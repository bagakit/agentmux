import { expect, it } from 'vitest'
import type { Query, Row } from '../src/index.js'
import { selectAutomationPage, type Boundary, type Candidate } from '../src/runtime.js'

const all: Query = { view: 'all', scope: { kind: 'authorized' } }
function schedule(i: number, fields: Partial<Row> = {}): Candidate {
  const position = String(i).padStart(6, '0')
  return { position, row: {
    ref: { kind: 'schedule', hostId: 'owner', scheduleId: position },
    target: { kind: 'agent', id: 'agent-1', label: 'Reviewer' },
    title: 'Review ' + i, origin: 'manual', ruleLabel: 'Daily', state: 'active',
    basis: 'v1', actions: ['inspect', 'pause'], ...fields,
  } }
}

// Restart the source at its own cursor, then let the catalog skip rows through
// the exact boundary. A repeated or missing cursor must fail in bounded time.
function checkPages(query: Query, read: (resumeAfter?: string) => Iterable<Candidate>, expected: Row[]) {
  const limit = query.limit ?? 100
  let after: Boundary | undefined, resumeAfter: string | undefined
  for (let start = 0; start < Math.max(1, expected.length); start += limit) {
    const page = selectAutomationPage(query, read(resumeAfter), after)
    expect(page.rows).toEqual(expected.slice(start, start + limit))
    expect(page.next !== undefined).toBe(start + limit < expected.length)
    if (!page.next) expect(page.resumeAfter).toBeUndefined()
    after = page.next
    resumeAfter = page.resumeAfter
  }
}

it('preserves natural order and sparse attention across exact, incomplete and empty pages', () => {
  const source = Array.from({ length: 36 }, (_, i) => schedule(i, i % 6 === 0
    ? { last: { at: i, kind: 'blocked' } }
    : { last: { at: i, kind: 'submitted' } }))
  const rows = source.map(entry => entry.row)
  for (const limit of [1, 4, 6, 100]) {
    checkPages({ ...all, limit }, () => source, rows)
    checkPages({ ...all, view: 'attention', limit }, () => source, rows.filter((_, i) => i % 6 === 0))
  }
  checkPages({ ...all, kind: 'recording' }, () => source, [])
})

it('resumes a partially returned subscription from its predecessor without skipping sibling events', () => {
  const groups = ['A', 'B', 'C']
  const rows = groups.flatMap((subscriptionId, i) => ['direct', 'group', 'mention'].map(event => ({
    position: subscriptionId + '/' + event,
    resumeAfter: groups[i - 1] ?? '',
    row: schedule(i, {
      ref: { kind: 'event', hostId: 'owner', homeRef: 'home', subscriptionId, event },
      homeRef: 'home', title: subscriptionId + '/' + event, last: { at: i, kind: 'submitted' },
    }).row,
  })))
  const read = (cursor = '') => rows.filter(({ row }) => row.ref.kind === 'event' && row.ref.subscriptionId > cursor)
  const first = selectAutomationPage({ ...all, limit: 4 }, read())
  expect(first.next).toEqual([0, 'B/direct'])
  expect(first.resumeAfter).toBe('A')
  const natural = rows.map(entry => entry.row)
  for (const limit of [1, 2, 3, 4]) {
    checkPages({ ...all, limit }, read, natural)
    // The first latest page comes from C. Reusing C's source cursor would lose A and B.
    checkPages({ ...all, limit, view: 'latest' }, read,
      natural.slice(6).concat(natural.slice(3, 6), natural.slice(0, 3)))
  }
})

it.each(['latest', 'upcoming'] as const)('matches a full stable sort for %s across equal times, zero and missing values', view => {
  const source = Array.from({ length: 47 }, (_, i) => schedule(i, {
    ...(i % 3 && { nextEligibleAt: (i * 7) % 5 }),
    ...(i % 4 && { last: { at: (i * 3) % 7, kind: 'submitted' } }),
  }))
  const rows = source.map(entry => entry.row)
  const expected = view === 'latest'
    ? rows.filter(row => row.last).sort((a, b) => b.last!.at - a.last!.at)
    : rows.filter(row => row.nextEligibleAt !== undefined).sort((a, b) => a.nextEligibleAt! - b.nextEligibleAt!)
  for (const limit of [1, 2, 11, 100]) checkPages({ ...all, view, limit }, () => source, expected)
})

it('excludes inactive arrangements from upcoming even if their old check times remain', () => {
  const source = (['paused', 'stopped', 'unknown', 'active'] as const)
    .map((state, i) => schedule(i, { state, nextEligibleAt: i }))
  checkPages({ ...all, view: 'upcoming', limit: 1 }, () => source, [source[3]!.row])
})

it('intersects scope, kind, view and case-insensitive title, target or rule text before paging', () => {
  const blocked = { last: { at: 1, kind: 'failed' } }
  const target = { kind: 'agent' as const, id: 'agent-1', label: 'Draft review' }
  const source = [
    schedule(0, { title: 'Draft' }),
    schedule(1, { ...blocked, target: { ...target, id: 'other' } }),
    schedule(2, { ...blocked, target, ref: { hostId: 'owner', kind: 'progress', agentId: 'agent-1', loopId: 'loop' } }),
    schedule(3, blocked),
    schedule(4, { ...blocked, title: 'Check DRAFT' }),
    schedule(5, { ...blocked, target }),
    schedule(6, { ruleLabel: 'Draft every Friday', state: 'unknown' }),
  ]
  checkPages({ scope: { kind: 'agent', id: 'agent-1' }, kind: 'schedule', view: 'attention', query: '  dRaFt ', limit: 2 },
    () => source, source.slice(4).map(entry => entry.row))
})

it('reads exactly one lookahead on a full natural page regardless of the remaining source size', ({ task }) => {
  for (const count of [0, 19, 20, 21, 100_000]) {
    let visits = 0
    function* source() {
      for (let i = 0; i < count; i++) { visits++; yield schedule(i) }
    }
    const start = performance.now()
    const page = selectAutomationPage({ ...all, limit: 20 }, source())
    if (count === 100_000) Object.assign(task.meta, {
      benchmark: { natural: { count, visits, returned: page.rows.length, ms: performance.now() - start } }
    })
    expect(visits).toBe(Math.min(count, 21))
    expect(page.rows).toHaveLength(Math.min(count, 20))
    expect(page.next).toEqual(count > 20 ? [0, '000019'] : undefined)
  }
})

it('uses a single pass to find the earliest checks even when all winners are at the end', ({ task }) => {
  for (const count of [21, 100_000]) {
    let visits = 0
    function* source() {
      for (let i = 0; i < count; i++) { visits++; yield schedule(i, { nextEligibleAt: count - i }) }
    }
    const start = performance.now()
    const page = selectAutomationPage({ ...all, view: 'upcoming', limit: 3 }, source())
    if (count === 100_000) Object.assign(task.meta, {
      benchmark: { upcoming: { count, visits, returned: page.rows.length, ms: performance.now() - start } }
    })
    expect(visits).toBe(count)
    expect(page.rows.map(row => row.nextEligibleAt)).toEqual([1, 2, 3])
    expect(page.next).toEqual([3, String(count - 3).padStart(6, '0')])
  }
})
