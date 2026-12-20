import { fixturePath } from './helpers/fixture-values.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { objectCliReceipt } from './helpers/object-cli-receipt.js'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AgentMuxControlServer, parseAgentMuxControlRequest, parseAgentMuxControlReceipt } from '../src/control-host.js'
import { AGENTMUX_CONTROL_SCHEMA_VERSION, AGENTMUX_CONTROL_MAX_MESSAGE_BYTES, type AgentMuxControlRequest, type AgentMuxControlResult } from '../src/control.js'
import { settingsCliCommand as parseSettingsCommand } from './helpers/settings-command.js'

const exec = promisify(execFile), cli = process.env.AGENTMUX_TEST_OBJECT_CLI ?? fileURLToPath(new URL('../bin/amux', import.meta.url))
let root: string, server: AgentMuxControlServer
const seen: AgentMuxControlRequest[] = []
// Client-owned JSON: Core has no Desktop Host schema or connection defaults.
const saved = { id: '--help', connection: 'literal current route' }
beforeEach(async () => {
  root = await mkdtemp(fixturePath("tmp/amux-hosts-cli-")); seen.splice(0)
  server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), coreClients: () => [], async execute(request): Promise<AgentMuxControlResult> {
    seen.push(request)
    if (request.operation === 'settings.workspaces.migrate') return { operation: request.operation, planId: 'b'.repeat(64),
      items: [{ name: 'Project', path: '/work', status: 'ready' }] }
    if (request.operation === 'settings.hosts.create') return { operation: request.operation, host: request.value }
    if (request.operation === 'settings.hosts.configure' || request.operation === 'settings.hosts.update') return { operation: request.operation, host: request.candidate }
    if (request.operation === 'settings.hosts.delete') return { operation: request.operation, id: request.id, removed: true }
    if (request.operation === 'settings.hosts.list') return { operation: request.operation, hosts: [saved] }
    if (request.operation === 'settings.hosts.test') return { operation: request.operation,
      input: request.input ?? { ...saved, id: request.id }, outcome: 'unsupported', detail: 'This connection is not supported.' }
    throw new Error(`Unexpected operation ${request.operation}`)
  } })
  await server.start()
})
afterEach(async () => { await server?.stop(); if (root) await rm(root, { recursive: true }) })

it('discovers Host read and Test in the built skill without losing project registration', async () => {
  const result = await exec(process.execPath, [cli, 'settings', '--help'], {
    timeout: 5_000, env: { ...objectCliEnvironment(root), NODE_NO_WARNINGS: '1', AGENTMUX_RUNTIME_DIRECTORY: join(root, 'absent-owner'), AGENTMUX_ENV: undefined, AGENTMUX_AGENT_SESSION_ID: undefined, AGENTMUX_AGENT_CAPABILITY: undefined }
  })
  expect(result.stdout.length).toBeGreaterThan(0)
  expect(result.stdout).toContain('amux settings hosts')
  expect(result.stdout).toContain('amux settings workspaces')
  const hosts = await run(['--help'])
  expect(hosts.stdout).toContain('amux settings hosts ls')
  expect(hosts.stdout).toContain('amux settings hosts test')
  expect(hosts.stdout).toContain('amux --help settings hosts ACTION')
  const workspaces = await exec(process.execPath, [cli, '--help', '--full', 'settings', 'workspaces'], {
    env: { ...objectCliEnvironment(root), NODE_NO_WARNINGS: '1', AGENTMUX_AGENT_SESSION_ID: undefined, AGENTMUX_AGENT_CAPABILITY: undefined }
  })
  expect(workspaces.stdout).toContain('amux settings workspaces register --input <file|->')
  expect(seen).toEqual([])
})

async function run(args: string[], input?: string | Buffer, directory = root) {
  try {
    const pending = exec(process.execPath, [cli, 'settings', 'hosts', ...args], {
      timeout: 5_000, env: { ...objectCliEnvironment(root), NODE_NO_WARNINGS: '1', AGENTMUX_RUNTIME_DIRECTORY: directory, AGENTMUX_ENV: undefined, AGENTMUX_AGENT_SESSION_ID: undefined, AGENTMUX_AGENT_CAPABILITY: undefined }
    })
    if (input !== undefined) pending.child.stdin!.end(input)
    return { code: 0, ...await pending }
  } catch (error) { return error as { code: number; stdout: string; stderr: string } }
}

