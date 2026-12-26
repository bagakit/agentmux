import { readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { MountedTerminalRecord } from '../../../packages/core/src/mounted-terminal-contract.js'
import { MountedTerminalOwner } from '../../../packages/core/src/mounted-terminal.js'
import { spawnOwnerFixture } from '../../../packages/core/test/helpers/a2a-spawn-owner.js'
import { objectCliEnvironment, runCompiledObjectCli, type CliResult } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { mountedAgentCleanup, mountedAgentOwner, mountedAgentPair } from './helpers/mounted-agent-pair'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const cleanup = mountedAgentCleanup()

function receipt(reply: CliResult): MountedTerminalRecord {
  expect(reply.code, reply.stderr).toBe(0)
  return JSON.parse(reply.stdout).result
}
function denied(reply: CliResult) {
  expect(reply.code, reply.stdout).toBe(1)
  return JSON.parse(reply.stderr).error.code
}

async function fixture() {
  const sender = await mountedAgentOwner(cleanup, 'sending-runtime')
  const receiver = await spawnOwnerFixture(cleanup, true)
  const { runtimeId } = await receiver.client.agentCreationAuthority()
  const spaceId = 'project', zoneId = 'home', workspaceId = 'workspace', tabId = 'original-tab'
  const directoryPath = receiver.root
  const before = (await receiver.spatial.read())!
  await receiver.spatial.commit({ expectedRevision: before.revision, graph: {
    ...before.graph, spaces: [{ spaceId, hostId: 'local', directoryPath, projectId: null, name: 'Project', kind: 'folder' }],
    zones: [{ zoneId, hostId: 'local', workspaceId, directoryPath, branch: null, kind: 'home' }],
    bindings: [{ spaceId, zoneId }],
    tabs: [{ tabId, workspaceId, zoneId, name: null, regionIds: ['anchor'] }],
    regions: [{ kind: 'terminal', tabId, regionId: 'anchor', agentSessionId: null, runId: 'existing-shell',
      execution: { hostId: 'local', runtimeId, cwd: directoryPath } }]
  } })
  let losePlacement = false
  const pair = await mountedAgentPair(cleanup, sender, receiver, receiver.spatial,
    { workspaceId, reference: { runtimeId, spaceId }, zoneId }, { terminalRequests: true,
      after(method) {
        if (method === 'space.apply' && losePlacement) throw Error('Placement confirmation lost')
      } })
  const operationId = 'interactive-request'
  const request = { operationId, regionId: pair.region, expectedRuntimeId: runtimeId, program: 'cursor-agent' }
  const cli = (agent: boolean, args: string[], viaHost = false) => runCompiledObjectCli([
    ...(viaHost ? ['--endpoint', 'unix://' + pair.host.path] : []), 'terminal', 'mounted', ...args, '--operation-id', operationId],
    objectCliEnvironment(sender.root, { NODE_NO_WARNINGS: '1', ...(agent ? { AGENTMUX_AGENT_SESSION_ID: sender.credentials.agentSessionId,
      AGENTMUX_AGENT_CAPABILITY: sender.capability } : {}) }))
  const propose = (program = request.program, agent = true, viaHost = false) => cli(agent,
    ['request', '--region', pair.region, '--runtime', runtimeId, '--program', program], viaHost)
  const review = (digest: string, decision = 'approve', agent = false) =>
    cli(agent, ['review', '--request-digest', digest, '--decision', decision])
  return { ...pair, propose, review, request, sender, receiver, directoryPath, cli, losePlacement() { losePlacement = true } }
}

it('requires independent local review, opens only a new project program, and consumes the decision once', async () => {
  const f = await fixture()
  const pending = receipt(await f.propose(undefined, true, true))
  expect(pending).toMatchObject({ state: 'pending', request: f.request, requester: { runtimeId: 'sending-runtime',
    agentSessionId: 'sender', runId: 'run-sender' }, target: { workspacePath: f.directoryPath, regionId: 'anchor', runId: 'existing-shell' } })
  expect(receipt(await f.cli(false, ['inspect']))).toEqual(pending)
  expect(denied(await f.review(pending.requestDigest, 'approve', true))).toBe('CONTROL_PERMISSION_DENIED')
  expect(denied(await f.review('0'.repeat(64)))).toBe('CONFIG_CONFLICT')
  expect(denied(await f.propose('editor'))).toBe('CONFIG_CONFLICT')
  expect(f.receiver.start.mock.calls).toHaveLength(0)
  const outcomes = await Promise.all([f.review(pending.requestDigest), f.review(pending.requestDigest)])
  expect(outcomes.map(o => receipt(o).state)).toContain('started')
  expect(f.receiver.start.mock.calls).toHaveLength(1)
  const [launch] = f.receiver.start.mock.calls[0]!
  expect(launch.cwd).toBe(f.directoryPath)
  expect(launch.args.slice(launch.args.indexOf('--'))).toEqual(['--', f.request.program])
  const started = receipt(await f.cli(true, ['inspect']))
  expect(started).toMatchObject({ state: 'started', runId: 'child-run-1', programReadiness: 'unknown' })
  expect(receipt(await f.propose())).toEqual(started)
  const graph = (await f.receiver.spatial.read())!.graph
  expect(graph.regions).toContainEqual(expect.objectContaining({ regionId: started.terminal.regionId,
    creationOperationId: started.terminal.createOperationId, runId: 'child-run-1' }))
  expect(graph.regions).toContainEqual(expect.objectContaining({ regionId: 'anchor', runId: 'existing-shell' }))
  expect(f.receiver.rawInput).not.toHaveBeenCalled()
  expect(f.receiver.inner.kernel.stop).not.toHaveBeenCalled()
  expect(f.calls.filter(m => m === 'space.apply')).toHaveLength(1)
})

it('refuses wrong actors, changed bindings, argument injection and attempts to reverse a rejection', async () => {
  const f = await fixture()
  expect(denied(await f.propose(undefined, false))).toBe('CONTROL_PERMISSION_DENIED')
  expect(denied(await f.propose('editor --flag'))).toBe('INVALID_CONTROL_REQUEST')
  const pending = receipt(await f.propose())
  const { revision, graph } = (await f.receiver.spatial.read())!
  await f.receiver.spatial.commit({ expectedRevision: revision, graph: { ...graph,
    regions: graph.regions.map(row => ({ ...row, runId: 'replacement' })) } })
  expect(denied(await f.review(pending.requestDigest))).toBe('MESSAGE_RECIPIENT_MISMATCH')
  expect(receipt(await f.cli(true, ['inspect']))).toEqual(pending)
  const rejected = receipt(await f.review(pending.requestDigest, 'reject'))
  expect(rejected.state).toBe('rejected')
  expect(denied(await f.review(pending.requestDigest))).toBe('CONFIG_CONFLICT')
  expect(receipt(await f.cli(true, ['inspect']))).toEqual(rejected)
  expect(f.receiver.start.mock.calls).toHaveLength(0)
})

it('keeps a consumed operation across owner replacement and refuses disclosure to another Run', async () => {
  const f = await fixture()
  const pending = receipt(await f.propose())
  const failed = vi.fn(async () => { throw Error('No delivery evidence') })
  const owner = () => new MountedTerminalOwner(join(f.sender.root, 'terminal-requests'), failed, async () => undefined)
  const { requester, requestDigest, request: { operationId } } = pending
  const user = { runtimeId: requester.runtimeId }
  const check = async () => {}
  const decision = { operationId, requestDigest, decision: 'approve' } as const
  const outcome = await owner().handle(f.port, decision, user, check)
  expect(outcome).toMatchObject({ state: 'unconfirmed', errorCode: 'TERMINAL_LAUNCH_UNCONFIRMED' })
  expect(await owner().handle(f.port, decision, user, check)).toEqual(outcome)
  expect(failed).toHaveBeenCalledTimes(1)
  for (const actor of [{ runtimeId: 'different-core' }, { ...user, requester: { ...requester, runId: 'new-run' } }])
    await expect(owner().handle(f.port, { operationId }, actor, check)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
})

it('recovers a lost placement acknowledgement through inspection without another launch', async () => {
  const f = await fixture()
  const pending = receipt(await f.propose())
  f.losePlacement()
  expect(receipt(await f.review(pending.requestDigest)).state).toBe('unconfirmed')
  const confirmed = receipt(await f.cli(true, ['inspect']))
  expect(confirmed).toMatchObject({ state: 'started', runId: 'child-run-1', programReadiness: 'unknown' })
  expect(receipt(await f.review(pending.requestDigest))).toEqual(confirmed)
  expect(f.receiver.start.mock.calls).toHaveLength(1)
  expect(f.calls.filter(m => m === 'space.apply')).toHaveLength(1)
})

it('keeps one request and decision across repeated lookups without revisiting the mounted project', async () => {
  const f = await fixture()
  const pending = receipt(await f.propose())
  const directory = join(f.sender.root, 'terminal-requests')
  const [key] = await readdir(directory)
  const refused = receipt(await f.review(pending.requestDigest, 'reject'))
  const calls = f.calls.length
  const owner = new MountedTerminalOwner(directory, async () => { throw Error('Unexpected launch') }, async () => undefined)
  const { requester, request } = pending
  const actor = { requester, runtimeId: requester.runtimeId }
  const current = vi.fn(async () => {})
  for (const size of [0, 32]) {
    for (let i = 0; i < size; i++) await writeFile(join(directory, String(i).padStart(64, '0')), 'unrelated')
    for (let i = 0; i < 4; i++) {
      expect(await owner.handle(f.port, request, actor, current)).toEqual(refused)
      expect(await owner.handle(f.port, { operationId: request.operationId }, actor, current)).toEqual(refused)
    }
    const entries = await readdir(directory)
    expect(entries).toHaveLength(size + 2)
    expect(entries).toEqual(expect.arrayContaining([key, key + '.decision']))
    expect(f.calls).toHaveLength(calls)
  }
  expect(current).toHaveBeenCalledTimes(16)
  expect(f.reads).toHaveBeenCalledTimes(1)
  expect(f.receiver.start.mock.calls).toHaveLength(0)
})
