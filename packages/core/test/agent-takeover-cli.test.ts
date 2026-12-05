import { afterEach, expect, it, vi } from 'vitest'
import { createTakeoverOwnerFixture } from './helpers/source-takeover-owner.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { getAmuxProtocolTemplate } from '../src/amux-protocol.js'
import type { AgentMuxStoredAgentSession } from '../src/types.js'

const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
})

async function takeover(operationId: string) {
  const f = await createTakeoverOwnerFixture(cleanup)
  const command = (args: string[], body?: string) => runCompiledObjectCli(['--endpoint', 'unix:' + f.endpointPath, ...args],
    objectCliEnvironment(f.root), body)
  const source = { hostId: 'local', agentSessionId: f.source.agentSessionId, expectedRun: f.source.run,
    expectedRuntimeId: f.owner.runtimeId, organization: null }
  const args = ['agent', 'open', '--executor', 'codex', '--takeover-source', '-', '--operation-id', operationId,
    '--space', f.b.spaceId, '--zone', f.b.zoneId, '--new-tab']
  return { f, operationId, source,
    open: (input: typeof source & { closeOperationId?: string }) => command(args, JSON.stringify(input)),
    inspect: () => command(['space', 'inspect', '--operation-id', operationId]) }
}

it('compiled CLI recovers the original takeover by operation ID without creating or delivering twice', async () => {
  const { f, operationId, source, open, inspect } = await takeover('original-takeover-cli')
  const opened = await open(source)
  expect(opened.code, opened.stderr + opened.stdout).toBe(0)
  const { result } = JSON.parse(opened.stdout)
  expect(result).toMatchObject({ outcome: 'opened', operationId,
    agent: { createOperationId: operationId, initialPrompt: 'confirmed', takeover: { source: { agentSessionId: f.source.agentSessionId } } } })
  const { agentSessionId, runId } = result.agent
  expect(agentSessionId).not.toBe(f.source.agentSessionId)
  expect((await f.client.readAgentSession(agentSessionId))?.run.runId).toBe(runId)
  expect(f.started).toHaveLength(1)
  expect(f.started[0].args).toContainEqual(expect.stringContaining(getAmuxProtocolTemplate('agent-source', 'takeover')))
  const before = await f.spatial.read()

  const observed = await inspect()
  expect(observed.code, observed.stderr + observed.stdout).toBe(0)
  expect(JSON.parse(observed.stdout).result.request.report).toMatchObject({ operationId, to: result.to,
    agent: { agentSessionId, runId, createOperationId: operationId, takeover: result.agent.takeover } })
  expect(await f.spatial.read()).toEqual(before)

  const repeated = await open(source)
  expect(repeated.code, repeated.stderr + repeated.stdout).toBe(0)
  expect(JSON.parse(repeated.stdout).result).toMatchObject({ operationId, agent: { agentSessionId, runId } })
  const changed = await open({ ...source, closeOperationId: 'late-stop' })
  expect(changed.code).toBe(1)
  expect(JSON.parse(changed.stderr)).toMatchObject({ operationId, error: { code: 'SPACE_REQUEST_CONFLICT' } })
  expect(f.started).toHaveLength(1)
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
  expect((await f.spatial.read())!.graph.resources['region:original-region']).toMatchObject({ draft: 'Keep the unsent original.' })
}, 30_000)

it('compiled CLI retains a partial handoff until the original request explicitly continues after confirmation', async () => {
  const { f, operationId, source, open, inspect } = await takeover('await-handoff')
  const input = { ...source, closeOperationId: 'after-handoff' }
  const stop = vi.spyOn(f.client, 'stopAgent')
  const pending = await open(input)
  expect(pending.code, pending.stderr + pending.stdout).toBe(1)
  const { result } = JSON.parse(pending.stdout)
  expect(result).toMatchObject({ outcome: 'partial', operationId, issues: [{ code: 'TAKEOVER_HANDOFF_UNCONFIRMED' }],
    agent: { initialPrompt: 'confirmed', takeoverRecipient: { initialInput: 'launch-carried', handoff: 'unconfirmed' } } })
  expect(result.sourceStop).toBeUndefined()
  expect(stop).not.toHaveBeenCalled()
  const { agentSessionId, runId, createdRun } = result.agent
  expect(createdRun).toEqual({ runId })
  // The private Runtime fixture supplies only the delayed Provider identity. Core determines readiness.
  await f.inner.registry.update(agentSessionId, createdRun, (value: AgentMuxStoredAgentSession) => ({ ...value,
    nativeHandle: { kind: 'provider', providerId: value.providerId, sessionId: 'late-native' } }))
  const before = await f.spatial.read()
  const read = await inspect()
  expect(read.code, read.stderr + read.stdout).toBe(1)
  const report = JSON.parse(read.stdout).result.request.report
  expect(report).toMatchObject({ outcome: 'partial', operationId, issues: [{ code: 'TAKEOVER_SOURCE_ACTION_PENDING' }],
    agent: { agentSessionId, runId, takeoverRecipient: { handoff: 'confirmed' } } })
  expect(report.sourceStop).toBeUndefined()
  expect(stop).not.toHaveBeenCalled()
  expect(await f.client.readAgentSession(source.agentSessionId)).toEqual(f.source)
  expect(await f.spatial.read()).toEqual(before)

  const continued = await open(input)
  expect(continued.code, continued.stderr + continued.stdout).toBe(0)
  expect(JSON.parse(continued.stdout).result).toMatchObject({ outcome: 'opened', operationId, agent: { agentSessionId, runId },
    sourceStop: { agentSessionId: source.agentSessionId, operationId: input.closeOperationId, expectedRun: source.expectedRun } })
  expect(stop).toHaveBeenCalledOnce()
  expect(f.started).toHaveLength(1)
  expect(f.submit).not.toHaveBeenCalled()
}, 30_000)

it('the compiled CLI delivers to a named existing Agent, then inspects that same input without creating a Session', async () => {
  const f = await createTakeoverOwnerFixture(cleanup, { postLaunch: true })
  const other = (await f.client.readAgentSession('neighbor'))!
  const pinned = { hostId: 'local', expectedRuntimeId: f.owner.runtimeId }
  const input = {
    operationId: 'existing-cli',
    source: { ...pinned, organization: null, agentSessionId: f.source.agentSessionId, expectedRun: f.source.run },
    recipient: { ...pinned, agentSessionId: other.agentSessionId, expectedRun: other.run }
  }
  const invoke = (inspect = false) =>
    runCompiledObjectCli(
      ['--endpoint', 'unix:' + f.endpointPath, 'agent', 'takeover', 'deliver', ...(inspect ? ['inspect'] : []), '--input', '-'],
      objectCliEnvironment(f.root),
      JSON.stringify(input)
    )
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  const sent = await invoke()
  expect(sent.code, sent.stderr + sent.stdout).toBe(0)
  expect(JSON.parse(sent.stdout).result).toMatchObject({
    ...input,
    inputKey: { agentSessionId: other.agentSessionId, submissionId: input.operationId }
  })
  await vi.waitFor(
    async () => {
      expect((await f.rpc.call('agent.takeover.deliver.inspect', input)).handoff).toBe('confirmed')
    },
    { timeout: 8000, interval: 60 }
  )
  const observed = await invoke(true)
  expect(observed.code, observed.stderr + observed.stdout).toBe(0)
  expect(JSON.parse(observed.stdout)).toMatchObject({ operation: 'agent.takeover.deliver.inspect', result: { ...input, handoff: 'confirmed' } })
  expect(submit).toHaveBeenCalledOnce()
  expect(f.started).toEqual([])
}, 30000)
