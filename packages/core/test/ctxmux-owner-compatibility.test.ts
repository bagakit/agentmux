import { fixturePath } from './helpers/fixture-values.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CtxmuxClient, PROTOCOL_VERSION, type RuntimeIdentity, type RunInfo } from '@ctxmux/sdk'
import { CTXMUX_MANIFEST_SHA256, ctxmuxOwnerReceiptPath } from '../src/runtime-paths.js'
import { CtxmuxRunAdapter, CTXMUX_COMMIT, CTXMUX_VERSION } from '../src/ctxmux-run-adapter.js'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { diagnoseAgentMux } from '../src/doctor.js'
import { assertAgentMuxRuntimeCompatibility } from '../src/index.js'

const processSpies = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(), spawn: processSpies.spawn
}))

const runtime: RuntimeIdentity = {
  daemonInstanceId: '11111111-1111-4111-8111-111111111111', runtimeId: '22222222-2222-4222-8222-222222222222', runtimeIdPersistence: 'state_dir',
  buildId: `ctxmuxd/${CTXMUX_VERSION}`, protocolGeneration: PROTOCOL_VERSION, platform: 'macos', arch: 'aarch64',
  capabilities: {
    'native.start': 1, 'native.recoverable_input': 1, 'native.recoverable_stop': 1,
    'services.persistent_state': 1, 'services.planned_exec_upgrade_continuity': 1
  }
}
const directories: string[] = []
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs(); processSpies.spawn.mockReset()
  await Promise.all(directories.splice(0).map((p) => rm(p, { recursive: true, force: true })))
})
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'amx-ownership-'))
  directories.push(directory)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', directory)
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(directory, 'durable'))
  vi.spyOn(CtxmuxClient.prototype, 'runtimeInfo').mockResolvedValue(structuredClone(runtime))
  vi.spyOn(CtxmuxClient.prototype, 'list').mockResolvedValue([])
  return { directory, adapter: new CtxmuxRunAdapter() }
}

