import { consumeConversationWindowPage, type AgentConversationReadPage,
  type ConversationWindowAssembly, type ConversationWindowSnapshot } from '@agentmux/core/conversation'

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
