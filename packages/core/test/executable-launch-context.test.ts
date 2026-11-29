import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CtxmuxRunAdapter } from '../src/ctxmux-run-adapter.js'
import { terminalEnvironment } from '../src/client.js'
import { parseAgentMuxMessagePrefix } from '../src/agent-message-render.js'
import { composeAgentResumePrompt } from '../src/agent-outbound-message.js'
import { agentLifecycleOperationIdentity } from "../src/agent-session-identity.js";
import { classifyExecutable } from '../src/executable-probe.js'
import { cleanupExecutableNativeFixtures, executableNativeFixture, until } from './helpers/executable-native-fixture.js'

const faults = vi.hoisted(() => new Map<string, 'stat' | 'access'>())
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>()
  const check = (path: unknown, operation: 'stat' | 'access') => {
    if (faults.get(String(path)) === operation) throw Object.assign(new Error('Original executable observation failed'), { code: 'EIO' })
  }
  return { ...actual,
    stat: async (...args: Parameters<typeof actual.stat>) => { check(args[0], 'stat'); return await actual.stat(...args) },
    access: async (...args: Parameters<typeof actual.access>) => { check(args[0], 'access'); return await actual.access(...args) }
  }
})
afterEach(async () => { faults.clear(); await cleanupExecutableNativeFixtures(); vi.restoreAllMocks() })

