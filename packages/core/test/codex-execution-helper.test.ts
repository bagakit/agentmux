import { once } from 'node:events'
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentExecutionHelperContext } from '../src/agent-execution-helper.js'
import { AgentExecutionJournal } from '../src/agent-execution/journal.js'
import { runProcess } from '../src/process-runner.js'
import { prepareCodexExecutionHelper } from '../src/providers/codex-execution-helper.js'
import { parseCodexExecutionRunArguments, runCodexExecutionHelper } from '../src/providers/codex-execution-run.js'

vi.mock('../src/process-runner.js', () => ({ runProcess: vi.fn() }))
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.resetAllMocks(); vi.unstubAllEnvs() })

async function context(role: 'frontend' | 'executor' = 'frontend'): Promise<AgentExecutionHelperContext> {
  const root = await mkdtemp(join(tmpdir(), 'native-helper-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  let journalIdentity: string | undefined
  if (role === 'executor') { const journal = await AgentExecutionJournal.open(join(root, 'journal')); journalIdentity = journal.identity; await journal.close() }
  return { bindingId: 'binding-original', providerId: 'codex', role, workspacePath: root, journalDirectory: join(root, 'journal'), executable: process.execPath, createOperationId: 'create-original', ...(role === 'executor' ? { journalIdentity: journalIdentity!, grant: { scope: 'host-user', bindingId: 'binding-original' } as const } : {}) }
}
function io() {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: vi.fn() })
  const frames: any[] = []
  const output = new Writable({ write(bytes, _encoding, done) { expect(input.setRawMode).toHaveBeenCalledWith(true); frames.push(JSON.parse(String(bytes))); this.emit('frame'); done() } })
  cleanup.push(async () => { input.destroy(); output.destroy() })
  return { input, output, frames }
}

it('qualifies the actual executor arguments then builds a fixed explicit Node runner invocation', async () => {
  const config = await context('executor')
  vi.mocked(runProcess).mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' })
  const plan = await prepareCodexExecutionHelper(config)
  expect(runProcess).toHaveBeenCalledWith(config.executable, ['exec-server', '--listen', 'stdio://', '--concurrent-requests', '32', '--help'], expect.objectContaining({ maxOutputBytes: 65536 }))
  expect(plan.command).toBe(process.execPath)
  expect(plan.args[0]).toBe('--disable-warning=ExperimentalWarning')
  expect(plan.args[1]).toMatch(/\/providers\/codex-execution-run\.js$/u)
  expect(parseCodexExecutionRunArguments(plan.args.slice(2))).toEqual(config)
  expect(plan.env).toEqual({ ELECTRON_RUN_AS_NODE: '1' })
})

it('resolves the exact Host PATH candidate before argument qualification and freezes the absolute launch path', async () => {
  const config = await context('executor'), path = join(config.workspacePath, 'codex')
  await writeFile(path, '#!/bin/sh\nexit 0\n'); await chmod(path, 0o700)
  vi.stubEnv('PATH', config.workspacePath)
  config.executable = 'codex'
  vi.mocked(runProcess).mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' })
  const plan = await prepareCodexExecutionHelper(config)
  expect(parseCodexExecutionRunArguments(plan.args.slice(2)).executable).toBe(path)
  expect(runProcess).toHaveBeenCalledWith(path, ['exec-server', '--listen', 'stdio://', '--concurrent-requests', '32', '--help'], expect.any(Object))
  expect(config.executable).toBe('codex')
})

it('keeps a supported invocation when stderr contains an ordinary launcher warning', async () => {
  const config = await context('executor')
  vi.mocked(runProcess).mockResolvedValue({ exitCode: 0, stdout: '', stderr: 'warning: optional PATH aliases were not installed\n' })
  expect(parseCodexExecutionRunArguments((await prepareCodexExecutionHelper(config)).args.slice(2)).executable).toBe(config.executable)
  expect(runProcess).toHaveBeenCalledWith(config.executable, ['exec-server', '--listen', 'stdio://', '--concurrent-requests', '32', '--help'], expect.objectContaining({ timeoutMs: 2000, maxOutputBytes: 65536 }))
})

it('rejects an unsupported invocation even if stdout claims a familiar release', async () => {
  vi.mocked(runProcess).mockResolvedValue({ exitCode: 2, stdout: 'codex-cli 0.165.0', stderr: '' })
  await expect(prepareCodexExecutionHelper(await context('executor'))).rejects.toThrow('exec-server invocation')
})

