import { fixturePath as _hygiene_fixturePath } from "./lib/fixture-values.mjs"
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '../../..')
const source = 'apps/desktop/scripts/package-runtime-upgrade.mjs'
const test = 'apps/desktop/test/package-ui-observation-rpc.test.ts'
const config = 'apps/desktop/test/package-ui-observation-budget.config.mts'
const evidence = join(root, '.tmp/package-ui-observation-rpc-mutations')
const copied = [source, 'apps/desktop/scripts/package-binding-diagnostics.mjs', 'apps/desktop/src/shared/original-source-address.ts',
  'apps/desktop/src/shared/client-observation.ts', 'apps/desktop/src/shared/desktop-focus-observation.ts',
  'packages/core/src/socket-liveness.ts', 'packages/core/src/runtime-paths.ts', 'packages/core/src/ctxmux-artifact-contract.json']
const inputs = [...copied, test, config, 'apps/desktop/tsconfig.json',
  'apps/desktop/scripts/verify-package-ui-observation-rpc-mutations.mjs',
  'packages/core/src/public-rpc-client.ts', 'packages/core/src/public-rpc.ts',
  'packages/core/dist/index.js', 'packages/core/dist/control-codec.js', 'packages/core/dist/public-rpc-client.js',
  'packages/core/dist/public-rpc-wire.js', 'packages/core/dist/rpc-business-codec.js']
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const original = new Map(await Promise.all(inputs.map(async file => [file, await readFile(join(root, file))])))
const hashes = values => Object.fromEntries([...values].map(([file, bytes]) => [file, sha(bytes)]))
const receipt = { schema: 'agentmux.node-source-mutation.v1', passed: false,
  sourceBefore: hashes(original), sharedTreeMutations: 0, runtimeControl: [], cases: [] }
const copy = await realpath(await mkdtemp(_hygiene_fixturePath("tmp/amx-ui-reader-mutation-")))
const target = join(copy, source)

