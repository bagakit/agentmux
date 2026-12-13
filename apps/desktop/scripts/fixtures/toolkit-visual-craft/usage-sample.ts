import { DateTime } from 'luxon'

/** A single bounded page with a complete focus week and a sparser surrounding month. */
export function usageSample(now: number) {
  const month = DateTime.fromMillis(now).minus({ months: 1 }).startOf('month')
  const week = month.set({ day: 20 }).startOf('week')
  const hours = [7, 8, 10, 11, 12, 14, 15, 16, 17, 19, 20, 22]
  const dates = Array.from({ length: week.day - 1 }, (_, i) => month.plus({ days: i }).set({ hour: 12 }))
  for (let day = 0; day < 7; day++) {
    for (const hour of hours) {
      if ((day + hour) % 4 === 0 || (day >= 5 && hour < 14)) continue
      dates.push(week.plus({ days: day }).set({ hour }))
    }
  }
  return dates.map((date, i) => ({
    at: date.toMillis(), model: i % 7 === 2 ? 'gpt-5-mini' : i % 3 === 0 ? 'gpt-5.4' : 'gpt-5.5',
    outputTokens: i === dates.length - 3 ? 0 : Math.round(20 + 680 * Math.abs(Math.sin(i * 2.2) * Math.sin(i / 6)))
  }))
}