it('built public CLI reaches Control without a View and treats special saved IDs as data', async () => {
  const list = await run(['ls']); expect(list.code).toBe(0)
  expect(JSON.parse(list.stdout).result.hosts).toEqual([saved])
  for (const id of ['--help', '--input', 'literal host', '  ']) {
    const test = await run(['test', id]); expect(test.code).toBe(0)
    expect(JSON.parse(test.stdout).result).toEqual({ input: { ...saved, id }, outcome: 'unsupported', detail: 'This connection is not supported.' })
  }
  expect(seen.map(r => r.operation)).toEqual(['settings.hosts.list', 'settings.hosts.test', 'settings.hosts.test', 'settings.hosts.test', 'settings.hosts.test'])
})

it('accepts stdin and rejects malformed or over-budget draft bytes before Control', async () => {
  const input = { id: 'stdin', route: 'captured bytes' }
  const result = await run(['test', '--input', '-'], JSON.stringify(input))
  expect(result.code).toBe(0); expect(JSON.parse(result.stdout).result.input).toEqual(input)
  expect(seen).toHaveLength(1)
  for (const bytes of [Buffer.from([0xc3, 0x28]), '{', '[]', JSON.stringify({ route: 'x'.repeat(AGENTMUX_CONTROL_MAX_MESSAGE_BYTES) })]) {
    const invalid = await run(['test', '--input', '-'], bytes)
    expect(invalid.code).not.toBe(0)
  }
  expect(seen).toHaveLength(1)
})

it('documents explicit Test without a live owner, while ordinary list and Test stay unavailable offline', async () => {
  const offline = join(root, 'absent-owner')
  const help = await exec(process.execPath, [cli, '--help', 'settings', 'hosts', 'test'], {
    env: { ...objectCliEnvironment(root), NODE_NO_WARNINGS: '1', AGENTMUX_RUNTIME_DIRECTORY: offline }
  })
  expect(help.stdout).toContain('Usage: amux settings hosts test <id>|--input <file|->')
  expect(help.stdout).not.toContain('do not automatically retry a write')
  expect(help.stdout).toContain('amux --help --full settings')
  const manual = await exec(process.execPath, [cli, '--help', '--full', 'settings'], {
    env: { ...objectCliEnvironment(root), NODE_NO_WARNINGS: '1', AGENTMUX_RUNTIME_DIRECTORY: offline }
  })
  expect(manual.stderr).toBe('')
  expect(manual.stdout).toContain('check-failed'); expect(manual.stdout).toContain('Exit 0')
  for (const args of [['ls'], ['test', 'saved'], ['test', '--input', '-']]) {
    const result = await run(args, args.includes('-') ? '{}' : undefined, offline)
    expect(result.code).not.toBe(0); expect(JSON.parse(result.stderr).error.code).toBe('CONTROL_UNAVAILABLE')
  }
  expect(seen).toEqual([])
})

it('draft file carries bounded literal JSON and malformed/mixed modes never reach the owner', async () => {
  const path = join(root, 'draft.json'), input = { id: 'draft', route: ' a\\b\n<kept> ' }
  await writeFile(path, JSON.stringify(input))
  const result = await run(['test', '--input', path]); expect(result.code).toBe(0)
  expect(JSON.parse(result.stdout).result.input).toEqual(input)
  const count = seen.length
  for (const args of [['test'], ['test', 'saved', '--input', path], ['test', '--input', path, '--input', path], ['ls', 'extra']]) {
    expect((await run(args)).code).not.toBe(0)
  }
  await writeFile(path, Buffer.from([0xc3, 0x28])); expect((await run(['test', '--input', path])).code).not.toBe(0)
  expect(seen).toHaveLength(count)
})

