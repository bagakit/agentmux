import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { goalProofOutput } from './lib/goal-proof-output.mjs'

const root = resolve(import.meta.dirname, '../../..')
const { evidence } = goalProofOutput()
for (const [script, ...args] of [
  ['verify-goal-plan-path.mjs'],
  ['verify-goals-surface.mjs', '--goal-task-workbench-only', '--evidence', evidence]
]) {
  execFileSync(process.execPath, [resolve(import.meta.dirname, script), ...args], { cwd: root, stdio: 'inherit' })
}
