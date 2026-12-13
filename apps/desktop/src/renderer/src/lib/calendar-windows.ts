import { DateTime } from 'luxon'

type CivilWindow = { from: number; to: number }

export function calendarDayWindow(date: DateTime): CivilWindow {
  return { from: date.startOf('day').toMillis(), to: date.plus({ days: 1 }).startOf('day').toMillis() }
}

/** Civil hour boundaries use the browser's zone. A folded hour shares one bucket;
 * a skipped hour has no bucket. The interval counts still use absolute time. */
export function calendarHourWindows(date: DateTime): ReadonlyMap<number, CivilWindow> {
  const starts: { hour: number; at: number }[] = []
  for (let hour = 0; hour < 24; hour++) {
    const time = DateTime.fromObject({ year: date.year, month: date.month, day: date.day, hour }, { zone: date.zone })
    if (!time.isValid || time.hour !== hour) continue
    starts.push({ hour, at: Math.min(...time.getPossibleOffsets().map(candidate => candidate.toMillis())) })
  }
  const { to } = calendarDayWindow(date)
  return new Map(starts.map(({ hour, at }, index) => [hour, { from: at, to: starts[index + 1]?.at ?? to }]))
}
