import type { Row } from '@agentmux/automation'
import { hasTime, kindOf, type Display } from './display.js'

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

/** Group by purpose, keeping paused checks and event triggers out of the timed agenda. */
export function supervision(rows: readonly Row[], display: Display) {
  const { t } = display
  const buckets = [
    { title: t('Goal supervision', '目标监督'), items: [] as Row[] },
    { title: t('Continuous progress', '持续推进'), items: [] as Row[] },
    { title: t('Mote heartbeats', 'Mote 心跳'), items: [] as Row[] },
    { title: t('Event triggers & recordings', '事件触发和记录'), items: [] as Row[] },
    { title: t('Original targets', '原目标'), items: [] as Row[] },
  ]
  const category = { goal: 0, progress: 1, heartbeat: 2, event: 3, recording: 3, legacy: 4 }
  for (const row of rows) {
    const kind = kindOf(row)
    if (kind !== 'schedule') buckets[category[kind]]!.items.push(row)
  }
  const headings = new Map<Row, string>()
  const ordered = buckets.flatMap(({ title, items }) => {
    items.sort((a, b) => (hasTime(a) ? a.nextEligibleAt : Infinity) - (hasTime(b) ? b.nextEligibleAt : Infinity))
    if (items[0]) headings.set(items[0], title + ' · ' + items.length)
    return items
  })
  return { rows: ordered, headings }
}
