import type { AgentMuxSurveyPageReference as Page } from '@agentmux/core/control'

export type SurveyPageTimes = Readonly<Record<string, number>>
export const surveyPageKey = (page: Page) => JSON.stringify([page.regionId, page.browserId])

/** Read only exact retained references. An old reference without a time stays undated. */
export function surveyPageTimes(value: unknown, pages: readonly Page[]): SurveyPageTimes {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const source = value as Record<string, unknown>
  return Object.fromEntries(pages.flatMap(page => {
    const key = surveyPageKey(page), time = source[key]
    return typeof time === 'number' && Number.isSafeInteger(time) && time >= 0 && time <= 8.64e15 ? [[key, time]] : []
  }))
}

export function updateSurveyPageTimes(before: readonly Page[], pages: readonly Page[], times: SurveyPageTimes, addedAt: number): SurveyPageTimes {
  const existing = new Set(before.map(surveyPageKey))
  const next = surveyPageTimes(times, pages) as Record<string, number>
  for (const page of pages) {
    const key = surveyPageKey(page)
    if (!existing.has(key)) next[key] = addedAt
  }
  return next
}

export type SurveyPageGroup = { id: string; pages: Page[]; site?: string; start?: number }
type TimeSections = { current: SurveyPageGroup[]; older: SurveyPageGroup[] }

export function surveyPagesBySite(pages: readonly Page[], siteFor: (page: Page) => string | undefined): SurveyPageGroup[] {
  const groups = new Map<string, SurveyPageGroup>()
  for (const page of pages) {
    const site = siteFor(page), id = site ? 'site:' + site : 'other'
    let group = groups.get(id)
    if (!group) { group = { id, ...(site ? { site } : {}), pages: [] }; groups.set(id, group) }
    group.pages.push(page)
  }
  const other = groups.get('other')
  groups.delete('other')
  return [...groups.values(), ...(other ? [other] : [])]
}

export function surveyPagesByTime(pages: readonly Page[], times: SurveyPageTimes, gapMinutes: number, today: number): TimeSections {
  const chronologic = pages.flatMap(page => {
    const time = times[surveyPageKey(page)]
    return time === undefined ? [] : [{ page, time }]
  }).sort((a, b) => a.time - b.time)
  const groups: (SurveyPageGroup & { latest: number })[] = [], memberships = new Map<Page, SurveyPageGroup>()
  for (const { page, time } of chronologic) {
    let group = groups.at(-1)
    if (!group || time - group.latest >= gapMinutes * 60_000) {
      group = { id: 'time:' + time, start: time, latest: time, pages: [] }
      groups.push(group)
    }
    group.latest = time
    memberships.set(page, group)
  }
  const undated: SurveyPageGroup = { id: 'undated', pages: [] }
  for (const page of pages) (memberships.get(page) ?? undated).pages.push(page)
  const current: SurveyPageGroup[] = [], older: SurveyPageGroup[] = []
  for (const group of groups.reverse()) {
    const section = localDayStart(group.latest) === today ? current : older
    section.push(group)
  }
  if (undated.pages.length) older.push(undated)
  return { current, older }
}

export function localDayStart(value: number): number {
  const date = new Date(value)
  return date.setHours(0, 0, 0, 0)
}

/** Calendar buckets are a view over first admission, never a second order or a visit log. */
export function surveyPagesByDay(pages: readonly Page[], times: SurveyPageTimes, today: number): TimeSections {
  const days = new Map<number, SurveyPageGroup>()
  const current: Page[] = [], undated: Page[] = []
  for (const page of pages) {
    const added = times[surveyPageKey(page)]
    if (added === undefined) { undated.push(page); continue }
    const start = localDayStart(added)
    if (start === today) { current.push(page); continue }
    const group: SurveyPageGroup = days.get(start) ?? { id: 'day:' + start, start, pages: [] }
    group.pages.push(page)
    days.set(start, group)
  }
  const older = [...days.values()].sort((a, b) => b.start! - a.start!)
  if (undated.length) older.push({ id: 'undated', pages: undated })
  return { current: current.length ? [{ id: 'today', pages: current }] : [], older }
}
