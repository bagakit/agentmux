import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const flag = process.argv[2]
if (flag === '--rpc' || flag === '--results') {
  execFileSync(process.execPath, [fileURLToPath(new URL('./verify-agent-schedules.mjs', import.meta.url)), '--task', flag === '--rpc' ? 'subscriptions' : 'subscription-results'], { stdio: 'inherit' })
} else if (flag === '--calendar' || flag === '--results-calendar') {
  const { verifyMoteCalendar } = await import('./verify-mote-calendar.mjs')
  await verifyMoteCalendar(flag === '--results-calendar' ? 'results' : 'subscriptions')
  execFileSync(process.execPath, [fileURLToPath(new URL('./fixtures/mote-calendar/capture.mjs', import.meta.url)), '--scenario=calendar-subscriptions'], { stdio: 'inherit' })
} else {
  throw new Error('Use --rpc for subscriptions, --results for published results, or --calendar for the Calendar proof.')
}
