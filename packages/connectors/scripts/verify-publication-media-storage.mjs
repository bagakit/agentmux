import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
const cases = {
  tail: ['image shrink', 'retired tail cannot cancel a valid replacement'],
  pending: ['image shrink', 'an unchanged pending original must keep its operation'],
  recover: ['file preserves actual cancelled', 'a new valid observation must recover the cancelled media'],
  decision: ['image identical decisions', 'unchanged decisions cannot be rewritten'],
  authority: ['file authorization withdrawal', 'a withdrawn resource cannot authorize a retry'],
  prefix: ['image successive exact part', 'unchanged prefix retains its original operation IDs'],
  proof: ['file successive exact part', 'a complete current prefix needs no historical media reads'],
  retained: ['publishes the requalified sequence.*images=1', 'to deeply equal'],
  replay: ['file keeps the second recovered upload across a replacement', 'replacement preserves the original upload retry'],
  frozen: ['image old cancelled payload', 'historical bodies must stay outside the returned SQL rows'],
}

function run(mutation, pattern) {
  const result = spawnSync('pnpm', ['--config.verify-deps-before-run=false', 'exec', 'vitest', 'run',
    '--config', 'packages/connectors/test/vitest.publication-media-storage.config.mts', '--no-cache', '--maxWorkers=1',
    '--reporter=verbose', ...(pattern ? [mutation === 'retained' ? 'publication-reopened-media.test.ts' : 'publication-media-storage.test.ts', '-t', pattern] : [])], {
    cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: '1', PUBLICATION_MEDIA_COMPARE: '', PUBLICATION_MEDIA_MUTATION: mutation ?? '' },
  })
  if (result.error) throw result.error
  const output = result.stdout + result.stderr
  if (!mutation) {
    assert.equal(result.status, 0, output)
    assert.match(output, /Tests\s+\d+ passed/u)
    assert.doesNotMatch(output, /MEDIA_MUTATION_LOADED_/u)
    return
  }
  assert.equal(result.status, 1, output)
  assert.ok(output.includes(`MEDIA_MUTATION_LOADED_${mutation}`), output)
  assert.match(output, /Tests\s+1 failed/u)
  assert.match(output, /AssertionError/u)
  assert.ok(output.includes(cases[mutation][1]), output)
  console.log(`Killed ${mutation} in ${pattern}`)
}

run()
for (const [mutation, [pattern]] of Object.entries(cases)) run(mutation, pattern)
run()
