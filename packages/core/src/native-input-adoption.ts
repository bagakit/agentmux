import type { AgentInputNativeAdoption } from './agent-input-wait.js'
import type { AgentProvider } from './agent-provider.js'
import type { AgentSessionHistoryDescriptor } from './types.js'
import { isDeepStrictEqual } from 'node:util'
import { inputImageMatches } from './agent-input-resource.js'
import { fileUploadRevision } from './public-rpc-files.js'
import { nativeInputCorrelationKey, nativeInputSourceId } from './native-input-correlation.js'
import { readAmuxTriggerNote } from './amux-protocol-definition.js'
import type { ConversationRef } from './conversation.js'
import type { AgentPromptInputKey } from './agent-prompt-condition.js'
import type { AgentSessionHistoryItem, AgentSessionHistorySource, AgentPromptSubmissionRecord } from './types.js'

/** Original claim lookup only. Reading cannot settle, dispatch or rewrite an input. */
export async function confirmNativeInputAdoption(item: AgentSessionHistoryItem, ref: ConversationRef, source: AgentSessionHistorySource,
  readClaim: (key: AgentPromptInputKey) => Promise<AgentPromptSubmissionRecord | null>, signal?: AbortSignal): Promise<AgentSessionHistoryItem> {
  const native = item.conversation?.nativeInput
  const { adoptedInput: _untrusted, ...conversation } = item.conversation ?? {}
  // A previously projected user-observation link is qualified again against this read's claim.
  if (native?.userMessageRecordId !== undefined) delete conversation.sameEvent
  const original = item.conversation ? { ...item, conversation } : item
  if (!native) return original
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
    const userBody = intent.message?.userContent
    const bodyRevision = expectedImages.length && userBody !== undefined ? fileUploadRevision(new TextEncoder().encode(userBody)) : undefined
    const completeImages = expectedImages.length === recordedImages.length && expectedImages.every((image, index) => {
      const actual = recordedImages[index]!, upload = image.upload
      return userBody !== undefined && bodyRevision !== undefined && inputImageMatches(image, key, userBody, bodyRevision) &&
        upload.hostId === ref.hostId && upload.revision === actual.revision && upload.byteLength === actual.byteLength && upload.mimeType === actual.mimeType
    })
    const frozenContent = completeImages && item.contentParts.length === (observation ? 1 : 1 + recordedImages.length) &&
      item.contentParts[0]?.kind === 'text' && item.contentParts[0].text === intent.prompt
    const nativeImage = item.kind === 'user-message' && item.contentParts.some(part => part.kind === 'resource' &&
      (part.resourceType === 'image' || part.content?.kind === 'resource'))
    if ((expectedImages.length || recordedImages.length || nativeImage) && !frozenContent) return unconfirmed()
    // The queue record observes consumption of one original submission, not a turn
    // receipt. Retained peer metadata never substitutes for the frozen input body.
    if (queued && (plan.operation !== 'start-or-steer' || plan.interactionQueue !== true || plan.expectedTurnId !== undefined ||
        claim.native.outcome === 'admitted' || !frozenContent)) return unconfirmed()
    const defaultInput = (key.kind === 'message' || questionReply && isDeepStrictEqual(questionReply.source, source)) &&
      target?.kind === 'exact-condition' && isDeepStrictEqual(target.condition.expectedRun, key.expectedRun) &&
      (intent.execution ?? 'default') === 'default' && plan.expectedTurnId === undefined &&
      (plan.operation === 'start-or-steer' || questionReply && plan.operation === 'queue-idle' && frozenContent)
    const sessionInput = target?.kind === 'session-conversation' && isDeepStrictEqual(target.expectedRun, key.expectedRun) &&
      intent.execution === 'immediate' && plan.expectedTurnId === undefined && (plan.operation === 'start-or-steer' ||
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
    const trigger = future && !notification && message?.systemContext && !message.authorHuman &&
      !message.authorAgentSessionId && !message.authorExternal ? readAmuxTriggerNote(message.systemContext)?.kind : undefined
    const adoptedInput = { key, ...(notification ? { purpose: 'a2a-notification' as const } : {}), ...(trigger ? { trigger } : {}) }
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
  readClaim: (key: AgentPromptInputKey) => Promise<AgentPromptSubmissionRecord | null>, signal?: AbortSignal): Promise<AgentSessionHistoryItem[]> {
  const claims = new Map<string, Promise<AgentPromptSubmissionRecord | null>>()
  return await Promise.all(items.map(item => confirmNativeInputAdoption(item, ref, source, key => {
    const id = JSON.stringify(key); let reading = claims.get(id)
    if (!reading) { reading = readClaim(key); claims.set(id, reading) }
    return reading
  }, signal)))
}

/** Read adoption for the frozen Native source, including after a Run change. */
export async function inspectOriginalNativeAdoption(record: AgentPromptSubmissionRecord | null,
  descriptor: () => Promise<AgentSessionHistoryDescriptor>, providerFor: (id: string) => AgentProvider,
  signal: AbortSignal): Promise<AgentInputNativeAdoption> {
  const claim = record?.admission, original = record?.nativeSource
  if (claim?.transport !== 'native' || !original || !claim.intent) return { state: 'unavailable' }
  const { nativeHandle, actorId } = original, { plan } = claim.native, { inputKey } = claim
  const source = { providerId: nativeHandle.providerId, nativeSessionId: nativeHandle.sessionId }
  if (!inputKey || !plan.clientCorrelation || actorId !== plan.actorId || nativeInputSourceId(source) !== plan.sourceId || source.nativeSessionId !== plan.threadId ||
      !isDeepStrictEqual(nativeInputCorrelationKey(plan.clientCorrelation), inputKey)) return { state: 'unconfirmed' }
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
    isDeepStrictEqual(key, inputKey) ? record : null, signal)
  if (!checked.conversation?.adoptedInput) return { state: 'unconfirmed' }
  const recordId = checked.conversation.nativeInput?.userMessageRecordId ?? item.id
  return { state: 'observed', recordId, ...(item.turnId ? { turnId: item.turnId } : {}) }
}
