import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { calendarCellContribution, compareCalendarLines, type CalendarCellLine, type CalendarForecastGroup, type CalendarReceiptRow } from './mote-calendar-range'

export type CalendarForecast = ReadonlyMap<number, readonly CalendarForecastGroup[]>
type CellPreview = { lines: readonly CalendarCellLine[]; count: number; recorded: number }
export type CalendarPreviews = ReadonlyMap<number, CellPreview>
type CellMember = { record: ContinuousProgressLoop; position: number }

function merge(a: CellPreview | undefined, b: CellPreview | undefined): CellPreview | undefined {
  if (!a || !b) return a ?? b
  return {
    lines: [...a.lines, ...b.lines].sort(compareCalendarLines).slice(0, 3),
    count: a.count + b.count,
    recorded: a.recorded + b.recorded
  }
}

/** A sparse tournament per visible cell. Changed members update only their path to the three previews. */
export function createCalendarPreview(records: readonly ContinuousProgressLoop[], forecasts: CalendarForecast,
  rows: ReadonlyMap<string, CalendarReceiptRow>, dueLabel: (record: ContinuousProgressLoop) => string) {
  const positions = new Map(records.map((record, position) => [record.loopId, { record, position }]))
  const base = 2 ** Math.ceil(Math.log2(Math.max(1, records.length)))
  const cells = new Map<number, Map<number, CellPreview>>()
  const previews = new Map<number, CellPreview>()
  const planned = new Map<string, Map<number, CalendarForecastGroup>>()
  for (const [at, groups] of forecasts) for (const group of groups) {
    const slots = planned.get(group.record.loopId) ?? new Map()
    slots.set(at, group)
    planned.set(group.record.loopId, slots)
  }

  function apply(subject: CellMember, at: number, row: CalendarReceiptRow | undefined) {
    const lines = calendarCellContribution(subject.record, at, row, planned.get(subject.record.loopId)?.get(at), dueLabel)
    let path = cells.get(at)
    if (!path) {
      if (!lines.length) return
      path = new Map()
      cells.set(at, path)
    }
    let node = base + subject.position
    if (lines.length) path.set(node, {
      lines: lines.sort(compareCalendarLines).slice(0, 3), count: lines.length,
      recorded: lines.reduce((count, line) => count + (line.recorded ?? 0), 0)
    })
    else path.delete(node)
    while (node > 1) {
      node = Math.floor(node / 2)
      const preview = merge(path.get(node * 2), path.get(node * 2 + 1))
      if (preview) path.set(node, preview)
      else path.delete(node)
    }
    const summary = path.get(1)
    if (summary) previews.set(at, summary)
    else { previews.delete(at); cells.delete(at) }
  }

  for (const [id, subject] of positions) {
    const row = rows.get(id)
    const slots = new Set([...(planned.get(id)?.keys() ?? []), ...(row?.buckets.keys() ?? []), ...(row?.publications.keys() ?? [])])
    for (const at of slots) apply(subject, at, row)
  }

  return {
    snapshot: (): CalendarPreviews => new Map(previews),
    update(id: string, prior: CalendarReceiptRow | undefined, next: CalendarReceiptRow): boolean | undefined {
      const subject = positions.get(id)
      if (!subject) return undefined
      const slots = new Set([...(prior?.buckets.keys() ?? []), ...(prior?.publications.keys() ?? []),
        ...next.buckets.keys(), ...next.publications.keys()])
      let changed = false
      for (const at of slots) {
        if (prior?.buckets.get(at) === next.buckets.get(at) && prior?.publications.get(at) === next.publications.get(at)) continue
        apply(subject, at, next)
        changed = true
      }
      return changed
    }
  }
}