async function run(label, pattern) {
  const report = join(evidence, label + '.json')
  const loadedPath = join(evidence, `${label}-loaded.jsonl`)
  await writeFile(loadedPath, '')
  const result = await new Promise((done, reject) => {
    const child = spawn(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', config,
      '--reporter=json', '--outputFile=' + report], {
      cwd: root, env: { ...process.env, AGENTMUX_UI_OBSERVATION_SOURCE: target,
        AGENTMUX_UI_BUDGET_TEST_PATTERN: pattern ?? '',
        AGENTMUX_UI_READER_LOAD_LOG: loadedPath,
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(join(copy, 'observe-load.mjs')).href}` },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let output = ''
    child.stdout.on('data', bytes => { output += bytes }); child.stderr.on('data', bytes => { output += bytes })
    child.on('error', reject); child.on('close', (code, signal) => done({ code, signal, output }))
  })
  const log = `${label}.log`
  await writeFile(join(evidence, log), result.output)
  const loaded = (await readFile(loadedPath, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  const parsed = JSON.parse(await readFile(report, 'utf8'))
  assert.equal(parsed.testResults.length, 1, result.output)
  const suite = parsed.testResults[0]
  assert.equal(resolve(suite.name), join(root, test))
  const assertions = suite.assertionResults.filter(test => ['passed', 'failed'].includes(test.status))
  assert.ok(assertions.length && (pattern || assertions.length === suite.assertionResults.length), suite.message || result.output)
  assert.equal(loaded.length, assertions.length, 'Each executed case must start exactly one real reader.')
  assert.equal(new Set(loaded.map(row => row.pid)).size, assertions.length)
  const expected = sha(await readFile(target))
  assert.ok(loaded.every(row => row.url === pathToFileURL(target).href && row.sha256 === expected))
  const failures = assertions.filter(test => test.status === 'failed')
  return { ...result, log, loaded, failures, names: assertions.map(test => test.fullName) }
}

try {
  await mkdir(evidence, { recursive: true })
  for (const file of copied) { await mkdir(dirname(join(copy, file)), { recursive: true }); await cp(join(root, file), join(copy, file)) }
  await cp(join(root, 'package.json'), join(copy, 'package.json'))
  await symlink(join(root, 'node_modules'), join(copy, 'node_modules'))
  await symlink(join(root, 'apps/desktop/node_modules'), join(copy, 'apps/desktop/node_modules'))
  // This proof observer delegates the actual Node loader unchanged. It records only the
  // exact bytes loaded by --inspect-ui children; it does not resolve or rewrite modules.
  await writeFile(join(copy, 'observe-load.mjs'), `
import { registerHooks } from 'node:module';
import { appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
registerHooks({ load(url, context, nextLoad) {
  const loaded = nextLoad(url, context);
  if (process.argv[2] === '--inspect-ui' && url === pathToFileURL(process.env.AGENTMUX_UI_OBSERVATION_SOURCE).href) {
    appendFileSync(process.env.AGENTMUX_UI_READER_LOAD_LOG, JSON.stringify({ pid: process.pid, url,
      sha256: createHash('sha256').update(loaded.source).digest('hex') }) + '\\n');
  }
  return loaded;
} });
`)
  const baseline = await run('baseline-green')
  assert.equal(baseline.code, 0, JSON.stringify(baseline.failures))
  assert.ok(baseline.names.some(name => name.includes('one current SDK request')))
  assert.ok(baseline.names.some(name => name.includes('one legacy SDK request')))
  receipt.baseline = { exit: baseline.code, log: baseline.log, loaded: baseline.loaded }
  const text = original.get(source).toString()
  const before = "const result = await client.call('app.inspect', params)"
  assert.equal(text.split(before).length - 1, 1, 'The public reader mutation must have exactly one source anchor.')
  for (const { label, after, pattern, cause } of [
    { label: 'removed-public-call', after: "const result = await sdk.requestAgentMuxControl({ schemaVersion: 5, requestId: 'legacy', operation: 'inspect.client' })",
      pattern: 'reads the current loaded identity', cause: /requestAgentMuxControl is not a function/ },
    { label: 'removed-browser-request', after: "const result = await client.call('app.inspect', {})",
      pattern: 'one current SDK request', cause: /browserRestore/ }
  ]) {
    let red
    try {
      await writeFile(target, text.replace(before, after))
      red = await run(label + '-red', pattern)
      assert.ok(red.code > 0 && red.signal === null, red.output)
      assert.equal(red.failures.length, 1)
      const messages = red.failures[0].failureMessages.join('\n')
      assert.match(messages, /AssertionError/)
      assert.match(messages, cause)
    } finally { await writeFile(target, original.get(source)) }
    const green = await run(label + '-restore-green', pattern)
    assert.equal(green.code, 0, JSON.stringify(green.failures))
    assert.deepEqual(green.names, red.names)
    receipt.cases.push({ label, file: source, before, after,
      exit: red.code, log: red.log, loaded: red.loaded,
      restore: { exit: green.code, log: green.log, loaded: green.loaded } })
  }
  receipt.sourceAfter = hashes(new Map(await Promise.all(inputs.map(async file => [file, await readFile(join(root, file))]))))
  assert.deepEqual(receipt.sourceAfter, receipt.sourceBefore)
  receipt.copyAfter = Object.fromEntries(await Promise.all(copied.map(async file => [file, sha(await readFile(join(copy, file)))])))
  assert.deepEqual(receipt.copyAfter, Object.fromEntries(copied.map(file => [file, receipt.sourceBefore[file]])))
  receipt.passed = true
} catch (error) {
  receipt.failure = { message: error.message }
  throw error
} finally {
  await rm(copy, { recursive: true, force: true })
  receipt.cleanup = { copyRemoved: true }
  await writeFile(join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
}
console.log(JSON.stringify({ passed: receipt.passed, mutants: receipt.cases.length, receipt: join(evidence, 'receipt.json') }))
