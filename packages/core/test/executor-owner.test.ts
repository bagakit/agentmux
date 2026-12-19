import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, connectAgentMuxRpc } from '../src/control-host.js'
import { AgentProviderRegistry } from '../src/agent-provider.js'
import { AgentMuxHostExecutorOwner } from '../src/executor-owner.js'
import { parseAgentExecutorRotation } from '../src/executor-configuration.js'
import { parseHostExecutorDescriptor } from '../src/executor-contract.js'
import * as durable from '../src/durable-write.js'
import type { AgentExecutorConfig, AgentExecutorRotation } from '../src/types.js'

const exec = promisify(execFile)
const roots: string[] = []
const catalog = new AgentProviderRegistry().catalog().filter(provider => ['codex', 'claude'].includes(provider.id))
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
async function fixture(runtimeId = 'target-runtime') {
  const root = await mkdtemp(join(tmpdir(), 'amux-executor-owner-')); roots.push(root)
  const bin = join(root, 'bin'), path = join(root, 'host-executors.json')
  await mkdir(bin)
  return { root, bin, path, owner: new AgentMuxHostExecutorOwner({ path, runtimeId, catalog: () => catalog, environment: () => ({ PATH: bin }) }) }
}
async function executable(path: string, contents = '#!/bin/sh\nprintf "%s\\n" "$PWD" "$OWNER_SECRET"\n') {
  await writeFile(path, contents); await chmod(path, 0o755)
  return path
}
function config(command: string, overrides: Partial<AgentExecutorConfig> = {}): AgentExecutorConfig {
  return { label: 'Target wrapper', providerId: 'codex', command, args: [], env: {}, injectAgentMuxGuide: true, ...overrides }
}

