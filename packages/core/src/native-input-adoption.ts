import { agentInputIdentity } from './agent-input-identity.js'
import type { AgentInputNativeAdoption } from './agent-input-wait.js'
import type { AgentProvider } from './agent-provider.js'
import type { AgentSessionHistoryDescriptor } from './types.js'
import { isDeepStrictEqual } from 'node:util'
import { inputImagesMatchNative } from './agent-input-resource.js'
import { nativeInputCorrelationKey, nativeInputSourceId } from './native-input-correlation.js'
import { parseAgentMuxMessagePrefix } from './agent-message-render.js'
import { channelInputMessageId } from './agent-message-input.js'
import { readAmuxTriggerNote } from './amux-protocol-definition.js'
import type { ConversationRef } from './conversation.js'
import type { ConversationNativeInputImage } from './conversation-stream.js'
import type { AgentPromptInputKey } from './agent-prompt-condition.js'
import type { AgentSessionHistoryItem, AgentSessionHistorySource, AgentPromptSubmissionRecord, AgentPromptMessageContent } from './types.js'

const sameInputImages = (message: AgentPromptMessageContent | undefined, actual: readonly ConversationNativeInputImage[],
  key: AgentPromptInputKey, hostId: string, imageDelivery?: 'file-references') =>
  inputImagesMatchNative(imageDelivery === 'file-references' ? [] : message?.inputImages ?? [], actual, key, hostId, message?.userContent)

/** Original claim lookup only. Reading cannot settle, dispatch or rewrite an input. */
type TextMessageClaim = AgentPromptSubmissionRecord | { launchInputKey: AgentPromptInputKey }
type ReadTextMessageClaim = (messageId: string, wire: string, channel: boolean) => Promise<TextMessageClaim | null>

/** The native transport freezes both the physical input and its original source. */
function matchesNativeCarrier(record: AgentPromptSubmissionRecord, source: AgentSessionHistorySource): boolean {
  const claim = record.admission, original = record.nativeSource
  if (claim?.transport !== 'native' || !original || !claim.inputKey) return false
  const { plan } = claim.native
  return Boolean(plan.clientCorrelation && original.actorId === plan.actorId &&
    original.nativeHandle.providerId === source.providerId && original.nativeHandle.sessionId === source.nativeSessionId &&
    nativeInputSourceId(source) === plan.sourceId && source.nativeSessionId === plan.threadId &&
    isDeepStrictEqual(claim.intent?.plan, plan) && isDeepStrictEqual(nativeInputCorrelationKey(plan.clientCorrelation), claim.inputKey))
}

