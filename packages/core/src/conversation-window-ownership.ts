import type { ConversationWindowSnapshot } from './conversation-changes.js'
import type { ConversationInputEntity } from './conversation.js'
import type { ConversationSourceRecord } from './conversation-stream.js'

// Borrow only an immediately projected base. Neither the window nor its
// predecessors, input bodies or record index are retained by its successor.
type InputReading = {
  scope: string
  sequence: number | undefined
  inputs: WeakRef<ConversationInputEntity[]>
  records: WeakRef<Map<string, ConversationSourceRecord>>
}

/** Only the assembler admits an immutable window. SDK copies own no reuse rights. */
export const acceptedSnapshots = new WeakMap<ConversationWindowSnapshot, {
  base?: InputReading
  projected?: InputReading
}>()