describe('target Host Executor owner', () => {
  it('validates original launch profiles, accepts suspended profiles and never writes an invalid override', async () => {
    const f = await fixture()
    const profile = { id: 'same', label: 'Saved', disabled: true as const }
    const rotation: AgentExecutorRotation = { strategy: 'priority', fallback: false, profiles: [profile] }
    expect(parseAgentExecutorRotation(rotation)).toEqual(rotation)
    const saved = await f.owner.configure({ executorId: 'fixed', config: config('missing', { rotation }) })
    const bytes = await readFile(f.path)
    const getter = vi.fn(() => 'private')
    const invalid = [null, {}, { ...rotation, unsupported: true }, { ...rotation, strategy: 'other' }, { ...rotation, fallback: 1 },
      { ...rotation, profiles: [] }, { ...rotation, profiles: [profile, { ...profile, label: 'Another' }] },
      { ...rotation, profiles: new Array(1) }, ...[
        { id: ' ' }, { id: ' same' }, { label: '\n' }, { disabled: false }, { command: '' }, { args: [null] },
        { args: ['bad\0value'] }, { args: new Array(1) }, { env: { BAD: 1 } }, { env: { 'a=b': 'private' } },
        { env: Object.defineProperty({}, 'KEY', { enumerable: true, get: getter }) },
        { env: { KEY: 'private\0value' } }, { providerId: 'another' }, { rotation }
      ].map(patch => ({ ...rotation, profiles: [{ ...profile, ...patch }] }))]
    for (const candidate of invalid) {
      expect(() => parseAgentExecutorRotation(candidate)).toThrow()
      await expect(f.owner.configure({ executorId: 'fixed', expectedRevision: saved.executor.configRevision,
        config: config('missing', { rotation: candidate as AgentExecutorRotation }) })).rejects.toMatchObject({
        code: 'INVALID_EXECUTOR_CONFIGURATION', message: expect.not.stringContaining('private')
      })
    }
    const relative = { ...rotation, profiles: [{ ...profile, command: './wrapper' }] }
    expect(parseAgentExecutorRotation(relative)).toEqual(relative)
    await expect(f.owner.configure({ executorId: 'relative', config: config('missing', { rotation: relative }) }))
      .rejects.toMatchObject({ code: 'INVALID_EXECUTOR_CONFIGURATION' })
    expect(getter).not.toHaveBeenCalled()
    expect(await readFile(f.path)).toEqual(bytes)
  })

  it('retains ordered private profiles over reopen, with one durable replacement per real change and no writes on reads or replay', async () => {
    const f = await fixture(), executorId = 'rotation'
    const base = config('missing', { args: ['--base'] })
    const first = { id: 'one', label: 'Primary', command: join(f.bin, 'private-command'), args: [], env: { Z: 'secret', A: 'first' } }
    const second = { id: 'two', label: 'Second', disabled: true as const, args: ['--sensitive'] }
    const rotation: AgentExecutorRotation = { strategy: 'round-robin', fallback: true, profiles: [first, second] }
    const launch = { ...base, rotation }
    const writes = vi.spyOn(durable, 'durableWriteFile')
    try {
      const saved = await f.owner.configure({ executorId, config: launch })
      expect(writes).toHaveBeenCalledTimes(1)
      const size = (await stat(f.path)).size
      expect(Buffer.byteLength(writes.mock.calls[0]![1])).toBe(size)
      const reopened = new AgentMuxHostExecutorOwner({ path: f.path, runtimeId: 'target-runtime', catalog: () => catalog })
      const read = await reopened.resolve(executorId)
      expect(read.config).toEqual(launch)
      expect(read.descriptor).toEqual(saved.executor)
      expect(read.descriptor.rotation).toEqual({ strategy: 'round-robin', fallback: true,
        profiles: [{ id: 'one', label: 'Primary' }, { id: 'two', label: 'Second', disabled: true }] })
      const inventory = await reopened.list({ refresh: true })
      expect(inventory.executors.find(item => item.executorId === executorId)?.availability).toBe('unknown')
      expect(JSON.stringify([inventory, saved])).not.toMatch(/private|secret|sensitive|--base/)
      expect(await reopened.configure({ executorId, config: { ...launch, rotation: { ...rotation,
        profiles: [{ ...first, env: { A: 'first', Z: 'secret' } }, second] } } })).toEqual(saved)
      expect(writes).toHaveBeenCalledTimes(1)
      const changed = { ...launch, rotation: { ...rotation, profiles: [second, first] } }
      const updated = await reopened.configure({ executorId, expectedRevision: saved.executor.configRevision, config: changed })
      expect(updated.executor.configRevision).not.toBe(saved.executor.configRevision)
      expect(updated.executor.registrationRevision).not.toBe(saved.executor.registrationRevision)
      await expect(reopened.configure({ executorId, expectedRevision: saved.executor.configRevision, config: launch }))
        .rejects.toMatchObject({ code: 'EXECUTOR_CONFIGURATION_CONFLICT' })
      expect((await f.owner.readConfiguration(executorId)).config).toEqual(changed)
      expect(writes).toHaveBeenCalledTimes(2)
      expect(Buffer.byteLength(writes.mock.calls[1]![1])).toBe((await stat(f.path)).size)
      expect((await readdir(f.root)).sort()).toEqual(['bin', 'host-executors.json'])
    } finally { writes.mockRestore() }
  })

  it('accepts safe dynamic rotation facts and refuses private or contradictory fields in the public descriptor', async () => {
    const f = await fixture()
    const profile = { id: 'first', label: 'First' }
    const rotation: AgentExecutorRotation = { strategy: 'least-active', fallback: true, profiles: [profile] }
    const { executor } = await f.owner.configure({ executorId: 'one', config: config('missing', { rotation }) })
    const facts = { ...rotation, nextId: profile.id, profiles: [{ ...profile, active: 1 }], last: { id: profile.id, attempted: [profile.id] } }
    expect(parseHostExecutorDescriptor({ ...executor, rotation: facts }).rotation).toEqual(facts)
    for (const change of [{ nextId: 'unknown' }, { last: { id: 'first', attempted: [] } }, { profiles: [profile, profile] },
      ...[{ active: -1 }, { active: 1.2 }, { args: [] }, { command: '/private' }, { env: { TOKEN: 'secret' } }, { disabled: true }]
        .map(patch => ({ profiles: [{ ...profile, ...patch }] }))]) {
      expect(() => parseHostExecutorDescriptor({ ...executor, rotation: { ...facts, ...change } })).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
    }
  })

  it('reads and probes only the exact selected descriptor while ordinary discovery remains complete', async () => {
    const f = await fixture()
    await executable(join(f.bin, 'selected-command'))
    await writeFile(f.path, JSON.stringify({ schema: 'agentmux.host-executors.v1', runtimeId: 'target-runtime', executors: {
      selected: config('selected-command'), unrelated: config('unrelated-command', { env: { PRIVATE_VALUE: 'never-published' } })
    } }))
    let observations = 0
    const owner = new AgentMuxHostExecutorOwner({ path: f.path, runtimeId: 'target-runtime', catalog: () => catalog,
      environment: () => { observations++; return { PATH: f.bin } } })
    const selected = await owner.list({ executorId: 'selected', refresh: true })
    expect(selected.executors.map(value => value.executorId)).toEqual(['selected'])
    expect(selected.executors[0]?.availability).toBe('available')
    expect(observations).toBe(1)
    expect(selected.executors[0]?.launchOptions).toEqual(catalog.find(provider => provider.id === 'codex')!.launchOptions)
    expect(JSON.stringify(selected)).not.toContain('PRIVATE_VALUE')
    expect((await owner.list({ executorId: 'missing' })).executors).toEqual([])
    expect((await owner.list()).executors.map(value => value.executorId)).toEqual(['codex', 'claude', 'selected', 'unrelated'])
    expect((await owner.list()).executors.every(value => value.launchOptions === undefined)).toBe(true)
  })

  it('shares discovery only within one inventory and preserves per-Executor identity and fresh PATH evidence', async () => {
    const f = await fixture()
    const original = await executable(join(f.bin, 'tool'))
    const other = await executable(join(f.root, 'tool'))
    const registry = new AgentProviderRegistry()
    const wrappers = Object.fromEntries(Array.from({ length: 240 }, (_, i) =>
      ['wrapper-' + i, config('tool', { args: [String(i)] })]))
    let reads = 0, probes = 0
    const owner = new AgentMuxHostExecutorOwner({
      path: f.path, runtimeId: 'original',
      catalog: () => { reads++; return registry.catalog() },
      environment: () => { probes++; return { PATH: f.bin } },
      configurations: async () => ({ ...wrappers, alternate: config('tool', { env: { PATH: f.root } }),
        unknown: config('tool', { providerId: 'not-registered' }) })
    })
    const builtins = registry.list().length
    const all = (await owner.list({ refresh: true })).executors
    expect(all).toHaveLength(builtins + 242)
    const repeated = all.filter(item => item.executorId.startsWith('wrapper-'))
    expect(repeated).toHaveLength(240)
    expect(new Set(repeated.map(item => item.configRevision)).size).toBe(240)
    expect(new Set(repeated.map(item => item.executable))).toEqual(new Set([original]))
    expect(all.find(item => item.executorId === 'alternate')?.executable).toBe(other)
    expect(all.find(item => item.executorId === 'unknown')).toMatchObject({ availability: 'check-failed', cause: { code: 'UNKNOWN_PROVIDER' } })
    expect({ reads, probes }).toEqual({ reads: 1, probes: builtins + 2 })

    await rm(original)
    reads = probes = 0
    const next = await owner.list({ executorId: 'wrapper-239', refresh: true })
    expect(next.executors).toMatchObject([{ executorId: 'wrapper-239', availability: 'missing', launchOptions: expect.any(Array) }])
    expect({ reads, probes }).toEqual({ reads: 1, probes: 1 })
    await expect(readFile(f.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('discovers only target Provider defaults and distinguishes unchecked, available and missing without writing configuration', async () => {
    const f = await fixture()
    const bin = await executable(join(f.bin, 'codex'))
    expect((await f.owner.list()).executors.map(item => [item.executorId, item.availability])).toEqual([['codex', 'unknown'], ['claude', 'unknown']])
    expect(await f.owner.list({ refresh: true })).toMatchObject({ runtimeId: 'target-runtime', executors: [
      { executorId: 'codex', source: 'provider-default', command: 'codex', executable: bin, availability: 'available' },
      { executorId: 'claude', source: 'provider-default', command: 'claude', availability: 'missing' }
    ] })
    await expect(readFile(f.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('retains a growing registry over former count and byte caps through restart, public RPC and the actual CLI', async () => {
    const f = await fixture()
    const values = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [
      `wrapper-${index}`, config('codex', { env: { PRIVATE_VALUE: 'x'.repeat(4096) } })
    ]))
    await writeFile(f.path, JSON.stringify({ schema: 'agentmux.host-executors.v1', runtimeId: 'target-runtime', executors: values }))
    expect((await stat(f.path)).size).toBeGreaterThan(1024 * 1024)
    await f.owner.configure({ executorId: 'next-wrapper', config: config('codex') })
    const reopened = new AgentMuxHostExecutorOwner({ path: f.path, runtimeId: 'target-runtime', catalog: () => catalog, environment: () => ({ PATH: f.bin }) })
    expect((await reopened.resolve('wrapper-299')).config).toEqual(values['wrapper-299'])
    const server = new AgentMuxControlServer({ execute: async request => {
      if (request.operation !== 'list.agents') throw new Error('Only Executor inventory is requested')
      const inventory = await reopened.list()
      return { operation: 'list.agents', agents: inventory.executors.map(({ executorId, label, providerId, availability }) => ({ executorId, label, providerId, availability })) }
    } }, join(f.root, 'control.sock'))
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    try {
      const observed = await rpc.call('app.snapshot', { include: ['executors'], limit: 500 })
      expect(observed.unavailable).toEqual([])
      expect(observed.executors).toHaveLength(303)
      expect(observed.executors.at(-1)?.executorId).toBe('next-wrapper')
      const result = await exec(process.execPath, [resolve('packages/core/bin/amux'), '--endpoint', `unix:${server.path}`, 'app', 'snapshot', '--include', 'executors', '--limit', '500'], {
        env: { ...process.env, AGENTMUX_AGENT_SESSION_ID: undefined, AGENTMUX_AGENT_CAPABILITY: undefined, AGENTMUX_RUNTIME_DIRECTORY: f.root, AGENTMUX_ENV: undefined }, timeout: 5000
      })
      expect(JSON.parse(result.stdout).result.executors).toEqual(observed.executors)
      expect(JSON.stringify(observed)).not.toContain('PRIVATE_VALUE')
    } finally { await rpc.dispose(); await server.stop() }
  })

  it('keeps same-ID configurations and execution on their exact Host, using registered PATH instead of the service PATH', async () => {
    const first = await fixture('first-host'), second = await fixture('second-host')
    const firstPath = await executable(join(first.bin, 'custom-command')), secondPath = await executable(join(second.bin, 'custom-command'))
    // A different executable exists on the first service PATH. The second registration must win.
    const secondOnFirst = new AgentMuxHostExecutorOwner({ path: second.path, runtimeId: 'second-host', catalog: () => catalog,
      environment: () => ({ PATH: first.bin }) })
    await first.owner.configure({ executorId: 'same', config: config('custom-command', { env: { PATH: first.bin, OWNER_SECRET: 'first-secret' } }) })
    const registration = await secondOnFirst.configure({ executorId: 'same', config: config('custom-command', {
      args: ['private-argument'], env: { PATH: second.bin, OWNER_SECRET: 'second-secret' }
    }) })
    expect(JSON.stringify(registration)).not.toMatch(/second-secret|private-argument|"env"|"args"/)
    const a = await first.owner.resolve('same'), b = await secondOnFirst.resolve('same')
    expect(a.config.command).toBe(firstPath); expect(b.config.command).toBe(secondPath)
    expect(b.descriptor).toMatchObject({ command: 'custom-command', executable: secondPath, source: 'registered', availability: 'available' })
    expect(a.descriptor.configRevision).not.toBe(b.descriptor.configRevision)
    const process = await exec(b.config.command, b.config.args, { cwd: second.root, env: b.config.env })
    expect(process.stdout).toBe(`${await realpath(second.root)}\nsecond-secret\n`)
    expect(JSON.stringify(await secondOnFirst.list({ refresh: true }))).not.toMatch(/second-secret|private-argument|"env"|"args"/)
  })

  it('persists complete wrapper configuration across owner restart, with private file permissions and stable revisions', async () => {
    const f = await fixture(), command = await executable(join(f.bin, 'wrapper'))
    const value = config(command, { env: { Z: 'last', A: 'secret' }, args: ['--literal'] })
    const saved = await f.owner.configure({ executorId: 'wrapper', config: value })
    expect((await stat(f.path)).mode & 0o777).toBe(0o600)
    const reopened = new AgentMuxHostExecutorOwner({ path: f.path, runtimeId: 'target-runtime', catalog: () => catalog })
    const resolved = await reopened.resolve('wrapper')
    expect(resolved.config).toEqual(value)
    expect(resolved.descriptor.configRevision).toBe(saved.executor.configRevision)
    const reordered = await reopened.configure({ executorId: 'wrapper', config: { ...value, env: { A: 'secret', Z: 'last' } } })
    expect(reordered.executor.configRevision).toBe(saved.executor.configRevision)
  })

  it('requires the current revision for replacement and admits only one concurrent edit without changing Provider identity', async () => {
    const f = await fixture()
    const saved = await f.owner.configure({ executorId: 'wrapper', config: config('codex') })
    await expect(f.owner.configure({ executorId: 'wrapper', config: config('another') })).rejects.toMatchObject({ code: 'EXECUTOR_CONFIGURATION_CONFLICT' })
    const edits = await Promise.allSettled(['one', 'two'].map(command => f.owner.configure({ executorId: 'wrapper',
      expectedRevision: saved.executor.configRevision, config: config(command) })))
    expect(edits.filter(edit => edit.status === 'fulfilled')).toHaveLength(1)
    expect(edits.filter(edit => edit.status === 'rejected')).toHaveLength(1)
    const current = (await f.owner.list()).executors.find(item => item.executorId === 'wrapper')!
    await expect(f.owner.configure({ executorId: 'wrapper', expectedRevision: current.configRevision,
      config: config('claude', { providerId: 'claude' }) })).rejects.toMatchObject({ code: 'EXECUTOR_IDENTITY_IMMUTABLE' })
    await expect(f.owner.configure({ executorId: 'codex', config: config('claude', { providerId: 'claude' }) }))
      .rejects.toMatchObject({ code: 'EXECUTOR_IDENTITY_IMMUTABLE' })
  })

  it('preserves corrupt or foreign original files and never turns unavailable registration data into defaults', async () => {
    const f = await fixture()
    const original = '{invalid-original-data'
    await writeFile(f.path, original)
    await expect(f.owner.list({ refresh: true })).rejects.toMatchObject({ code: 'EXECUTOR_CONFIGURATION_UNAVAILABLE' })
    await expect(f.owner.configure({ executorId: 'new', config: config('codex') })).rejects.toMatchObject({ code: 'EXECUTOR_CONFIGURATION_UNAVAILABLE' })
    expect(await readFile(f.path, 'utf8')).toBe(original)
    await rm(f.path)
    await f.owner.configure({ executorId: 'wrapper', config: config('codex') })
    const foreign = new AgentMuxHostExecutorOwner({ path: f.path, runtimeId: 'different-runtime', catalog: () => catalog })
    await expect(foreign.list()).rejects.toMatchObject({ code: 'EXECUTOR_CONFIGURATION_UNAVAILABLE' })
  })

  it('distinguishes failed checking from missing and retains the original configuration when checking is unconfirmed', async () => {
    const f = await fixture()
    await f.owner.configure({ executorId: 'empty-path', config: config('wrapper', { env: { PATH: '' } }) })
    const failed = await f.owner.resolve('empty-path')
    expect(failed.config.command).toBe('wrapper')
    expect(failed.descriptor).toMatchObject({ availability: 'check-failed', cause: { code: 'EXECUTABLE_WORKSPACE_REQUIRED' } })
    const noPath = new AgentMuxHostExecutorOwner({ path: f.path, runtimeId: 'target-runtime', catalog: () => catalog, environment: () => ({}) })
    expect((await noPath.resolve('codex')).descriptor).toMatchObject({ availability: 'check-failed', cause: { code: 'EXECUTABLE_SEARCH_UNAVAILABLE' } })
    await f.owner.configure({ executorId: 'missing', config: config(join(f.root, 'absent')) })
    expect((await f.owner.resolve('missing')).descriptor).toMatchObject({ availability: 'missing' })
    await f.owner.configure({ executorId: 'directory', config: config(f.bin) })
    expect((await f.owner.resolve('directory')).descriptor).toMatchObject({ availability: 'missing', cause: { code: 'EXECUTABLE_NOT_FILE' } })
    const denied = await executable(join(f.bin, 'denied')); await chmod(denied, 0o644)
    await f.owner.configure({ executorId: 'denied', config: config(denied) })
    expect((await f.owner.resolve('denied')).descriptor).toMatchObject({ availability: 'check-failed', cause: { code: 'EACCES' } })
  })

  it('rejects workspace-relative registration and unsupported Providers without writing or revealing credentials', async () => {
    const f = await fixture()
    for (const value of [config('./wrapper'), config('../wrapper'), config('wrapper', { providerId: 'unsupported-provider' })]) {
      await expect(f.owner.configure({ executorId: 'invalid', config: { ...value, env: { SECRET: 'private-credential' } } })).rejects.toThrow()
    }
    await expect(readFile(f.path)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(f.owner.resolve('unregistered-wrapper')).rejects.toMatchObject({ code: 'HOST_EXECUTOR_NOT_FOUND' })
  })

  it('does not guess a workspace for relative PATH entries or let a later executable hide that ambiguity', async () => {
    const f = await fixture()
    await executable(join(f.bin, 'wrapper'))
    await f.owner.configure({ executorId: 'relative-path', config: config('wrapper', { env: { PATH: `.:${f.bin}` } }) })
    const resolved = await f.owner.resolve('relative-path')
    expect(resolved.config.command).toBe('wrapper')
    expect(resolved.descriptor).toMatchObject({ availability: 'check-failed', cause: { code: 'EXECUTABLE_WORKSPACE_REQUIRED' } })
  })

  it.each(['leading', 'middle', 'trailing'] as const)('preserves an empty %s PATH component as a cwd-dependent candidate', async position => {
    const f = await fixture(), command = await executable(join(f.bin, 'wrapper'))
    const absent = join(f.root, 'absent')
    const paths = { leading: `:${f.bin}`, middle: `${absent}::${f.bin}`, trailing: `${absent}:` }
    await f.owner.configure({ executorId: 'empty-component', config: config('wrapper', { env: { PATH: paths[position] } }) })
    const resolved = await f.owner.resolve('empty-component')
    expect(resolved.config.command).toBe('wrapper')
    expect(resolved.descriptor).toMatchObject({ availability: 'check-failed', cause: { code: 'EXECUTABLE_WORKSPACE_REQUIRED' } })
    // PATH order remains meaningful: an already resolved absolute command wins before a later cwd candidate.
    await f.owner.configure({ executorId: 'absolute-first', config: config('wrapper', { env: { PATH: `${f.bin}:` } }) })
    expect((await f.owner.resolve('absolute-first')).config.command).toBe(command)
  })

  it('retains registered configurations when a Provider is unavailable without advertising an unsupported launch as available', async () => {
    const f = await fixture(), command = await executable(join(f.bin, 'wrapper'))
    await f.owner.configure({ executorId: 'wrapper', config: config(command) })
    const withoutProvider = new AgentMuxHostExecutorOwner({ path: f.path, runtimeId: 'target-runtime', catalog: () => [] })
    const resolved = await withoutProvider.resolve('wrapper')
    expect(resolved.config.command).toBe(command)
    expect(resolved.descriptor).toMatchObject({ executorId: 'wrapper', source: 'registered', availability: 'check-failed', cause: { code: 'UNKNOWN_PROVIDER' } })
    expect((await f.owner.list({ refresh: true })).executors.find(item => item.executorId === 'wrapper')?.availability).toBe('available')
  })
})
