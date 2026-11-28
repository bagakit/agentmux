import { spawnSync } from 'node:child_process'
import { globSync } from 'node:fs'
import { resolve } from 'node:path'

const cwd = resolve(import.meta.dirname, '..')
const suites = globSync('test/*.node-test.mjs', { cwd }).sort()
if (suites.length === 0) throw new Error('No Capsule Node test suites found.')

const result = spawnSync(process.execPath, ['--test', ...suites], { cwd, stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
