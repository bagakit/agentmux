import { afterEach, expect, it, vi } from 'vitest'
import { createTakeoverOwnerFixture } from './helpers/source-takeover-owner.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
})

it('compiled CLI recovers the original takeover by operation ID without creating or delivering twice', async () => {
  const f = await createTakeoverOwnerFixture(cleanup)
  const command = (args: string[], body?: string) => runCompiledObjectCli(['--endpoint', 'unix:' + f.endpointPath, ...args],
    objectCliEnvironment(f.root), body)
  const operationId = 'original-takeover-cli'
  const source = { hostId: 'local', agentSessionId: f.source.agentSessionId, expectedRun: f.source.run,
    expectedRuntimeId: f.owner.runtimeId, organization: null }
  const args = ['agent', 'open', '--executor', 'codex', '--takeover-source', '-', '--operation-id', operationId,
    '--space', f.b.spaceId, '--zone', f.b.zoneId, '--new-tab']
  const opened = await command(args, JSON.stringify(source))
  expect(opened.code, opened.stderr + opened.stdout).toBe(0)
  const { result } = JSON.parse(opened.stdout)
  expect(result).toMatchObject({ outcome: 'opened', operationId,
    agent: { createOperationId: operationId, initialPrompt: 'confirmed', takeover: { source: { agentSessionId: f.source.agentSessionId } } } })
  const { agentSessionId, runId } = result.agent
  expect(agentSessionId).not.toBe(f.source.agentSessionId)
  expect((await f.client.readAgentSession(agentSessionId))?.run.runId).toBe(runId)
  const sent = f.submit.mock.calls.length, before = await f.spatial.read()

  const observed = await command(['space', 'inspect', '--operation-id', operationId])
  expect(observed.code, observed.stderr + observed.stdout).toBe(0)
  expect(JSON.parse(observed.stdout).result.request.report).toMatchObject({ operationId, to: result.to,
    agent: { agentSessionId, runId, createOperationId: operationId, takeover: result.agent.takeover } })
  expect(await f.spatial.read()).toEqual(before)

  const repeated = await command(args, JSON.stringify(source))
  expect(repeated.code, repeated.stderr + repeated.stdout).toBe(0)
  expect(JSON.parse(repeated.stdout).result).toMatchObject({ operationId, agent: { agentSessionId, runId } })
  const changed = await command(args, JSON.stringify({ ...source, closeOperationId: 'late-stop' }))
  expect(changed.code).toBe(1)
  expect(JSON.parse(changed.stderr)).toMatchObject({ operationId, error: { code: 'SPACE_REQUEST_CONFLICT' } })
  expect(f.started).toHaveLength(1)
  expect(f.submit).toHaveBeenCalledTimes(sent)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
  expect((await f.spatial.read())!.graph.resources['region:original-region']).toMatchObject({ draft: 'Keep the unsent original.' })
}, 30_000)
