import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { AgentMuxError } from '../src/errors.js'
import { AGENTMUX_CLI_COMMANDS, agentMuxCliRequestsHelp, parseAgentMuxCliInvocation, type AgentMuxCliCommand } from '../src/agentmux-cli-commands.js'
import { ObjectCliProbe } from './helpers/object-cli-rpc.js'

const probe = new ObjectCliProbe()
const evidencePath = process.env.AGENTMUX_TEST_LEAF_HELP_EVIDENCE
const observations: Array<Record<string, unknown>> = []
beforeAll(() => probe.start())
afterAll(async () => {
  await probe.stop()
  if (evidencePath) await writeFile(evidencePath, JSON.stringify({ observations }, null, 2) + '\n')
})
async function run(args: string[], input = '') {
  const result = await probe.run(args, input, { AGENTMUX_RPC_ENDPOINT: 'unix:' + probe.socketPath })
  observations.push({ args, code: result.code, stdoutSha256: createHash('sha256').update(result.stdout).digest('hex'),
    stderrSha256: createHash('sha256').update(result.stderr).digest('hex') })
  return result
}

// Ask the original parser about this token alone, independently of the metadata
// used by the dispatcher. No complete file carrier is present in these requests.
it('keeps every complete help-looking positional request on the business path', async () => {
  const literal = new Set<string>()
  for (const command of AGENTMUX_CLI_COMMANDS) {
    if (!command.positionalData && (command.flags || !/^(settings|toolkit)\./u.test(command.method))) continue
    for (const flag of ['--help', '-h']) {
      let valid = true
      try { await command.parse([flag]) } catch (error) {
        if (!(error instanceof AgentMuxError) || error.code !== 'INVALID_CLI_ARGUMENT') throw error
        valid = false
      }
      expect(await agentMuxCliRequestsHelp(command, [flag]), command.method + ' ' + flag).toBe(!valid)
      if (valid) literal.add(command.method)
    }
  }
  expect([...literal]).toEqual(expect.arrayContaining(['settings.hosts.install-check', 'settings.hosts.upgrade-check', 'toolkit.delete']))
})

it('root and module guides and parent help lead to an offline read even for literal ID commands', async () => {
  const before = probe.requests.length
  const base = await run(['--skill']), root = await run(['--help'])
  for (const text of [base.stdout, root.stdout]) {
    expect(text).toContain('--help MODULE ACTION')
    expect(text).not.toContain('leaf --help')
  }
  const settings = await run(['settings', '--skill'])
  expect(settings.stdout).toContain('amux --help settings hosts upgrade-check')
  expect(settings.stdout).not.toContain('settings hosts upgrade-check --help')
  const guides = new Map([['settings', settings.stdout]])
  const parents = new Map<string, string>()
  let checked = 0
  for (const command of AGENTMUX_CLI_COMMANDS) {
    if (!command.positionalData || await agentMuxCliRequestsHelp(command, ['--help'])) continue
    const [module, ...action] = command.method.split('.')
    const parent = command.method.split('.').slice(0, -1)
    if (!guides.has(module!)) guides.set(module!, (await run([module!, '--skill'])).stdout)
    if (!parents.has(parent.join(' '))) parents.set(parent.join(' '), (await run(['--help', ...parent])).stdout)
    const contract = guides.get(module!)!.split('## Current command contract').at(-1)!
    const template = contract.match(/\bamux --help [\w-]+ ACTION\b/u)?.[0]
    expect(template, command.method).toBe('amux --help ' + module + ' ACTION')
    expect(parents.get(parent.join(' '))).toContain('amux --help ' + parent.join(' ') + ' ACTION')
    const reference = template!.replace('ACTION', action.join(' ')).split(' ').slice(1)
    const result = await run(reference)
    expect(result.code, command.method + ' ' + result.stderr).toBe(0)
    expect(result.stdout).toContain('Usage: amux ' + command.method.replaceAll('.', ' '))
    checked++
  }
  expect(checked).toBeGreaterThan(0)
  expect(probe.requests).toHaveLength(before)
}, 60_000)

it('Settings offline help keeps write advice with mutations and preserves read-specific inputs', async () => {
  const before = probe.requests.length
  for (const [action, writes, expected] of [
    ['hosts install-check', false, 'without installing'],
    ['hosts install', true, 'JSON {expected,operationId}'],
    ['hosts upgrade-check', false, 'Keep the original runtimeId'],
    ['hosts upgrade', true, 'JSON {expected,operationId}'],
    ['prompts inspect', false, 'Use --id for an exact literal ID'],
    ['prompts delete', true, 'Optional JSON {expected}']
  ] as const) {
    const help = await run(['--help', 'settings', ...action.split(' ')])
    expect(help.code, help.stderr).toBe(0)
    expect(help.stdout, action).toContain(expected)
    expect(help.stdout.includes('do not automatically retry a write'), action).toBe(writes)
    expect(help.stdout.includes('Save requests do not prove disk durability'), action).toBe(writes)
  }
  expect(probe.requests).toHaveLength(before)
}, 30_000)

