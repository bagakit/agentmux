import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { upgradeHost } from './host.mjs'

const sourceCommit = 'a'.repeat(40)
const input = { id: 'single host', kind: 'ssh', hostname: 'private.example', runtimeId: 'runtime', identityFile: join(tmpdir(), 'private', 'key') }
const candidate = { sourceCommit, digest: 'b'.repeat(64) }
const expected = { targetDigest: 'c'.repeat(64), candidateDigest: candidate.digest, runtimeId: input.runtimeId,
  ownerInstanceId: 'old', processId: 41, startTicks: '101', nativeInstanceId: 'original-native', nativeProcessId: 25, nativeStartTicks: '97' }
const current = { state: 'available', runtimeId: input.runtimeId, native: { instanceId: expected.nativeInstanceId },
  ownerInstanceId: 'old', processId: 41, deploymentDigest: 'd'.repeat(64), sourceCommit: 'f'.repeat(40) }
const ready = { input, current, candidate, expected, eligible: true, reason: 'ready' }
const updated = { input, current: { ...current, ownerInstanceId: 'new', processId: 42, sourceCommit, deploymentDigest: candidate.digest },
  candidate, eligible: false, reason: 'up-to-date' }
const completed = operationId => ({ input, operationId, expected, candidate, status: 'completed', stage: 'completed',
  remoteCommand: join(tmpdir(), 'private', 'command'), connectionAdoption: { state: 'connected' } })

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'mobile-host-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const calls = []
  const options = { hostId: input.id, runtimeId: input.runtimeId, sourceCommit, operationFile: join(dir, 'operation.json') }
  const run = (reply, apply = true) => upgradeHost({ ...options, apply, cli: async (args, body) => {
    calls.push({ args, body })
    return { result: await reply(args[2], body) }
  } })
  return { dir, options, calls, run }
}

test('preview and already-current observations do not reserve or execute an operation', async t => {
  const { dir, calls, run } = await setup(t)
  assert.deepEqual(await run(() => ({ check: ready }), false), { state: 'ready', reason: 'ready', sourceCommit })
  assert.deepEqual(await run(() => ({ check: updated })), { state: 'current', reason: 'up-to-date', sourceCommit })
  assert.deepEqual(calls.map(call => call.args), Array(2).fill(['settings', 'hosts', 'upgrade-check', input.id]))
  assert.deepEqual(await readdir(dir), [])
})

test('a wrong route, runtime, package, admission or Native review never permits upgrade', async t => {
  const { run, calls, dir } = await setup(t)
  const checks = [
    { ...ready, input: { ...input, id: 'other' } },
    { ...ready, current: { ...current, runtimeId: 'other' } },
    { ...ready, candidate: { ...candidate, sourceCommit: 'f'.repeat(40) } },
    { ...ready, expected: { ...expected, candidateDigest: 'd'.repeat(64) } },
    { ...ready, expected: { ...expected, nativeInstanceId: 'another' } },
    { ...ready, expected: { ...expected, nativeStartTicks: undefined } },
    { ...ready, expected: { ...expected, nativeReplacement: { endingRunIds: [] } } },
    { ...ready, reason: 'native-replacement', nativeReplacement: { ending: [] } },
    { ...ready, eligible: false, reason: 'unverified' },
    { ...updated, current: { ...updated.current, deploymentDigest: current.deploymentDigest } }
  ]
  for (const check of checks) assert.equal((await run(() => ({ check }))).state, 'blocked')
  assert.equal((await run(() => ({ check: { ...ready, latestOperation: { status: 'unknown' } } }))).state, 'pending')
  const latestOperation = { ...completed('earlier'), connectionAdoption: { state: 'unconfirmed' } }
  assert.equal((await run(() => ({ check: { ...updated, latestOperation } }))).reason, 'connection-unconfirmed')
  assert.deepEqual(await run(() => { throw Error(join(tmpdir(), 'private', 'key')) }), { state: 'blocked', reason: 'check-unavailable', sourceCommit })
  assert.deepEqual(calls.map(call => call.args[2]), Array(checks.length + 3).fill('upgrade-check'))
  assert.deepEqual(await readdir(dir), [])
})

