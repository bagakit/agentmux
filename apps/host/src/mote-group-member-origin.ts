import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  AgentMuxError, durableWriteFile, groupRoutedInputDigest, linkedMoteGroupMemberId, moteGroupLinkedThreadIdentity,
  type AgentMuxHeadlessRuntime, type AgentMuxRpcCallContext, type AgentInputSubmissionReceipt, type HostRouteIdentity,
  type MoteGroupMemberOriginParams, type MoteGroupMemberOriginResult, type MoteGroupMemberPin
} from '@agentmux/core'
import type { MoteChatPreparedLaunch } from '@agentmux/connectors'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import type { HostMoteChatAgents } from './mote-chat-agents.js'
import { groupStableId } from './mote-group-store.js'
import { routedGroupDiscussionState } from './mote-group-discussion-receipt.js'
import { homeZoneId } from './mote-model.js'
import { readMoteResourceConfiguration } from './mote-resources.js'
import { SCRATCH_WORKSPACE_ID } from './mote-topic-model.js'

function publicReceipt(receipt: AgentInputSubmissionReceipt | null): AgentInputSubmissionReceipt | null {
  if (!receipt) return null
  const { key, ref, persistence, status, observation, continuation, control: { at, state } } = receipt
  return { key, ref, persistence, status, observation, admission: null, control: { ref, at, state },
    ...(continuation === undefined ? {} : { continuation }) }
}

type MemberSource = { groupAuthority: HostRouteIdentity; member: MoteGroupMemberPin }

