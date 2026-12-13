import { DateTime } from 'luxon'

type CivilWindow = { from: number; to: number }

function firstOccurrence(time: DateTime): number {
  return Math.min(...time.getPossibleOffsets().map(candidate => candidate.toMillis()))
}

// Resolve each civil boundary independently. A skipped midnight can shift to 01:00,
// and a repeated midnight starts at its first occurrence regardless of the anchor.
export function dayStart(date: DateTime): number {
  return firstOccurrence(date.startOf('day'))
}

export function calendarDayWindow(date: DateTime): CivilWindow {
  return { from: dayStart(date), to: dayStart(date.plus({ days: 1 })) }
}

/** Civil hour boundaries use the browser's zone. A folded hour shares one bucket;
 * a skipped hour has no bucket. The interval counts still use absolute time. */
export function calendarHourWindows(date: DateTime): ReadonlyMap<number, CivilWindow> {
  const starts: { hour: number; at: number }[] = []
  for (let hour = 0; hour < 24; hour++) {
    const time = DateTime.fromObject({ year: date.year, month: date.month, day: date.day, hour }, { zone: date.zone })
    if (!time.isValid || time.hour !== hour) continue
    starts.push({ hour, at: firstOccurrence(time) })
  }
  const { to } = calendarDayWindow(date)
  return new Map(starts.map(({ hour, at }, index) => [hour, { from: at, to: starts[index + 1]?.at ?? to }]))
}
