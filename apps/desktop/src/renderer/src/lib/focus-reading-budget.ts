import { conversationWindowSnapshotBytes, type ConversationWindowSnapshot } from '@agentmux/core/conversation'
import type { SessionHistoryReference } from '../../../shared/contracts'
import type { ConversationReadApi } from '../../../shared/conversation-read'
import { focusContextIdentityKey } from './focus-context-identity'
import { MAX_FOCUS_WORK_RECORDS, type FocusWorkFacts } from './focus-work-history'

/** Mounted Focus reading windows retain original whole records within these budgets. */
export const FOCUS_READING_NATIVE_RECORDS = 90
export const FOCUS_READING_CAPTURED_RECORDS = 200
export const FOCUS_READING_BYTES = 12 * 1024 * 1024

type Partition = {
  scope: string; reference: SessionHistoryReference | undefined
  port?: ConversationReadApi; runtimeId?: string | null | undefined
  frame?: ConversationWindowSnapshot | undefined; work: FocusWorkFacts | null
}
export type FocusReadingWindow<T extends Partition> = {
  partitions: ReadonlyMap<string, T>; trimmed: boolean
  nativeCount: number; capturedCount: number; workCount: number; sourceCount: number; readerCount: number; bytes: number
}
export const EMPTY_READING_WINDOW: FocusReadingWindow<never> = {
  partitions: new Map<string, never>(), trimmed: false, nativeCount: 0, capturedCount: 0,
  workCount: 0, sourceCount: 0, readerCount: 0, bytes: 0
}

// A separate Runtime may legitimately use the same local Host and Session ids.
export function focusRecordDeleted(deleted: ReadonlySet<string>, reference: SessionHistoryReference | undefined, runtimeId?: string | null) {
  return runtimeId === undefined && deleted.size > 0 && !!reference &&
    deleted.has(focusContextIdentityKey(reference.hostId, reference.agentSessionId))
}

export function createFocusReadingBudget() {
  // Cache numbers only. A loading/error change may publish the same immutable
  // frame again. Removed frames, work items and identities must remain releasable.
  const frames = new WeakMap<ConversationWindowSnapshot, { native: number; captured: number; bytes: number }>()
  const sizes = new WeakMap<object, number>()
  const encoder = new TextEncoder()
  function size(object: object) {
    let bytes = sizes.get(object)
    if (bytes === undefined) {
      bytes = encoder.encode(JSON.stringify(object)).byteLength
      sizes.set(object, bytes)
    }
    return bytes
  }

  return function admit<T extends Partition>(current: FocusReadingWindow<T>, next: T | { deleted: ReadonlySet<string> }, selected: string, pinned?: string): FocusReadingWindow<T> {
    const { partitions: previous, trimmed: wasTrimmed, ...count } = current
    const partitions = new Map(previous)
    let trimmed = wasTrimmed
    function adjust({ reference, frame, work }: T, delta: 1 | -1) {
      if (reference && !work) count.readerCount += delta
      if (frame) {
        let cost = frames.get(frame)
        if (!cost) {
          let native = 0, captured = 0
          for (const unit of frame.units) for (const record of unit.records) record.original.kind === 'native' ? native++ : captured++
          cost = { native, captured, bytes: conversationWindowSnapshotBytes(frame) }
          frames.set(frame, cost)
        }
        count.sourceCount += delta
        count.nativeCount += delta * cost.native
        count.capturedCount += delta * cost.captured
        count.bytes += delta * cost.bytes
      }
      if (work) {
        let bytes = sizes.get(work)
        if (bytes === undefined) {
          bytes = 0
          for (const item of work.items) {
            bytes += size(item)
            const identity = work.identities?.get(item.id)
            if (identity) bytes += size(identity)
          }
          sizes.set(work, bytes)
        }
        count.workCount += delta * work.items.length
        count.bytes += delta * bytes
      }
    }
    function remove(part: T) {
      partitions.delete(part.scope)
      adjust(part, -1)
    }

    if ('deleted' in next) {
      for (const part of partitions.values()) {
        if (focusRecordDeleted(next.deleted, part.reference, part.runtimeId)) remove(part)
      }
      return partitions.size === previous.size ? current : { partitions, trimmed, ...count }
    }

    const replaced = partitions.get(next.scope)
    if (replaced) remove(replaced)
    else if (next.port && next.reference) {
      // A reconnect can replace the port and Run together. Retire the prior
      // reader by its original address, independently of transport lifetime.
      for (const part of partitions.values()) {
        if (part.port && part.runtimeId === next.runtimeId && part.reference?.hostId === next.reference.hostId &&
          part.reference.agentSessionId === next.reference.agentSessionId) remove(part)
      }
    }
    if (next.work?.trimmed) trimmed = true
    partitions.set(next.scope, next)
    adjust(next, 1)
    // Release whole partitions in oldest-first order. Keep the original
    // selected and pinned frames even when they alone exceed the budget.
    for (const part of partitions.values()) {
      if (count.bytes <= FOCUS_READING_BYTES && count.readerCount <= 16 && count.workCount <= MAX_FOCUS_WORK_RECORDS) break
      if (part.scope === selected || part.scope === pinned) continue
      remove(part)
      trimmed = true
    }
    return { partitions, trimmed, ...count }
  }
}
