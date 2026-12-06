import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'

const root = path.resolve(import.meta.dirname, '../../..')
const evidence = path.resolve(process.argv[2] ?? path.join(root, '.tmp/browser-scoped-snapshot-mutations'))
const privateRoot = await fs.mkdtemp(path.join(tmpdir(), 'amux-scoped-mutations-'))
const observation = 'packages/browser/src/browser-page-observation.ts'
const engine = 'packages/browser/src/browser-page-snapshot.ts'
const query = 'packages/browser/src/browser-snapshot-query.ts'
const changes = 'packages/browser/src/browser-snapshot-changes.ts'
const nativeInput = 'apps/desktop/test/browser-native-input-double.ts'
const tests = ['apps/desktop/test/browser-scoped-snapshot.test.ts', 'packages/browser/test/browser-snapshot-changes.test.ts']
const cases = [
  ['ref-reuse', observation, '{ query, nextRef }', "{ query, nextRef: () => '@e1' }"],
  ['scope-exclusion-as-failed-read', query, 'missingFrames: snapshot.missingFrames,', "missingFrames: [...snapshot.missingFrames, ...facts.omittedFrames.map(frameId => ({ frameId, reason: 'excluded by scope' }))],"],
  ['scoped-ordinal-replaces-full-ordinal', observation, 'ledgerFromSnapshot(graph, issued)', 'ledgerFromSnapshot(projected, issued)'],
  ['output-budget-disconnected', query, 'const nodes = matched.slice(0, query.maxNodes)', 'const nodes = matched'],
  ['partial-graph-replaces-owner', observation, 'published = { graph, issued, start }', 'published = { graph: projected, issued, start }'],
  ['frame-identity-disconnected', engine, 'node.frameId !== scopedDocument.frameId', 'false'],
  ['outside-failure-blocks-local-changes', changes, 'identity.documentFailures?.get(failure.frameId) !== failure', 'true'],
  ['unknown-discovery-treated-as-outside', changes, 'identity.documentFailures?.get(failure.frameId) !== failure', 'false'],
  ['matching-warning-label-assumed-to-prove-owner', changes, 'identity.documentFailures?.get(failure.frameId) !== failure', '!identity.documentFailures?.has(failure.frameId)'],
  ['in-scope-failure-ignored', changes, 'failure.frameId === scopedDocument ||', ''],
  ['expired-ref-diagnostic-disconnected', observation, 'number > reserved && number < published.start', 'false']
]
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const inputs = [...new Set([...cases.map(([, file]) => file), ...tests, nativeInput, 'packages/browser/src/model/browser-snapshot-query.ts'])]
const original = new Map(await Promise.all(inputs.map(async file => [file, await fs.readFile(path.join(root, file))])))
const receipt = { passed: false, candidate: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(), sourceHashes: Object.fromEntries([...original].map(([file, bytes]) => [file, digest(bytes)])), cases: [] }
await fs.mkdir(evidence, { recursive: true })
try {
  // No production file or shared worktree is ever mutated.
  await fs.cp(path.join(root, 'packages/browser/src'), path.join(privateRoot, 'packages/browser/src'), { recursive: true })
  for (const file of [...tests, nativeInput]) {
    await fs.mkdir(path.dirname(path.join(privateRoot, file)), { recursive: true })
    await fs.writeFile(path.join(privateRoot, file), original.get(file))
  }
  await fs.symlink(path.join(root, 'packages/browser/node_modules'), path.join(privateRoot, 'packages/browser/node_modules'), 'dir')
  await fs.symlink(path.join(root, 'node_modules'), path.join(privateRoot, 'node_modules'), 'dir')
  await fs.writeFile(path.join(privateRoot, 'package.json'), '{"type":"module"}\n')
  const config = path.join(privateRoot, 'vitest.config.mjs')
  await fs.writeFile(config, `export default { cacheDir: './.cache', resolve: { alias: { '@agentmux/browser': decodeURIComponent(new URL('./packages/browser/src', import.meta.url).pathname) } }, test: { server: { deps: { external: [/packages[/]core[/]dist[/]/] } }, include: ${JSON.stringify(tests)} } }\n`)
  const run = async name => {
    const result = spawnSync(process.execPath, [path.join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--root', privateRoot, '--config', config, '--configLoader', 'runner', '--maxWorkers=1'], { cwd: privateRoot, encoding: 'utf8', timeout: 30_000 })
    const log = `${result.stdout ?? ''}${result.stderr ?? ''}`
    await fs.writeFile(path.join(evidence, `${name}.log`), log)
    return { exit: result.status, log, error: result.error?.message }
  }
  const baseline = await run('baseline-green')
  assert.equal(baseline.exit, 0, baseline.log)
  for (const [name, file, before, after] of cases) {
    const source = original.get(file).toString('utf8')
    assert.equal(source.split(before).length - 1, 1, `Mutation anchor is not unique: ${name}`)
    await fs.writeFile(path.join(privateRoot, file), source.replace(before, after))
    try {
      const red = await run(name)
      assert.notEqual(red.exit, 0, `Mutation survived: ${name}`)
      assert.match(red.log, /AssertionError/, `Mutation failed before behavioral assertions: ${name}`)
      receipt.cases.push({ name, file, redExit: red.exit, log: `${name}.log` })
    } finally {
      await fs.writeFile(path.join(privateRoot, file), original.get(file))
    }
  }
  const restored = await run('restored-green')
  assert.equal(restored.exit, 0, restored.log)
  receipt.restoredGreen = { exit: restored.exit, log: 'restored-green.log' }
  receipt.passed = true
} catch (error) {
  receipt.failure = { message: error.message, stack: error.stack }
} finally {
  receipt.ownSourceUnchanged = Object.fromEntries(await Promise.all(inputs.map(async file => [file, digest(await fs.readFile(path.join(root, file))) === receipt.sourceHashes[file]])))
  await fs.writeFile(path.join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
  await fs.rm(privateRoot, { recursive: true, force: true })
}
assert.equal(receipt.passed, true, receipt.failure?.message)
assert.equal(Object.values(receipt.ownSourceUnchanged).every(Boolean), true, 'Owning sources changed during isolated proof; inspect receipt before closing the task')
console.log(JSON.stringify({ passed: true, mutants: receipt.cases.length, sourceUnchanged: true, evidence }))
