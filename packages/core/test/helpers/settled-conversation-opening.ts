import type { AgentProvider } from '../../src/agent-provider.js'
import type { AgentConversationReadPage, ConversationTimelineReadInput } from '../../src/conversation-changes.js'

export type HistoryPageProvider = AgentProvider & Required<Pick<AgentProvider, 'readSessionHistoryPage'>>

/** Some source, replay and cost tests need to inspect both original opening receipts. */
export async function settledConversationOpening(read: (input: ConversationTimelineReadInput) => Promise<AgentConversationReadPage>, input: ConversationTimelineReadInput) {
  const page = await read(input)
  const opening = page.window.complete && page.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')
  return opening && opening.continuation
    ? await read({ ...input, cursor: opening.continuation })
    : page
}

export function holdSourceOpening() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { resolve, promise }
}