it('requires explicit runner arguments and a grant for the exact resource binding', async () => {
  const config = await context('executor')
  expect(() => parseCodexExecutionRunArguments([JSON.stringify(config)])).toThrow('explicit')
  expect(() => parseCodexExecutionRunArguments(['--agentmux-execution-helper', JSON.stringify({ ...config, grant: { scope: 'host-user', bindingId: 'another' } })])).toThrow('exact Host-user')
  const { grant: _grant, ...withoutGrant } = config
  expect(() => parseCodexExecutionRunArguments(['--agentmux-execution-helper', JSON.stringify(withoutGrant)])).toThrow('exact Host-user')
  expect(() => parseCodexExecutionRunArguments(['--agentmux-execution-helper', JSON.stringify({ ...config, executable: 'codex' })])).toThrow('fixed')
})

it('emits frontend ready only after raw mode and leaves ownership to the helper Run', async () => {
  const streams = io(), config = await context()
  const runner = await runCodexExecutionHelper(config, streams)
  cleanup.push(() => runner.close())
  expect(streams.frames).toEqual([{ type: 'ready', url: expect.stringMatching(/^ws:\/\/127\.0\.0\.1:/u) }])
  streams.input.end()
  expect(streams.input.setRawMode).toHaveBeenCalledTimes(1)
})

it('opens the original executor journal before ready and keeps child stderr private', async () => {
  const streams = io(), config = await context('executor')
  const runner = await runCodexExecutionHelper(config, streams)
  cleanup.push(() => runner.close())
  expect(streams.frames).toEqual([{ type: 'ready', bindingId: config.bindingId, journalIdentity: expect.any(String) }])
  expect((await stat(join(config.journalDirectory, 'operations.identity'))).isFile()).toBe(true)
  expect((await stat(join(config.journalDirectory, 'native-executor.stderr.log'))).mode & 0o777).toBe(0o600)
  streams.input.end()
  expect(streams.input.setRawMode).toHaveBeenCalledTimes(1)
})

it('does not advertise readiness or change the prepared journal on a non-machine terminal', async () => {
  const streams = io(), config = await context('executor'); streams.input.isTTY = false
  const before = await stat(join(config.journalDirectory, 'operations.sqlite'))
  await expect(runCodexExecutionHelper(config, streams)).rejects.toThrow('dedicated raw-capable')
  expect(streams.frames).toEqual([])
  expect((await stat(join(config.journalDirectory, 'operations.sqlite'))).mtimeMs).toBe(before.mtimeMs)
})

it('refuses a missing or replaced original executor journal without advertising readiness', async () => {
  const streams = io(), config = await context('executor')
  const { journalIdentity: _identity, ...withoutIdentity } = config
  expect(() => parseCodexExecutionRunArguments(['--agentmux-execution-helper', JSON.stringify(withoutIdentity)])).toThrow('journal identity')
  await rm(config.journalDirectory, { recursive: true })
  await expect(runCodexExecutionHelper(config, streams)).rejects.toMatchObject({ code: 'AGENT_EXECUTION_JOURNAL_MISSING' })
  expect(streams.frames).toEqual([])
  await expect(stat(config.journalDirectory)).rejects.toMatchObject({ code: 'ENOENT' })
  const replacement = await AgentExecutionJournal.open(config.journalDirectory); await replacement.close()
  await expect(runCodexExecutionHelper(config, streams)).rejects.toMatchObject({ code: 'AGENT_EXECUTION_JOURNAL_INVALID' })
  expect(streams.frames).toEqual([])
})


it('reports each Provider qualification independently of helper launch and keeps notices outside runner arguments', async () => {
  vi.mocked(runProcess).mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' })
  const frontend = await prepareCodexExecutionHelper(await context('frontend'))
  const executor = await prepareCodexExecutionHelper(await context('executor'))
  expect(frontend.notices?.map(({ role, capability, state }) => ({ role, capability, state }))).toEqual([
    { role: 'frontend', capability: 'hooks', state: 'unqualified' }, { role: 'frontend', capability: 'skills', state: 'unverified' }])
  expect(executor.notices?.map(({ role, capability, state }) => ({ role, capability, state }))).toEqual([
    { role: 'executor', capability: 'mcp', state: 'unsupported' }, { role: 'executor', capability: 'agent-control', state: 'unconfigured' }])
  for (const plan of [frontend, executor]) {
    expect(plan.notices?.every(notice => notice.providerId === 'codex' && notice.code && notice.message && notice.action)).toBe(true)
    expect(JSON.parse(plan.args.at(-1)!)).not.toHaveProperty('notices')
  }
})