test('lost reply is reconciled only by original ID, including across restarts and an unconfirmed connection', async t => {
  const { calls, options, run } = await setup(t)
  let saved
  const first = await run(async action => {
    if (action === 'upgrade-check') return { check: ready }
    if (action === 'upgrade') {
      saved = JSON.parse(await readFile(options.operationFile, 'utf8'))
      throw Error('lost reply ' + join(tmpdir(), 'private', 'command'))
    }
    return { receipt: null }
  })
  const { operationId } = saved
  assert.deepEqual(first, { state: 'pending', reason: 'receipt-unavailable', sourceCommit, operationId })
  assert.equal((await stat(options.operationFile)).mode & 0o777, 0o600)
  assert.deepEqual(calls[1], { args: ['settings', 'hosts', 'upgrade', input.id, '--input', '-'], body: { operationId, expected } })
  const next = action => {
    if (action === 'upgrade-check') return { check: updated }
    if (action === 'upgrade-inspect') return { receipt: { ...completed(operationId), connectionAdoption: { state: 'unconfirmed' } } }
    return { receipt: completed(operationId) }
  }
  assert.equal((await run(next, false)).reason, 'connection-unconfirmed')
  assert.deepEqual(await run(next), { state: 'current', reason: 'up-to-date', operationId, sourceCommit })
  assert.deepEqual(calls.map(call => call.args[2]), ['upgrade-check', 'upgrade', 'upgrade-inspect',
    'upgrade-inspect', 'upgrade-check', 'upgrade-inspect', 'upgrade-check', 'upgrade-reconnect'])
  for (const index of [2, 3, 5, 7]) assert.deepEqual(calls[index].args.slice(3), [input.id, '--operation-id', operationId])
})

test('an uncertain original operation remains pending until the owner returns a final receipt', async t => {
  const { calls, run } = await setup(t)
  let operationId
  const first = await run((action, body) => {
    if (action === 'upgrade-check') return { check: ready }
    if (body) operationId = body.operationId
    return { receipt: { input, expected, operationId, status: action === 'upgrade' ? 'running' : 'unknown' } }
  })
  assert.deepEqual(first, { state: 'pending', reason: 'upgrade-unconfirmed', sourceCommit, operationId })
  assert.equal((await run(() => ({ receipt: { input, expected, operationId, status: 'failed' } }))).reason, 'upgrade-failed')
  assert.deepEqual(calls.map(call => call.args[2]), ['upgrade-check', 'upgrade', 'upgrade-inspect', 'upgrade-inspect'])
})

test('original completion requires matching receipt, new owner and retained Native', async t => {
  const { calls, run, options } = await setup(t)
  const first = await run((action, body) => action === 'upgrade-check' ? { check: ready } :
    { receipt: { ...completed(body.operationId), candidate: { ...candidate, sourceCommit: null } } })
  assert.equal(first.reason, 'candidate-mismatch')
  const receipt = completed(first.operationId)
  assert.equal((await run(() => ({ receipt: { ...receipt, operationId: 'other' } }))).reason, 'receipt-mismatch')
  assert.equal((await run(() => ({ receipt: { ...receipt, expected: { ...expected, startTicks: '99' } } }))).reason, 'receipt-mismatch')
  for (const changed of [{ native: { instanceId: 'different' } }, { ownerInstanceId: 'old' }]) {
    const check = { ...updated, current: { ...updated.current, ...changed } }
    assert.equal((await run(() => ({ receipt, check }))).reason, 'deployment-unconfirmed')
  }
  assert.equal(calls.filter(call => call.args[2] === 'upgrade').length, 1)
  assert.equal((await upgradeHost({ ...options, runtimeId: 'wrong', apply: true, cli: () => null })).reason, 'operation-mismatch')
  await writeFile(options.operationFile, 'damaged')
  assert.equal((await run(() => ({ check: ready }))).reason, 'operation-unreadable')
  assert.equal(await readFile(options.operationFile, 'utf8'), 'damaged')
})

test('packaged executable interface uses argv and JSON stdin, concurrent callers cannot redeploy', async t => {
  const { options, dir } = await setup(t)
  const cli = join(dir, 'fake cli.mjs')
  await writeFile(cli, `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const args = process.argv.slice(2)
const events = new URL('events', import.meta.url)
let result
if (args[2] === 'upgrade') {
  assert.deepEqual(args, ['settings', 'hosts', 'upgrade', 'single host', '--input', '-'])
  const admission = JSON.parse(readFileSync(0, 'utf8'))
  assert.deepEqual(admission.expected, ${JSON.stringify(expected)})
  appendFileSync(events, admission.operationId + '\\n')
  result = { receipt: { ...${JSON.stringify(completed('new'))}, operationId: admission.operationId } }
} else {
  assert.deepEqual(args, ['settings', 'hosts', 'upgrade-check', 'single host'])
  result = { check: existsSync(events) ? ${JSON.stringify(updated)} : ${JSON.stringify(ready)} }
}
console.log(JSON.stringify({ result }))
`, { mode: 0o700 })
  const outcomes = await Promise.all([1, 2].map(() => upgradeHost({ ...options, cli, apply: true })))
  const saved = JSON.parse(await readFile(options.operationFile, 'utf8'))
  assert.equal(await readFile(join(dir, 'events'), 'utf8'), saved.operationId + '\n')
  assert.ok(outcomes.some(result => result.state === 'current' && result.operationId === saved.operationId))
})
