import type { AgentMuxClient } from '@agentmux/core'
import { conversationWindowLease, releaseConversationWindow, type ConversationWindowLease, type ConversationWindowOwner } from './conversation-view-custody.js'
import { conversationDirectionCursor } from './use-conversation-read-ahead.js'
import { consumeConversationWindowPage, conversationOpeningRefinesScope, conversationValuesEqual, requestRelativeConversationView, type AgentConversationReadPage,
  type ConversationTimelineReadInput, type ConversationWindowAssembly, type ConversationWindowSnapshot } from '@agentmux/core/conversation'

/** Exact continuation of the other source when an opening has no body. */
export function firstContentCursor(snapshot: ConversationWindowSnapshot | null | undefined) {
  if (snapshot && !snapshot.window.itemCount) return sourceOpeningCursor(snapshot)
}

export function sourceOpeningCursor(snapshot: ConversationWindowSnapshot) {
  for (const source of snapshot.coverage) {
    const cursor = source.current === 'partial' && source.gaps.find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')?.continuation
    if (cursor) return cursor
  }
}

// A sliding window can stay full while its original records change. A sparse
// native page can instead advance its exact read extent without adding a row.
function advancedHistory(base: ConversationWindowSnapshot, next: ConversationWindowSnapshot) {
  const native = next.coverage.find(row => row.source.kind === 'native')
  const through = base.coverage.find(row => row.source.kind === 'native')?.readExtent.through
  if (through && native?.readExtent.from === through && native.readExtent.through !== through) return true
  const originals = new Set<string>()
  for (const unit of base.units) for (const record of unit.records) originals.add(record.id)
  return next.units.some(unit => unit.records.some(record => !originals.has(record.id)))
}

/** Finish one wire transfer before the reader considers another source, view or direction. */
export async function readConversationFrame<Page extends AgentConversationReadPage>(
  readPage: (cursor: string | undefined) => Promise<Page>,
  options: { cursor?: string | undefined; base?: ConversationWindowSnapshot | null; onAcceptedPage?(page: Page): void } = {}
) {
  let cursor = options.cursor
  let assembly: ConversationWindowAssembly | undefined
  for (;;) {
    const page = await readPage(cursor)
    const result = consumeConversationWindowPage(page, assembly, options.base ?? undefined)
    options.onAcceptedPage?.(page)
    if (result.kind === 'complete') return { page, snapshot: result.snapshot }
    // The protocol checks the presence of a continuation. The caller can additionally see a stalled request.
    if (page.nextCursor === cursor) throw new Error('The original conversation window repeated its continuation.')
    assembly = result.pending
    cursor = page.nextCursor!
  }
}

/** One-off reads own only the transport window. A history visitor gets each
 * complete replacement after both sources settle, including the last one.
 * Return true to request an older frame. Coverage still describes any gaps. */
export async function readTemporaryConversation(
  client: Pick<AgentMuxClient, 'readAgentConversation'> & ConversationWindowOwner,
  input: ConversationTimelineReadInput,
  signal?: AbortSignal,
  onOpening?: (snapshot: ConversationWindowSnapshot) => void,
  visitOlder?: (snapshot: ConversationWindowSnapshot) => boolean
) {
  let lease: ConversationWindowLease | undefined, cursor = input.cursor
  let base: ConversationWindowSnapshot | null = null
  // Signed adjacent cursors carry their original source and reading position.
  const { record, anchor, view, nativeSource, preserveCurrent, retainLatest, ...continuation } = input
  async function readPage(next?: string) {
    signal?.throwIfAborted()
    const request = next ? { ...(base ? continuation : input), cursor: next } : input
    const page = await client.readAgentConversation(request, signal ? { signal } : undefined)
    if (visitOlder && (page.hostId !== input.hostId || page.agentSessionId !== input.agentSessionId ||
        lease && lease.id !== page.window.id || base && page.sourceHostId !== base.sourceHostId)) {
      throw new Error('The original conversation window changed.')
    }
    lease = conversationWindowLease(page.window)
    signal?.throwIfAborted()
    return page
  }
  try {
    for (;;) {
      const { snapshot }: { snapshot: ConversationWindowSnapshot } = await readConversationFrame(readPage, { cursor, base })
      if (base && (snapshot.window.revision <= base.window.revision || !conversationValuesEqual(base.scope, snapshot.scope) &&
          !conversationOpeningRefinesScope(base.window.checkpoint.frontier, snapshot.window.checkpoint.frontier))) {
        throw new Error('The original conversation window did not advance in the same scope.')
      }
      const opening = sourceOpeningCursor(snapshot)
      let next: string
      if (opening && (onOpening || visitOlder)) {
        onOpening?.(snapshot)
        next = opening
      } else {
        if (!visitOlder) return snapshot
        const older = conversationDirectionCursor(snapshot, 'older')
        if (older && base && !sourceOpeningCursor(base) && !advancedHistory(base, snapshot)) {
          throw new Error('The original conversation window did not advance to earlier history.')
        }
        if (!visitOlder(snapshot) || !older) return snapshot
        next = requestRelativeConversationView(older)
      }
      if (next === cursor) throw new Error('The original conversation window repeated its continuation.')
      if (visitOlder) base = snapshot
      cursor = next
    }
  } finally {
    if (lease) releaseConversationWindow(client, input, lease)
  }
}
