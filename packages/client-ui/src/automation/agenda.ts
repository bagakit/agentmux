import type { Row } from '@agentmux/automation'
import { hasTime, kindOf, needsReview, type Display, type Kind } from './display.js'

/** Project only known next checks. Never extrapolate a recurrence or create synthetic occurrences. */
export function agenda(rows: readonly Row[], now: number, display: Display) {
  const { t } = display
  const today = display.dayKey(now)
  const timed: (Row & { nextEligibleAt: number })[] = []
  const other: Row[] = []
  for (const row of rows) {
    if (hasTime(row)) timed.push(row)
    else other.push(row)
  }
  timed.sort((a, b) => a.nextEligibleAt - b.nextEligibleAt)
  const headings = new Map<Row, string>()
  let previous: string | undefined
  for (const row of timed) {
    const key = display.dayKey(row.nextEligibleAt)
    if (key !== previous) {
      const day = display.calendar.format(row.nextEligibleAt)
      headings.set(row, key === today ? t('Today', '今天') + ' · ' + day : day)
    }
    previous = key
  }
  if (other.length) headings.set(other[0]!, t('Rules without a next check', '暂无下次检查的规则'))
  return { headings, rows: [...timed, ...other] }
}

export type CheckGroup = {
  kind: 'review' | Exclude<Kind, 'schedule' | 'recording'>
  title: string
  count: number
}

/** Each non-calendar rule has exactly one place. Keep the review queue
 * in source order so a later page cannot jump ahead based on a future check. */
export function supervision(rows: readonly Row[], display: Display) {
  const { t } = display
  const groups = new Map<CheckGroup['kind'], { title: string; items: Row[] }>([
    ['review', { title: t('Review first', '优先核对'), items: [] }],
    ['goal', { title: t('Goal supervision', '目标监督'), items: [] }],
    ['progress', { title: t('Continuous progress', '持续推进'), items: [] }],
    ['heartbeat', { title: t('Mote heartbeats', 'Mote 心跳'), items: [] }],
    ['event', { title: t('Event triggers & recordings', '事件触发和记录'), items: [] }],
    ['legacy', { title: t('Original targets', '原目标'), items: [] }],
  ])
  for (const row of rows) {
    const kind = kindOf(row)
    if (kind === 'schedule') continue
    const group = needsReview(row) ? 'review' : kind === 'recording' ? 'event' : kind
    groups.get(group)!.items.push(row)
  }
  const headings = new Map<Row, CheckGroup>()
  const ordered = Array.from(groups).flatMap(([kind, { title, items }]) => {
    if (kind !== 'review') items.sort((a, b) => (hasTime(a) ? a.nextEligibleAt : Infinity) - (hasTime(b) ? b.nextEligibleAt : Infinity))
    if (items[0]) headings.set(items[0], { title, kind, count: items.length })
    return items
  })
  return { rows: ordered, headings }
}