it('keeps an unconfirmed initialization off the native connection and accepts the exact session on the original child', async () => {
  const streams = io(), config = await context('executor')
  config.executable = join(config.workspacePath, 'native-fixture')
  await writeFile(config.executable, `#!${process.execPath}
const seen = []
const replies = { absent: null, missing: {}, empty: { sessionId: '' }, invalid: { sessionId: 1 },
  mismatch: { sessionId: 'other' }, confirmed: { sessionId: 'original' } }
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method } = JSON.parse(line)
  seen.push(id)
  if (id === 'rejected') console.log(JSON.stringify({ id, error: { code: -32602, message: 'native rejection' } }))
  else console.log(JSON.stringify({ id, result: method === 'initialize' ? replies[id] : seen }))
})
`, { mode: 0o700 })
  const runner = await runCodexExecutionHelper(config, streams)
  cleanup.push(() => runner.close())
  const generation = 'original-generation'
  const call = async (id: string, method: string, params?: object) => {
    const from = streams.frames.length
    streams.input.write(JSON.stringify({ type: 'request', generation, payload: { id, method, params } }) + '\n')
    for (;;) {
      const reply = streams.frames.slice(from).find(frame => frame.type === 'response' && frame.generation === generation && frame.payload.id === id)
      if (reply) return reply.payload
      await once(streams.output, 'frame')
    }
  }
  const initialize = (id: string, resumeSessionId: string | null = null) =>
    call(id, 'initialize', { clientName: 'codex-environment', resumeSessionId })
  expect(await initialize('rejected')).toEqual({ id: 'rejected', error: { code: -32602, message: 'native rejection' } })
  for (const id of ['absent', 'absent', 'missing', 'empty', 'invalid', 'mismatch']) {
    expect(await initialize(id, id === 'mismatch' ? 'original' : null)).toMatchObject({ id, error: { code: -32603 } })
  }
  expect(await call('blocked', 'environment/status')).toMatchObject({ error: { code: -32002 } })
  expect(streams.frames.filter(frame => frame.type === 'native-connection-ready')).toEqual([])
  expect(streams.frames).toContainEqual({ type: 'diagnostic', scope: 'operation', generation, code: 'NATIVE_INITIALIZATION_UNCONFIRMED',
    operation: { bindingId: config.bindingId, streamGeneration: generation, nativeRequestId: 'absent' } })
  expect(await initialize('confirmed', 'original')).toEqual({ id: 'confirmed', result: { sessionId: 'original' } })
  expect(await initialize('absent')).toMatchObject({ error: { code: -32603 } })
  expect(await call('healthy', 'environment/status')).toEqual({
    id: 'healthy', result: ['rejected', 'absent', 'missing', 'empty', 'invalid', 'mismatch', 'confirmed', 'healthy']
  })
  expect(streams.frames.filter(frame => frame.type === 'native-connection-ready')).toEqual([{ type: 'native-connection-ready', generation }])
})

it.each(['original-agent-on-B', undefined])('passes exact original claim %s and unconfigured control state into the actual native child, clearing stale resource credentials', async agentSessionId => {
  const streams = io(), config = { ...await context('executor'), ...(agentSessionId === undefined ? {} : { agentSessionId }) }
  vi.stubEnv('AGENTMUX_AGENT_SESSION_ID', 'wrong-resource-helper-agent')
  vi.stubEnv('AGENTMUX_AGENT_CAPABILITY', 'stale-resource-capability')
  vi.stubEnv('AGENTMUX_TOOL_CONTEXT', 'inherited-state')
  config.executable = join(config.workspacePath, 'native-fixture')
  await writeFile(config.executable, `#!${process.execPath}
const {createInterface}=require('node:readline');
createInterface({input:process.stdin}).on('line', line=>{ const p=JSON.parse(line); process.stdout.write(JSON.stringify({id:p.id,result:{sessionId:'native-original',sid:process.env.AGENTMUX_AGENT_SESSION_ID??null,capability:process.env.AGENTMUX_AGENT_CAPABILITY??null,context:process.env.AGENTMUX_TOOL_CONTEXT,native:require('node:child_process').execFileSync('/bin/sh',['-c','printf native-still-available'],{encoding:'utf8'})}})+'\\n'); });
`)
  await chmod(config.executable, 0o700)
  const runner = await runCodexExecutionHelper(config, streams); cleanup.push(() => runner.close())
  streams.input.write(JSON.stringify({ type: 'request', generation: 'original-generation', payload: { id: 1, method: 'initialize', params: { clientName: 'codex-environment', resumeSessionId: null } } }) + '\n')
  // This verifies the actual child response, not startup latency under host load.
  await vi.waitFor(() => expect(streams.frames.some(frame => frame.type === 'response')).toBe(true), { timeout: 10_000 })
  expect(streams.frames.find(frame => frame.type === 'response')?.payload.result).toEqual({ sessionId: 'native-original', sid: agentSessionId ?? null, capability: null, context: 'unconfigured', native: 'native-still-available' })
}, 15_000)
