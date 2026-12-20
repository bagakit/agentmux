import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { DurableAgentMuxMessageQueue } from '../../../packages/core/src/agent-global-message-queue.js'
import type { AgentMuxRpcParams } from '../../../packages/core/src/public-rpc.js'
import type { MountedSpawnReceipt } from '../../../packages/core/src/mounted-spawn-contract.js'
import { spawnOwnerFixture } from '../../../packages/core/test/helpers/a2a-spawn-owner.js'
import type { CliResult } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { mountedAgentCleanup, mountedAgentOwner, mountedAgentPair } from './helpers/mounted-agent-pair'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const cleanup = mountedAgentCleanup()
const executorId = 'private-executor'
const prompt = '  exact first task\n在原目录核对  '
type Invocation = AgentMuxRpcParams<'runtime.invoke'>['invocation']

async function fixture() {
  const sender = await mountedAgentOwner(cleanup, 'source-core')
  const receiver = await spawnOwnerFixture(cleanup, true)
  const authority = await receiver.client.agentCreationAuthority()
  const { runtimeId } = authority
  const spaceId = 'mounted-project', zoneId = 'worktree', workspaceId = 'worktree-workspace', tabId = 'original-tab'
  // Neither the project root nor the visible Agent's cwd selects the new Zone.
  const directoryPath = join(receiver.root, 'target-zone')
  await mkdir(directoryPath)
  const before = await receiver.spatial.read()
  await receiver.spatial.commit({ expectedRevision: before!.revision, graph: {
    ...before!.graph,
    spaces: [{ spaceId, hostId: 'local', directoryPath: receiver.root, projectId: null, name: 'Project', kind: 'folder' }],
    zones: [{ zoneId: 'home', hostId: 'local', workspaceId: 'home-workspace', directoryPath: receiver.root, branch: null, kind: 'home' },
      { zoneId, hostId: 'local', workspaceId, directoryPath, branch: 'topic', kind: 'worktree' }],
    bindings: [{ spaceId, zoneId: 'home' }, { spaceId, zoneId }],
    tabs: [{ tabId, workspaceId, zoneId, name: null, regionIds: ['anchor'] }],
    regions: [{ kind: 'agent', tabId, regionId: 'anchor', agentSessionId: 'unrelated', runId: 'run-unrelated',
      execution: { hostId: 'local', runtimeId, cwd: receiver.root } }]
  } })
  const layout = await receiver.spatial.readForLayout()
  const original = await receiver.store.readMetadata('unrelated')
  const invocations: Invocation[] = []
  let loseReply = false
  const { remote, cli, region, calls, snapshot } = await mountedAgentPair(cleanup, sender, receiver, receiver.spatial,
    { workspaceId, reference: { runtimeId, spaceId }, zoneId }, {
      before(method, params) {
        if (method === 'runtime.invoke') invocations.push((params as AgentMuxRpcParams<'runtime.invoke'>).invocation)
      },
      after(method, params) {
        if (loseReply && method === 'runtime.invoke' &&
            (params as AgentMuxRpcParams<'runtime.invoke'>).invocation.method === 'createHostAgentWithDelivery') {
          loseReply = false
          throw Error('Lost mounted creation ACK after original commit')
        }
      }
    })
  const trust = (method: 'settings.hosts.trust-source' | 'settings.hosts.trust-message-source') =>
    remote.callRpc(method, { hostId: 'local', input: { sourceRuntimeId: sender.authority.runtimeId,
      publicKey: sender.authority.publicKey, targetRuntimeId: runtimeId, targetKeyFingerprint: authority.fingerprint } },
    { transport: 'unix', principal: { kind: 'user', id: 'fixture-owner' } })
  const create = (op: string, text?: string, runtime = runtimeId, target = region) =>
    cli(['spawn', 'mounted', '--region', target, '--runtime', runtime, '--executor', executorId,
      '--operation-id', op, ...(text === undefined ? [] : ['--prompt', text])])
  const inspect = (op: string) =>
    cli(['spawn', 'mounted', 'inspect', '--region', region, '--runtime', runtimeId, '--operation-id', op], true)
  const assertUndisturbed = async () => {
    expect(await receiver.spatial.readForLayout()).toEqual(layout)
    expect(await receiver.store.readMetadata('unrelated')).toEqual(original)
    expect(receiver.inner.kernel.stop).not.toHaveBeenCalled()
    expect(receiver.inner.kernel.input).not.toHaveBeenCalled()
    expect(receiver.rawInput).not.toHaveBeenCalled()
    expect(calls).not.toContain('space.apply')
    expect(calls).not.toContain('agent.open')
  }
  const creator = { agentSessionId: sender.credentials.agentSessionId, run: { runId: 'run-sender' },
    owner: { kind: 'runtime', runtimeId: sender.authority.runtimeId } }
  return { receiver, sender, creator, runtimeId, directoryPath, create, inspect, trust, invocations, region,
    snapshot, assertUndisturbed, loseReply: () => { loseReply = true } }
}

function receipt(reply: CliResult): MountedSpawnReceipt {
  expect(reply.code, reply.stderr).toBe(0)
  return JSON.parse(reply.stdout).result
}

function rejection(reply: CliResult): string {
  expect(reply.code, reply.stdout).toBe(1)
  return JSON.parse(reply.stderr).error.code
}

