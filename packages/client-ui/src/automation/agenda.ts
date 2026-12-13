import type { Row } from '@agentmux/automation'
import { hasTime, type Display } from './display.js'

export function localDay(at: number) {
  const date = new Date(at)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
}

/** Project only known next checks. Never extrapolate a recurrence or create synthetic occurrences. */
export function agenda(rows: readonly Row[], now: number, display: Display) {
  const { t } = display
  const today = localDay(now)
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
    const key = localDay(row.nextEligibleAt)
    if (key !== previous) {
      const day = display.calendar.format(row.nextEligibleAt)
      headings.set(row, key === today ? t('Today', '今天') + ' · ' + day : day)
    }
    previous = key
  }
  if (other.length) headings.set(other[0]!, t('Events & arrangements without a next check', '事件与暂无下次检查的安排'))
  return { headings, rows: [...timed, ...other] }
}
