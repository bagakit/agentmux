import { linkedMoteGroupMemberId, moteGroupReplyInputDigest, type HostRouteExecutionAuthorization, type HostRouteGateway,
  type MoteGroupMemberOriginAction, type MoteGroupMemberOriginResult, type MoteGroupInputClaim, type MoteGroupThreadDiscussionClaim } from '@agentmux/core'
import { encodeAmuxText, renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { createHash } from 'node:crypto'
import { AgentMuxError, mintObjectId, type AgentInputSubmissionReceipt, type AgentMuxClient, type ContinuousProgressLoop,
  type MoteGroupCallContext, type MoteGroupDelivery, type MoteGroupMember, type MoteGroupLocalMember, type MoteGroupLocalThread, type MoteGroupMessage,
  type MoteGroupMethod, type MoteGroupParamsMap, type MoteGroupPort, type MoteGroupResultMap,
  type MoteGroupSummary } from '@agentmux/core'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import type { FileListParams, FileListResult, FileReadParams, FileReadResult } from '@agentmux/core/files'
import { parseFileListResult, parseFileReadResult } from '@agentmux/core/files'
import type { MoteMainReader, MoteMainSnapshot } from '@agentmux/core/mote-dialogue'
import type { HostMoteChatAgents } from './mote-chat-agents.js'
import { groupFailure, groupMemberGeneration, groupStableId as stable, type GroupDeliveryRecord, type GroupInputKey, type GroupMemberRecord, type MoteGroupStore,
  type RoutedGroupDiscussionRef } from './mote-group-store.js'
import { createMoteGroupDiscussion, groupDiscussionOriginRef } from './mote-group-discussion.js'

type Core = Pick<AgentMuxClient, 'readAgentSession' | 'submitAgentPrompt' | 'inspectAgentInput' | 'rejoinAgentInputWaiting' | 'readMessage'>
type GroupAgent = Extract<MoteGroupCallContext['actor'], { kind: 'agent' }>
type EditMethod = 'space.mote.group.update' | 'space.mote.group.members.add' | 'space.mote.group.members.remove' | 'space.mote.group.members.leave'
type FileMethod = 'space.mote.group.file.list' | 'space.mote.group.file.read'
const digest = (value: unknown): string => {
  const canonical = (item: unknown): unknown => Array.isArray(item)
    ? item.map(canonical)
    : item && typeof item === 'object'
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, member]) => [key, canonical(member)]))
      : item
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}
const accepted = (receipt: AgentInputSubmissionReceipt | null): boolean =>
  Boolean(receipt?.persistence === 'confirmed' && ['admitted', 'terminal-confirmed', 'launch-carried'].includes(receipt.status))
const currentIssue = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replaceAll('\0', '').slice(0, 4096) || 'The original member delivery is unconfirmed.'

function inputNote(thread: { kind: 'group' | 'direct'; id: string }, operationId: string,
  quoted: Pick<MoteGroupMessage, 'id' | 'body'> | undefined, message: MoteGroupMessage, delivery: MoteGroupDelivery): string {
  const direct = thread.kind === 'direct'
  const participation = message.participation ?? delivery.participation
  const input = {
    original: JSON.stringify({ [direct ? 'threadId' : 'groupId']: thread.id, inputOperationId: operationId,
      operationId: stable(direct ? 'direct-reply' : 'reply', thread.id, operationId), sender: message.author,
      ...(!direct ? { messageId: message.id, memberMoteId: delivery.moteId, ...(participation ? { participation } : {}) } : {}),
      ...(direct && message.privateImages ? { messageId: message.id, images: message.privateImages.map(({ operationId, name }) => ({ operationId, name })) } : {}) }),
    quote: quoted ? '\n\n' + renderAmuxProtocol('mote-task', 'thread-quote', {
      original: JSON.stringify({ messageId: quoted.id, body: quoted.body })
    }) : ''
  }
  return direct ? renderAmuxProtocol('mote-task', 'private-input', input)
    : renderAmuxProtocol('mote-group', participation === 'contextual' ? 'contextual' : 'addressed', { ...input, original: encodeAmuxText(input.original) })
}

/** Built-in Group publications are explicit and never mirror a member's private output. */
export type HostMoteGroupFiles = {
  confirm(topic: MotePreferencesTarget): Promise<void>
  list(input: FileListParams & { spaceId: string }): Promise<FileListResult>
  read(input: FileReadParams & { spaceId: string }): Promise<FileReadResult>
}

const memberAuthority = (record: GroupMemberRecord) => ({
  moteId: record.member.moteId,
  generation: groupMemberGeneration(record)
})
function requireActive(record: GroupMemberRecord, generation = groupMemberGeneration(record)): void {
  if (record.member.state !== 'active' || groupMemberGeneration(record) !== generation)
    groupFailure('This Group membership no longer authorizes new Group actions.', 'CONTROL_PERMISSION_DENIED')
}

export function matchesMoteMainTarget(snapshot: MoteMainSnapshot, target: MotePreferencesTarget): boolean {
  return snapshot.status === 'ready' && snapshot.identity?.hostId === target.expectedResource.hostId &&
    sameMotePreferencesTarget(snapshot.target, target)
}

export async function authorizeMoteConversationMain(main: MoteMainReader | undefined, target: MotePreferencesTarget, context: MoteGroupCallContext) {
  const { actor } = context
  if (actor.kind !== 'agent')
    return groupFailure('Only the authenticated Mote Main can supply sourceMote.', 'CONTROL_PERMISSION_DENIED')
  if (!main) return groupFailure('The original Mote Main owner is unavailable.', 'CONTROL_UNAVAILABLE')
  const original = await main.readCurrentMoteMain(target)
  if (original.status !== 'ready')
    return groupFailure(original.issue ?? 'The original Mote Main is unconfirmed.', 'CONTROL_UNAVAILABLE')
  const reference = original.current
  if (!reference || reference.hostId !== actor.hostId || reference.sessionId !== actor.agentSessionId)
    return groupFailure('Use the Mote bound to your authenticated current Main.', 'CONTROL_PERMISSION_DENIED')
  const assertCurrent = async () => {
    await context.assertCurrent()
    await main.assertCurrent(original)
  }
  return { target, reference, assertCurrent, commit: <T>(work: () => Promise<T>) => {
    const apply = async () => { await assertCurrent(); return work() }
    return main.withRole ? main.withRole(target, apply) : apply()
  } }
}

export async function ownsMoteWork(main: MoteMainReader, client: Pick<AgentMuxClient, 'authorizeRetainedAgentCaller'>,
  mote: NonNullable<ContinuousProgressLoop['moteWork']>['mote'], caller: { agentSessionId: string; capability: string }): Promise<boolean> {
  try {
    const selected = await main.readCurrentMoteMain(mote)
    if (!matchesMoteMainTarget(selected, mote) || selected.current?.sessionId !== caller.agentSessionId) return false
    const session = await client.authorizeRetainedAgentCaller(caller.capability, caller.agentSessionId)
    if (selected.current.hostId !== session.hostId) return false
    await main.assertCurrent(selected)
    return true
  } catch { return false }
}