it('strict public envelope rejects ambiguous input and preserves captured diagnostic facts', async () => {
  const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: 'host-test', operation: 'settings.hosts.test' }
  for (const fields of [{}, { id: 'saved', input: {} }, { input: [] }, { input: { nested: undefined } }, { id: 'saved', path: 'x' }]) {
    expect(() => parseAgentMuxControlRequest({ ...base, ...fields })).toThrow()
  }
  expect(await parseSettingsCommand(['hosts', 'test', '--input'])).toEqual({ method: 'settings.hosts.test', params: { id: '--input' } })
  const receipt = { ...base, ok: true, result: { input: saved, outcome: 'check-failed', detail: 'Facts could not be read.' } }
  expect(parseAgentMuxControlReceipt(receipt)).toEqual(receipt)
  expect(() => parseAgentMuxControlReceipt({ ...receipt, result: { ...receipt.result, outcome: 'ready', extra: true } })).toThrow()
})


it('reads Host carrier leaf help offline without RPC while input-bearing option-looking IDs stay literal', async () => {
  const offline = join(root, 'absent-owner')
  for (const [action, carrier, writes, detail] of [
    ['create', '--input <file|->', true, 'hosts ls'],
    ['configure', '--input <file|->', true, 'hosts ls'],
    ['delete', '--input <file|->', true, 'hosts ls'],
    ['update', '--input <file|->', true, 'hosts ls'],
    ['install', '--input <file|->', true, 'install-inspect'],
    ['upgrade', '--input <file|->', true, 'upgrade-inspect'],
    ['install-inspect', '--operation-id ID', false, 'without repeating'],
    ['upgrade-inspect', '--operation-id ID', false, 'without replaying'],
    ['upgrade-reconnect', '--operation-id ID', true, 'never redeploy']
  ] as const) {
    for (const flag of ['--help', '-h']) {
      const help = await run([action, flag], undefined, offline)
      expect(help.code, help.stderr).toBe(0)
      expect(help.stdout).toContain('Usage: amux settings hosts ' + action + ' <id> ' + carrier)
      expect(help.stdout).toContain(detail)
      expect(help.stdout.includes('do not automatically retry a write'), action).toBe(writes)
    }
  }
  expect(seen).toEqual([])
  const value = { id: '--help', route: 'literal original route' }
  const input = JSON.stringify({ expected: value, candidate: value })
  expect((await run(['create', '--help', '--input', '-'], JSON.stringify(value))).code).toBe(0)
  for (const action of ['configure', 'update']) expect((await run([action, '--help', '--input', '-'], input)).code).toBe(0)
  expect((await run(['delete', '--help', '--input', '-'], JSON.stringify({ expected: value }))).code).toBe(0)
  expect(seen.map(request => ({ operation: request.operation, id: 'id' in request ? request.id : undefined }))).toEqual([
    { operation: 'settings.hosts.create', id: '--help' }, { operation: 'settings.hosts.configure', id: '--help' },
    { operation: 'settings.hosts.update', id: '--help' }, { operation: 'settings.hosts.delete', id: '--help' }
  ])
}, 30_000)

it('carries the exact saved pair over the compiled migration CLI and rejects an unreviewed apply', async () => {
  const pair = {source:{id:'old',runtimeId:'a'},target:{id:'current',runtimeId:'b'}}
  const command = async (body: object) => {
    const pending = exec(process.execPath, [cli, 'settings', 'workspaces', 'migrate', '--input', '-'], {
      env: {...objectCliEnvironment(root), AGENTMUX_RUNTIME_DIRECTORY:root, NODE_NO_WARNINGS:'1'}
    })
    pending.child.stdin!.end(JSON.stringify(body))
    return JSON.parse((await pending).stdout)
  }
  const input = {...pair,step:'preview'}
  expect(await command(input)).toMatchObject({ok:true,result:{planId:'b'.repeat(64),items:[{status:'ready'}]}})
  expect(seen).toMatchObject([{operation:'settings.workspaces.migrate',input}])
  await expect(command({...pair,step:'apply'})).rejects.toThrow()
  expect(seen).toHaveLength(1)
})
