import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const flag = process.argv[2]
const nativeTasks = new Map([
  ['--rpc', 'subscriptions'],
  ['--mote-threads', 'subscription-mote-threads'],
  ['--results', 'subscription-results'],
  ['--official-native', 'subscription-official-native'],
  ['--schedule-resources', 'subscription-resources']
])
if (nativeTasks.has(flag)) {
  execFileSync(process.execPath, [fileURLToPath(new URL('./verify-agent-schedules.mjs', import.meta.url)), '--task', nativeTasks.get(flag)], { stdio: 'inherit' })
} else if (flag === '--calendar' || flag === '--results-calendar' || flag === '--mote-thread-calendar') {
  const { verifyMoteCalendar } = await import('./verify-mote-calendar.mjs')
  await verifyMoteCalendar(flag === '--mote-thread-calendar' ? 'mote-threads' : flag === '--results-calendar' ? 'results' : 'subscriptions')
  execFileSync(process.execPath, [fileURLToPath(new URL('./fixtures/mote-calendar/capture.mjs', import.meta.url)), '--scenario=calendar-subscriptions'], { stdio: 'inherit' })
} else {
  throw new Error('Use --rpc for subscriptions, --results for published results, --official-native for controlled native official schedules, or --mote-threads for logical Mote execution, or --schedule-resources for HTTPS sources and official schedules, or --calendar / --results-calendar / --mote-thread-calendar for Calendar.')
}
