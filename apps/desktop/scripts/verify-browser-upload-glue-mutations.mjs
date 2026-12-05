import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync, spawnSync } from 'node:child_process'

const root = path.resolve(import.meta.dirname, '../../..')
const evidence = path.resolve(process.argv[2] ?? path.join(root, (".tmp/browser-upload-glue-mutations-" + (globalThis.crypto.randomUUID()) + "")))
const isolated = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'amux-upload-glue-')))
const manager = 'apps/desktop/src/main/browser-view-manager.ts'
const dispatch = 'packages/browser/src/browser-page-dispatch.ts'
const observation = 'packages/browser/src/browser-page-observation.ts'
const test = 'apps/desktop/test/browser-run-script-wiring.test.ts'
const cases = [
  ['upload-stop-during-workspace-io-proof-removed', manager, "if (signal?.aborted) throw new Error('This Browser operation stopped before file assignment could be confirmed.')", 'void signal'],
  ['upload-original-view-source-proof-removed', manager, "if (view !== observingView) throw new Error('The Browser view changed before upload.')", 'void view'],
  ['upload-original-view-current-proof-removed', manager, "if (currentView !== observingView) throw new Error('The Browser view changed during upload.')", 'void currentView'],
  ['upload-owner-disconnected', manager, 'this.uploads ? { uploads:', 'false ? { uploads:'],
  ['upload-issued-ref-proof-removed', observation, '!source?.issued.has(ref)', '!source'],
  ['upload-uses-main-sender-for-iframe', dispatch, '{ objectId: target.objectId, sendCommand: target.send }', '{ objectId: target.objectId, sendCommand: session.sendCommand }'],
  ['uncertain-upload-warning-disconnected', dispatch, 'if (error instanceof BrowserUploadUnconfirmedError) context.note(error.message)', 'void error'],
  ['script-completion-deletes-file-list', manager, 'const warningBeforeCleanup = operation.warning', 'await this.uploads?.releaseBrowser(entry.id); const warningBeforeCleanup = operation.warning'],
  ['same-document-history-deletes-file-list', manager, 'if (!details.isSameDocument) this.sitePermissions?.cancel(entry.id, contents)', 'this.releaseUploadFiles(entry); if (!details.isSameDocument) this.sitePermissions?.cancel(entry.id, contents)'],
  ['navigation-does-not-release-file-list', manager, 'this.releaseUploadFiles(entry)\n      entry.requestedUrl = url', 'entry.requestedUrl = url'],
  ['upload-cleanup-warning-hidden', manager, "entry.activity = { ...entry.activity, warning: 'Selected-file staging could not be fully released. The Browser remains usable; navigate or close it to retry cleanup.' }", 'void entry.activity']
]
const fixtures = ['apps/desktop/test/browser-native-input-double.ts', 'test/fixture-values.mjs',
  'apps/desktop/browser-extension/protocol.js', 'packages/core/test/helpers/object-cli-rpc.ts',
  'packages/core/test/helpers/fixture-values.ts', 'apps/desktop/scripts/build-workspace-move-helper.mjs',
  'apps/host/scripts/build-workspace-move-helper.mjs', 'apps/host/native/workspace-move.c',
  'apps/host/native/workspace-native-platform.h', 'apps/host/native/workspace-file.inc', 'apps/host/native/workspace-path.inc']
