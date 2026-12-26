import { CONVERSATION_MAX_READ_BYTES, conversationSourceKey, requestRelativeConversationView,
  type ConversationRef, type ConversationWindowSnapshot, type ConversationTimelineReadInput } from '@agentmux/core/conversation'
import { firstContentCursor, readConversationFrame } from './read-conversation-frame.js'
import type { ConversationViewClient } from './use-conversation-view.js'

function sameConversationOwner(original: ConversationWindowSnapshot, candidate: ConversationWindowSnapshot) {
  return original.hostId === candidate.hostId && original.sourceHostId === candidate.sourceHostId &&
    original.agentSessionId === candidate.agentSessionId
}

// A location read verifies record membership separately. Only captured IDs omit their source epoch.
export function sameLocatedRecordSource(original: ConversationWindowSnapshot, candidate: ConversationWindowSnapshot,
  record: NonNullable<ConversationTimelineReadInput['record']>): boolean {
  if (!sameConversationOwner(original, candidate)) return false
  if (record.source.kind === 'native') return true
  const captured = original.scope.sources.find(source => source.kind === 'captured')
  return !!captured && candidate.scope.sources.some(source => source.kind === 'captured' && source.epoch === captured.epoch)
}

export function sameConversationReadingScope(original: ConversationWindowSnapshot, candidate: ConversationWindowSnapshot,
  allowUnboundCaptured = false): boolean {
  return sameConversationOwner(original, candidate) && original.scope.sources.length === candidate.scope.sources.length &&
    original.scope.sources.every(source => candidate.scope.sources.some(next => conversationSourceKey(next) === conversationSourceKey(source) ||
      allowUnboundCaptured && source.kind === 'captured' && source.epoch === undefined && next.kind === 'captured'))
}

// A refresh of the same native history must retain its confirmed
// captured stream. Selecting a different native history is independent.
export function reopensCapturedStream(prior: ConversationWindowSnapshot, next: ConversationWindowSnapshot): boolean {
  if (!sameConversationOwner(prior, next) || !prior.scope.sources.some(source => source.kind === 'captured' && source.epoch)) return false
  const original = prior.scope.sources.find(source => source.kind === 'native')
  return !!original && next.scope.sources.some(source => conversationSourceKey(source) === conversationSourceKey(original))
}

// A readable native head may still need its original captured epoch verified.
export function reopenedEpochCursor(prior: ConversationWindowSnapshot, next: ConversationWindowSnapshot): string | undefined {
  if (!reopensCapturedStream(prior, next)) return
  const saved = next.coverage.find(row => row.source.kind === 'captured' && row.source.epoch === undefined && row.current === 'partial')
  return saved?.gaps.find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')?.continuation
}

// An exact native anchor can leave captured history unopened. Its separate
// latest view may open that source, but cannot replace any confirmed epoch.
const preparedScope = (original: ConversationWindowSnapshot, candidate: ConversationWindowSnapshot) =>
  sameConversationReadingScope(original, candidate, original.window.anchor?.record.source.kind === 'native')

/** An independent reading position. Until adopted it owns no visible frame or source observer. */
export function prepareConversationLatest({ client, reference, limit, processDetails, inputProjection, hold, failed, settled }: {
  client: ConversationViewClient
  reference: ConversationRef
  limit: number
  processDetails: NonNullable<ConversationTimelineReadInput['processDetails']>
  inputProjection: ConversationTimelineReadInput['inputProjection']
  hold(frame: ConversationWindowSnapshot['window']): () => void
  failed(error: unknown): void
  settled(): void
}) {
  let prepared: { snapshot: ConversationWindowSnapshot; release(): void } | undefined
  let pending: AbortController | undefined
  let observedRevision = -1
  const clear = () => {
    pending?.abort()
    pending = undefined
    prepared?.release()
    prepared = undefined
    observedRevision = -1
  }
  const read = (original: ConversationWindowSnapshot, revision: number) => {
    if (prepared && !preparedScope(original, prepared.snapshot)) clear()
    if (pending || revision === observedRevision) return
    const controller = new AbortController(), { signal } = controller
    pending = controller
    observedRevision = revision
    const native = original.scope.sources.find(source => source.kind === 'native')
    const base = prepared?.snapshot
    const options = { ...reference, limit, processDetails, maxBytes: CONVERSATION_MAX_READ_BYTES }
    let releaseResponse: (() => void) | undefined
    const readPage = async (cursor: string | undefined) => {
      const page = base?.window.view ? await client.readConversationChanges({ ...options,
        view: requestRelativeConversationView(base.window.view), checkpoint: base.window.checkpoint, ...(cursor ? { cursor } : {}) }, { signal })
        : await client.readAgentConversation({ ...options, background: true, retainLatest: true, ...(inputProjection ? { inputProjection } : {}),
          ...(native ? { nativeSource: { providerId: native.providerId, nativeSessionId: native.nativeSessionId } } : {}),
          ...(cursor ? { cursor } : {}) }, { signal })
      if (page.update !== 'unchanged') {
        const release = hold(page.window)
        releaseResponse?.()
        releaseResponse = release
      }
      signal.throwIfAborted()
      return page
    }
    const readLatest = async () => {
      const frame = await readConversationFrame(readPage, { base: base ?? null })
      const cursor = !base ? reopenedEpochCursor(original, frame.snapshot) ?? firstContentCursor(frame.snapshot) : undefined
      return cursor ? readConversationFrame(readPage, { cursor }) : frame
    }
    void readLatest().then(({ page, snapshot }) => {
      if (signal.aborted || page.update === 'unchanged' || !preparedScope(original, snapshot) ||
          snapshot.window.anchor || snapshot.window.navigation.newer || !snapshot.units.length ||
          snapshot.coverage.some(source => source.current === 'unavailable')) return
      prepared?.release()
      prepared = { snapshot, release: hold(snapshot.window) }
      if ('more' in page && page.more) observedRevision = -1
    }).catch(error => {
      if (!signal.aborted) failed(error)
    }).finally(() => {
      releaseResponse?.()
      if (pending === controller) {
        pending = undefined
        settled()
      }
    })
  }
  return { read, clear, get(original: ConversationWindowSnapshot) {
    return prepared && preparedScope(original, prepared.snapshot) ? prepared.snapshot : undefined
  } }
}
