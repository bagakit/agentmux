import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const [mode, evidenceFlag, output] = process.argv.slice(2)
assert.ok(['--launcher', '--workfaces', '--combined'].includes(mode) && evidenceFlag === '--evidence' && output,
  'Use --launcher, --workfaces or --combined, followed by --evidence <private directory>')
const evidence = resolve(output)
const run = (name, args, env = process.env) => {
  const result = spawnSync(process.execPath, [join(import.meta.dirname, name), ...args], { env, stdio: 'inherit' })
  if (result.error) throw result.error
  return result.status
}

if (mode !== '--launcher') {
  const program = 'capture-focus-source-unification.mjs'
  const passing = join(evidence, 'workfaces')
  const args = directory => ['--evidence', directory, '--workfaces']
  assert.equal(run(program, args(passing)), 0)
  const mutation = 'first-region-only'
  const failing = join(evidence, 'workfaces-mutant')
  assert.notEqual(run(program, args(failing), { ...process.env, AGENTMUX_FOCUS_WORKFACE_MUTATION: mutation }), 0)
  const receipt = JSON.parse(readFileSync(join(failing, 'receipt.json'), 'utf8'))
  assert.match(receipt.actual?.failure?.message ?? '', /original mixed Tab row/)
  assert.ok(receipt.transformations.some(item => item.mutation === mutation && item.sourceSHA256 !== item.loadedSHA256))
}

if (mode !== '--workfaces') {
  const program = 'verify-focus-project-launcher.mjs'
  assert.equal(run(program, ['--baseline-only', '--evidence', join(evidence, 'launcher')]), 0)
  assert.equal(run(program, ['--mutation-only', '--evidence', join(evidence, 'launcher-mutant')]), 0)
}