const inputs = [manager, dispatch, observation, test, ...fixtures]
const originals = new Map(await Promise.all(inputs.map(async file => [file, await fs.readFile(path.join(root, file))])))
assert.equal(originals.size, inputs.length, 'Source inputs must be nonempty and exact.')
assert.ok(cases.length > 0, 'Mutation cases must be nonempty.')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const receipt = { passed: false, candidate: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  sourceHashes: Object.fromEntries([...originals].map(([file, bytes]) => [file, hash(bytes)])), cases: [] }
await fs.mkdir(evidence, { recursive: true })
try {
  for (const directory of ['packages/browser/src', 'packages/core/src', 'apps/desktop/src/main', 'apps/desktop/src/shared', 'apps/host/src']) await fs.cp(path.join(root, directory), path.join(isolated, directory), { recursive: true })
  for (const file of [test, ...fixtures]) {
    await fs.mkdir(path.join(isolated, path.dirname(file)), { recursive: true })
    await fs.writeFile(path.join(isolated, file), originals.get(file))
  }
  execFileSync(process.execPath, ['apps/desktop/scripts/build-workspace-move-helper.mjs'], { cwd: isolated })
  for (const directory of ['packages/browser', 'packages/core', 'apps/host']) {
    await fs.symlink(path.join(root, directory, 'node_modules'), path.join(isolated, directory, 'node_modules'), 'dir')
  }
  await fs.symlink(path.join(root, 'node_modules'), path.join(isolated, 'node_modules'), 'dir')
  await fs.symlink(path.join(root, 'apps/desktop/node_modules'), path.join(isolated, 'apps/desktop/node_modules'), 'dir')
  await fs.writeFile(path.join(isolated, 'package.json'), '{"type":"module"}\n')
  const config = path.join(isolated, 'vitest.config.mjs')
  await fs.writeFile(config, `export default { cacheDir: './.cache', resolve: { alias: { '@agentmux/browser': decodeURIComponent(new URL('./packages/browser/src', import.meta.url).pathname) } }, test: { server: { deps: { external: [/packages[/]core[/]dist[/]/] } }, include: [${JSON.stringify(test)}] } }\n`)
  const run = async name => {
    const result = spawnSync(process.execPath, [path.join(root, 'node_modules/vitest/vitest.mjs'), 'run', test, '-t', 'file upload via', '--root', isolated, '--config', config, '--configLoader', 'runner', '--maxWorkers=1'], { cwd: isolated, env: { ...process.env, TMPDIR: isolated, TEMP: isolated, TMP: isolated }, encoding: 'utf8', timeout: 60_000 })
    const log = `${result.stdout ?? ''}${result.stderr ?? ''}`
    await fs.writeFile(path.join(evidence, `${name}.log`), log)
    return { exit: result.status, log }
  }
  assert.equal((await run('baseline')).exit, 0, 'The unmodified source must pass.')
  for (const [name, file, before, after] of cases) {
    const source = originals.get(file).toString('utf8')
    assert.equal(source.split(before).length - 1, 1, `Unique source anchor: ${name}`)
    const mutated = source.replace(before, after)
    await fs.writeFile(path.join(isolated, file), mutated)
    try {
      const red = await run(name)
      assert.notEqual(red.exit, 0, `Mutation survived: ${name}`)
      assert.match(red.log, /AssertionError/, `Mutation must fail a behavioral assertion: ${name}`)
      receipt.cases.push({ name, file, redExit: red.exit, log: `${name}.log` })
    } finally { await fs.writeFile(path.join(isolated, file), originals.get(file)) }
  }
  assert.equal((await run('restored')).exit, 0, 'Restored source must pass.')
  receipt.copyAfter = Object.fromEntries(await Promise.all(inputs.map(async file => [file, hash(await fs.readFile(path.join(isolated, file)))])))
  assert.deepEqual(receipt.copyAfter, receipt.sourceHashes, 'Every mutated input must be restored.')
  receipt.passed = true
} catch (error) { receipt.failure = { message: error.message, stack: error.stack } }
finally {
  receipt.ownSourceUnchanged = Object.fromEntries(await Promise.all(inputs.map(async file => [file, hash(await fs.readFile(path.join(root, file))) === receipt.sourceHashes[file]])))
  await fs.writeFile(path.join(evidence, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`)
  await fs.rm(isolated, { recursive: true, force: true })
  receipt.cleanup = {copyRemoved: true}
  await fs.writeFile(path.join(evidence, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`)
}
assert.equal(receipt.passed, true, receipt.failure?.message)
assert.equal(Object.keys(receipt.ownSourceUnchanged).length, inputs.length)
assert.equal(Object.values(receipt.ownSourceUnchanged).every(Boolean), true, 'Inspect concurrent edits before closing the slice.')
console.log(JSON.stringify({ passed: true, mutants: receipt.cases.length, evidence }))