export async function confirmNativeInputAdoption(item: AgentSessionHistoryItem, ref: ConversationRef, source: AgentSessionHistorySource,
  readClaim: (key: AgentPromptInputKey) => Promise<AgentPromptSubmissionRecord | null>, signal?: AbortSignal,
  readTextClaim?: ReadTextMessageClaim): Promise<AgentSessionHistoryItem> {
  const native = item.conversation?.nativeInput
  const { adoptedInput: _untrusted, inputContentDifference: _untrustedDifference, ...conversation } = item.conversation ?? {}
  if (native?.textMessage) delete conversation.nativeInput
  // A previously projected user-observation link is qualified again against this read's claim.
  if (native?.userMessageRecordId !== undefined) delete conversation.sameEvent
  const original = item.conversation ? { ...item, conversation } : item
  const text = item.kind === 'user-message' && item.contentParts[0]?.kind === 'text' ? item.contentParts[0].text : undefined
  const frame = readTextClaim && text !== undefined ? parseAgentMuxMessagePrefix(text) : undefined
  const channelMid = readTextClaim && text !== undefined ? channelInputMessageId(text) : undefined
  const messageId = channelMid ?? (frame?.kind === 'content' ? frame.declaredHumanMessageId ?? frame.declaredMessageId : undefined)
  if (text !== undefined && messageId !== undefined && ref.hostId && readTextClaim) {
    let claim: TextMessageClaim | null
    try { claim = await readTextClaim(messageId, text, channelMid !== undefined) }
    catch { signal?.throwIfAborted(); claim = null }
    signal?.throwIfAborted()
    if (claim && 'launchInputKey' in claim) {
      // Creation can carry its text before an ordinary prompt claim exists.
      if (frame?.declaredHumanMessageId !== messageId || item.contentParts.length !== 1 || native?.images?.length) return original
      return { ...original, conversation: { ...conversation,
        nativeInput: { source, semanticItemId: item.id, messageId, textMessage: true }, adoptedInput: { key: claim.launchInputKey } } }
    }
    const admission = claim?.admission, intent = admission?.intent, key = admission?.inputKey
    const message = intent?.message
    const managedMessage = key?.kind === 'message' && key.messageId === messageId
    const authorMatches = channelMid !== undefined
      ? managedMessage && message?.authorExternal !== undefined && message.authorHuman === undefined && message.authorAgentSessionId === undefined
      : frame?.declaredHumanMessageId !== undefined
      ? message?.authorHuman === true && message.authorAgentSessionId === undefined && message.authorExternal === undefined
      : managedMessage && typeof message?.authorAgentSessionId === 'string' &&
        message.authorAgentSessionId === frame?.declaredAgentSessionId && message.authorHuman === undefined && message.authorExternal === undefined
    const channelCarrier = channelMid !== undefined && managedMessage && claim &&
      (intent?.messageId === undefined || native?.turnId !== undefined) && matchesNativeCarrier(claim, source)
    const sameSource = intent?.messageId === undefined && channelMid !== undefined
      ? intent?.textInputSource === undefined && channelCarrier
      : intent?.messageId === messageId && isDeepStrictEqual(intent.textInputSource, source)
    const adopted = key && key.agentSessionId === ref.agentSessionId &&
      claim?.agentSessionId === ref.agentSessionId && claim.run.runId === key.expectedRun.runId && !admission?.notApplied &&
      (admission?.transport !== 'native' || admission.native.outcome !== 'not-applied') &&
      authorMatches && intent?.prompt === text && sameSource
    // The durable dispatch link was validated against the delivery key when
    // reading the claim. A resumed Run or retry still adopts the saved input.
    const originalKey = key && agentInputIdentity(key, admission?.inputDispatch).original
    const recordedImages = native?.images ?? []
    // PTY admission records text bytes. Selected uploads remain the original
    // submission's attachments even when the Provider records only that wire.
    const ptyText = admission && (admission.transport === 'pty' || admission.transport === undefined) && recordedImages.length === 0
    if (adopted && originalKey && item.contentParts.length === 1 + recordedImages.length &&
        item.contentParts.slice(1).every(part => part.kind === 'resource' && part.resourceType === 'image') &&
        (ptyText || sameInputImages(message, recordedImages, originalKey, ref.hostId, intent.imageDelivery))) {
      // A qualified channel echo may also prove the native turn. Preserve that
      // witness only for the exact accepted carrier. Text or queue ACKs cannot
      // associate a shared final reply with this message.
      if (channelCarrier && admission?.transport === 'native' && admission.native.outcome === 'admitted' &&
          admission.native.queuedSubmissionId === undefined && isDeepStrictEqual(intent.run, key.expectedRun) &&
          native?.turnId && native.queuedSubmissionId === undefined && admission.native.plan.operation !== 'queue-idle' &&
          native.turnId === item.turnId && native.turnId === admission.native.turnId &&
          (admission.native.plan.expectedTurnId === undefined || admission.native.plan.expectedTurnId === native.turnId) &&
          native.userMessageRecordId === undefined && isDeepStrictEqual(native.source, source) &&
          native.clientCorrelation === admission.native.plan.clientCorrelation)
        return { ...original, conversation: { ...conversation, adoptedInput: { key: originalKey } } }
      return { ...original, conversation: { ...conversation,
        nativeInput: { source, semanticItemId: item.id, messageId, textMessage: true,
          ...(recordedImages.length ? { images: recordedImages } : {}) }, adoptedInput: { key: originalKey } } }
    }
  }
  if (!native || native.textMessage) return original
  const key = nativeInputCorrelationKey(native.clientCorrelation)
  if (!key && !native.clientCorrelation.startsWith('amux-input-v1.')) return original
  const unconfirmed = (): AgentSessionHistoryItem => ({ ...original, conversationDiagnostic: { code: 'CONVERSATION_INPUT_ADOPTION_UNCONFIRMED',
    message: 'The original native input cannot be confirmed against its exact durable claim. Its complete record remains readable; no input is replayed.' } })
  const queued = native.queuedSubmissionId !== undefined
  const observation = !queued && item.kind === 'activity' && native.semanticItemId === item.id
  if (!key || !ref.hostId || key.agentSessionId !== ref.agentSessionId || native.userMessageRecordId !== undefined && !observation ||
      (queued ? native.turnId !== undefined || item.turnId !== undefined || native.queuedSubmissionId !== native.clientCorrelation
        : (!observation && item.kind !== 'user-message') || native.turnId !== item.turnId) ||
      !isDeepStrictEqual(native.source, source)) return unconfirmed()
  try {
    signal?.throwIfAborted()
    const record = await readClaim(key), claim = record?.admission, intent = claim?.intent, plan = claim?.transport === 'native' ? claim.native.plan : undefined
    signal?.throwIfAborted()
    if (!record || !claim || !intent || !plan || record.agentSessionId !== ref.agentSessionId || record.run.runId !== key.expectedRun.runId ||
        !isDeepStrictEqual(claim.inputKey, key) || !isDeepStrictEqual(intent.run, key.expectedRun) || !isDeepStrictEqual(intent.plan, plan) ||
        plan.clientCorrelation !== native.clientCorrelation || plan.sourceId !== nativeInputSourceId(source) ||
        plan.threadId !== source.nativeSessionId ||
        plan.expectedTurnId !== undefined && plan.expectedTurnId !== native.turnId || claim.transport !== 'native' ||
        claim.native.outcome === 'not-applied' || claim.native.outcome === 'admitted' && plan.operation !== 'queue-idle' && claim.native.turnId !== native.turnId) return unconfirmed()
    const target = intent.admissionIntent
    const addressed = plan.operation !== 'queue-idle' && target?.kind === 'native-conversation' && isDeepStrictEqual(target.expectedRun, key.expectedRun) &&
      isDeepStrictEqual(target.source, source) && plan.expectedTurnId === target.expectedTurnId
    const questionReply = key.kind === 'prompt' && intent.message?.questionReply
    // An editable native queue entry adopts the frozen answer only while its
    // actual content still matches. A retained correlation alone is insufficient.
    const expectedImages = intent.message?.inputImages ?? [], recordedImages = native.images ?? []
    const originalKey = agentInputIdentity(key, claim.inputDispatch).original
    const completeImages = sameInputImages(intent.message, recordedImages, originalKey, ref.hostId, intent.imageDelivery)
    const frozenContent = completeImages && item.contentParts.length === (observation ? 1 : 1 + recordedImages.length) &&
      item.contentParts[0]?.kind === 'text' && item.contentParts[0].text === intent.prompt
    // Authored messages from a non-editable native dispatch retain their
    // reading identity even when this original differs from the submitted body.
    const directSessionInput = target?.kind === 'session-conversation' && isDeepStrictEqual(target.expectedRun, key.expectedRun) &&
      intent.execution === 'immediate' && plan.expectedTurnId === undefined
    const defaultCondition = target?.kind === 'exact-condition' &&
      isDeepStrictEqual(target.condition.expectedRun, key.expectedRun) && (intent.execution ?? 'default') === 'default' && plan.expectedTurnId === undefined
    const authored = intent.message
    const authoredInput = authored?.authorHuman === true || !!authored?.authorAgentSessionId || !!authored?.authorExternal
    const contentDiffers = !completeImages || text !== undefined && text !== intent.prompt
    if (contentDiffers && !claim.notApplied && !queued && item.kind === 'user-message' && !item.questionAnswers?.length && plan.operation === 'start-or-steer' &&
        authoredInput && !authored?.questionReply && !authored?.a2aNotificationId && !authored?.declaredTrigger && !claim.futureIntent &&
        (addressed || directSessionInput || key.kind === 'message' && defaultCondition)) {
      return { ...original, conversation: { ...conversation, inputContentDifference: originalKey } }
    }
    // Identified text contributes through its original user record. Separate
    // native image evidence can still qualify the matching attachment bytes.
    if (intent.textInputSource && !native.images?.length) {
      const { nativeInput: _alternate, ...remaining } = conversation
      return { ...original, conversation: remaining }
    }
    const nativeImage = item.kind === 'user-message' && item.contentParts.some(part => part.kind === 'resource' &&
      (part.resourceType === 'image' || part.content?.kind === 'resource'))
    if ((expectedImages.length || recordedImages.length || nativeImage) && !frozenContent) return unconfirmed()
    // The queue record observes consumption of one original submission, not a turn
    // receipt. Retained peer metadata never substitutes for the frozen input body.
    if (queued && (plan.operation !== 'start-or-steer' || plan.interactionQueue !== true || plan.expectedTurnId !== undefined ||
        claim.native.outcome === 'admitted' || !frozenContent)) return unconfirmed()
    const defaultInput = defaultCondition && (key.kind === 'message' || questionReply && isDeepStrictEqual(questionReply.source, source)) &&
      (plan.operation === 'start-or-steer' || questionReply && plan.operation === 'queue-idle' && frozenContent)
    const sessionInput = directSessionInput && (plan.operation === 'start-or-steer' ||
        observation && native.userMessageRecordId !== undefined && plan.operation === 'queue-idle')
    // Native queue entries can be edited by their original user. Correlation alone
    // cannot turn that edited content back into the frozen platform notification.
    const notification = key.kind === 'prompt' && intent.message?.a2aNotificationId === key.submissionId &&
      intent.message.systemContext === intent.prompt && intent.message.userContent === undefined &&
      intent.message.authorAgentSessionId === undefined && intent.message.authorHuman === undefined && intent.message.authorExternal === undefined &&
      target?.kind === 'exact-condition' && isDeepStrictEqual(target.condition.expectedRun, key.expectedRun) &&
      (intent.execution ?? 'default') === 'default' && plan.operation === 'queue-idle' && plan.expectedTurnId === undefined &&
      frozenContent
    const future = key.kind === 'prompt' && claim.futureIntent !== undefined &&
      target?.kind === 'exact-condition' && isDeepStrictEqual(target.condition.expectedRun, key.expectedRun) &&
      (intent.execution ?? 'default') === 'default' && plan.operation === 'queue-idle' && plan.expectedTurnId === undefined && frozenContent
    // A trigger comes from the frozen platform context, never from the Provider's message body.
    const message = intent.message
    const threadTrigger = sessionInput ? message?.declaredTrigger : undefined
    if (threadTrigger && !frozenContent) return unconfirmed()
    const trigger = !notification && frozenContent && message && !message.authorHuman &&
      !message.authorAgentSessionId && !message.authorExternal
      ? threadTrigger ?? (future && message.systemContext ? readAmuxTriggerNote(message.systemContext)?.kind : undefined)
      : undefined
    const adoptedInput = { key: originalKey, ...(notification ? { purpose: 'a2a-notification' as const } : {}), ...(trigger ? { trigger } : {}) }
    if (observation && (!notification || native.userMessageRecordId !== undefined)) {
      const originalId = native.userMessageRecordId
      if (!originalId) return intent.message?.a2aNotificationId === undefined ? original : unconfirmed()
      const human = key.kind === 'prompt' && intent.message?.authorHuman === true && intent.message.authorAgentSessionId === undefined &&
        intent.message.authorExternal === undefined && intent.message.a2aNotificationId === undefined && frozenContent &&
        (addressed || sessionInput || target?.kind === 'exact-condition' &&
          isDeepStrictEqual(target.condition.expectedRun, key.expectedRun) && (intent.execution ?? 'default') === 'default' &&
          plan.expectedTurnId === undefined && (plan.operation === 'queue-idle' || plan.operation === 'start-or-steer'))
      const peer = key.kind === 'message' && defaultInput && frozenContent && !!message?.authorAgentSessionId &&
        message.authorHuman === undefined && message.authorExternal === undefined && message.a2aNotificationId === undefined
      if ((!human && !trigger && !peer && !notification) || originalId === item.id) return unconfirmed()
      return { ...original, conversation: { ...conversation, adoptedInput,
        sameEvent: { ...ref, source: { kind: 'native', ...source, recordId: originalId } } } }
    }
    if (!addressed && !defaultInput && !sessionInput && !notification && !future) return unconfirmed()
    return { ...original, conversation: { ...conversation, adoptedInput } }
  } catch {
    signal?.throwIfAborted()
    return unconfirmed()
  }
}

