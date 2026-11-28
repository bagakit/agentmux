import { fixturePath } from './helpers/fixture-values.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AgentMuxControlServer, parseAgentMuxControlReceipt, parseAgentMuxControlRequest } from '../src/control-host.js'
import { AGENTMUX_CONTROL_SCHEMA_VERSION, AGENTMUX_CONTROL_MAX_MESSAGE_BYTES,
  isLongAgentMuxControlOperation, type AgentMuxControlRequest } from '../src/control.js'
import { settingsCliCommand as parseSettingsCommand } from './helpers/settings-command.js'

const envelope = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: 'refresh', operation: 'settings.executors.refresh' } as const
let root: string, server: AgentMuxControlServer
const seen: AgentMuxControlRequest[] = []
beforeEach(async () => {
  root = await mkdtemp(fixturePath("tmp/amux-refresh-cli-")); seen.splice(0)
  server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), coreClients: () => [], async execute(request) {
    seen.push(request)
    if (request.operation !== 'settings.executors.refresh') throw new Error(`Unexpected ${request.operation}`)
    return { operation: request.operation, input: { executorId: request.executorId, providerId: 'generic-provider', command: 'literal command',
      host: { id: request.hostId, connection: 'client-owned route' } }, availability: 'check-failed',
      cause: { code: 'EIO', message: 'controlled read failed <kept>\n' } }
  } })
  await server.start()
})
afterEach(async () => { await server?.stop(); if (root) await rm(root, { recursive: true }) })
function run(args: string[], offline = false) {
  return runCompiledObjectCli(args, objectCliEnvironment(offline ? join(root, 'absent') : root))
}

it('built CLI sends the two exact IDs without a managed Agent or View; positional --help remains data', async () => {
  const pairs = [['first', 'local'], ['second', 'remote'], ['--help', '--help'], [' a ', '--input']]
  for (const [executorId, hostId] of pairs) {
    const receipt = await run(['settings', 'executors', 'refresh', executorId!, '--host', hostId!])
    expect(receipt.code, receipt.stderr).toBe(0)
    expect(JSON.parse(receipt.stdout).result).toEqual({ input: { executorId, providerId: 'generic-provider', command: 'literal command',
      host: { id: hostId, connection: 'client-owned route' } }, availability: 'check-failed', cause: { code: 'EIO', message: 'controlled read failed <kept>\n' } })
  }
  expect(seen.map(request => request.operation === 'settings.executors.refresh' && [request.executorId, request.hostId])).toEqual(pairs)
})

it('rejects absent, guessed, draft, duplicate and extra arguments before reaching Control', async () => {
  for (const tail of [[], ['first'], ['first', '--host'], ['first', '--host', ''], ['', '--host', 'local'],
    ['first', 'local'], ['first', '--all'], ['first', '--input', '-'], ['first', '--host', 'local', '--host', 'remote'],
    ['first', '--host', 'local', 'extra']]) {
    const receipt = await run(['settings', 'executors', 'refresh', ...tail])
    expect(receipt.code).not.toBe(0)
    expect(JSON.parse(receipt.stderr).error.code).toBe('INVALID_CLI_ARGUMENT')
  }
  expect(seen).toEqual([])
})

it('brief and full help discover Refresh offline, while the actual operation returns CONTROL_UNAVAILABLE', async () => {
  const help = await run(['--help', 'settings', 'executors', 'refresh'], true)
  expect(help.code).toBe(0); expect(help.stdout).toContain('refresh <executor-id> --host <host-id>')
  expect(help.stdout).toContain('cause.code/message'); expect(help.stdout).toContain('Exit 0')
  const group = await run(['settings', 'executors', '--help'], true)
  expect(group.code).toBe(0); expect(group.stdout).toContain('amux settings executors refresh')
  expect(group.stdout).toContain('amux --help --full settings executors')
  const full = await run(['--help', '--full', 'settings', 'executors'], true)
  expect(full.code).toBe(0); expect(full.stdout).toContain('refresh <executor-id> --host <host-id>')
  const reference = await run(['--help', '--full', 'settings'], true)
  expect(reference.code).toBe(0); expect(reference.stdout).toContain('settings executors refresh <executor-id> --host <host-id>')
  const offline = await run(['settings', 'executors', 'refresh', 'first', '--host', 'local'], true)
  expect(offline.code).not.toBe(0); expect(JSON.parse(offline.stderr).error.code).toBe('CONTROL_UNAVAILABLE')
  expect(seen).toEqual([])
})

it('the strict bounded primitive owns exactly the two IDs and uses the existing long diagnostic deadline', async () => {
  const request = { ...envelope, executorId: 'exact', hostId: '--help' }
  expect(parseAgentMuxControlRequest(request)).toEqual(request)
  expect(await parseSettingsCommand(['executors', 'refresh', 'exact', '--host', '--help']))
    .toEqual({ method: 'settings.executors.refresh', params: { executorId: 'exact', hostId: '--help' } })
  expect(isLongAgentMuxControlOperation(request.operation)).toBe(true)
  for (const fields of [{ executorId: '', hostId: 'local' }, { executorId: 'exact' }, { executorId: 1, hostId: 'local' },
    { ...request, input: {} }, { ...request, path: fixturePath("arbitrary") }, { ...request, caller: {} },
    { executorId: 'x'.repeat(AGENTMUX_CONTROL_MAX_MESSAGE_BYTES), hostId: 'local' }]) {
    expect(() => parseAgentMuxControlRequest({ ...envelope, ...fields })).toThrow()
  }
  expect(seen).toEqual([])
})

it('receipt validation preserves all three observed outcomes and rejects invented or incomplete facts', () => {
  const input = { executorId: 'exact', providerId: 'provider', command: 'authored', host: { client: ['bounded', true, 42] } }
  const cause = { code: 'EIO', message: 'original\n<read failure>' }
  for (const result of [{ input, executable: 'resolved', availability: 'available' },
    { input, executable: 'resolved', availability: 'missing' },
    { input, executable: 'resolved', availability: 'missing', cause: { code: 'EXECUTABLE_NOT_FILE', message: 'a directory' } },
    { input, executable: 'resolved', availability: 'check-failed', cause }, { input, availability: 'check-failed', cause }]) {
    const receipt = { ...envelope, ok: true, result }
    expect(parseAgentMuxControlReceipt(receipt)).toEqual(receipt)
  }
  for (const result of [{ input, availability: 'available' }, { input, executable: 'resolved', availability: 'available', cause },
    { input, availability: 'missing' }, { input, availability: 'check-failed' },
    { input, availability: 'check-failed', cause: { code: 'EIO' } },
    { input: { ...input, extra: true }, executable: 'resolved', availability: 'available' },
    { input, executable: 'resolved', availability: 'unknown' },
    { input, availability: 'check-failed', cause, argv: [] },
    { input: { ...input, host: { bad: undefined } }, availability: 'check-failed', cause },
    { input, availability: 'check-failed', cause: { code: 'EIO', message: 'x'.repeat(AGENTMUX_CONTROL_MAX_MESSAGE_BYTES) } }]) {
    expect(() => parseAgentMuxControlReceipt({ ...envelope, ok: true, result })).toThrow()
  }
  expect(seen).toEqual([])
})