it('creates only the signed child in the mounted Zone and preserves its original prompt and creator', async () => {
  const f = await fixture()
  await f.trust('settings.hosts.trust-source')
  const operationId = 'mounted-new-child'
  const created = receipt(await f.create(operationId, prompt))
  expect(created).toMatchObject({ operationId, runtimeId: f.runtimeId, state: 'created', executorId,
    createdBy: f.creator, initialPrompt: 'confirmed', runId: 'child-run-1' })
  expect(f.invocations.map(input => input.method)).toEqual(['agentCreationAuthority', 'listHostExecutors',
    'resolveAgentCreationSessionId', 'readAgentInputEpoch', 'createHostAgentWithDelivery'])
  expect(await f.sender.store.readMetadata(created.agentSessionId)).toBeNull()
  expect(await f.receiver.store.loadCreationSessionId(created.createOperationId)).toBe(created.agentSessionId)
  const child = await f.receiver.store.readMetadata(created.agentSessionId)
  expect(child).toMatchObject({ agentSessionId: created.agentSessionId, hostId: 'local', workspacePath: f.directoryPath,
    executorId, run: { runId: created.runId }, creation: { createOperationId: created.createOperationId,
      createdBy: f.creator, executorRevision: created.executorRevision, initialMessageOrigin: {
        source: { runtimeId: f.sender.authority.runtimeId, agentSessionId: 'sender', runId: 'run-sender' },
        verifiedBy: { runtimeId: f.sender.authority.runtimeId, keyFingerprint: f.sender.authority.fingerprint },
        delegatedBy: { targetRuntimeId: f.runtimeId }
      } } })
  expect(f.receiver.start.mock.calls[0]![0].cwd).toBe(f.directoryPath)
  expect(f.receiver.launches[0]!.args.join('\n')).toContain(prompt)
  expect(f.invocations.filter(input => input.method === 'createHostAgentWithDelivery')).toEqual([{
    method: 'createHostAgentWithDelivery', args: [expect.objectContaining({
      agentSessionId: created.agentSessionId, createOperationId: created.createOperationId, executorId,
      workspacePath: f.directoryPath, prompt, initialMessageAdmission: expect.objectContaining({
        source: { runtimeId: f.sender.authority.runtimeId, agentSessionId: 'sender', runId: 'run-sender' },
        target: expect.objectContaining({ runtimeId: f.runtimeId }), signature: expect.any(String)
      })
    })]
  }])
  expect(receipt(await f.create(operationId, prompt))).toEqual(created)
  expect(rejection(await f.create(operationId, 'a different task'))).toBe('AGENT_CREATION_OPERATION_CONFLICT')
  expect(receipt(await f.inspect(operationId))).toEqual(created)
  const inbox = new DurableAgentMuxMessageQueue(f.receiver.client.agentMessageQueuePath())
  expect((await inbox.listAfter()).map(item => item.envelope)).toMatchObject([{
    operationId: created.createOperationId, recipientSessionId: created.agentSessionId, senderSessionId: 'sender',
    senderRunId: 'run-sender', body: prompt
  }])
  expect(f.receiver.start).toHaveBeenCalledOnce()
  await f.assertUndisturbed()
}, 30000)

it('requires independent creation trust even after message trust and refuses a different or stale target', async () => {
  const f = await fixture()
  await f.trust('settings.hosts.trust-message-source')
  expect(rejection(await f.create('untrusted', prompt))).toBe('AGENT_CREATION_SOURCE_UNTRUSTED')
  expect(f.receiver.start).not.toHaveBeenCalled()
  await f.trust('settings.hosts.trust-source')
  const before = f.invocations.length
  expect(rejection(await f.create('wrong-runtime', prompt, 'other-core'))).toBe('RUNTIME_OWNER_MISMATCH')
  expect(rejection(await f.create('unmounted', prompt, f.runtimeId, f.region + '-unknown'))).toBe('MESSAGE_RECIPIENT_MISMATCH')
  f.snapshot.source.ownerInstanceId = 'previous-owner'
  expect(rejection(await f.create('stale-view', prompt))).toBe('MESSAGE_RECIPIENT_MISMATCH')
  expect(f.invocations.slice(before).map(input => input.method)).not.toContain('createHostAgentWithDelivery')
  expect(f.receiver.start).not.toHaveBeenCalled()
  await f.assertUndisturbed()
}, 30000)

it('recovers a lost create receipt using read-only inspection and never starts a second Run', async () => {
  const f = await fixture()
  await f.trust('settings.hosts.trust-source')
  const operationId = 'lost-created-child'
  expect(rejection(await f.inspect(operationId))).toBe('AGENT_CREATION_UNKNOWN')
  expect(f.invocations.map(input => input.method)).toEqual(['agentCreationAuthority', 'inspectAgentCreation'])
  expect(f.receiver.start).not.toHaveBeenCalled()
  f.loseReply()
  const lost = await f.create(operationId)
  expect(lost.code, lost.stdout).toBe(1)
  expect(lost.stderr).toContain('Lost mounted creation ACK')
  expect(f.receiver.start).toHaveBeenCalledOnce()
  const before = f.invocations.length
  const recovered = receipt(await f.inspect(operationId))
  expect(recovered).toMatchObject({ runtimeId: f.runtimeId, operationId, executorId, state: 'created',
    runId: 'child-run-1', initialPrompt: 'not-requested', createdBy: f.creator })
  expect(f.invocations.slice(before).map(input => input.method)).toEqual(['agentCreationAuthority', 'inspectAgentCreation'])
  expect(receipt(await f.create(operationId))).toEqual(recovered)
  expect(f.receiver.start).toHaveBeenCalledOnce()
  await f.assertUndisturbed()
}, 30000)
