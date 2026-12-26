import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { isDeepStrictEqual, promisify } from 'node:util'

const exec = promisify(execFile)
async function runCli(cli, args, input) {
  const command = exec(cli, args)
  const [{ stdout }] = await Promise.all([command, pipeline(input ? [JSON.stringify(input)] : [], command.child.stdin)])
  return JSON.parse(stdout)
}

// Claim one delivery before asking Main to deploy. A lost reply, process exit or
// second caller must leave only the original operation available for inspection.
async function claim(path, operation) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(path, JSON.stringify(operation) + '\n', { flag: 'wx', mode: 0o600, flush: true })
  const directory = await open(dirname(path), 'r')
  try { await directory.sync() } finally { await directory.close() }
}

const text = value => typeof value === 'string' && value.trim().length > 0
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const validCommit = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value)
const processIdentity = (pid, ticks) => Number.isSafeInteger(pid) && pid > 0 && text(ticks) && /^\d+$/.test(ticks)

/** One operationFile per Host and delivery. cli is the packaged executable or
 * an injected (argv, input) => Promise<{ result }> returning its JSON envelope. */
export async function upgradeHost({ cli, hostId, runtimeId, sourceCommit, apply = false, operationFile }) {
  let operationId
  const summary = (state, reason) => ({ state, reason, sourceCommit: validCommit(sourceCommit) ? sourceCommit : null,
    ...(operationId ? { operationId } : {}) })
  if (!text(hostId) || !text(runtimeId) || !validCommit(sourceCommit) || typeof apply !== 'boolean' || !text(operationFile))
    return summary('blocked', 'invalid-request')

  const invoke = typeof cli === 'function' ? cli : (args, input) => runCli(cli, args, input)
  async function call(action, args = [], input) {
    try { return (await invoke(['settings', 'hosts', action, hostId, ...args], input)).result }
    catch { return null } // CLI errors may contain hostnames, paths or the complete request.
  }
  const target = input => input?.kind === 'ssh' && input.id === hostId && input.runtimeId === runtimeId
  const serving = check => target(check?.input) && check.current?.state === 'available' && check.current.runtimeId === runtimeId &&
    text(check.current.ownerInstanceId) && text(check.current.native?.instanceId)
  const current = check => serving(check) && check.reason === 'up-to-date' && check.current.sourceCommit === sourceCommit &&
    check.candidate?.sourceCommit === sourceCommit && digest(check.candidate.digest) && check.current.deploymentDigest === check.candidate.digest
  const coreOnly = expected => expected?.runtimeId === runtimeId && digest(expected.targetDigest) && digest(expected.candidateDigest) &&
    processIdentity(expected.processId, expected.startTicks) && processIdentity(expected.nativeProcessId, expected.nativeStartTicks) &&
    text(expected.ownerInstanceId) && text(expected.nativeInstanceId) && expected.nativeReplacement === undefined

  let operation
  try {
    const saved = await readFile(operationFile, 'utf8')
    operation = JSON.parse(saved)
    if (operation?.hostId !== hostId || operation.sourceCommit !== sourceCommit || !coreOnly(operation.expected) ||
        !text(operation.operationId) || !/^mobile-[a-f0-9-]{36}$/.test(operation.operationId)) return summary('blocked', 'operation-mismatch')
    operationId = operation.operationId
  } catch (error) {
    if (error.code !== 'ENOENT') return summary('blocked', 'operation-unreadable')
  }

  let receipt
  if (!operation) {
    const check = (await call('upgrade-check'))?.check
    if (!check) return summary('blocked', 'check-unavailable')
    if (['unknown', 'running'].includes(check.latestOperation?.status)) return summary('pending', 'original-operation-unconfirmed')
    if (!serving(check)) return summary('blocked', 'target-unconfirmed')
    if (current(check)) {
      const prior = check.latestOperation
      if (prior?.status === 'completed' && prior.expected?.candidateDigest === check.candidate.digest &&
          prior.connectionAdoption?.state !== 'connected') return summary('pending', 'connection-unconfirmed')
      return summary('current', 'up-to-date')
    }
    if (check.candidate?.sourceCommit !== sourceCommit) return summary('blocked', 'candidate-mismatch')
    const { expected } = check
    if (check.reason === 'native-replacement' || check.nativeReplacement || expected?.nativeReplacement)
      return summary('blocked', 'native-replacement')
    if (check.eligible !== true || check.reason !== 'ready') return summary('blocked',
      check.reason === 'runtime-update-required' ? check.reason : 'unverified')
    if (!coreOnly(expected) || expected.candidateDigest !== check.candidate.digest || expected.ownerInstanceId !== check.current.ownerInstanceId ||
        expected.processId !== check.current.processId || expected.nativeInstanceId !== check.current.native?.instanceId)
      return summary('blocked', 'admission-mismatch')
    if (!apply) return summary('ready', 'ready')
    operation = { hostId, sourceCommit, operationId: 'mobile-' + randomUUID(), expected }
    try { await claim(operationFile, operation) }
    catch (error) { return error.code === 'EEXIST' ? summary('pending', 'operation-claimed') : summary('blocked', 'operation-write-failed') }
    operationId = operation.operationId
    receipt = (await call('upgrade', ['--input', '-'], { operationId, expected }))?.receipt
  }

  const original = ['--operation-id', operationId]
  if (!receipt || ['unknown', 'running'].includes(receipt.status)) receipt = (await call('upgrade-inspect', original))?.receipt
  const { expected } = operation
  const matches = value => value?.operationId === operationId && target(value.input) &&
    isDeepStrictEqual(value.expected, expected) && value.nativeReplacement === undefined
  if (!receipt) return summary('pending', 'receipt-unavailable')
  if (!matches(receipt)) return summary('blocked', 'receipt-mismatch')
  if (receipt.status === 'failed') return summary('blocked', 'upgrade-failed')
  if (receipt.status !== 'completed') return summary('pending', 'upgrade-unconfirmed')
  const confirmed = value => value?.status === 'completed' && value.candidate?.digest === expected.candidateDigest &&
    value.candidate.sourceCommit === sourceCommit
  if (!confirmed(receipt))
    return summary('blocked', 'candidate-mismatch')

  const after = (await call('upgrade-check'))?.check
  if (!current(after) || after.current.deploymentDigest !== expected.candidateDigest ||
      after.current.native?.instanceId !== expected.nativeInstanceId || after.current.ownerInstanceId === expected.ownerInstanceId)
    return summary('pending', 'deployment-unconfirmed')
  if (apply && ['pending-confirmation', 'unconfirmed'].includes(receipt.connectionAdoption?.state))
    receipt = (await call('upgrade-reconnect', original))?.receipt
  if (!matches(receipt) || !confirmed(receipt) || receipt.connectionAdoption?.state !== 'connected')
    return summary('pending', 'connection-unconfirmed')
  return summary('current', 'up-to-date')
}
