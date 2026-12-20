import { AUTOMATION_PAGE_LIMIT, matchesAutomationQuery, type Query, type Row } from './index.js'

/** Source positions are opaque, monotonic within a source, independent of titles. */
export type Candidate = {
  row: Row
  position: string
  resumeAfter?: string
  /** Retain only the selected source references, without copying private rule bodies. */
  project?: (window: NonNullable<Query['window']>) => Pick<Row, 'occurrences' | 'forecastBlocked' | 'inputUnconfirmed' | 'assignment'>
}
export type Boundary = [order: number, position: string]
const compare = (a: Boundary, b: Boundary) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] === b[1] ? 0 : 1)

/** Natural-order views stop after one page. Chronological views retain only the
 * best page, never an entire second inventory, even with a long history. */
export function selectAutomationPage(query: Query, source: Iterable<Candidate>, after?: Boundary) {
  const limit = query.limit ?? AUTOMATION_PAGE_LIMIT
  const chronological = query.view === 'upcoming' || query.view === 'latest'
  const page: { candidate: Candidate; key: Boundary }[] = []
  let more = false
  for (const candidate of source) {
    const { row, position } = candidate
    if (!matchesAutomationQuery(query, row)) continue
    const key: Boundary = [query.view === 'upcoming' ? row.nextEligibleAt! : query.view === 'latest' ? -row.last!.at : 0, position]
    if (after && compare(key, after) <= 0) continue
    if (page.length === limit) {
      more = true
      if (!chronological) break
      if (compare(key, page[limit - 1]!.key) >= 0) continue
    }
    if (!chronological) { page.push({ candidate, key }); continue }
    let low = 0, high = page.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (compare(page[mid]!.key, key) < 0) low = mid + 1
      else high = mid
    }
    page.splice(low, 0, { candidate, key })
    if (page.length > limit) page.pop()
  }
  const last = more ? page.at(-1) : undefined
  const rows = page.map(({ candidate: { row, project } }) =>
    query.window && project ? { ...row, ...project(query.window) } : row)
  return { rows, next: last?.key, resumeAfter: chronological ? undefined : last?.candidate.resumeAfter }
}
