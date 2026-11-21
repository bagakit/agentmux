import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const flag = process.argv[2]
if (flag === '--rpc') {
  execFileSync(process.execPath, [fileURLToPath(new URL('./verify-agent-schedules.mjs', import.meta.url)), '--task', 'subscriptions'], { stdio: 'inherit' })
} else if (flag === '--calendar') {
  const { verifyMoteCalendar } = await import('./verify-mote-calendar.mjs')
  await verifyMoteCalendar('subscriptions')
  execFileSync(process.execPath, [fileURLToPath(new URL('./fixtures/mote-calendar/capture.mjs', import.meta.url)), '--scenario=calendar-subscriptions'], { stdio: 'inherit' })
} else {
  throw new Error('Use --rpc for the original Host proof or --calendar for the Calendar proof.')
}
