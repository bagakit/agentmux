import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const flag = process.argv[2]
if (flag !== '--rpc') throw new Error('Use --rpc for the original subscription Host and CLI proof.')

execFileSync(process.execPath, [fileURLToPath(new URL('./verify-agent-schedules.mjs', import.meta.url)), '--task', 'subscriptions'], {
  stdio: 'inherit'
})
