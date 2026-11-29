import { afterEach, describe, expect, it } from 'vitest'
import { headlessFixture, until } from './helpers/headless-runtime-fixture.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import type { AgentMuxClientEvent } from '../src/types.js'

const scopes: Array<Awaited<ReturnType<typeof headlessFixture>>> = []
afterEach(async () => { for (const scope of scopes.splice(0)) await scope.cleanup() })
describe('Headless semantic owner ordinary process continuity', () => {
  it('refreshes the original Hosted native identity after its private daemon restarts without replacing the semantic owner or RPC stream', async () => {
    // This fixture owns a separate daemon and Node probe. No existing user Run is touched.
    const scope = await headlessFixture(); scopes.push(scope)
    const client = await scope.client(), original = client.runtimeOwnerIdentity()!, events: AgentMuxClientEvent[] = []
    const originalNative = client.runtimeIdentity()
    client.onEvent(event => events.push(event))
    // A live reader observes its original Native attachment. Commit its bytes
    // before replacing the private daemon so the reopened cut is verifiable.
    const probe = await client.createTerminal({ createOperationId: 'private-native-observation-probe', workspacePath: scope.root,
      command: process.execPath, args: ['-e', 'process.stdout.write("probe");setInterval(()=>{},1000)'] })
    await until(() => client.listRuns(), values => values.some(value => value.runId === probe.runId && value.latestOutputBytes === 5), 'private Native observation probe ready')
    const cut = await client.attachTerminal(probe.runId, 0, 'raw')
    await until(() => client.observeRunStorage({ runId: probe.runId }),
      value => value.status === 'observed' && (value.storage.persistence?.confirmedByte ?? 0) >= cut.run.latestOutputBytes,
      'the original Native commits the probe output')
    events.length = 0
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
    try {
      await scope.restartNativeDaemon()
      const current = await until(async () => {
        try { return (await rpc.call('runtime.owner.identity', {})).owner } catch { return null }
      }, owner => Boolean(owner?.ctxmux && owner.ctxmux.instanceId !== originalNative.instanceId), 'original semantic owner observes the new private native identity')
      expect(current).toMatchObject({ runtimeId: original.runtimeId, ownerInstanceId: original.ownerInstanceId })
      expect(client.runtimeOwnerIdentity()).toMatchObject({ runtimeId: original.runtimeId, ownerInstanceId: original.ownerInstanceId, availability: 'connected' })
      await until(() => events, values => values.some(event => event.type === 'attachment-state' && event.state === 'unavailable'
        && event.run.runId === probe.runId), 'the original reader observes its loss')
      expect(client.sessionObservation()).toMatchObject({ state: 'ready', hasSnapshot: true })
      expect(client.runtimeIdentity()).toEqual(originalNative)
      const refreshed = await client.refreshRunAttachment({ runId: probe.runId }, cut.run.latestOutputBytes, 'raw')
      expect(refreshed.run).toMatchObject({ runId: probe.runId, latestOutputBytes: cut.run.latestOutputBytes })
      expect(refreshed.run.state).not.toBe('running')
      expect(refreshed.replay).toEqual([])
      expect(refreshed.gap).toBeNull()
      expect(client.runtimeIdentity(), 'the exact Attachment refresh carries the confirmed Native input fence').toEqual(current!.ctxmux)
      const replay = await client.readRunReplay({ runId: probe.runId }, 0, 'raw')
      expect(replay.run.runId).toBe(probe.runId)
      expect(Buffer.concat(replay.replay.map(chunk => Buffer.from(chunk.dataBytes))).toString()).toBe('probe')
      expect(events.filter(event => event.type === 'connection-state')).toEqual([])
      const run = await client.createTerminal({ createOperationId: 'after-native-only-restart', workspacePath: scope.root, command: process.execPath,
        args: ['-e', 'process.stdin.setRawMode(true);process.stdout.write("ready");process.stdin.on("data",b=>process.stdout.write(b));setInterval(()=>{},1000)'] })
      await until(() => client.listRuns(), values => values.some(value => value.runId === run.runId && value.latestOutputBytes === 5), 'new Native Run ready')
      await client.attachTerminal(run.runId, 0, 'raw')
      const status = (await client.listRuns()).find(value => value.runId === run.runId)!
      expect(status.acceptedInputBytes).not.toBeNull()
      await client.writeTerminal({ runId: run.runId }, { ownerInstanceId: client.runtimeIdentity().instanceId,
        operationId: 'new-native-fence-input', expectedByte: status.acceptedInputBytes!, data: 'new-native-owner-input' })
      await until(() => events.filter(event => event.type === 'terminal-output').map(event => event.data).join(''), value => value.includes('new-native-owner-input'), 'the refreshed Native fence admits original new Run input')
      await client.stopTerminal({ runId: run.runId })
    } finally { await rpc.dispose() }
  }, 120_000)
})