describe('Runtime compatibility independent of launch provenance', () => {
  it('validates public listener facts without connecting, starting or claiming a Runtime', () => {
    expect(() => assertAgentMuxRuntimeCompatibility(runtime)).not.toThrow()
    const incompatible = [
      { ...runtime, protocolGeneration: PROTOCOL_VERSION + 1 },
      { ...runtime, capabilities: { ...runtime.capabilities, 'native.recoverable_input': 0 } }
    ]
    expect(incompatible).toHaveLength(2)
    for (const identity of incompatible) expect(() => assertAgentMuxRuntimeCompatibility(identity))
      .toThrow(expect.objectContaining({ code: 'CTXMUX_OWNER_IDENTITY_UNPROVEN' }))
    expect(processSpies.spawn).not.toHaveBeenCalled()
  })
  it('reports the connected listener rather than assigning the new bundle source to a nonempty older Runtime', async () => {
    const { directory, adapter } = await fixture()
    const original: RunInfo = {
      id: '33333333-3333-4333-8333-333333333333', spec: null, lineage: null,
      backend: { type: 'native' },
      capabilities: { input: true, resize: true, signal: true, stop: true, fork_level_a: true, fork_level_b: false, replay: 'raw_from_start' },
      pid: 12345, state: { type: 'running' }, latest_output_bytes: 19, durable_output_bytes: 19,
      first_available_byte: 0, attachments: 0, applied_input_bytes: 4, current_size: { rows: 24, cols: 80 }, native_service: null
    }
    vi.mocked(CtxmuxClient.prototype.list).mockResolvedValue([{ id: original.id, backend: 'native',
      pid: original.pid, state: original.state, latest_output_bytes: 19, retained_output_bytes: 19, attachments: 0 }])
    vi.spyOn(CtxmuxClient.prototype, 'status').mockResolvedValue(original)
    const client = new AgentMuxClient({ store: new AgentMuxMemoryAgentSessionStore() })
    try {
      await client.connect()
      expect(await client.listRuns()).toMatchObject([{ runId: original.id, pid: original.pid, state: 'running', latestOutputBytes: 19 }])
      expect(client.runtimeIdentity()).toEqual({ hostId: 'local', ownership: 'unverified', processId: null,
        buildIdentity: runtime.buildId, protocolVersion: runtime.protocolGeneration, instanceId: runtime.daemonInstanceId })
      const diagnostics = await client.runtimeDiagnostics()
      expect(diagnostics.ctxmux.state).toEqual({
        configuredDirectory: join(directory, 'durable', 'ctxmux'), servingDirectory: null
      })
      expect(diagnostics.ctxmux.serving).toEqual({ buildIdentity: runtime.buildId,
        protocolVersion: runtime.protocolGeneration, instanceId: runtime.daemonInstanceId, sourceCommit: null })
      expect(diagnostics.ctxmux.bundled).toEqual({ version: CTXMUX_VERSION, sourceCommit: CTXMUX_COMMIT, artifactPlatform: 'darwin-arm64' })
      expect(processSpies.spawn).not.toHaveBeenCalled()
      await expect(readFile(ctxmuxOwnerReceiptPath(adapter.socketPath, runtime, CTXMUX_MANIFEST_SHA256))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { await client.dispose() }
  })

  it('Doctor consumes actual serving identity and keeps unproven serving source distinct from bundled provenance', async () => {
    const { directory } = await fixture()
    const client = new AgentMuxClient({ store: new AgentMuxMemoryAgentSessionStore() })
    // Only provider discovery is scoped out: this case owns Runtime identity, not CLI installation.
    const overrides = Object.fromEntries(client.catalog().map(entry => [entry.id, join(directory, 'absent', entry.id)]))
    // Doctor separately probes provider hooks. Let the OS report those exact
    // absent fixtures while still rejecting every unrequested launch.
    const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    processSpies.spawn.mockImplementation((command: string, args: string[], options: import('node:child_process').SpawnOptions) => {
      expect(Object.values(overrides)).toContain(command)
      return actual.spawn(command, args, options)
    })
    try {
      const report = await diagnoseAgentMux({ client, workspacePath: directory,
        env: { HOME: directory, CODEX_HOME: join(directory, 'codex') }, commandOverrides: overrides })
      expect(report.agents).toHaveLength(client.catalog().length)
      expect(report.host).toMatchObject({ reachable: true, buildIdentity: runtime.buildId,
        protocolVersion: runtime.protocolGeneration, runtimeInstanceId: runtime.daemonInstanceId })
      expect(report.runtime?.ctxmux.serving.sourceCommit).toBeNull()
      expect(report.runtime?.ctxmux.bundled.sourceCommit).toBe(CTXMUX_COMMIT)
      for (const [executable] of processSpies.spawn.mock.calls) expect(Object.values(overrides)).toContain(executable)
    } finally { await client.dispose() }
  })

  it.each(['missing', 'malformed', 'mismatch'] as const)('connects to the same compatible Runtime with a %s receipt without rewriting or stopping it', async (kind) => {
    const { directory, adapter } = await fixture()
    const receipt = ctxmuxOwnerReceiptPath(adapter.socketPath, runtime, CTXMUX_MANIFEST_SHA256)
    if (kind !== 'missing') await writeFile(receipt, kind === 'malformed' ? '{broken' : '{}', { mode: 0o600 })
    const before = await readFile(receipt, 'utf8').catch(() => null)
    const client = new AgentMuxClient()
    Object.assign(client, { kernel: adapter })
    try {
      await expect(adapter.connect()).resolves.toBeUndefined()
      expect(await adapter.list()).toEqual([])
      expect(client.runtimeIdentity()).toMatchObject({ instanceId: '11111111-1111-4111-8111-111111111111', ownership: 'unverified' })
      adapter.disconnect()
      await expect(adapter.connect()).resolves.toBeUndefined()
      expect(client.runtimeIdentity()).toMatchObject({ instanceId: '11111111-1111-4111-8111-111111111111', ownership: 'unverified' })
      expect(processSpies.spawn).not.toHaveBeenCalled()
      expect(await readFile(receipt, 'utf8').catch(() => null)).toBe(before)
    } finally { await client.dispose() }
  })

  it.each([
    { protocolGeneration: PROTOCOL_VERSION + 1 },
    { buildId: 'ctxmuxd/incompatible' },
    { capabilities: {} },
    { runtimeIdPersistence: 'ephemeral' }
  ])('rejects incompatible public Runtime identity without spawning a replacement: %j', async (change) => {
    const { adapter } = await fixture()
    vi.mocked(CtxmuxClient.prototype.runtimeInfo).mockResolvedValue({ ...runtime, ...change } as RuntimeIdentity)
    await expect(adapter.connect()).rejects.toThrow('does not satisfy the pinned Local contract')
    expect(adapter.isConnected()).toBe(false)
    expect(processSpies.spawn).not.toHaveBeenCalled()
  })

  it('keeps the exact artifact receipt across app restarts, install relocation and a late old-artifact write', async () => {
    const { directory, adapter } = await fixture()
    const manifestBytes = await readFile(new URL('../vendor/ctxmux/darwin-arm64/manifest.json', import.meta.url))
    const manifest = JSON.parse(manifestBytes.toString())
    const { createHash } = await import('node:crypto')
    await writeFile(ctxmuxOwnerReceiptPath(adapter.socketPath, runtime, CTXMUX_MANIFEST_SHA256), JSON.stringify({
      schema: 'agentmux.ctxmux-owner.v1', sourceCommit: manifest.source.commit, sourceTree: manifest.source.tree,
      manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
      daemonSha256: manifest.binaries.find((b: { name: string }) => b.name === 'ctxmuxd').sha256,
      daemonPath: fixturePath("previous/installation/ctxmuxd"), socketPath: adapter.socketPath, stateDirectory: adapter.stateDirectory,
      daemonInstanceId: runtime.daemonInstanceId, runtimeId: runtime.runtimeId, runtimeBuildId: runtime.buildId
    }), { mode: 0o600 })
    // The same daemon instance can survive an artifact exec upgrade. An old
    // publisher still addresses only its old artifact proof.
    await writeFile(ctxmuxOwnerReceiptPath(adapter.socketPath, runtime, '0'.repeat(64)), '{old artifact unavailable', { mode: 0o600 })
    try {
      await expect(adapter.connect()).resolves.toBeUndefined()
      expect(adapter.runtimeOwnership).toBe('owned')
      adapter.disconnect()
      const restarted = new CtxmuxRunAdapter()
      try {
        await expect(restarted.connect()).resolves.toBeUndefined()
        expect(restarted.runtimeOwnership).toBe('owned')
        expect(restarted.identity().daemonInstanceId).toBe(runtime.daemonInstanceId)
      } finally { restarted.disconnect() }
      const legacy = join(directory, 'owner.json')
      await rename(ctxmuxOwnerReceiptPath(adapter.socketPath, runtime, CTXMUX_MANIFEST_SHA256), legacy)
      const originalProof = await readFile(legacy, 'utf8')
      await adapter.connect()
      expect(adapter.runtimeOwnership).toBe('unverified')
      expect(await readFile(legacy, 'utf8')).toBe(originalProof)
      expect(processSpies.spawn).not.toHaveBeenCalled()
    } finally { adapter.disconnect() }
  })
})
