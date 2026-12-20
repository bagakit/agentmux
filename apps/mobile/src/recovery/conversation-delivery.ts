import type { PromptAttempt, PromptWaitControl } from '../conversation/local-drafts'
import type { ConversationEdit, ConversationValue } from './device-workface'

export function sameConversationValue(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) !== Array.isArray(right)) return false
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((item, index) => sameConversationValue(item, right[index]))
  const before = left as Record<string, unknown>, after = right as Record<string, unknown>
  return Object.keys(before).every(key => sameConversationValue(before[key], after[key])) &&
    Object.keys(after).every(key => Object.hasOwn(before, key) || after[key] === undefined)
}

type SavedPrompt = Omit<PromptAttempt, 'message'>
type Update = { value: ConversationValue; conflict?: true }

function address(input: PromptWaitControl | undefined) {
  if (!input) return
  const { stopIntent, stopReceipt, ...owner } = input
  return owner
}
function frozen(prompt: SavedPrompt) {
  const { phase, logId, draft, inputRequested, threadDraftReleased, manualInput, mainThread, ...identity } = prompt
  return { ...identity, manualInput: address(manualInput), mainThread: address(mainThread) }
}
function samePrompt(current: SavedPrompt, next: SavedPrompt, expected: ConversationValue | undefined) {
  if (current.operationId !== next.operationId || !sameConversationValue(frozen(current), frozen(next))) return false
  if (current.draft === next.draft) return true
  // A confirmed non-manual input clears its body. Only its own previous
  // snapshot can identify the draft that was cleared.
  if (!expected || typeof expected !== 'object' || !('operationId' in expected) || expected.operationId !== current.operationId) return false
  return current.phase === 'confirmed' && !current.manualInput && current.draft === '' && expected.draft === next.draft ||
    next.phase === 'confirmed' && !next.manualInput && next.draft === '' && expected.draft === current.draft
}
function stop(prompt: ConversationValue | undefined) {
  const control = prompt && typeof prompt === 'object' && 'operationId' in prompt ? prompt.mainThread ?? prompt.manualInput : undefined
  return { intent: control?.stopIntent, receipt: control?.stopReceipt }
}

// Delivery and stopping a wait have separate receipts. Select a complete
// intent/receipt pair from one writer, never splice two cancellation IDs.
function mergePrompt(current: SavedPrompt, next: SavedPrompt, expected: ConversationValue | undefined): Update | undefined {
  if (current.phase !== 'confirmed' && next.phase !== 'confirmed' || !samePrompt(current, next, expected)) return
  const confirmed = next.phase === 'confirmed' ? next : current
  const old = stop(current), incoming = stop(next), before = stop(expected)
  let control = current, conflict = false
  if (sameConversationValue(old, before)) control = next
  else if (!sameConversationValue(incoming, before) && !sameConversationValue(old, incoming)) {
    if (old.intent && sameConversationValue(old.intent, incoming.intent) && (!old.receipt || !incoming.receipt)) {
      if (incoming.receipt) control = next
    } else conflict = true
  }
  const value = { ...confirmed,
    ...(control.mainThread ? { mainThread: control.mainThread } : {}),
    ...(control.manualInput ? { manualInput: control.manualInput } : {}),
    ...(current.threadDraftReleased || next.threadDraftReleased ? { threadDraftReleased: true as const } : {}) }
  return { value, ...(conflict ? { conflict: true as const } : {}) }
}

export function deliveryUpdate(edit: ConversationEdit, current: ConversationValue | undefined): Update | undefined {
  const { next, expected } = edit
  if (!current || !next || typeof current !== 'object' || typeof next !== 'object' ||
      !('phase' in current) || !('phase' in next)) return
  if ('operationId' in current && 'operationId' in next) return mergePrompt(current, next, expected)
  const rank = (phase: string) => phase === 'confirmed' ? 2 : phase === 'submitted' ? 1 : 0
  const a = rank(current.phase), b = rank(next.phase)
  if (a === b) return
  if ('input' in current && 'input' in next) {
    if (current.runtimeId !== next.runtimeId || current.hostId !== next.hostId || !sameConversationValue(current.input, next.input)) return
  } else if ('original' in current && 'original' in next) {
    if (!current.original || !sameConversationValue(current.original, next.original)) return
  } else return
  return { value: a > b ? current : next }
}

// A merge can add a stop to our live admission, or confirm our pending
// stop's input. Preserve the object held by the in-flight Core operation.
export function adoptConfirmedPrompt(live: PromptAttempt, captured: SavedPrompt, saved: SavedPrompt): boolean {
  if (saved.phase !== 'confirmed' || !samePrompt(captured, saved, captured)) return false
  const control = live.mainThread ?? live.manualInput, merged = saved.mainThread ?? saved.manualInput
  if (control && merged) {
    if (!merged.stopIntent) delete control.stopIntent
    else if (!sameConversationValue(control.stopIntent, merged.stopIntent)) control.stopIntent = merged.stopIntent
    if (!merged.stopReceipt) delete control.stopReceipt
    else if (!sameConversationValue(control.stopReceipt, merged.stopReceipt)) control.stopReceipt = merged.stopReceipt
  }
  if (saved.inputRequested === undefined) delete live.inputRequested
  else live.inputRequested = saved.inputRequested
  if (saved.logId === undefined) delete live.logId
  else live.logId = saved.logId
  if (saved.threadDraftReleased) live.threadDraftReleased = true
  live.phase = 'confirmed'
  return true
}
