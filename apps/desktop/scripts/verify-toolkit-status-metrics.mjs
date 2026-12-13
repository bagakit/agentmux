import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const scope = process.argv[2]
const renderer = 'apps/desktop/test/toolkit-status-metrics.test.tsx'
const owners = {
  builtins: ['apps/desktop/test/host-resource-public.test.ts', 'apps/desktop/test/toolkit-phone-result-chain.test.tsx'],
  custom: ['apps/desktop/test/toolkit-custom-document.test.ts', 'apps/desktop/test/toolkit-local-package.test.ts'],
  agent: [],
  executor: [],
  resident: [],
  'save-receipt': []
}
assert.ok(Object.hasOwn(owners, scope), 'Choose a Toolkit metric verification scope')
const root = fileURLToPath(new URL('../../../', import.meta.url))
function run(files, pattern, mutation) {
  const args = ['exec', 'vitest', 'run', '--config', 'apps/desktop/test/toolkit-status-metrics.config.mts', ...files]
  if (pattern) args.push('-t', pattern)
  const result = spawnSync('pnpm', args, { cwd: root, encoding: 'utf8',
    env: { ...process.env, AGENTMUX_STATUS_METRIC_MUTATION: mutation ?? '' }, maxBuffer: 8 * 1024 * 1024 })
  assert.ifError(result.error)
  const output = result.stdout + result.stderr
  process.stdout.write(output)
  if (!mutation) {
    assert.equal(result.status, 0)
    assert.match(output, /Tests\s+\d+ passed/u)
  } else {
    assert.equal(result.status, 1)
    assert.match(output, /TOOLKIT_STATUS_METRIC_MUTATED=/u)
    assert.match(output, /AssertionError/u)
    assert.match(output, /1 failed/u)
    if (mutation === 'save-receipt') assert.match(output, /Toolkit data is invalid or exceeds its budget/u)
  }
}

const cases = scope === 'agent' ? 'agent shows|coalesces live|defaults to all local|pins Decode|groups AgentMux' : scope === 'executor' ? 'samples only|caps concurrent|same model colour' : scope
run([renderer], cases)
run([renderer], cases, scope)
run([renderer], cases)
if (owners[scope].length) run(owners[scope])
if (scope === 'executor') {
  const calendar = ['apps/desktop/test/executor-usage-calendar.test.ts']
  run(calendar)
  run(calendar, 'local Monday', 'calendar')
  run(calendar)
}
if (scope === 'agent') {
  const timing = ['packages/core/test/model-usage.test.ts']
  run(timing)
  run(timing, 'first-token latency', 'decode')
  run([renderer], 'groups AgentMux', 'fleet')
  run(timing, 'overlapping waits', 'waits')
  run(timing, 'first positive report', 'startup')
  run(timing)
  const result = spawnSync('pnpm', ['exec', 'vitest', 'run', '--testTimeout', '45000', 'packages/core/test/native-turn-summary.test.ts',
    '-t', 'preserves exact native turn snapshots'], { cwd: root, stdio: 'inherit' })
  assert.ifError(result.error)
  assert.equal(result.status, 0)
}