/** The original Base owns the private launch and Core input journal. Public Group history stays on its owner. */
export function createMoteGroupMemberOrigin(options: {
  configurationPath: string
  launchDirectory: string
  agents: HostMoteChatAgents
  runtime(): Pick<AgentMuxHeadlessRuntime, 'ownerIdentity' | 'client'>
}) {
  type Launch = { source?: MemberSource; target: MotePreferencesTarget; prepared: MoteChatPreparedLaunch }
  const preparedInFlight = new Map<string, Promise<MoteGroupMemberOriginResult>>()

  async function target(reference: MoteGroupMemberPin['mote']): Promise<MotePreferencesTarget> {
    const { workspace } = await readMoteResourceConfiguration(options.configurationPath, { workspaceId: SCRATCH_WORKSPACE_ID })
    if (!workspace || workspace.hostId !== 'local') throw new AgentMuxError('This Mote does not belong to the original Base workspace.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
    return { spaceId: reference.spaceId, zoneId: homeZoneId(reference.spaceId), expectedResource: { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path } }
  }

  async function readLaunch(agentSessionId: string): Promise<Launch | null> {
    try { return JSON.parse(await readFile(join(options.launchDirectory, agentSessionId + '.json'), 'utf8')) as Launch }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  async function call(input: MoteGroupMemberOriginParams, context: AgentMuxRpcCallContext,
    groupAuthority: HostRouteIdentity): Promise<MoteGroupMemberOriginResult> {
    const runtime = options.runtime()
    const { group, mote } = input.member
    const runtimeId = runtime.ownerIdentity().runtimeId
    if (mote.runtimeId !== runtimeId || group.runtimeId === runtimeId || groupAuthority.runtimeId !== group.runtimeId)
      throw new AgentMuxError('This Base does not own the original linked Group Mote.', 'HOST_ROUTE_TARGET_MISMATCH')
    const assertCurrent = async () => {
      context.signal?.throwIfAborted()
      await context.assertCurrent?.()
    }
    await assertCurrent()
    if (input.action === 'resolve') {
      const original = await target(mote)
      const { name } = await options.agents.readTarget(original)
      await assertCurrent()
      return { kind: 'mote', name, reference: mote }
    }

    const { agentSessionId, createOperationId } = moteGroupLinkedThreadIdentity(input.member)
    if (input.action === 'inspect-discussion') {
      const { discussion } = input
      const launch = await readLaunch(agentSessionId)
      const address = { runtimeId, agentSessionId }, moteId = linkedMoteGroupMemberId(mote)
      const participates = discussion.senderMoteId === moteId && isDeepStrictEqual(discussion.sender, address) ||
        discussion.recipientMoteId === moteId && isDeepStrictEqual(discussion.recipient, address)
      if (!launch?.source || !participates ||
          launch.prepared.input.agentSessionId !== agentSessionId || launch.prepared.input.createOperationId !== createOperationId ||
          !isDeepStrictEqual(launch.source.groupAuthority, groupAuthority) || !isDeepStrictEqual(launch.source.member.group, group) ||
          !isDeepStrictEqual(launch.source.member.mote, mote)) return { kind: 'discussion', state: 'unconfirmed' }
      const original = await runtime.client.readMessage({ messageId: discussion.messageId })
      const localFingerprint = discussion.recipient.runtimeId === runtimeId ? (await runtime.client.agentMessageAuthority()).fingerprint : undefined
      await assertCurrent()
      return { kind: 'discussion', state: routedGroupDiscussionState(original, {
        ...discussion, groupId: group.groupId
      }, localFingerprint) }
    }
    async function session(): Promise<Extract<MoteGroupMemberOriginResult, { kind: 'thread' }>> {
      const original = await runtime.client.readAgentSession(agentSessionId)
      if (!original || original.hostId !== 'local' || original.agentSessionId !== agentSessionId || original.creation?.createOperationId !== createOperationId)
        throw new AgentMuxError('The Base has no confirmed Group Thread for this exact Mote.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
      await assertCurrent()
      return { kind: 'thread', agentSessionId, run: original.run, ...(original.inputEpoch === undefined ? {} : { inputEpoch: original.inputEpoch }) }
    }

    if (input.action === 'prepare') {
      const before = preparedInFlight.get(agentSessionId)
      const prepare = (async () => {
        await before?.catch(() => {})
        await assertCurrent()
        const original = await target(mote)
        const launchTarget = { target: original, executionHostId: 'local', agentSessionId, createOperationId }
        let launch = await readLaunch(agentSessionId)
        if (launch && (!sameMotePreferencesTarget(launch.target, original) || launch.prepared.executionHostId !== 'local' ||
            launch.prepared.input.agentSessionId !== agentSessionId || launch.prepared.input.createOperationId !== createOperationId ||
            launch.source && launch.source.groupAuthority.fingerprint !== groupAuthority.fingerprint))
          throw new AgentMuxError('The Base has a different retained Group Thread launch.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
        await options.agents.assertTarget(original)
        await assertCurrent()
        if (!launch || launch.source?.member.generation !== input.member.generation) {
          const prepared = launch?.prepared ?? await options.agents.prepare({ generation: launchTarget,
            systemContext: renderAmuxProtocol('mote-group', 'thread', { groupId: group.groupId }) })
          launch = { source: { groupAuthority, member: input.member }, target: original, prepared }
          await mkdir(options.launchDirectory, { recursive: true, mode: 0o700 })
          await assertCurrent()
          await durableWriteFile(join(options.launchDirectory, agentSessionId + '.json'), JSON.stringify(launch), { mode: 0o600, requireDirectorySync: true })
        }
        const { prepared } = launch
        if (!await options.agents.inspect(prepared)) {
          await assertCurrent()
          await options.agents.create(prepared)
        }
        await assertCurrent()
        await options.agents.prepareInput(prepared)
        return await session()
      })()
      preparedInFlight.set(agentSessionId, prepare)
      try { return await prepare } finally { if (preparedInFlight.get(agentSessionId) === prepare) preparedInFlight.delete(agentSessionId) }
    }
    if (input.action === 'session') return await session()
    if (!('ref' in input) && !('key' in input)) throw new AgentMuxError('The original Group input reference is unavailable.', 'INVALID_CONTROL_REQUEST')
    const key = 'ref' in input ? input.ref.key : input.key
    if (key.kind !== 'prompt' || key.agentSessionId !== agentSessionId)
      throw new AgentMuxError('The Group input names a different original Thread.', 'HOST_ROUTE_TARGET_MISMATCH')
    const source = input.claim.source
    const operationId = source.kind === 'invitation' ? input.member.generation
      : groupStableId('input', group.groupId, source.id, linkedMoteGroupMemberId(mote))
    if (operationId !== key.submissionId || input.action === 'submit-input' && groupRoutedInputDigest(input) !== input.claim.digest)
      throw new AgentMuxError('This input is outside its original Group claim.', 'HOST_ROUTE_TARGET_MISMATCH')
    await session()
    if (input.action === 'inspect-input')
      return { kind: 'input', receipt: publicReceipt(await runtime.client.inspectAgentInput({ key })) }
    const { retainAcceptedInputAuthority } = context
    if (!retainAcceptedInputAuthority)
      throw new AgentMuxError('The original routed input authority is unavailable.', 'HOST_ROUTE_AUTHORITY_INVALID')
    const authority = { assertCurrent, retainAcceptedInputAuthority }
    if (input.action === 'rejoin-input')
      return { kind: 'input', receipt: publicReceipt(await runtime.client.rejoinAgentInputWaiting({ ref: input.ref, ...(input.scope ? { scope: input.scope } : {}) }, authority)) }
    const result = await runtime.client.submitAgentPrompt({
      agentSessionId, expectedRun: key.expectedRun, operationId: key.submissionId,
      prompt: input.body, agentMuxNote: input.note, admissionIntent: { kind: 'session-conversation' }, execution: 'immediate',
      ...(input.authorHuman === undefined ? {} : { authorHuman: input.authorHuman }),
      ...(input.inputEpoch === undefined ? {} : { inputEpoch: input.inputEpoch })
    }, authority)
    return { kind: 'input', receipt: publicReceipt(result && 'control' in result ? result : await runtime.client.inspectAgentInput({ key })) }
  }

  /** Only the Core owner of the authenticated original Thread may ask for its Group proof. */
  async function readThread(input: { groupId: string; agentSessionId: string }): Promise<MemberSource | null> {
    if (!/^mote-group-agent-[a-f0-9]{64}$/u.test(input.agentSessionId)) return null
    const launch = await readLaunch(input.agentSessionId)
    if (!launch?.source) return null
    const { member } = launch.source
    const runtime = options.runtime(), agent = await runtime.client.readAgentSession(input.agentSessionId)
    const original = moteGroupLinkedThreadIdentity(member)
    if (member.group.groupId !== input.groupId || member.mote.runtimeId !== runtime.ownerIdentity().runtimeId ||
        original.agentSessionId !== input.agentSessionId || agent?.creation?.createOperationId !== original.createOperationId)
      throw new AgentMuxError('The authenticated Agent does not own this original linked Group Thread.', 'CONTROL_PERMISSION_DENIED')
    return launch.source
  }

  return { call, readThread }
}
