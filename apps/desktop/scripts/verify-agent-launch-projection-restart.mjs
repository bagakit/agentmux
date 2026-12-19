import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fixturePath } from './lib/fixture-values.mjs'
import { privatePackageSmokeEnvironment } from './package-smoke-context.mjs'
import { listProbeProcesses, runProbeProcess, stopProbeProcesses } from './probe-process.mjs'

const base = resolve(import.meta.dirname, '../../..')
const config = 'apps/desktop/scripts/fixtures/launch-projection/vitest.config.mts'
const output = process.argv.find(value => value.startsWith('--output='))?.slice('--output='.length)
const out = resolve(base, output || '.tmp/agent-launch-projection-proof')
const inputs = [
  config, 'apps/desktop/scripts/fixtures/launch-projection/worker.mjs',
  'apps/desktop/scripts/verify-agent-launch-projection-restart.mjs', 'apps/desktop/scripts/probe-process.mjs',
  'apps/desktop/scripts/package-smoke-context.mjs', 'vitest.config.ts',
  'apps/desktop/src/main/runtime-controller.ts', 'apps/desktop/src/main/goal-discussion-handoff.ts',
  'apps/desktop/src/shared/contracts.ts',
  'apps/desktop/src/renderer/src/store.ts', 'apps/desktop/src/renderer/src/lib/session-state.ts',
  'apps/desktop/src/renderer/src/lib/api.ts', 'apps/desktop/src/renderer/src/lib/desktop-spatial-state.ts',
  'packages/core/dist/client.js', 'packages/core/dist/spatial-state.js', 'packages/core/dist/ctxmux-run-adapter.js',
  ...['bin/ctxmuxd', 'manifest.json'].map(file => `packages/core/vendor/ctxmux/${process.platform}-${process.arch}/${file}`)
]
const capture = async () => Object.fromEntries(await Promise.all(inputs.map(async file =>
  [file, createHash('sha256').update(await readFile(join(base, file))).digest('hex')])))
const before = await capture()
await mkdir(out, { recursive: true })
const root = await mkdtemp(fixturePath('tmp/amx-projection-'))
const env = privatePackageSmokeEnvironment(process.env, {
  userData: root, runtimeRoot: join(root, 'runtime'), readyFile: join(root, 'ready')
})
const records = []
const groups = new Set()
const cleanup = { rootRemoved: false, errors: [], remaining: null }
let failure, after

async function run(mode) {
  const exit = await runProbeProcess(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', config], {
    cwd: base, env: { ...env, PROJECTION_ROOT: root, PROJECTION_PHASE: mode }, timeoutMs: 90_000,
    onSpawn: ({ originalPid }) => groups.add(originalPid),
    onLine: line => console.error(line)
  })
  assert.equal(exit.exitConfirmed, true)
  assert.equal(exit.exitCode, 0)
  const record = JSON.parse(await readFile(join(root, `${mode}.json`), 'utf8'))
  assert.equal(record.mode, mode)
  records.push({ ...record, exit })
  return record
}

try {
  await mkdir(env.HOME, { mode: 0o700 })
  await mkdir(env.TMPDIR, { recursive: true, mode: 0o700 })
  await writeFile(join(root, 'pty.mjs'), `
    process.stdin.setRawMode(true)
    process.stdout.write('ready')
    process.stdin.on('data', bytes => process.stdout.write('ack:' + bytes))
  `)
  const first = await run('first')
  const second = await run('second')
  assert.notEqual(first.clientPid, second.clientPid)
  for (const key of ['id', 'run', 'childPid', 'daemon', 'creation', 'tabs', 'layouts', 'tabId', 'regionId', 'draft']) {
    assert.deepEqual(second[key], first[key], `Original ${key}`)
  }
  assert.equal(second.accepted, first.accepted + 1)
  assert.ok(second.output > first.output)
  after = await capture()
  assert.deepEqual(after, before, 'Inputs changed during restart')
} catch (error) {
  failure = error.stack
  console.error(error)
} finally {
  for (const group of groups) {
    try { await stopProbeProcesses(group, '') }
    catch (error) { cleanup.errors.push(error.stack) }
  }
  try {
    await stopProbeProcesses(-1, root)
    cleanup.remaining = await listProbeProcesses(-1, root)
    for (const group of groups) cleanup.remaining.push(...await listProbeProcesses(group, ''))
    assert.deepEqual(cleanup.remaining, [])
    assert.deepEqual(cleanup.errors, [])
    await rm(root, { recursive: true })
    cleanup.rootRemoved = true
  } catch (error) {
    cleanup.errors.push(error.stack)
    console.error(error)
  }
  const receipt = { passed: !failure && cleanup.rootRemoved, records, inputsBefore: before, inputsAfter: after,
    failure: failure ?? null, cleanup, scope: 'Private PTY, Core spatial and Session stores, Desktop RuntimeController and Store in two Node processes' }
  await writeFile(join(out, 'restart-last.json'), JSON.stringify(receipt, null, 2) + '\n')
  console.log(JSON.stringify({ passed: receipt.passed, processes: records.length, cleanup }))
  if (!receipt.passed) process.exitCode = 1
}