/** One bounded page; repeated canonical candidates query their exact original claim once. */
export async function confirmNativeInputAdoptions(items: readonly AgentSessionHistoryItem[], ref: ConversationRef, source: AgentSessionHistorySource,
  readClaim: (key: AgentPromptInputKey) => Promise<AgentPromptSubmissionRecord | null>, signal?: AbortSignal,
  readTextClaim?: ReadTextMessageClaim): Promise<AgentSessionHistoryItem[]> {
  const claims = new Map<string, Promise<AgentPromptSubmissionRecord | null>>()
  const textClaims = new Map<string, Map<string, Promise<TextMessageClaim | null>>>()
  const readTextOnce: ReadTextMessageClaim | undefined = readTextClaim && ((id, wire, channel) => {
    let inputs = textClaims.get(id)
    if (!inputs) textClaims.set(id, inputs = new Map())
    let reading = inputs.get(wire)
    if (!reading) inputs.set(wire, reading = readTextClaim(id, wire, channel))
    return reading
  })
  return await Promise.all(items.map(item => confirmNativeInputAdoption(item, ref, source, key => {
    const id = JSON.stringify(key); let reading = claims.get(id)
    if (!reading) { reading = readClaim(key); claims.set(id, reading) }
    return reading
  }, signal, readTextOnce)))
}