it('Host positional IDs survive assignments on create, maintenance and original operation lookups', async () => {
  const literal = '--input=original-id'
  const operationId = '--operation-id=original'
  const location = await parseAgentMuxCliInvocation(['settings', 'hosts', 'install-check', literal])
  expect(location.params).toEqual({ id: literal })
  for (const action of ['install-inspect', 'upgrade-inspect', 'upgrade-reconnect']) {
    for (const id of [literal, '--help']) {
      const { params } = await parseAgentMuxCliInvocation(['settings', 'hosts', action, id, '--operation-id=' + operationId])
      expect(params, action).toEqual({ id, operationId })
    }
  }
  const file = probe.inputPath
  for (const action of ['create', 'configure', 'update', 'delete', 'install', 'upgrade']) {
    const body = action === 'create' ? { id: literal }
      : action === 'delete' ? { expected: {} }
      : action === 'install' || action === 'upgrade' ? { expected: {}, operationId }
      : { expected: {}, candidate: {} }
    const path = file + '.' + action
    await writeFile(path, JSON.stringify(body))
    const { params } = await parseAgentMuxCliInvocation(['settings', 'hosts', action, literal, '--input=' + path])
    expect(params, action).toEqual(action === 'create' ? { id: literal, value: body } : { id: literal, ...body })
  }
  const before = probe.requests.length
  const request = await run(['settings', 'hosts', 'install-inspect', '--help', '--operation-id=' + operationId])
  expect(request.code).toBe(1)
  expect(JSON.parse(request.stderr).error.code).toBe('CLI_ROUTE_PROBE')
  expect(probe.requests.slice(before)).toEqual([expect.objectContaining({
    method: 'settings.hosts.install-inspect', params: { id: '--help', operationId }
  })])
})

// The exact mandatory-carrier cases found by the independent registry audit.
// These names are test inputs; the implementation derives no grammar from them.
const mandatory = [
  'settings.executors.create', 'settings.executors.update', 'settings.executors.refresh',
  'settings.executors.unregister', 'settings.executors.register', 'settings.prompts.create',
  'settings.prompts.update', 'settings.themes.create', 'settings.themes.update', 'settings.themes.delete',
  'settings.derived-actions.create', 'settings.derived-actions.update', 'settings.applications.configure',
  'settings.applications.delete', 'settings.applications.plan', 'settings.applications.apply',
  'toolkit.create', 'toolkit.install', 'toolkit.update'
]

it('the compiled CLI exposes both direct help spellings for every audited mandatory-carrier leaf without Source or business RPC', async () => {
  const before = probe.requests.length
  expect(mandatory).toHaveLength(19)
  for (const method of mandatory) for (const flag of ['--help', '-h']) {
    const result = await run(['--source-host', 'not-read-for-help', ...method.split('.'), flag])
    expect(result.code, method + ': ' + result.stderr).toBe(0)
    expect(result.stdout).toContain('Usage: amux ' + method.replaceAll('.', ' '))
  }
  expect(probe.requests).toHaveLength(before)
}, 30000)

it('valid single-positional help IDs still cross the compiled CLI and original RPC transport as literal data', async () => {
  for (const [method, field] of [['settings.executors.inspect', 'id'], ['settings.hosts.install-check', 'id'], ['toolkit.inspect', 'toolId']] as const) {
    const before = probe.requests.length
    const result = await run([...method.split('.'), '--help'])
    expect(result.code).toBe(1)
    expect(JSON.parse(result.stderr).error.code).toBe('CLI_ROUTE_PROBE')
    expect(probe.requests.slice(before)).toEqual([expect.objectContaining({ method, params: expect.objectContaining({ [field]: '--help' }) })])
  }
})

it('an explicit complete carrier keeps the same help-looking ID on Settings and Toolkit business routes', async () => {
  for (const [method, field] of [['settings.prompts.create', 'id'], ['toolkit.create', 'toolId']] as const) {
    const before = probe.requests.length
    const result = await run([...method.split('.'), '--help', '--input', probe.inputPath])
    expect(result.code).toBe(1)
    expect(JSON.parse(result.stderr).error.code).toBe('CLI_ROUTE_PROBE')
    expect(probe.requests.slice(before)).toEqual([expect.objectContaining({ method, params: expect.objectContaining({ [field]: '--help' }) })])
  }
})

it('extra invalid data or an incomplete carrier cannot be swallowed by help and never reaches RPC', async () => {
  const before = probe.requests.length
  for (const args of [
    ['settings', 'executors', 'inspect', '--help', '--unexpected'],
    ['settings', 'executors', 'create', '--help', '--input'],
    ['toolkit', 'install', '--help', '--unexpected']
  ]) {
    const result = await run(args)
    expect(result.code).toBe(1)
    expect(JSON.parse(result.stderr).error.code).toBe('INVALID_CLI_ARGUMENT')
  }
  expect(probe.requests).toHaveLength(before)
})

it('the original parser is consulted only for single help ambiguity and unknown failures remain original failures', async () => {
  const failure = new AgentMuxError('Original syntax observation unavailable.', 'CONTROL_UNAVAILABLE')
  const parse = vi.fn(async () => { throw failure })
  const command: AgentMuxCliCommand = { method: 'original.inspect', usage: '<id>', summary: 'Original', positionalData: 1, parse }
  await expect(agentMuxCliRequestsHelp(command, [])).resolves.toBe(false)
  await expect(agentMuxCliRequestsHelp(command, ['literal'])).resolves.toBe(false)
  expect(parse).not.toHaveBeenCalled()
  await expect(agentMuxCliRequestsHelp(command, ['--help'])).rejects.toBe(failure)
})

it('actual module skills discover the existing Browser preparation owner without making a request', async () => {
  const before = probe.requests.length
  for (const module of ['browser', 'agent', 'space']) {
    const result = await run([module, '--skill'])
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain('browser agent-workspace')
    expect(result.stdout).toContain('prepare')
  }
  expect(probe.requests).toHaveLength(before)
})