export function createHostMoteGroups(options: {
  store: MoteGroupStore
  agents: HostMoteChatAgents
  client(hostId: string): Core
  remote?: { runtimeId(): string; call: HostRouteGateway['callMoteGroupMember'] }
  files?: HostMoteGroupFiles
  main?: MoteMainReader
}): MoteGroupPort & { start(): void; dispose(): Promise<void>; dispatchWork(work: Extract<NonNullable<ContinuousProgressLoop['moteWork']>, { kind: 'group' }>, body: string, occurrence: NonNullable<MoteGroupCallContext['scheduledOccurrence']>,
  assertCurrent: () => Promise<void>): Promise<{ conversationId: string; messageId: string }> } {
  const { store, agents } = options
  const discussion = createMoteGroupDiscussion(store, options.client, (groupId, moteId, generation) =>
    memberLane(groupId, moteId, async () => {
      const thread = await prepareMember(groupId, moteId, generation)
      const session = 'hostId' in thread ? await groupSession(thread) : await memberSession(groupId, await store.member(groupId, moteId), thread)
      return { thread, runId: session.run.runId, ...(session.inputEpoch === undefined ? {} : { inputEpoch: session.inputEpoch }) }
    }), digest, options.remote?.runtimeId, observeLinkedDiscussion)
  const lanes = new Map<string, Promise<unknown>>()
  const recoveryDelay = 5000
  let running = false
  function recoveryLane(lane?: 'local' | 'linked') {
    let timer: ReturnType<typeof setTimeout> | undefined
    let wakeAt = Infinity, wakeAgain = false
    let restoreParked = false
    let recovering: Promise<void> | undefined
    function wake(at = Date.now()) {
      if (!running) return
      if (recovering) { wakeAgain = true; return }
      if (wakeAt <= at) return
      clearTimeout(timer)
      wakeAt = at
      timer = setTimeout(() => {
        wakeAt = Infinity
        const sweep = async () => {
          if (restoreParked) {
            await store.rearmParkedDeliveries()
            restoreParked = false
            if (lane === 'local') recoveryLanes[1]?.wake()
          }
          const { due, nextAt } = await store.nextDeliveryRecoveries(Date.now(), lane)
          if (!due.length) return nextAt
          const results = await Promise.allSettled(due.map(async ({ groupId, messageId, moteId }) =>
            freshDelivery(await store.messageById(groupId, messageId), moteId, 'recovery')))
          return results.some(result => result.status === 'rejected') ? Date.now() + recoveryDelay : Date.now()
        }
        const scheduleNext = (next: number | null) => {
          recovering = undefined
          if (wakeAgain) { wakeAgain = false; wake() }
          else if (next !== null) wake(next)
        }
        recovering = sweep().then(scheduleNext, () => scheduleNext(Date.now() + recoveryDelay))
      }, Math.max(0, at - Date.now()))
      timer.unref()
    }
    return { wake, start() { restoreParked = lane !== 'linked'; wake() },
      async close() { clearTimeout(timer); wakeAt = Infinity; await recovering } }
  }
  const recoveryLanes = options.remote ? [recoveryLane('local'), recoveryLane('linked')] : [recoveryLane()]
  const wakeRecoveries = () => { for (const lane of recoveryLanes) lane.wake() }
  async function memberLane<T>(groupId: string, moteId: string, action: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([groupId, moteId])
    const previous = lanes.get(key) ?? Promise.resolve()
    const current = previous.catch(() => {}).then(action)
    lanes.set(key, current)
    try { return await current } finally { if (lanes.get(key) === current) lanes.delete(key) }
  }

  async function routeMember(groupId: string, record: GroupMemberRecord, action: MoteGroupMemberOriginAction,
    assertCurrent?: () => Promise<void>, originalAuthorization?: HostRouteExecutionAuthorization,
    generation = groupMemberGeneration(record), signal?: AbortSignal): Promise<MoteGroupMemberOriginResult> {
    const authorization = originalAuthorization ?? record.remoteAuthority
    const reference = record.member.reference
    if (!options.remote || !reference || authorization?.scope.kind !== 'mote-group-member')
      return groupFailure('The original linked Group member route is unconfirmed.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
    const pin = authorization.scope.member
    if (pin.group.groupId !== groupId || pin.group.runtimeId !== options.remote.runtimeId() || pin.mote.runtimeId !== reference.runtimeId ||
        pin.mote.spaceId !== reference.spaceId || pin.generation !== generation)
      return groupFailure('The retained Group member route refers to a different admission.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
    return options.remote.call({ member: pin, ...action }, authorization, assertCurrent ?? (async () => {}), signal)
  }

  function memberClient(groupId: string, record: GroupMemberRecord, generation = groupMemberGeneration(record), signal?: AbortSignal) {
    const { member } = record
    if (!member.reference) return options.client(member.target.expectedResource.hostId)
    type Claimable<T> = T extends { claim: MoteGroupInputClaim } ? Omit<T, 'claim'> : never
    async function input(action: Claimable<MoteGroupMemberOriginAction>) {
      const key = action.action === 'rejoin-input' ? action.ref.key : action.key
      if (key.kind !== 'prompt') return groupFailure('Use the original Group prompt identity.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
      const claim = await store.routedInputClaim(groupId, member.moteId, generation, key, action.action !== 'inspect-input')
      if (!claim) return null
      const result = await routeMember(groupId, record, { ...action, claim: claim.proof }, undefined, claim.authorization, generation, signal)
      if (result.kind !== 'input') return groupFailure('The original linked Base returned a different result.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
      return result.receipt
    }
    return {
      inspectAgentInput: ({ key }: { key: GroupInputKey }) => input({ action: 'inspect-input', key }),
      async rejoinAgentInputWaiting({ ref, scope }: Parameters<Core['rejoinAgentInputWaiting']>[0], _context?: Parameters<Core['rejoinAgentInputWaiting']>[1]) {
        return await input({ action: 'rejoin-input', ref, ...(scope ? { scope } : {}) }) ??
          groupFailure('The original linked Base did not return its input receipt.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
      },
      submitAgentPrompt: (params: Parameters<Core['submitAgentPrompt']>[0], _context?: Parameters<Core['submitAgentPrompt']>[1]) =>
        input({ action: 'submit-input', key: { kind: 'prompt', agentSessionId: params.agentSessionId,
          expectedRun: params.expectedRun, submissionId: params.operationId }, body: params.prompt,
          note: params.agentMuxNote ?? '', ...(params.inputEpoch === undefined ? {} : { inputEpoch: params.inputEpoch }),
          ...(params.authorHuman === undefined ? {} : { authorHuman: params.authorHuman }) })
    }
  }

  async function memberSession(groupId: string, record: GroupMemberRecord, thread: NonNullable<MoteGroupMember['thread']>) {
    if ('hostId' in thread) return groupSession(thread)
    const result = await routeMember(groupId, record, { action: 'session' })
    if (result.kind !== 'thread' || result.agentSessionId !== thread.agentSessionId)
      return groupFailure('The original linked Base returned a different Group Thread.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
    return result
  }

  async function prepareMember(groupId: string, moteId: string, membership: string) {
    let record = await store.member(groupId, moteId)
    requireActive(record, membership)
    if (record.member.reference) {
      const result = await routeMember(groupId, record, { action: 'prepare' }, async () => {
        requireActive(await store.member(groupId, moteId), membership)
      })
      if (result.kind !== 'thread' || record.member.thread && record.member.thread.agentSessionId !== result.agentSessionId)
        return groupFailure('The original linked Base returned a different Group Thread.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
      const thread = { agentSessionId: result.agentSessionId, runtimeId: record.member.reference.runtimeId }
      await store.saveMember(groupId, { ...record, member: { ...record.member, thread } })
      return thread
    }
    const original = record.member, { target } = original, hostId = target.expectedResource.hostId
    const generation = { target, executionHostId: hostId, agentSessionId: stable('agent', groupId, moteId),
      createOperationId: stable('create', groupId, moteId) }
    if (!record.prepared) {
      const systemContext = store.kind === 'direct' ? renderAmuxProtocol('mote-task', 'private-thread', { groupId })
        : renderAmuxProtocol('mote-group', 'thread', { groupId })
      const prepared = await agents.prepare({ generation, systemContext })
      record = { ...record, prepared }
      await store.saveMember(groupId, record)
    }
    const prepared = record.prepared!
    if (prepared.executionHostId !== hostId || prepared.input.agentSessionId !== generation.agentSessionId ||
        prepared.input.createOperationId !== generation.createOperationId) return groupFailure('The original Group member preparation belongs to another Session.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
    if (!record.member.thread) {
      const existing = await agents.inspect(prepared)
      const created = existing ?? await agents.create(prepared)
      if (created.executionHostId !== hostId || created.agentSessionId !== generation.agentSessionId)
        return groupFailure('The original Group member Agent did not confirm its exact binding.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
      record = { ...record, member: { ...original, thread: { hostId, agentSessionId: created.agentSessionId } } }
      await store.saveMember(groupId, record)
    }
    const thread = record.member.thread!
    if (!('hostId' in thread) || thread.hostId !== hostId || thread.agentSessionId !== generation.agentSessionId)
      return groupFailure('The retained Group member Agent binding is unconfirmed.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
    requireActive(await store.member(groupId, moteId), membership)
    await agents.prepareInput(prepared)
    return thread
  }

  function receiptMatches(receipt: Pick<AgentInputSubmissionReceipt, 'key'>, key: GroupInputKey): boolean {
    return receipt.key.kind === 'prompt' && receipt.key.agentSessionId === key.agentSessionId &&
      receipt.key.expectedRun.runId === key.expectedRun.runId && receipt.key.submissionId === key.submissionId
  }

  function project(delivery: MoteGroupDelivery, receipt: AgentInputSubmissionReceipt | null): MoteGroupDelivery {
    const { issue: _, continuation: _continuation, ...identity } = delivery
    if (accepted(receipt)) return { ...identity, status: 'accepted' }
    if (receipt?.persistence === 'confirmed' && (receipt.status === 'not-applied' || receipt.status === 'stopped'))
      return { ...identity, status: 'failed', issue: 'This original input was not applied. Retry only this member.' }
    if (receipt?.persistence === 'confirmed' && receipt.status === 'unknown' && receipt.continuation === 'continue-handoff')
      return { ...identity, status: 'unknown', continuation: receipt.continuation }
    if (receipt?.persistence === 'confirmed' && receipt.status === 'waiting') {
      const waiting = receipt.control.waiting
      const issue = waiting?.reason === 'session-resume-needed'
        ? '原会话暂不可接收。消息已保留，等待原会话恢复。'
        : waiting && 'failure' in waiting ? waiting.failure?.message : undefined
      return { ...identity, status: 'pending', ...(receipt.continuation ? { continuation: receipt.continuation } : {}),
        ...(issue ? { issue: issue.slice(0, 4096) } : {}) }
    }
    return { ...identity, status: 'unknown', issue: 'The original input receipt is unconfirmed. Continue checking this member only.' }
  }

  function nextReceiptObservation(receipt: AgentInputSubmissionReceipt, linked: boolean): number | null {
    return receipt.persistence !== 'confirmed' || linked && receipt.status === 'waiting' && receipt.observation === 'owned'
      ? Date.now() + recoveryDelay : null
  }

  async function readReceipt(groupId: string, record: GroupDeliveryRecord, observe = false): Promise<AgentInputSubmissionReceipt | null> {
    const { key } = record
    if (!key) return null
    const membership = await store.member(groupId, record.delivery.moteId)
    const { member } = membership
    if (!member.thread || member.thread.agentSessionId !== key.agentSessionId || key.submissionId !== record.delivery.operationId)
      return groupFailure('The original Group delivery no longer matches its member.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
    const read = (signal?: AbortSignal) => memberClient(groupId, membership, record.memberGeneration, signal).inspectAgentInput({ key })
    let receipt: AgentInputSubmissionReceipt | null
    if (observe && member.reference) {
      receipt = await boundedLinkedObservation(read)
    } else receipt = await read()
    if (receipt && !receiptMatches(receipt, key)) return groupFailure('The Group received a foreign Core receipt.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
    return receipt
  }

  async function boundedLinkedObservation<T>(read: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([read(controller.signal), new Promise<null>(resolve => {
        timer = setTimeout(() => { resolve(null); controller.abort() }, 1500)
        timer.unref()
      })])
    } finally { clearTimeout(timer) }
  }

  async function observeLinkedDiscussion(ref: RoutedGroupDiscussionRef): Promise<'queued' | 'unconfirmed'> {
    const recipient = ref.sender.runtimeId === options.remote?.runtimeId()
    const membership = await store.member(ref.groupId, recipient ? ref.recipientMoteId : ref.senderMoteId)
    const result = await boundedLinkedObservation(signal => routeMember(ref.groupId, membership,
      { action: 'inspect-discussion', discussion: groupDiscussionOriginRef(ref) }, undefined, ref.observerAuthority,
      recipient ? ref.recipientGeneration : ref.senderGeneration, signal))
    return result?.kind === 'discussion' ? result.state : 'unconfirmed'
  }

  async function observeDeliveredTurn(groupId: string, moteId: string, receipt: AgentInputSubmissionReceipt): Promise<Pick<MoteGroupDelivery, 'turn' | 'read'> | undefined> {
    const { key, admission } = receipt
    if (key.kind !== 'prompt' || !admission || admission.agentSessionId !== key.agentSessionId || admission.run.runId !== key.expectedRun.runId) return
    const { nativeResult, semanticIdle, nativeSource } = admission
    if ((nativeResult?.state === 'completed' || nativeResult?.state === 'failed' || nativeResult?.state === 'interrupted') &&
        nativeResult.run.runId === key.expectedRun.runId && nativeResult.promptSubmissionId === key.submissionId) {
      const read = nativeResult.correlation.kind === 'native-adoption' || nativeResult.state === 'completed'
      return { turn: nativeResult.state, ...(read ? { read: true } : {}) }
    }
    if (semanticIdle?.run.runId === key.expectedRun.runId && semanticIdle.promptSubmissionId === key.submissionId) return { turn: 'idle' }
    const native = admission.admission?.native
    if (!nativeSource || native?.outcome !== 'admitted' || !native.turnId) return
    const { member } = await store.member(groupId, moteId)
    if (member.reference || !member.thread || member.thread.agentSessionId !== key.agentSessionId) return
    const activity = (await options.client(member.thread.hostId).readAgentSession(key.agentSessionId))?.currentActivity
    if (activity?.run.runId === key.expectedRun.runId && activity.nativeTurnId === native.turnId &&
        activity.nativeSessionId === nativeSource.nativeHandle.sessionId && activity.state === 'active') return { turn: 'working' }
  }

  function inputAuthority(groupId: string, moteId: string, generation: string) {
    const assertCurrent = async () => requireActive(await store.member(groupId, moteId), generation)
    return { assertCurrent, retainAcceptedInputAuthority: async () => ({ assertCurrent, release() {} }) }
  }

  async function groupSession(thread: MoteGroupLocalThread) {
    const session = await options.client(thread.hostId).readAgentSession(thread.agentSessionId)
    if (!session || session.agentSessionId !== thread.agentSessionId || session.hostId !== 'local' && session.hostId !== thread.hostId)
      return groupFailure('The original Group member Run is unconfirmed.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
    return session
  }

  // The invitation belongs to one membership generation. Keep it saved when
  // there is no Group Thread. The next addressed input can use that exact Thread.
  async function deliverInvitation(groupId: string, moteId: string, generation: string, thread: NonNullable<MoteGroupMember['thread']>) {
    const membership = await store.member(groupId, moteId)
    requireActive(membership, generation)
    const invitation = membership.invitation
    if (!invitation || invitation.input?.delivery.status === 'accepted') return
    let record = invitation.input
    if (!record?.key) {
      const session = await memberSession(groupId, membership, thread)
      const key: GroupInputKey = { kind: 'prompt', agentSessionId: thread.agentSessionId, expectedRun: session.run, submissionId: invitation.operationId }
      const note = renderAmuxProtocol('mote-group', 'invitation', {
        announcement: JSON.stringify({ groupId, moteId, invitationOperationId: invitation.operationId, announcement: invitation.announcement })
      })
      record = { key, note, memberGeneration: generation,
        delivery: { moteId, operationId: invitation.operationId, status: 'pending' },
        ...(session.inputEpoch ? { inputEpoch: session.inputEpoch } : {}) }
      await store.saveInvitation(groupId, record)
    }
    const key = record.key!
    const prior = await readReceipt(groupId, record)
    const client = memberClient(groupId, membership)
    const authority = inputAuthority(groupId, moteId, generation)
    const result = prior?.persistence === 'confirmed' && prior.continuation !== undefined
      ? await client.rejoinAgentInputWaiting({ ref: prior.ref }, authority)
      : prior ?? await client.submitAgentPrompt({ agentSessionId: key.agentSessionId, expectedRun: key.expectedRun,
          operationId: key.submissionId, prompt: '', agentMuxNote: record.note!, admissionIntent: { kind: 'session-conversation' },
          execution: 'immediate', ...(record.inputEpoch ? { inputEpoch: record.inputEpoch } : {}) }, authority)
    const receipt = result && 'control' in result ? result : await readReceipt(groupId, record)
    if (receipt && !receiptMatches(receipt, key)) return groupFailure('The original invitation got another Core input receipt.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
    await store.saveInvitation(groupId, { ...record, delivery: project(record.delivery, receipt) })
  }

  async function advanceInvitation(groupId: string, moteId: string, generation: string, thread: NonNullable<MoteGroupMember['thread']>) {
    try { await deliverInvitation(groupId, moteId, generation, thread) }
    catch (error) {
      // Recording an invitation failure is independent of the addressed input.
      await store.noteInvitationIssue(groupId, moteId, generation, currentIssue(error)).catch(() => {})
    }
  }

  async function freshDelivery(message: MoteGroupMessage, moteId: string, mode: 'initial' | 'manual' | 'recovery'): Promise<MoteGroupDelivery> {
    return memberLane(message.groupId, moteId, async () => {
      let record = await store.delivery(message.groupId, message.id, moteId)
      if (!record) return groupFailure('This message did not invite that original Group member.', 'UNKNOWN_MOTE_GROUP_DELIVERY')
      if (record.delivery.status === 'accepted') return record.delivery
      if (mode === 'recovery' && (record.recoverAt === null || (record.recoverAt ?? 0) > Date.now())) return record.delivery
      let stillMember = true, remote = false, reconciling = false
      try {
        const generation = record.memberGeneration ?? 'original'
        const membership = await store.member(message.groupId, moteId)
        remote = !!membership.member.reference
        stillMember = membership.member.state === 'active' && groupMemberGeneration(membership) === generation
        if (!stillMember && remote && record.key) {
          // Membership changed after the last possibly-effectful call. Observe
          // only the claimed original input on its original Base; never rejoin.
          const exact = await store.routedInputClaim(message.groupId, moteId, generation, record.key, false)
          if (exact) {
            reconciling = true
            const receipt = await readReceipt(message.groupId, record)
            const delivery = project(record.delivery, receipt)
            await store.saveDelivery(message.id, { ...record, delivery,
              recoverAt: delivery.status === 'pending' || delivery.status === 'unknown' ? Date.now() + recoveryDelay : null })
            return delivery
          }
        }
        requireActive(membership, generation)
        if (record.key) {
          const observation = await readReceipt(message.groupId, record).then(receipt => ({ receipt }), error => ({ error }))
          if ('error' in observation) {
            const delivery = { ...record.delivery, issue: currentIssue(observation.error) }
            await store.saveDelivery(message.id, { ...record, delivery, recoverAt: Date.now() + recoveryDelay })
            return delivery
          }
          const { receipt } = observation
          if (receipt) {
            const retryManual = mode === 'manual' && (receipt.status === 'not-applied' || receipt.status === 'stopped' || receipt.continuation !== undefined)
            const rejoinRecovery = mode === 'recovery' && receipt.status === 'waiting' &&
              receipt.control.state === 'enabled' && receipt.continuation === 'rejoin-wait'
            let currentReceipt = receipt
            if (receipt.persistence === 'confirmed' && (retryManual || rejoinRecovery)) {
              requireActive(await store.member(message.groupId, moteId), generation)
              const joined = await memberClient(message.groupId, membership).rejoinAgentInputWaiting({ ref: receipt.ref,
                ...(rejoinRecovery ? { scope: 'wake-only' as const } : {}) }, inputAuthority(message.groupId, moteId, generation))
              if (!receiptMatches(joined, record.key)) return groupFailure('The original Group input continuation returned another receipt.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
              currentReceipt = joined
            }
            const delivery = project(record.delivery, currentReceipt)
            await store.saveDelivery(message.id, { ...record, delivery, coreInputObserved: true, recoverAt: nextReceiptObservation(currentReceipt, remote) })
            return delivery
          }
          // A prior possibly effectful attempt is never replaced by the absence of a receipt today.
          if (record.coreInputObserved || record.recoverAt === null || record.delivery.status === 'unknown') {
            const delivery = project(record.delivery, null)
            await store.saveDelivery(message.id, { ...record, delivery, recoverAt: null })
            return delivery
          }
          // The pre-submit checkpoint can only be resumed using the frozen key.
          if (mode === 'initial') return project(record.delivery, null)
        }
        const thread = record.key ? (await store.member(message.groupId, moteId)).member.thread! : await prepareMember(message.groupId, moteId, generation)
        const currentMember = await store.member(message.groupId, moteId)
        const client = memberClient(message.groupId, currentMember)
        if (!record.key) {
          // The invitation remains independently queued or recoverable. An
          // unconfirmed notice does not take away ordinary addressed input.
          await advanceInvitation(message.groupId, moteId, generation, thread)
          const session = await memberSession(message.groupId, currentMember, thread)
          const key: GroupInputKey = { kind: 'prompt', agentSessionId: session.agentSessionId, expectedRun: session.run, submissionId: record.delivery.operationId }
          const quoted = message.replyToMessageId ? await store.messageById(message.groupId, message.replyToMessageId) : undefined
          const note = inputNote({ kind: store.kind, id: message.groupId }, key.submissionId, quoted, message, record.delivery)
          record = { ...record, key, note,
            ...(session.inputEpoch ? { inputEpoch: session.inputEpoch } : {}) }
          await store.saveDelivery(message.id, record)
        }
        const key = record.key!, note = record.note
        if (!note) return groupFailure('The original Group input context is unconfirmed.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
        requireActive(await store.member(message.groupId, moteId), generation)
        const result = await client.submitAgentPrompt({ agentSessionId: key.agentSessionId, expectedRun: key.expectedRun,
          operationId: key.submissionId, prompt: message.body, agentMuxNote: note,
          admissionIntent: { kind: 'session-conversation' }, execution: 'immediate', authorHuman: message.author.kind === 'human',
          ...(record.inputEpoch ? { inputEpoch: record.inputEpoch } : {}) }, {
          ...inputAuthority(message.groupId, moteId, generation), ...(message.privatePriority ? { backgroundPriority: true } : {})
        })
        const receipt = result && 'control' in result ? result : await readReceipt(message.groupId, record)
        if (receipt && !receiptMatches(receipt, key)) return groupFailure('The Group received a foreign Core receipt.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
        record = { ...record, delivery: project(record.delivery, receipt) }
        await store.saveDelivery(message.id, { ...record, ...(receipt ? { coreInputObserved: true } : {}),
          recoverAt: receipt ? nextReceiptObservation(receipt, remote) : Date.now() + recoveryDelay })
        return record.delivery
      } catch (error) {
        const status = !record.key || error instanceof AgentMuxError && error.controlFailure?.disposition === 'not_applied' ? 'failed' : 'unknown'
        const { continuation: _continuation, ...previous } = record.delivery
        const delivery = { ...previous, status, issue: currentIssue(error) } satisfies MoteGroupDelivery
        await store.saveDelivery(message.id, { ...record, delivery,
          recoverAt: (reconciling || stillMember && (status === 'unknown' || remote || !record.key)) ? Date.now() + recoveryDelay : null })
        return delivery
      }
    })
  }

  async function readMessage(message: MoteGroupMessage, observeTurn = false): Promise<MoteGroupMessage> {
    if (!message.deliveries.length) return message
    const deliveries = await Promise.all(message.deliveries.map(async delivery => {
      if (delivery.status === 'failed' || delivery.status === 'accepted' && (!observeTurn || store.kind !== 'group')) return delivery
      try {
        const record = await store.delivery(message.groupId, message.id, delivery.moteId)
        if (!record?.key) return delivery
        const receipt = await readReceipt(message.groupId, record, true)
        if (!receipt) return delivery
        const observed = delivery.status === 'accepted' ? delivery : project(delivery, receipt)
        const progress = observeTurn && store.kind === 'group' && accepted(receipt) ? await observeDeliveredTurn(message.groupId, delivery.moteId, receipt) : undefined
        return progress ? { ...observed, ...progress } : observed
      } catch { return delivery.status === 'accepted' ? delivery : project(delivery, null) }
    }))
    return { ...message, deliveries }
  }

  async function observeInvitation(groupId: string, member: MoteGroupMember): Promise<MoteGroupMember> {
    const invitation = member.invitation
    if (!invitation || invitation.status === 'accepted' || !member.thread) return member
    try {
      const record = (await store.member(groupId, member.moteId)).invitation?.input
      if (record?.delivery.operationId !== invitation.operationId || !record.key) return member
      const receipt = await readReceipt(groupId, record, true)
      return receipt ? { ...member, invitation: project(invitation, receipt) } : member
    } catch { return { ...member, invitation: project(invitation, null) } }
  }

  async function readSummary(group: MoteGroupSummary, observedLast?: MoteGroupMessage): Promise<MoteGroupSummary> {
    const [lastMessage, members] = await Promise.all([
      observedLast ?? (group.lastMessage ? readMessage(group.lastMessage) : null),
      Promise.all(group.members.map(member => observeInvitation(group.id, member)))
    ])
    return { ...group, lastMessage, members }
  }

  async function actorMembership(groupId: string, actor: GroupAgent): Promise<GroupMemberRecord> {
    const { remote, agentSessionId } = actor
    if (!remote) return await store.memberForThread(groupId, { hostId: actor.hostId, agentSessionId })
    const membership = await store.memberForThread(groupId, { runtimeId: remote.source.runtimeId, agentSessionId })
    const member = membership.member.reference, scope = membership.remoteAuthority?.scope
    const base = scope?.kind === 'mote-group-member' ? scope.adoptedRoute.hops.at(-1)?.target : undefined
    if (!member || store.kind !== 'group' || groupId !== remote.member.group.groupId || remote.member.group.runtimeId !== options.remote?.runtimeId() ||
        member.runtimeId !== remote.member.mote.runtimeId || member.spaceId !== remote.member.mote.spaceId ||
        base?.runtimeId !== remote.source.runtimeId || base?.fingerprint !== remote.source.fingerprint || base?.publicKey !== remote.source.publicKey)
      return groupFailure('The linked Thread has no exact original Group membership.', 'CONTROL_PERMISSION_DENIED')
    return membership
  }

  async function addressedSource(actor: GroupAgent, groupId: string, inputOperationId: string) {
    const source = await store.byInput(groupId, inputOperationId)
    if (!source?.record.key || source.record.key.agentSessionId !== actor.agentSessionId)
      return groupFailure('Use an addressed input sent to your own Group Thread.', 'CONTROL_PERMISSION_DENIED')
    const membership = await actorMembership(groupId, actor)
    if (membership.member.moteId !== source.record.delivery.moteId)
      return groupFailure('Use an addressed input sent to your own Group Thread.', 'CONTROL_PERMISSION_DENIED')
    return { ...source, key: source.record.key, membership }
  }

  async function confirmedAddressedInput(actor: GroupAgent, groupId: string, source: Awaited<ReturnType<typeof addressedSource>>) {
    requireActive(source.membership, source.record.memberGeneration ?? 'original')
    if (!actor.sourceRuns.includes(source.key.expectedRun.runId))
      return groupFailure('This input does not belong to the original Group Thread continuity.', 'CONTROL_PERMISSION_DENIED')
    const original = await store.messageById(groupId, source.messageId)
    if (actor.remote) {
      const { member, inputReceipt } = actor.remote
      const generation = source.record.memberGeneration
      if (!generation || generation !== member.generation || !inputReceipt || !source.record.note || !receiptMatches({ key: inputReceipt.key }, source.key) ||
          inputReceipt.contentDigest !== moteGroupReplyInputDigest(original.body, source.record.note) ||
          !await store.routedInputClaim(groupId, source.membership.member.moteId, generation, source.key, false))
        return groupFailure('The original Base has not confirmed this addressed Group input.', 'MOTE_GROUP_SOURCE_UNCONFIRMED')
      return original
    }
    const receipt = await readReceipt(groupId, source.record)
    const fact = receipt?.admission?.admission?.intent?.message ?? receipt?.admission?.launch?.message
    if (!accepted(receipt) || fact?.userContent !== original.body || !source.record.note || fact.systemContext !== source.record.note)
      return groupFailure('Core has not confirmed this original Group input. Inspect the original delivery.', 'MOTE_GROUP_SOURCE_UNCONFIRMED')
    return original
  }

  async function publish(input: MoteGroupParamsMap['space.mote.group.reply'], actor: GroupAgent, context: MoteGroupCallContext) {
    const source = await addressedSource(actor, input.groupId, input.inputOperationId)
    const { member } = source.membership
    const privateImages = store.kind === 'direct' ? context.privateImages : undefined
    const hash = (author: MoteGroupMessage['author']) => digest({ input, author, ...(privateImages ? { privateImages } : {}) })
    const prior = await store.messageOperation(input.groupId, input.operationId)
    if (prior) {
      const { author } = prior.message
      if (author.kind !== 'mote' || author.moteId !== member.moteId || prior.digest !== hash(author))
        return groupFailure('This Group operation already has another original message.', 'MOTE_GROUP_OPERATION_CONFLICT')
      await context.assertCurrent()
      return prior.message
    }
    const original = await confirmedAddressedInput(actor, input.groupId, source)
    await context.assertCurrent()
    const author = { kind: 'mote' as const, moteId: member.moteId, name: member.name }
    return (await store.append(input.operationId, hash(author), { id: mintObjectId(), groupId: input.groupId,
      createdAt: Date.now(), body: input.body, author, replyToMessageId: original.id, ...(privateImages ? { privateImages } : {}) }, [], memberAuthority(source.membership),
      store.kind === 'direct' ? { senderSessionId: actor.agentSessionId, senderRunId: actor.runId } : undefined)).message
  }

  async function memberFromTarget(target: MotePreferencesTarget): Promise<MoteGroupLocalMember> {
    return { moteId: target.spaceId, name: (await agents.readTarget(target)).name, target, thread: null, role: 'member', state: 'active' }
  }

  async function mainMembership(groupId: string, target: MotePreferencesTarget) {
    const record = await store.member(groupId, target.spaceId)
    if (record.member.reference || !sameMotePreferencesTarget(record.member.target, target))
      return groupFailure('This Group membership belongs to a different Mote target.', 'CONTROL_PERMISSION_DENIED')
    requireActive(record)
    return record
  }

  function filesOwner() {
    return options.files ?? groupFailure('The original Topic Files owner is unavailable. The Group and its saved binding are retained.', 'CONTROL_UNAVAILABLE')
  }

  async function edit(method: EditMethod, raw: MoteGroupParamsMap[EditMethod], context: MoteGroupCallContext) {
    const { actor } = context
    const { groupId, operationId, expectedRevision } = raw
    const digestActor = actor.kind === 'agent' ? { kind: actor.kind, agentSessionId: actor.agentSessionId,
      ...(actor.remote ? { runtimeId: actor.remote.source.runtimeId } : { hostId: actor.hostId }) } : actor
    const hash = digest({ method, input: raw, actor: digestActor })
    const prior = await store.modified(groupId, operationId, hash)
    if (prior) return { group: prior }
    const membership = actor.kind === 'agent' ? await actorMembership(groupId, actor) : undefined
    if (membership) {
      requireActive(membership, actor.kind === 'agent' ? actor.remote?.member.generation : undefined)
      if (method !== 'space.mote.group.members.leave' && membership.member.role !== 'admin' ||
          method === 'space.mote.group.update' && (raw as MoteGroupParamsMap[typeof method]).adminMoteIds !== undefined)
        return groupFailure('This Group action requires its current administrator or workspace owner.', 'CONTROL_PERMISSION_DENIED')
    }
    let change: Parameters<MoteGroupStore['modify']>[4]
    if (method === 'space.mote.group.update') {
      const { avatarMoteIds, announcement, topic, adminMoteIds, considerOtherMentions } = raw as MoteGroupParamsMap[typeof method]
      if (topic) await filesOwner().confirm(topic)
      change = { kind: 'settings', settings: { ...(avatarMoteIds !== undefined ? { avatarMoteIds } : {}),
        ...(announcement !== undefined ? { announcement } : {}), ...(topic !== undefined ? { topic } : {}),
        ...(adminMoteIds !== undefined ? { adminMoteIds } : {}), ...(considerOtherMentions !== undefined ? { considerOtherMentions } : {}) } }
    } else if (method === 'space.mote.group.members.add') {
      const members = await Promise.all((raw as MoteGroupParamsMap[typeof method]).members.map(async item => {
        if (!('reference' in item)) return { member: await memberFromTarget(item) }
        if (!options.remote || !context.authorizeLinkedMember || context.actor.kind !== 'human' || store.kind !== 'group')
          return groupFailure('Linking a Group member requires its original user and approved Base route.', 'CONTROL_PERMISSION_DENIED')
        const moteId = linkedMoteGroupMemberId(item.reference)
        const pin = { group: { runtimeId: options.remote.runtimeId(), groupId }, mote: item.reference,
          generation: stable('invitation', groupId, moteId, operationId) }
        if (pin.mote.runtimeId === pin.group.runtimeId)
          return groupFailure('Select the original local Mote in this Group.', 'INVALID_CONTROL_REQUEST')
        const remoteAuthority = await context.authorizeLinkedMember(pin, item.routeId)
        const resolved = await options.remote.call({ action: 'resolve', member: pin }, remoteAuthority, context.assertCurrent)
        if (resolved.kind !== 'mote' || resolved.reference.runtimeId !== pin.mote.runtimeId || resolved.reference.spaceId !== pin.mote.spaceId)
          return groupFailure('The Base did not confirm the exact linked Mote.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
        return { remoteAuthority, member: { moteId, name: resolved.name, reference: pin.mote,
          thread: null, role: 'member' as const, state: 'active' as const } }
      }))
      change = { kind: 'invite', members }
    } else if (method === 'space.mote.group.members.remove') {
      change = { kind: 'remove', moteIds: (raw as MoteGroupParamsMap[typeof method]).memberIds }
    } else change = { kind: 'leave' }
    await context.assertCurrent()
    return { group: await store.modify(groupId, operationId, expectedRevision, hash, change, membership && memberAuthority(membership)) }
  }

  async function groupFile(method: FileMethod, input: MoteGroupParamsMap[FileMethod], context: MoteGroupCallContext) {
    const { actor } = context
    let authority: ReturnType<typeof memberAuthority> | undefined
    if (actor.kind === 'agent') {
      if (!input.inputOperationId)
        return groupFailure('Use the inputOperationId from the message addressed to your Group Thread.', 'CONTROL_PERMISSION_DENIED')
      const source = await addressedSource(actor, input.groupId, input.inputOperationId)
      await confirmedAddressedInput(actor, input.groupId, source)
      authority = memberAuthority(source.membership)
    }
    const owner = filesOwner()
    const observeBinding = async () => {
      await context.assertCurrent()
      if (authority) requireActive(await store.member(input.groupId, authority.moteId), authority.generation)
      return store.boundTopic(input.groupId)
    }
    const topic = await observeBinding()
    if (!topic) return groupFailure('This Group has no confirmed Topic binding.', 'MOTE_GROUP_TOPIC_UNBOUND')
    const params = { ...topic, path: input.path ?? '.' }
    let result: FileListResult | FileReadResult
    if (method === 'space.mote.group.file.list') {
      const { limit } = input as MoteGroupParamsMap[typeof method]
      const list = { ...params, mode: 'directory' as const, ...(limit !== undefined ? { limit } : {}) }
      result = parseFileListResult(await owner.list(list), list)
    } else {
      const { maxBytes } = input as MoteGroupParamsMap[typeof method]
      const read = { ...params, maxBytes: maxBytes ?? 256 * 1024 }
      result = parseFileReadResult(await owner.read(read), read)
    }
    const current = await observeBinding()
    if (!current || !sameMotePreferencesTarget(current, topic))
      return groupFailure('The Topic binding changed during the read. Inspect the Group before requesting another file.', 'MOTE_GROUP_TOPIC_CHANGED')
    return result
  }

  return {
    start() { if (!running) { running = true; for (const lane of recoveryLanes) lane.start() } },
    async dispose() {
      running = false
      await Promise.all(recoveryLanes.map(lane => lane.close()))
    },
    async claimLinkedDiscussion(input: MoteGroupThreadDiscussionClaim, context: MoteGroupCallContext) {
      const { actor } = context
      if (actor.kind !== 'agent' || !actor.remote || store.kind !== 'group')
        return groupFailure('A linked discussion requires the authenticated original Group Thread.', 'CONTROL_PERMISSION_DENIED')
      await context.assertCurrent()
      return discussion.claimLinked(input, actor, context, await actorMembership(input.groupId, actor))
    },
    async dispatchWork(work, body, occurrence, assertCurrent) {
      const main = options.main
      const selected = await main?.readCurrentMoteMain(work.mote)
      if (!main || !selected || !matchesMoteMainTarget(selected, work.mote) || !selected.current)
        return groupFailure('The scheduled assignment is saved and awaiting its coordinating Main.', 'CONTROL_UNAVAILABLE')
      const session = await groupSession({ agentSessionId: selected.current.sessionId, hostId: selected.current.hostId })
      const { message } = await this.call('space.mote.group.send', { groupId: work.groupId, body, operationId: occurrence.operationId, sourceMote: work.mote,
        recipientIds: work.recipients.map(member => member.moteId) }, { actor: { kind: 'agent', hostId: selected.current.hostId,
        agentSessionId: session.agentSessionId, runId: session.run.runId, sourceRuns: [] }, scheduledRecipients: work.recipients,
        scheduledOccurrence: occurrence, assertCurrent: async () => { await assertCurrent(); await main.assertCurrent(selected) } })
      return { conversationId: work.groupId, messageId: message.id }
    },
    async call<M extends MoteGroupMethod>(method: M, raw: MoteGroupParamsMap[M], context: MoteGroupCallContext): Promise<MoteGroupResultMap[M]> {
      await context.assertCurrent()
      const { actor } = context
      if (method === 'space.mote.group.directory') {
        if (actor.kind === 'agent' && actor.hostId !== 'local')
          return groupFailure('The Group directory is available to authenticated Agents on this Host.', 'CONTROL_PERMISSION_DENIED')
        const input = raw as MoteGroupParamsMap['space.mote.group.directory']
        const result = await store.directory(input.beforeSequence ?? Number.MAX_SAFE_INTEGER, input.limit ?? 20)
        await context.assertCurrent()
        return result as MoteGroupResultMap[M]
      }
      if (method === 'space.mote.group.reply') {
        if (actor.kind !== 'agent') return groupFailure('A Group reply requires its original member Agent.', 'CONTROL_PERMISSION_DENIED')
        return { message: await publish(raw as MoteGroupParamsMap['space.mote.group.reply'], actor, context) } as MoteGroupResultMap[M]
      }
      if (method === 'space.mote.group.discuss') {
        if (actor.kind !== 'agent' || store.kind !== 'group')
          return groupFailure('A discussion needs an authenticated Group Thread.', 'CONTROL_PERMISSION_DENIED')
        return { discussion: await discussion.discuss(raw as MoteGroupParamsMap['space.mote.group.discuss'], actor, context) } as MoteGroupResultMap[M]
      }
      if (method === 'space.mote.group.update' || method === 'space.mote.group.members.add' ||
          method === 'space.mote.group.members.remove' || method === 'space.mote.group.members.leave')
        return await edit(method, raw as MoteGroupParamsMap[EditMethod], context) as MoteGroupResultMap[M]
      if (method === 'space.mote.group.file.list' || method === 'space.mote.group.file.read')
        return await groupFile(method, raw as MoteGroupParamsMap[FileMethod], context) as MoteGroupResultMap[M]
      const sourceMote = 'sourceMote' in raw ? raw.sourceMote : undefined
      const main = sourceMote ? await authorizeMoteConversationMain(options.main, sourceMote, context) : undefined
      const readsHistory = method === 'space.mote.group.inspect' || method === 'space.mote.group.progress'
      if (actor.kind === 'agent' && !main && !readsHistory && method !== 'space.mote.group.send')
        return groupFailure('Use sourceMote from your current Main, or the commands available from your Group Thread.', 'CONTROL_PERMISSION_DENIED')
      if (method === 'space.mote.group.list') {
        const input = raw as MoteGroupParamsMap['space.mote.group.list']
        if (main && input.moteId !== undefined && input.moteId !== main.target.spaceId)
          return groupFailure('A Mote Main can only list its own Groups.', 'CONTROL_PERMISSION_DENIED')
        const page = await store.list(main?.target.spaceId ?? input.moteId, input.beforeSequence ?? Number.MAX_SAFE_INTEGER, input.limit ?? 20,
          input.includeLastAssignment)
        const groups = input.receiptProjection === 'stored' ? page.groups : await Promise.all(page.groups.map(group => readSummary(group)))
        await main?.assertCurrent()
        return { ...page, groups } as MoteGroupResultMap[M]
      }
      if (readsHistory) {
        const input = raw as MoteGroupParamsMap['space.mote.group.inspect' | 'space.mote.group.progress']
        const { groupId } = input
        const membership = main ? await mainMembership(groupId, main.target)
          : actor.kind === 'agent' ? await actorMembership(groupId, actor) : undefined
        if (membership) requireActive(membership, actor.kind === 'agent' ? actor.remote?.member.generation : undefined)
        const assertReaderCurrent = async () => {
          await context.assertCurrent()
          await main?.assertCurrent()
          if (membership) requireActive(await store.member(groupId, membership.member.moteId), groupMemberGeneration(membership))
        }
        if ('messageIds' in input) {
          const selected = await store.messagesById(groupId, input.messageIds)
          const [observed, discussionProgress] = await Promise.all([
            Promise.all(selected.map(message => readMessage(message, true))),
            discussion.project(input.messageIds, false),
          ])
          await assertReaderCurrent()
          return { groupId, messages: observed.map(({ id, deliveries }) => ({ id, deliveries })),
            ...(discussionProgress.length ? { discussionProgress } : {}) } as MoteGroupResultMap[M]
        }
        const page = await store.inspect(groupId, input.beforeSequence ?? Number.MAX_SAFE_INTEGER, input.limit ?? 30, input)
        const stored = input.receiptProjection === 'stored'
        const messages = stored ? page.messages : await Promise.all(page.messages.map(message => readMessage(message, true)))
        const group = stored ? page.group : await readSummary(page.group, messages.find(message => message.id === page.group.lastMessage?.id))
        const discussionProgress = await discussion.project(messages.map(message => message.id), stored)
        await assertReaderCurrent()
        const viewerId = actor.kind === 'human' ? actor.id : membership!.member.moteId
        return { group, messages, nextBeforeSequence: page.nextBeforeSequence, viewerId,
          ...(discussionProgress.length ? input.includeDiscussionProgress ? { discussionProgress }
            : { discussions: discussionProgress.map(({ sequence: _, canAdvance: _advance, ...receipt }) => receipt) } : {}) } as MoteGroupResultMap[M]
      }
      if (method === 'space.mote.group.create') {
        const input = raw as MoteGroupParamsMap['space.mote.group.create']
        const direct = store.kind === 'direct'
        const hash = direct ? digest(input.members) : digest({ input, actor: main ? { kind: 'mote', moteId: main.target.spaceId } : actor })
        const existing = await store.created(input.operationId, hash)
        if (existing) {
          if (main) { await mainMembership(existing.id, main.target); await main.assertCurrent() }
          return { group: existing } as MoteGroupResultMap[M]
        }
        const targets = [...input.members]
        if (main) {
          const listed = targets.find(target => target.spaceId === main.target.spaceId)
          if (listed && !sameMotePreferencesTarget(listed, main.target))
            return groupFailure('The creator and member entries must refer to the same Mote target.', 'INVALID_CONTROL_REQUEST')
          if (!listed) targets.unshift(main.target)
        }
        const members = await Promise.all(targets.map(memberFromTarget))
        if (input.topic) await filesOwner().confirm(input.topic)
        const settings = main && !direct ? { ...input, adminMoteIds: [...new Set([main.target.spaceId, ...(input.adminMoteIds ?? [])])] } : input
        const create = () => store.create(direct ? input.operationId : mintObjectId(), input.operationId, hash, input.name, members, settings)
        await context.assertCurrent()
        return { group: await (main ? main.commit(create) : create()) } as MoteGroupResultMap[M]
      }
      if (method === 'space.mote.group.retry') {
        const input = raw as MoteGroupParamsMap['space.mote.group.retry']
        const message = await store.messageById(input.groupId, input.messageId)
        await context.assertCurrent()
        return { delivery: await freshDelivery(message, input.memberId, 'manual') } as MoteGroupResultMap[M]
      }
      if (method === 'space.mote.group.schedule') {
        const { sourceMote: mote, groupId, recipientIds, body, operationId, ...timing } = raw as MoteGroupParamsMap['space.mote.group.schedule']
        const { schedule, readSchedule } = context
        if (!main || !schedule || !readSchedule || store.kind !== 'group')
          return groupFailure('The original Group arrangement owner is unavailable.', 'CONTROL_UNAVAILABLE')
        const coordinatingMember = await mainMembership(groupId, mote)
        requireActive(coordinatingMember)
        const { schedule: original } = await readSchedule({ operationId })
        const retained = original?.creationOperationId === operationId ? original : undefined
        const stored = retained?.moteWork
        if (retained && (stored?.kind !== 'group' || stored.groupId !== groupId || !sameMotePreferencesTarget(stored.mote, mote) ||
            stored.recipients.length !== recipientIds.length || !stored.recipients.every((entry, index) => entry.moteId === recipientIds[index])))
          return groupFailure('The original Group assignment differs from this retry.', 'SCHEDULE_OPERATION_CONFLICT')
        const recipients = stored?.kind === 'group' ? stored.recipients : await Promise.all(recipientIds.map(async moteId => {
          const record = await store.member(groupId, moteId)
          requireActive(record)
          return { moteId, generation: groupMemberGeneration(record) }
        }))
        const target = retained ?? await groupSession({ hostId: main.reference.hostId, agentSessionId: main.reference.sessionId })
        return await main.commit(() => schedule({ ...timing, prompt: body, operationId,
          target: { hostId: target.hostId, agentSessionId: target.agentSessionId, providerId: target.providerId, workspacePath: target.workspacePath },
          ...(target.inputEpoch ? { inputEpoch: target.inputEpoch } : {}) }, { kind: 'group', mote, groupId, recipients })) as MoteGroupResultMap[M]
      }
      const { receiptProjection, ...input } = raw as MoteGroupParamsMap['space.mote.group.send']
      let membership = main ? await mainMembership(input.groupId, main.target) : undefined
      if (input.memberMoteId !== undefined) {
        if (actor.kind !== 'agent')
          return groupFailure('Publishing as a Group member requires its authenticated Thread.', 'CONTROL_PERMISSION_DENIED')
        membership = await actorMembership(input.groupId, actor)
        if (membership.member.moteId !== input.memberMoteId)
          return groupFailure('The authenticated Thread belongs to another Group member.', 'CONTROL_PERMISSION_DENIED')
        if (input.recipientIds.includes(input.memberMoteId))
          return groupFailure('Select other Group members for this handoff.', 'INVALID_CONTROL_REQUEST')
      }
      const author = membership ? { kind: 'mote' as const, moteId: membership.member.moteId, name: membership.member.name }
        : actor.kind === 'human' ? actor : groupFailure('Supply sourceMote from your current Main or memberMoteId from your Group Thread.', 'CONTROL_PERMISSION_DENIED')
      const participation = input.participation
      if (participation && (author.kind !== 'human' || store.kind !== 'group'))
        return groupFailure('Only a person can invite a Group to respond as relevant.', 'CONTROL_PERMISSION_DENIED')
      const id = stable('message', input.groupId, input.operationId)
      const recipients = input.recipientIds.map(moteId => ({ moteId, operationId: stable('input', input.groupId, id, moteId), status: 'pending' as const }))
      const generations = context.scheduledRecipients ? new Map(context.scheduledRecipients.map(({ moteId, generation }) => [moteId, generation])) : undefined
      const privateImages = store.kind === 'direct' ? context.privateImages : undefined
      const privatePriority = store.kind === 'direct' ? context.privatePriority : undefined
      const hash = digest({ input, actor: membership ? { kind: 'mote', moteId: membership.member.moteId } : actor,
        ...(context.scheduledRecipients ? { recipients: context.scheduledRecipients } : {}), ...(privateImages ? { privateImages } : {}),
        ...(privatePriority ? { privatePriority } : {}) })
      const append = () => store.append(input.operationId, hash, { id, groupId: input.groupId,
        createdAt: Date.now(), body: input.body, author, ...(participation ? { participation } : {}), ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
        ...(privateImages ? { privateImages } : {}), ...(privatePriority ? { privatePriority } : {}) },
      recipients, membership && memberAuthority(membership), undefined, generations, context.scheduledOccurrence)
      if (!main) await context.assertCurrent()
      const { message, fresh } = await (main ? main.commit(append) : append())
      if (!fresh) return { message: participation || receiptProjection === 'stored' ? message : await readMessage(message) } as MoteGroupResultMap[M]
      wakeRecoveries()
      if (participation || receiptProjection === 'stored') return { message } as MoteGroupResultMap[M]
      // The public message has been committed once. One failing member cannot stop other recipients.
      const deliveries = await Promise.allSettled(message.deliveries.map(async delivery => {
        const recipient = await store.member(message.groupId, delivery.moteId)
        return recipient.member.reference ? delivery : await freshDelivery(message, delivery.moteId, 'initial')
      }))
      return { message: { ...message, deliveries: deliveries.map((result, index) => result.status === 'fulfilled' ? result.value
        : { ...message.deliveries[index]!, status: 'unknown', issue: currentIssue(result.reason) }) } } as MoteGroupResultMap[M]
    }
  }
}
