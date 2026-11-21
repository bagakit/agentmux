import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
const config = 'apps/desktop/scripts/fixtures/structured-reading/vitest.config.mts'
const file = 'packages/editor-extensions/src/ui/StructuredDataPreview.tsx'
const original = await readFile(join(root, file))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const originalSha256 = hash(original)
const evidence = resolve(root, process.env.AMUX_STRUCTURED_READING_EVIDENCE ?? '.tmp/structured-reading')
await mkdir(evidence, { recursive: true })
const runs = []

for (const name of ['baseline', 'reset-on-draft', 'keep-removed-branch', 'restored']) {
  const mutation = name !== 'baseline' && name !== 'restored' ? name : undefined
  const trace = join(evidence, name + '-loaded.jsonl')
  const report = join(evidence, name + '.json')
  const log = join(evidence, name + '.log')
  const args = ['run', '--config', config, '--reporter=json', '--outputFile=' + report]
  if (mutation) args.push('-t', 'retains structured reading between two original File Regions')
  const env = { ...process.env, AMUX_STRUCTURED_READING_LOADED: trace }
  delete env.AMUX_STRUCTURED_READING_MUTATION
  if (mutation) env.AMUX_STRUCTURED_READING_MUTATION = mutation
  await writeFile(trace, '')
  const result = spawnSync(join(root, 'node_modules/.bin/vitest'), args, {
    cwd: root, env, encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024,
  })
  await writeFile(log, (result.stdout ?? '') + (result.stderr ?? ''))
  if (result.error) throw result.error
  const testReport = JSON.parse(await readFile(report, 'utf8'))
  const loaded = (await readFile(trace, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  assert.ok(loaded.length > 0, 'The production preview evaluated in the test process')
  for (const source of loaded) {
    assert.equal(source.file, file)
    assert.equal(source.originalSha256, originalSha256)
    assert.equal(source.mutation, mutation ?? null)
    if (mutation) assert.notEqual(source.loadedSha256, originalSha256)
    else assert.equal(source.loadedSha256, originalSha256)
  }
  const assertions = testReport.testResults.flatMap(suite => suite.assertionResults).filter(test => !['pending', 'skipped'].includes(test.status))
  if (mutation) {
    assert.equal(result.status, 1)
    assert.equal(assertions.length, 1)
    assert.equal(assertions[0].status, 'failed')
    const message = assertions[0].failureMessages.join('\n')
    assert.match(message, /AssertionError/)
    assert.match(message, mutation === 'reset-on-draft' ? /expected 'Tree' to be 'Table'/ : /expected true to be false/)
  } else {
    assert.equal(result.status, 0)
    assert.ok(assertions.length >= 12, 'Nonempty FileSurface, structured and Notebook coverage')
    assert.ok(assertions.every(test => test.status === 'passed'))
  }
  assert.equal(hash(await readFile(join(root, file))), originalSha256)
  runs.push({ name, args, log, report, trace, executed: assertions.length, exitCode: result.status, loaded })
  console.log(name, assertions.length, result.status)
}

const receipt = join(evidence, 'receipt.json')
await writeFile(receipt, JSON.stringify({ passed: true, file, originalSha256, runs }, null, 2) + '\n')
console.log(receipt)
