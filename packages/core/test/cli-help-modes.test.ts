import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import { AGENTMUX_CLI_COMMANDS, parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { rpcControlRequest } from '../src/rpc-business-codec.js'

function page(method: string, mode: 'brief' | 'full' = 'brief') {
  const text = agentMuxCommandHelp(method, mode)
  expect(text, method).toContain('Usage: amux ' + method.replaceAll('.', ' '))
  return text!
}

// Parse the displayed command itself. Do not run a shell, dispatch an operation or
// read a path supplied by help. JSON carriers are recreated inside a test directory.
function example(method: string, marker: string, command = method) {
  const prefix = '  amux ' + command.replaceAll('.', ' ') + ' '
  const line = page(method).split('\n').find(line => line.startsWith(prefix) && line.includes(marker))
  expect(line, method + ' ' + marker).toBeDefined()
  return line!.trim().split(/\s+/u).slice(1)
}
async function carrier(method: string, file: string) {
  const line = page(method).split('\n').find(line => line.startsWith(file + ' = '))
  expect(line, method + ' ' + file).toBeDefined()
  const value = JSON.parse(line!.slice(file.length + 3))
  const dir = await mkdtemp(join(tmpdir(), 'amux-mode-help-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, file)
  await writeFile(path, JSON.stringify(value))
  return { path, value }
}
const parse = async (args: string[]) => (await parseAgentMuxCliInvocation(args)).params

it('advertises official preferences and custom Derive actions from settings', () => {
  expect(agentMuxCommandHelp('settings')).toMatch(/amux settings derived-actions\s+\[group\] .*official Derive preferences.*custom actions.*one or more source Agents/i)
})

it('distinguishes the derived action settings list from a menu or an unsaved preview', () => {
  const help = page('settings.derived-actions.ls')
  expect(help).toMatch(/official actions.*including hidden.*then custom actions in saved order/i)
  expect(help).toMatch(/excludes task presets and unsaved drafts/i)
})

it('explains which settings an official or a saved custom action exposes by ID', () => {
  const help = page('settings.derived-actions.inspect')
  expect(help).toMatch(/official actions.*hidden.*handoffChoices.*handoffDefaults/i)
  expect(help).toMatch(/custom actions.*saved instruction.*Executor range/i)
})

it('only advertises options the command actually registers in its syntax', () => {
  // Delegated parsers without a FlagSpec have their own option contracts.
  const checked = new Set<string>()
  for (const { method, usage, flags } of AGENTMUX_CLI_COMMANDS) {
    if (!flags) continue
    for (const flag of usage.match(/--[a-zA-Z0-9-]+/gu) ?? []) {
      expect(Object.hasOwn(flags, flag), method + ' ' + flag).toBe(true)
      checked.add(method)
    }
  }
  for (const method of ['agent.open', 'agent.send', 'space.focus', 'goal.update', 'system.diagnostics.inspect', 'storage.restore.apply']) {
    expect(checked.has(method), method).toBe(true)
  }
})

it('opens a new Tab, displays the same Session, and correlates an uncertain takeover with the original operation', async () => {
  const method = 'agent.open'
  const create = await parse(example(method, '--executor exec1 --zone'))
  expect(rpcControlRequest(method, create)).toMatchObject({
    content: { kind: 'new-agent', executorId: 'exec1' }, destination: { zoneId: 'zone1', newTab: true }, focus: false
  })
  const display = await parse(example(method, '--session'))
  expect(rpcControlRequest(method, display)).toMatchObject({
    content: { kind: 'agent-session', agentSessionId: 'session1' }, destination: { regionId: 'region1', split: 'down' }
  })
  const input = await carrier(method, 'takeover.json')
  const args = example(method, '--takeover-source takeover.json').map(token => token === 'takeover.json' ? input.path : token)
  const takeover = await parse(args)
  expect(rpcControlRequest(method, takeover)).toMatchObject({
    content: { kind: 'takeover-agent', source: input.value }, focus: false, requestId: takeover.operationId
  })
  const inspect = await parse(example(method, '--operation-id', 'space.inspect'))
  expect(rpcControlRequest('space.inspect', inspect)).toMatchObject({ target: { requestId: takeover.operationId } })
  await expect(parse([...args, '--focus'])).rejects.toThrow(/background/u)
  await expect(parse([...args, '--prompt', 'extra'])).rejects.toThrow(/--prompt/u)
})

it('selects diagnostic domains by task and checks the parsed targets, filters and disclosure options', async () => {
  const method = 'system.diagnostics.inspect'
  expect(await parse(example(method, '--list'))).toEqual({})
  const recent = example(method, '--domain agent.startup')
  expect(await parse(recent)).toMatchObject({ target: { domain: 'agent.startup', hostId: 'local', recent: { limit: 5 } }, includeRaw: false })
  expect(await parse(example(method, '--domain client.notifications'))).toMatchObject({
    target: { domain: 'client.notifications', hostId: 'local', list: { section: 'current', unreadOnly: true } }
  })
  const prefix = ['system', 'diagnostics', 'inspect', '--host-id', 'local', '--domain']
  for (const [domain, selector, field] of [['toolkit.performance-failure', '--execution-id', 'executionId'], ['performance.scene', '--capture-id', 'captureId']] as const) {
    const args = [...prefix, domain, selector, 'retained']
    expect(page(method).split('\n').some(line => line.includes(domain) && line.includes(selector))).toBe(true)
    expect(await parse([...args, '--no-related'])).toMatchObject({ target: { domain, [field]: 'retained' }, includeRelated: false })
    await expect(parse([...args, '--recent'])).rejects.toThrow()
  }
  await expect(parse([...recent, '--authority', 'archive'])).rejects.toThrow()
  await expect(parse([...prefix, 'client.notifications', '--notification-id', 'one', '--unread'])).rejects.toThrow()
  await expect(parse([...prefix, 'native-recorder-failure', '--session-id', 's'])).rejects.toThrow(/--run-id/u)
  expect(page(method, 'full')).toContain('mote.context.client')
})

it('keeps preflight, apply and inspect on the same recovery selection and operation', async () => {
  const method = 'storage.restore.preflight'
  const input = await carrier(method, 'restore.json')
  const args = example(method, '--data restore.json').map(token => token === 'restore.json' ? input.path : token)
  const prepared = await parse(args)
  expect(prepared).toEqual(input.value)
  expect(prepared).toMatchObject({ manifestHash: expect.stringMatching(/^[0-9a-f]{64}$/u), selectors: [{ sourceId: expect.any(String), memberId: expect.any(String) }] })
  const generation = await parse(example(method, '--generation', 'storage.backup.inspect'))
  expect(generation).toEqual({ generationId: prepared.generationId })
  for (const action of ['apply', 'inspect']) {
    const path = 'storage.restore.' + action
    const invocation = await parseAgentMuxCliInvocation(example(path, '--operation '))
    expect(invocation.command.method).toBe(path)
    expect(invocation.params).toEqual({ operationId: prepared.operationId })
    await expect(parse([...path.split('.'), '--operation-id', 'wrong'])).rejects.toThrow()
  }
  expect(page('storage.restore.apply')).toContain('amux storage restore inspect --operation ')
  expect(page('storage.restore.inspect')).not.toContain('amux storage restore apply --operation ')
})

it('separates ordinary sends, replies and the original-message readback', async () => {
  const method = 'agent.send'
  const reply = page(method).split('\n').find(line => line.includes('--reply-source MID'))
  expect(reply).toBeDefined()
  expect(reply).not.toContain('immediate')
  const sent = await parse(example(method, '--to-session'))
  expect(sent).toMatchObject({ target: { kind: 'agent-session', agentSessionId: 'session1' }, text: 'Ready' })
  expect(await parse(example(method, '--reply-source'))).toMatchObject({ target: { kind: 'reply', sourceMessageId: 'message1' } })
  const read = await parse(example(method, '--operation-id', 'message.read'))
  expect(sent).toMatchObject({ operationId: 'send1', recipientInputEpoch: 'epoch1' })
  expect(read.operationId).toBe(sent.operationId)
  await expect(parse(['agent', 'send', '--to-tab', 'tab', '--reply-source', 'message1', '--text', 'Ready'])).rejects.toThrow()
})

it('shows usable filter, edit, display and navigation examples without silently widening the operation', async () => {
  expect(await parse(example('app.snapshot', '--include'))).toEqual({ include: ['goals', 'activity'], projectId: 'project1', limit: 5 })
  expect(await parse(example('goal.update', '--title'))).toMatchObject({ goalId: 'goal1', patch: { title: 'Review' }, expectedUpdatedAt: expect.any(Number) })
  await expect(parse(['goal', 'update', '--goal', 'goal1', '--title', 'x', '--input', '-'])).rejects.toThrow(/either/u)
  expect(rpcControlRequest('app.focus', await parse(example('app.focus', '--surface focus')))).toMatchObject({ operation: 'focus', target: { kind: 'focus-agent', hostId: 'local', agentSessionId: 'session1' } })
  const focus = example('space.focus', '--region')
  expect(rpcControlRequest('space.focus', await parse(focus))).toMatchObject({ operation: 'focus', target: { kind: 'space', regionId: 'region1' }, inputPolicy: 'preserve' })
  await expect(parse(['space', 'inspect', '--region', 'region1', '--operation-id', 'op'])).rejects.toThrow()
})
