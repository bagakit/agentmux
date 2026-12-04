import type { AgentMuxClient } from '@agentmux/core'
import { conversationWindowLease, releaseConversationWindow, type ConversationWindowLease, type ConversationWindowOwner } from './conversation-view-custody.js'
import { consumeConversationWindowPage, type AgentConversationReadPage,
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

/** One-off reads own only the transport window. Its contents can be used as
 * soon as the frame is complete, independently of the release receipt. */
export async function readTemporaryConversation(
  client: Pick<AgentMuxClient, 'readAgentConversation'> & ConversationWindowOwner,
  input: ConversationTimelineReadInput,
  signal?: AbortSignal,
  onOpening?: (snapshot: ConversationWindowSnapshot) => void
) {
  let lease: ConversationWindowLease | undefined, cursor = input.cursor
  try {
    for (;;) {
      const { snapshot } = await readConversationFrame(async next => {
        signal?.throwIfAborted()
        const page = await client.readAgentConversation(next ? { ...input, cursor: next } : input, signal ? { signal } : undefined)
        lease = conversationWindowLease(page.window)
        signal?.throwIfAborted()
        return page
      }, { cursor })
      // A recap follows late sources. A requested record or exact version
      // has no reason to wait for another source.
      cursor = sourceOpeningCursor(snapshot)
      if (!onOpening || !cursor) return snapshot
      onOpening(snapshot)
    }
  } finally {
    if (lease) releaseConversationWindow(client, input, lease)
  }
}
