import type { ConversationWindowSnapshot } from './conversation-changes.js'

/** Only the assembler admits an immutable window. SDK copies own no reuse rights. */
export const acceptedSnapshots = new WeakSet<ConversationWindowSnapshot>()
