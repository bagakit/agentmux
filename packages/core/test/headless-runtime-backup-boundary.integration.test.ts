import { fixturePath } from './helpers/fixture-values.js'
import { afterEach, describe, expect, it } from 'vitest'
import { lstat, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { headlessFixture, until } from './helpers/headless-runtime-fixture.js'
import { runStorageSourceCli } from './helpers/storage-recovery-source-cli.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { agentPromptCondition } from '../src/agent-prompt-condition.js'
import type { AgentMuxClientEvent } from '../src/types.js'

const scopes: Array<Awaited<ReturnType<typeof headlessFixture>>> = []
afterEach(async () => { for (const scope of scopes.splice(0)) await scope.cleanup() })
describe('Headless backup boundary', () => {
  it('schedules automatic backups when explicitly enabled', async () => {
    const scope = await headlessFixture({ automaticBackups: true }); scopes.push(scope)
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
    try {
      const { status } = await rpc.call('storage.recovery.status', {})
      expect(status.pending || status.state === 'capturing' || status.lastGeneration !== null,
        'explicit opt-in schedules automatic backups').toBe(true)
    } finally { await rpc.dispose() }
  }, 120_000)

  it('keeps a manual CLI backup visible across ordinary restarts without scheduling another capture', async () => {
    const scope = await headlessFixture(); scopes.push(scope)
    const owner = scope.owner
    const cli = await runStorageSourceCli(scope.root, scope.socketPath, ['storage', 'backup', 'create'])
    expect(cli.code, cli.stderr).toBe(0)
    const { generationId, manifestHash } = JSON.parse(cli.stdout).result.generation
    const restarted = await scope.restart()
    expect(restarted.owner.processId).not.toBe(owner.processId)
    expect(restarted.owner.runtimeId).toBe(owner.runtimeId)
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
    try {
      const status = await until(async () => (await rpc.call('storage.recovery.status', {})).status,
        value => value.lastGeneration !== null, 'retained manual backup summary')
      expect(status).toMatchObject({ pending: false, lastGeneration: { generationId, manifestHash, verification: 'manifest-only' } })
      const verified = (await rpc.call('storage.backup.inspect', { generationId })).generation
      expect(verified).toMatchObject({ namespace: owner.runtimeId, manifestHash, verification: 'members',
        coverage: expect.arrayContaining([expect.objectContaining({ sourceId: 'core.sessions', kind: 'session-database' })]) })
    } finally { await rpc.dispose() }
  }, 120_000)

  it.each([
    { backup: 'off by default', options: {}, breakDestination: false },
    { backup: 'explicitly disabled and destination unavailable at restart', options: { automaticBackups: false }, breakDestination: true }
  ])('keeps a healthy Agent Session/Run/PID through failed Provider probe and owner restart with backups $backup', async ({ options, breakDestination }) => {
    const scope = await headlessFixture(options); scopes.push(scope)
    const client = await scope.client(), events: AgentMuxClientEvent[] = []
    client.onEvent(event => events.push(event))
    const command = resolve(import.meta.dirname, 'fixtures/fake-codex-cli.mjs')
    const session = await client.createAgent({ providerId: 'codex', executorId: 'codex', workspacePath: scope.root,
      injectAgentMuxGuide: false, createOperationId: 'continuity-create', commandOverride: command,
      env: { AGENTMUX_FAKE_NATIVE_RECORD: '1' } })
    const original = await client.reattachAgent(session.agentSessionId, 0, 'terminal')
    const nativeSession = await until(() => client.agentSession(session.agentSessionId),
      value => Boolean(value.nativeHandle) && value.semanticStatus?.state === 'done', 'original native locator')
    await scope.failProbe()
    await expect(client.probeAgent('codex', command)).rejects.toThrow('fixture Provider probe failed')
    const continuing = client.ensureAgentContinuity({ agentSessionId: session.agentSessionId, expectedRun: session.run,
      operationId: 'live-probe-failed', commandOverride: command, env: {} })
    const continuityOutcome = await continuing.then(value => ({ value }), error => ({ error }))
    expect(continuityOutcome, 'healthy Run remains reattachable through failed Provider probe').toMatchObject({ value: { kind: 'reattachable' } })
    const cloned = client.agentSessions(); cloned[0]!.workspacePath = fixturePath("mutated-projection")
    expect(client.agentSession(session.agentSessionId).workspacePath).toBe(scope.root)

    const recovery = join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'recovery')
    const owner = scope.owner, nativeProcessId = scope.nativeProcessId
    const originalRpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
    try {
      expect((await originalRpc.call('storage.recovery.status', {})).status,
        'original Session writes leave the automatic backup queue disabled').toEqual({ state: 'idle', pending: false, issue: null, lastGeneration: null })
      await expect(lstat(recovery)).rejects.toMatchObject({ code: 'ENOENT' })
      if (breakDestination) {
        const { generation } = await originalRpc.call('storage.backup.create', {})
        const verified = (await originalRpc.call('storage.backup.inspect', { generationId: generation.generationId })).generation
        expect(verified).toMatchObject({ namespace: owner.runtimeId, manifestHash: generation.manifestHash,
          coverage: expect.arrayContaining([expect.objectContaining({ sourceId: 'core.sessions', kind: 'session-database' })]) })
        expect((await originalRpc.call('storage.recovery.status', {})).status).toMatchObject({ pending: false, lastGeneration: generation })
      }
    } finally { await originalRpc.dispose() }

    await scope.stopOwner()
    await until(() => client.sessionObservation(), value => value.state === 'unavailable' && value.hasSnapshot, 'offline Session observation retains the original snapshot')
    expect(client.agentSessions().map(value => value.agentSessionId)).toEqual([session.agentSessionId])
    expect(() => client.agentSession(session.agentSessionId)).toThrow('unverified')
    if (breakDestination) {
      await rename(recovery, recovery + '.retained')
      await writeFile(recovery, 'fixture backup destination is a file', { flag: 'wx', mode: 0o600 })
    }
    const restarted = await scope.restart()
    expect(restarted.owner.runtimeId).toBe(owner.runtimeId)
    expect(restarted.owner.ownerInstanceId).not.toBe(owner.ownerInstanceId)
    expect(restarted.owner.processId).not.toBe(owner.processId)
    expect(scope.nativeProcessId).toBe(nativeProcessId)
    expect(restarted.owner.ctxmux).toEqual(owner.ctxmux)
    await until(() => client.runtimeOwnerIdentity(), value => value?.ownerInstanceId === restarted.owner.ownerInstanceId, 'the exact replacement semantic owner fence')
    await until(() => client.sessionObservation(), value => value.state === 'ready' && value.hasSnapshot, 'the original Session directory reconnects')
    if (breakDestination) {
      const restartedRpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
      try {
        await expect(restartedRpc.call('storage.backup.create', {})).rejects.toMatchObject({ code: 'EEXIST' })
        expect((await restartedRpc.call('storage.recovery.status', {})).status,
          'manual destination failure is visible without scheduling an automatic retry').toMatchObject({ state: 'unavailable', pending: false, issue: 'EEXIST' })
      } finally { await restartedRpc.dispose() }
    }
    const restored = await client.statusAgent(session.agentSessionId)
    expect(restored.session).toMatchObject({ agentSessionId: session.agentSessionId, nativeHandle: nativeSession.nativeHandle, run: session.run })
    expect(restored.run).toMatchObject(session.run)
    expect(restored.run.pid).toBe(original.attachment.run.pid)
    expect(restored.run.state).toBe('running')
    const snapshots = await until(() => events.filter(value => value.type === 'terminal-snapshot'),
      values => values.length > 0, 'original attachment receives its replay snapshot after owner restart')
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]!.run.runId).toBe(session.run.runId)
    await client.submitAgentPrompt({ ...agentPromptCondition(client.agentSession(session.agentSessionId)), agentSessionId: session.agentSessionId,
      operationId: 'same-agent-after-owner-restart', prompt: 'same-agent-after-restart' })
    await until(() => events.flatMap(value => value.type === 'terminal-output' && value.run.runId === session.run.runId ? [value.data] : []).join(''), value => value.includes('same-agent-after-restart'), 'restored same Run input/output')
    await client.stopAgent(session.agentSessionId, session.run)
    if (!breakDestination) await expect(lstat(recovery)).rejects.toMatchObject({ code: 'ENOENT' })
  }, 120_000)
})
