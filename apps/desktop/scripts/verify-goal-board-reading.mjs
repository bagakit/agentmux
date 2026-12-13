import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { goalProofOutput } from './lib/goal-proof-output.mjs'

const root = resolve(import.meta.dirname, '../../..')
const values = goalProofOutput({ snapshot: { type: 'string' }, 'reminder-only': { type: 'boolean' } })
if (values.snapshot && values['reminder-only']) throw new Error('The reminder scene uses the portable board sample.')
const environment = { ...process.env, AGENTMUX_BOARD_REMINDER_ONLY: values['reminder-only'] ? '1' : '0' }
if (values.snapshot) environment.AGENTMUX_BOARD_READING_SNAPSHOT = resolve(values.snapshot)
else delete environment.AGENTMUX_BOARD_READING_SNAPSHOT
execFileSync(process.execPath, [resolve(import.meta.dirname, 'verify-goals-surface.mjs'), '--goal-board-reading-only',
  '--evidence', values.evidence], { cwd: root, stdio: 'inherit', env: environment })
