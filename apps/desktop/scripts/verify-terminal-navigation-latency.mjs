import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
const root = resolve(import.meta.dirname, '../../..'), evidence = resolve(root, '.local/state/terminal-navigation-latency')
mkdirSync(evidence, { recursive: true })
function run(name, args, mutant) {
  const result = spawnSync('pnpm', args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...(mutant ? { AGENTMUX_TAB_SWITCH_MUTANT: mutant } : {}) }, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 })
  const output = (result.stdout ?? '') + (result.stderr ?? '')
  writeFileSync(resolve(evidence, name + '.log'), output)
  if (mutant) {
    assert.ok(!result.error && result.status !== 0, `${name}: mutation must fail assertions`)
    assert.ok(output.includes(`MUTATION_APPLIED=${mutant}`), `${name}: mutation not consumed`)
    assert.match(output, /AssertionError/, `${name}: execution failure is not proof`)
  } else assert.equal(result.status, 0, `${name}: ${output.slice(-6000)}`)
  process.stdout.write(`${name}: ${mutant ? 'killed' : 'passed'}\n`)
}
run('build', ['--filter', '@agentmux/client-ui...', 'build'])
run('types', ['--filter', '@agentmux/desktop', 'exec', 'tsc', '--noEmit', '-p', 'tsconfig.json'])
const args = ['exec', 'vitest', 'run', '--config', 'apps/desktop/scripts/fixtures/terminal-navigation-latency/vitest.config.mts']
run('production-regression', [...args, 'apps/desktop/test/tab-switch-',
  'apps/desktop/test/renderer-performance.test.tsx', 'packages/core/test/renderer-tab-switch-codec.test.ts'])
const terminal = [...args, 'apps/desktop/test/terminal-webgl-visibility.test.tsx', '-t', 'cold Terminal switch|warm Terminal switch|visible terminal awaiting attachment']
run('terminal-stages', terminal)
const cold = [...args, 'apps/desktop/test/focus-surface-residency.test.tsx', '-t', 'binds a cold']
run('cold-clicks', cold)
const clickRoutes = [...args, 'apps/desktop/test/focus-agent-navigation.test.tsx', '-t', 'against the same original workface']
run('focus-and-space-clicks', clickRoutes)
const exactFocus = [...args, 'apps/desktop/test/focus-agent-navigation.test.tsx', '-t', 'projects only the chosen Tab']
run('exact-focus-projection', exactFocus)
run('public-get-watch', [...args, 'packages/core/test/metrics-control-host.test.ts', '-t',
  'preserves actual Tab action tails|keeps unsupported typed|coalesces synchronous snapshots'])
const mutants = ['button-disconnected', 'placement-disconnected', 'terminal-disconnected', 'coarse-occurrence', 'unbounded-records', 'departed-callback']
for (const mutant of mutants) run('mutation-' + mutant, mutant === 'terminal-disconnected' ? terminal
  : [...args, 'apps/desktop/test/tab-switch-observation.test.ts', 'apps/desktop/test/tab-switch-mounted.test.tsx'], mutant)
const focusMutants = ['focus-card-disconnected', 'focus-republish-selection']
for (const mutant of focusMutants) run('mutation-' + mutant, clickRoutes, mutant)
run('mutation-focus-project-all-tabs', exactFocus, 'focus-project-all-tabs')
run('mutation-terminal-visibility-disconnected', [...args, 'apps/desktop/test/tab-switch-observation.test.ts'], 'terminal-visibility-disconnected')
run('mutation-replacement-run-signs', cold, 'replacement-run-signs')
const terminalMutants = ['cold-visibility-unreported', 'stale-display-owner', 'stale-attachment-signs']
for (const mutant of terminalMutants) run('mutation-' + mutant, terminal, mutant)
writeFileSync(resolve(evidence, 'result.json'), JSON.stringify({ passed: true,
  mutants: [...mutants, ...focusMutants, 'focus-project-all-tabs', 'terminal-visibility-disconnected',
    'replacement-run-signs', ...terminalMutants] }, null, 2) + '\n')