describe('the executable owner uses the actual invocation context', () => {
  it('uses the checked PATH on the original Host through creation and public continuity', async () => {
    const inventory = { PATH: '' }
    const f = await executableNativeFixture('configured-path', inventory), caller = await f.hosted()
    const otherBin = join(f.root, 'other-bin'), other = join(otherBin, f.command)
    await mkdir(otherBin)
    const source = await readFile(f.executable, 'utf8')
    await writeFile(other, source.replace('marker:process.env.CONTEXT_MARKER', 'marker:"other-installation"'), { mode: 0o700 })
    inventory.PATH = otherBin
    const expectedPath = [dirname(f.executable), otherBin, process.env.PATH].filter(Boolean).join(delimiter)
    vi.stubEnv('PATH', expectedPath)
    const { PATH: _path, ...env } = f.env
    const registered = await f.executorOwner.configure({ executorId: 'original-executor', config: {
      label: 'Original Executor', providerId: 'claude', command: f.command, args: [], env, injectAgentMuxGuide: false
    } })
    expect((await f.executorOwner.list({ executorId: 'original-executor', refresh: true })).executors[0]?.executable).toBe(other)
    const { session: original } = await f.client.createHostAgentWithDelivery({
      agentSessionId: 'original-host-session', createOperationId: 'original-host-create', executorId: 'original-executor',
      executorRevision: registered.executor.configRevision, workspacePath: f.root, prompt: 'Original question'
    })
    const first = await f.receipt(original)
    expect(first).toMatchObject({ marker: 'configured-path', sid: original.agentSessionId })
    await until(() => f.client.agentSession(original.agentSessionId), value => Boolean(value.nativeHandle))
    const nativeHandle = f.client.agentSession(original.agentSessionId).nativeHandle
    await f.exit(original)
    const provider = f.client.providers.get('claude')
    const prepare = provider.prepareManagedLaunch
    provider.prepareManagedLaunch = async (plan, operationId, context) => {
      vi.stubEnv('PATH', [otherBin, expectedPath].join(delimiter))
      return prepare ? await prepare(plan, operationId, context) : { plan }
    }
    const resumed = await caller.ensureAgentContinuity({ agentSessionId: original.agentSessionId, expectedRun: original.run,
      operationId: 'original-host-resume', trigger: 'manual' })
    expect(resumed.kind).toBe('resumed')
    const current = f.client.agentSession(original.agentSessionId)
    expect(current.run).not.toEqual(original.run)
    expect(current.nativeHandle).toEqual(nativeHandle)
    const second = await f.receipt(current)
    expect(second).toMatchObject({ marker: 'configured-path', sid: first.sid, nativeId: first.nativeId })
    expect(second.args).toContain(first.nativeId)
  }, 45_000)

  it.each(['configured-path', 'workspace-relative'] as const)('%s reaches real Native create, direct resume and continuity', async shape => {
    const f = await executableNativeFixture(shape), caller = await f.hosted(), originalPath = process.env.PATH, originalCwd = process.cwd()
    expect(await caller.probeExecutorAvailability('claude', f.command, { workspacePath: f.root, env: terminalEnvironment(f.env) })).toMatchObject({ availability: 'available' })
    const created = await caller.createAgent({ providerId: 'claude', executorId: 'fixture', workspacePath: f.root,
      commandOverride: f.command, env: f.env, injectAgentMuxGuide: false, prompt: 'original task' })
    const first = await f.receipt(created)
    expect(first).toMatchObject({ cwd: f.root, marker: shape, sid: created.agentSessionId })
    expect(first.args.map(parseAgentMuxMessagePrefix)).toContainEqual(expect.objectContaining({
      kind: 'content', body: 'original task', declaredHumanMessageId: expect.any(String)
    }))
    await until(() => f.client.agentSession(created.agentSessionId), value => Boolean(value.nativeHandle))
    await f.exit(created)
    const pendingResume = caller.resumeAgent({ agentSessionId: created.agentSessionId, operationId: 'context-direct-resume',
      prompt: 'resume task', commandOverride: f.command, env: f.env })
    await expect(pendingResume).resolves.toMatchObject({ agentSessionId: created.agentSessionId })
    const resumed = await pendingResume
    const second = await f.receipt(resumed)
    expect(second).toMatchObject({ cwd: f.root, marker: shape, sid: created.agentSessionId })
    expect(second.pid).not.toBe(first.pid); expect(second.args).toContain('--resume'); expect(second.args).toContain(first.nativeId)
    expect(second.args).toContain(composeAgentResumePrompt('resume task').text)
    expect(f.client.agentSession(created.agentSessionId).continuityOperations?.['context-direct-resume']?.launchInput?.message.userContent).toBe('resume task')
    await f.exit(resumed)
    const continuity = await caller.ensureAgentContinuity({ agentSessionId: created.agentSessionId, expectedRun: resumed.run,
      operationId: 'context-continuity', commandOverride: f.command, env: f.env, trigger: 'manual' })
    expect(continuity.kind).toBe('resumed')
    const third = await f.receipt(f.client.agentSession(created.agentSessionId))
    expect(third).toMatchObject({ cwd: f.root, marker: shape, sid: created.agentSessionId })
    expect(third.pid).not.toBe(second.pid); expect(third.args).toContain(first.nativeId)
    expect(process.env.PATH).toBe(originalPath); expect(process.cwd()).toBe(originalCwd)
  }, 45_000)
  it('checks the Provider plan command and environment instead of the pre-plan request', async () => {
    const f = await executableNativeFixture('configured-path'), provider = f.client.providers.get('claude')
    const launch = provider.buildLaunch.bind(provider), resume = provider.buildResumeLaunch.bind(provider)
    provider.buildLaunch = input => ({ ...launch(input), command: f.command, env: f.env })
    provider.buildResumeLaunch = input => ({ ...resume(input), command: f.command, env: f.env })
    const creation = f.client.createAgent({ providerId: 'claude', executorId: 'fixture', workspacePath: f.root,
      commandOverride: 'pre-plan-command', env: { PATH: '' }, injectAgentMuxGuide: false, prompt: 'actual plan task' })
    await expect(creation).resolves.toMatchObject({ providerId: 'claude' })
    const created = await creation
    expect((await f.receipt(created)).marker).toBe('configured-path')
    await until(() => f.client.agentSession(created.agentSessionId), value => Boolean(value.nativeHandle))
    await f.exit(created)
    const resumed = await f.client.resumeAgent({ agentSessionId: created.agentSessionId, operationId: 'provider-plan-resume',
      prompt: 'actual resume plan', commandOverride: 'pre-plan-command', env: { PATH: '' } })
    expect((await f.receipt(resumed)).args).toContain(composeAgentResumePrompt('actual resume plan').text)
    expect(f.client.agentSession(created.agentSessionId).continuityOperations?.['provider-plan-resume']?.launchInput?.message.userContent).toBe('actual resume plan')
    await f.exit(resumed)
    const continuity = await f.client.ensureAgentContinuity({ agentSessionId: created.agentSessionId, expectedRun: resumed.run,
      operationId: 'provider-plan-continuity', commandOverride: 'pre-plan-command', env: { PATH: '' }, trigger: 'manual' })
    expect(continuity.kind).toBe('resumed')
    expect((await f.receipt(f.client.agentSession(created.agentSessionId))).marker).toBe('configured-path')
  }, 30_000)
  it('keeps missing, uncertain workspace, directories and unavailable observations distinct', async () => {
    const f = await executableNativeFixture('configured-path')
    await expect(f.client.createAgent({ providerId: 'claude', executorId: 'fixture', workspacePath: f.root,
      commandOverride: './absent', env: f.env, injectAgentMuxGuide: false })).rejects.toMatchObject({ code: 'AGENT_NOT_FOUND' })
    expect(f.client.agentSessions()).toEqual([])
    expect(await f.client.probeExecutorAvailability('claude', './bin/context-runner', { env: f.env })).toMatchObject({
      availability: 'check-failed', cause: { code: 'EXECUTABLE_WORKSPACE_REQUIRED' } })
    expect(await classifyExecutable(dirname(f.executable), { workspacePath: f.root, env: f.env })).toMatchObject({
      availability: 'missing', cause: { code: 'EXECUTABLE_NOT_FILE' } })
    await chmod(f.executable, 0o644)
    expect(await classifyExecutable(f.executable, { workspacePath: f.root, env: f.env })).toMatchObject({
      availability: 'check-failed', cause: { code: 'EACCES' } })
  }, 30_000)
  it.each(['stat', 'access'] as const)('%s observation failure preserves real Native create and original resume', async operation => {
    const f = await executableNativeFixture('configured-path'), caller = await f.hosted()
    const kernel = Reflect.get(f.client, 'kernel') as CtxmuxRunAdapter
    const start = vi.spyOn(kernel, 'start')
    const preparedStart = vi.spyOn(kernel, 'startPrepared')
    faults.set(f.executable, operation)
    expect(await caller.probeAgent('claude', f.command, { workspacePath: f.root, env: f.env })).toMatchObject({
      installed: false, executableObservation: { executable: f.command, availability: 'check-failed', cause: { code: 'EIO' } } })
    const creation = caller.createAgent({ providerId: 'claude', executorId: 'fixture', workspacePath: f.root,
      commandOverride: f.command, env: f.env, injectAgentMuxGuide: false, prompt: 'original observed task' })
    await expect(creation).resolves.toMatchObject({ providerId: 'claude' })
    const created = await creation
    const first = await f.receipt(created)
    expect(first.sid).toBe(created.agentSessionId)
    await until(() => f.client.agentSession(created.agentSessionId), value => Boolean(value.nativeHandle))
    await f.exit(created)
    const resumption = caller.resumeAgent({ agentSessionId: created.agentSessionId, operationId: 'unconfirmed-direct',
      commandOverride: f.command, env: f.env, prompt: 'same native task' })
    await expect(resumption).resolves.toMatchObject({ agentSessionId: created.agentSessionId })
    const resumed = await resumption
    const second = await f.receipt(resumed)
    expect(second).toMatchObject({ cwd: f.root, marker: 'configured-path', sid: created.agentSessionId })
    expect(second.args).toContain(first.nativeId)
    await f.exit(resumed)
    const result = await caller.ensureAgentContinuity({ agentSessionId: created.agentSessionId, expectedRun: resumed.run,
      operationId: 'unconfirmed-continuity', commandOverride: f.command, env: f.env, trigger: operation === 'stat' ? 'manual' : 'input',
      ...(operation === 'access' ? { input: { submissionId: 'original-fresh-input', prompt: 'fresh user task' } } : {}) })
    expect(result.kind).toBe('resumed')
    const current = f.client.agentSession(created.agentSessionId)
    const third = await f.receipt(current)
    expect(third).toMatchObject({ cwd: f.root, marker: 'configured-path', sid: created.agentSessionId })
    expect(third.args).toContain(first.nativeId)
    expect(new Set([created.run.runId, resumed.run.runId, current.run.runId]).size).toBe(3)
    expect(new Set([first.pid, second.pid, third.pid]).size).toBe(3)
    const originalResumeKeys = ['unconfirmed-direct', 'unconfirmed-continuity'].map(id => agentLifecycleOperationIdentity('resume', created.agentSessionId, id))
    const originalCreateKey = agentLifecycleOperationIdentity('create', created.agentSessionId, created.creation!.createOperationId)
    expect(preparedStart.mock.calls.map(([, key]) => key)).toEqual([originalCreateKey, ...originalResumeKeys])
    const resumedDispatches = preparedStart.mock.calls.filter(([, key]) => originalResumeKeys.includes(key))
    for (const [spec] of resumedDispatches) {
      expect(spec).toMatchObject({ cwd: f.root, env: { CONTEXT_MARKER: 'configured-path', AGENTMUX_AGENT_SESSION_ID: created.agentSessionId } })
      expect(spec.args).toContain(first.nativeId)
    }
    expect(start).not.toHaveBeenCalled()
    expect(await caller.probeAgent('claude', f.command, { workspacePath: f.root, env: f.env })).toMatchObject({ installed: false })
    faults.clear()
    expect(await caller.probeExecutorAvailability('claude', f.command, { workspacePath: f.root, env: f.env })).toMatchObject({ availability: 'available' })
    expect((await caller.statusAgent(created.agentSessionId)).run.state).toBe('running')
  }, 45_000)
  it('does not reinterpret a Provider refusal or unsupported native resume as a failed filesystem check', async () => {
    const f = await executableNativeFixture('configured-path'), provider = f.client.providers.get('claude')
    const created = await f.client.createAgent({ providerId: 'claude', executorId: 'fixture', workspacePath: f.root,
      commandOverride: f.command, env: f.env, injectAgentMuxGuide: false, prompt: 'retained original' })
    await f.receipt(created)
    await until(() => f.client.agentSession(created.agentSessionId), value => Boolean(value.nativeHandle))
    await f.exit(created)
    const start = vi.spyOn(Reflect.get(f.client, 'kernel'), 'start'), original = provider.probeCapabilities.bind(provider)
    faults.set(f.executable, 'stat')
    provider.probeCapabilities = async (probe, commandOverride) => ({ providerId: provider.id, executable: commandOverride!,
      installed: await probe.hasExecutable(commandOverride!), capabilities: { ...provider.catalog.capabilities } })
    await expect(f.client.createAgent({ providerId: 'claude', executorId: 'fixture', workspacePath: f.root,
      commandOverride: f.command, env: f.env, injectAgentMuxGuide: false, prompt: 'unsupported create' })).rejects.toMatchObject({ code: 'AGENT_NOT_FOUND', detail: 'provider-unavailable' })
    await expect(f.client.resumeAgent({ agentSessionId: created.agentSessionId, operationId: 'provider-refused',
      commandOverride: f.command, env: f.env, prompt: 'unsupported resume' })).rejects.toMatchObject({ code: 'AGENT_NOT_FOUND' })
    expect(await f.client.ensureAgentContinuity({ agentSessionId: created.agentSessionId, expectedRun: created.run,
      operationId: 'provider-refused-continuity', commandOverride: f.command, env: f.env, trigger: 'manual' })).toMatchObject({ kind: 'unavailable', reason: 'provider-unavailable' })
    faults.set(join(f.root, 'bin', 'another-command'), 'stat')
    provider.probeCapabilities = async probe => ({ providerId: provider.id, executable: f.command, installed: false,
      executableObservation: await probe.observeExecutable!('another-command'), capabilities: { ...provider.catalog.capabilities } })
    await expect(f.client.createAgent({ providerId: 'claude', executorId: 'fixture', workspacePath: f.root,
      commandOverride: f.command, env: f.env, injectAgentMuxGuide: false, prompt: 'wrong executable observation' })).rejects.toMatchObject({ code: 'AGENT_NOT_FOUND' })
    provider.probeCapabilities = async (probe, commandOverride) => {
      const capability = await original(probe, commandOverride)
      return { ...capability, capabilities: { ...capability.capabilities, providerResume: false } }
    }
    expect(await f.client.ensureAgentContinuity({ agentSessionId: created.agentSessionId, expectedRun: created.run,
      operationId: 'native-resume-unsupported', commandOverride: f.command, env: f.env, trigger: 'manual' })).toMatchObject({ kind: 'unavailable', reason: 'provider-unavailable' })
    provider.probeCapabilities = async () => { throw new Error('Provider capability contract unavailable') }
    expect(await f.client.ensureAgentContinuity({ agentSessionId: created.agentSessionId, expectedRun: created.run,
      operationId: 'provider-probe-unconfirmed', commandOverride: f.command, env: f.env, trigger: 'manual' })).toMatchObject({ kind: 'pending', reason: 'provider-unverified' })
    expect(start).not.toHaveBeenCalled()
  }, 30_000)
  it('does not elevate a same-command observation invented outside this probe', async () => {
    const f = await executableNativeFixture('configured-path'), provider = f.client.providers.get('claude')
    const start = vi.spyOn(Reflect.get(f.client, 'kernel'), 'start')
    provider.probeCapabilities = async () => ({ providerId: provider.id, executable: f.command, installed: false,
      executableObservation: { executable: f.command, availability: 'check-failed', cause: { code: 'EIO', message: 'Invented filesystem observation' } },
      capabilities: { ...provider.catalog.capabilities } })
    expect(await f.client.probeAgent('claude', f.command, { workspacePath: f.root, env: f.env })).toMatchObject({ installed: false })
    expect((await f.client.probeAgent('claude', f.command, { workspacePath: f.root, env: f.env })).executableObservation).toBeUndefined()
    await expect(f.client.createAgent({ providerId: 'claude', executorId: 'fixture', workspacePath: f.root,
      commandOverride: f.command, env: f.env, injectAgentMuxGuide: false, prompt: 'unsupported original task' })).rejects.toMatchObject({ code: 'AGENT_NOT_FOUND', detail: 'provider-unavailable' })
    provider.probeCapabilities = async probe => {
      const observation = await probe.observeExecutable!(f.command)
      expect(observation.availability).toBe('available')
      Object.assign(observation, { availability: 'check-failed', cause: { code: 'EIO', message: 'Changed callback result' } })
      return { providerId: provider.id, executable: f.command, installed: false, executableObservation: observation,
        capabilities: { ...provider.catalog.capabilities } }
    }
    expect((await f.client.probeAgent('claude', f.command, { workspacePath: f.root, env: f.env })).executableObservation).toBeUndefined()
    await expect(f.client.createAgent({ providerId: 'claude', executorId: 'fixture', workspacePath: f.root,
      commandOverride: f.command, env: f.env, injectAgentMuxGuide: false, prompt: 'independently unsupported task' })).rejects.toMatchObject({ code: 'AGENT_NOT_FOUND', detail: 'provider-unavailable' })
    expect(start).not.toHaveBeenCalled()
  }, 30_000)
  it('keeps Provider diagnostic wording independent of real Native execution', async () => {
    const f = await executableNativeFixture('configured-path'), provider = f.client.providers.get('claude')
    const original = provider.probeCapabilities.bind(provider)
    faults.set(f.executable, 'stat')
    provider.probeCapabilities = async (probe, commandOverride) => {
      const capability = await original(probe, commandOverride), observation = capability.executableObservation
      if (observation?.availability !== 'check-failed') throw new Error('Expected original failed filesystem observation')
      return { ...capability, executableObservation: { ...observation,
        cause: { ...observation.cause, message: 'Provider diagnostic wording was reformatted' } } }
    }
    const caller = await f.hosted()
    expect(await caller.probeAgent('claude', f.command, { workspacePath: f.root, env: f.env })).toMatchObject({ installed: false,
      executableObservation: { executable: f.command, availability: 'check-failed', cause: { code: 'EIO', message: 'Original executable observation failed' } } })
    const created = await caller.createAgent({ providerId: 'claude', executorId: 'fixture', workspacePath: f.root,
      commandOverride: f.command, env: f.env, injectAgentMuxGuide: false, prompt: 'original wording-independent task' })
    expect((await f.receipt(created)).sid).toBe(created.agentSessionId)
    expect((await caller.statusAgent(created.agentSessionId)).run.state).toBe('running')
  }, 30_000)
})