/** Read adoption for the frozen Native source, including after a Run change. */
export async function inspectOriginalNativeAdoption(record: AgentPromptSubmissionRecord | null,
  descriptor: () => Promise<AgentSessionHistoryDescriptor>, providerFor: (id: string) => AgentProvider,
  signal: AbortSignal): Promise<AgentInputNativeAdoption> {
  const claim = record?.admission, original = record?.nativeSource
  if (claim?.transport !== 'native' || !original || !claim.intent) return { state: 'unavailable' }
  const { nativeHandle } = original, { plan } = claim.native, { inputKey } = claim
  const source = { providerId: nativeHandle.providerId, nativeSessionId: nativeHandle.sessionId }
  if (!inputKey || !plan.clientCorrelation || !matchesNativeCarrier(record, source)) return { state: 'unconfirmed' }
  const { hostId, agentSessionId, history } = await descriptor()
  const provider = providerFor(source.providerId)
  if (agentSessionId !== inputKey.agentSessionId || !history || history.providerId !== source.providerId ||
      !provider.readNativeInputCandidates) return { state: 'unavailable' }
  let transcriptPath = nativeHandle.transcriptPath
  if (!transcriptPath) {
    // The first input can materialize this transcript after its claim is frozen.
    const locations = new Set<string>()
    for (const locator of [history.nativeHandle, history.previousNativeHandle]) {
      if (locator?.kind === 'provider' && locator.providerId === source.providerId &&
          locator.sessionId === source.nativeSessionId && locator.transcriptPath) locations.add(locator.transcriptPath)
    }
    const [location] = locations
    if (!location || locations.size !== 1) return { state: 'unavailable' }
    transcriptPath = location
  }
  const candidates = await provider.readNativeInputCandidates({ source, agentSessionId, transcriptPath,
    clientCorrelation: plan.clientCorrelation, workspacePath: history.workspacePath, command: provider.executable, args: [], env: {}, limit: 2, signal })
  if (candidates.length > 1) return { state: 'ambiguous' }
  const item = candidates[0]
  if (!item || item.contentParts[0]?.kind !== 'text' || item.contentParts[0].text !== claim.intent.prompt ||
    !item.conversation?.nativeInput?.images?.length && item.contentParts.length !== 1) return { state: 'unconfirmed' }
  const checked = await confirmNativeInputAdoption(item, { hostId, agentSessionId }, source, async key =>
    isDeepStrictEqual(key, inputKey) ? record : null, signal, async messageId => claim.intent?.messageId === messageId ? record : null)
  if (!checked.conversation?.adoptedInput) return { state: 'unconfirmed' }
  const recordId = checked.conversation.nativeInput?.userMessageRecordId ?? item.id
  return { state: 'observed', recordId, ...(item.turnId ? { turnId: item.turnId } : {}) }
}
