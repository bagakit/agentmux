// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { realpath } from 'node:fs/promises'
import { headlessFixture, until } from '../../../packages/core/test/helpers/headless-runtime-fixture'
import { AgentMuxSpatialStateStore } from '../../../packages/core/src/spatial-state'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { mintObjectId } from '@agentmux/core/object-id'
import { spaceMountTransport } from './helpers/space-mount-fixture'
import { composerConfig } from './helpers/composer-dom-fixture'
import { spaceMemberTerminalSource } from '../src/renderer/src/lib/space-member-terminal'

const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  const failures: unknown[] = []
  for (const release of cleanup.splice(0).reverse()) {
    try { await release() } catch (cause) { failures.push(cause) }
  }
  vi.unstubAllEnvs()
  if (failures.length) throw new AggregateError(failures, 'Private project Terminal cleanup failed')
})

it('the original project PTY accepts input and preserves its bytes and placement across owner replacement', async () => {
  vi.stubEnv('AGENTMUX_TEST_HEADLESS_SOURCE', '1')
  const scope = await headlessFixture({ ownerEntry: join(import.meta.dirname, 'helpers/project-terminal-owner.mjs') })
  cleanup.push(() => scope.cleanup())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
  cleanup.push(() => rpc.dispose())
  const hostId = 'original-device'
  let losePlacement = true
  const transport = spaceMountTransport(cleanup, [{ id: hostId, carrier: {
    forwardRpc: async (method, params, context, fence) => {
      if (method === 'space.apply' && losePlacement) {
        losePlacement = false
        throw Error('Lost connection after Shell creation')
      }
      return await rpc.call(method, params, { ...context, ...(fence ? { runtimeFence: fence } : {}) })
    }, subscribeRpc: rpc.subscribe.bind(rpc)
  } }], composerConfig)
  const spatial = new AgentMuxSpatialStateStore(join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'project.json'))
  const graph = (await spatial.read())!.graph
  const zone = graph.zones[0]!
  const reference = { runtimeId: scope.owner.runtimeId, spaceId: graph.spaces[0]!.spaceId }
  const position = { reference, zoneId: zone.zoneId, workspaceId: zone.workspaceId, tabId: mintObjectId(), regionId: mintObjectId() }
  const intent = { ...position, hostId, workspacePath: zone.directoryPath!, operationId: mintObjectId() }
  await expect(transport.api.call('projectTerminal', intent)).rejects.toThrow('Lost connection')
  const client = await scope.client()
  const original = await client.inspectTerminalCreation({ hostId: 'local', operationId: intent.operationId })
  const runId = original.admission?.run?.runId
  expect(runId).toBeTruthy()
  // End only this private test Shell before the fixture retires its isolated home.
  cleanup.push(async () => { await (await scope.client()).stopTerminal({ runId: runId! }) })
  await scope.restart()
  const receipt = await transport.api.call('projectTerminal', intent)
  expect(receipt.runId).toEqual(runId)
  const member = { hostId, target: { kind: 'terminal' as const, ...position, runId: receipt.runId } }
  const expected = await realpath(scope.env.HOME!)
  for (const attempt of ['initial', 'renewed']) {
    const live: Uint8Array[] = []
    const surface = await transport.api.member(member, message => {
      if (message.type !== 'runtime' || message.event.type !== 'core') return
      const { event } = message.event
      if (event.type === 'terminal-output' && event.run.runId === runId) live.push(event.dataBytes)
    })
    try {
      const reader = spaceMemberTerminalSource(surface, member.target, () => () => {}).sessions
      const session = await surface.call('read', {})
      expect(session.control).toMatchObject({ kind: 'terminal', runId: receipt.runId })
      const view = await reader.attach(session.control, 0)
      const command = "printf 'terminal-%s-response\\n' " + attempt + "; pwd -P\r"
      await reader.write(session.control, command, 'user')
      const output = await until(async () =>
        Buffer.concat((await reader.replay(view.attachmentId, 0)).replay.map(r => Buffer.from(r.dataBytes))).toString(),
      value => value.includes('terminal-' + attempt + '-response') && value.includes(expected), 'same working directory and live Shell output')
      expect(output).toContain('terminal-initial-response')
      await vi.waitFor(() => expect(Buffer.concat(live).toString()).toContain('terminal-' + attempt + '-response'))
      await reader.detach(view.attachmentId)
      await expect(reader.replay(view.attachmentId, 0)).rejects.toThrow('no longer attached')
    } finally { await surface.dispose() }
    if (attempt === 'initial') {
      const owner = scope.owner
      await scope.restart()
      expect(scope.owner.processId).not.toEqual(owner.processId)
      expect(scope.owner.runtimeId).toEqual(owner.runtimeId)
      expect(await transport.api.call('projectTerminal', intent)).toEqual(receipt)
    }
  }
})
