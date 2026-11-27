import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { agentInputJournalKey, type AgentInputWaitJournalRecord, type AgentInputWaitReason } from './agent-input-wait.js'
import type { DeliveryFailure } from './delivery-attempt.js'

type InputControl = Extract<AgentInputWaitJournalRecord, { kind: 'input-control' }>
type StackSource = { sequence: number; revision: string }
export type StoredWaitingControl = InputControl & { waitingStackSources?: Array<StackSource | null> }

function waitingFailure(waiting: AgentInputWaitReason | undefined): DeliveryFailure | undefined {
  if (waiting?.phase === 'native-environment') return waiting.observation?.failure
  return waiting && 'failure' in waiting ? waiting.failure : undefined
}

function failureAt(waiting: AgentInputWaitReason | undefined, depth: number): DeliveryFailure | undefined {
  let failure = waitingFailure(waiting)
  for (let offset = 0; offset < depth; offset++) failure = failure?.cause
  return failure
}

export function mapWaitingFailure(waiting: AgentInputWaitReason, map: (failure: DeliveryFailure, depth: number) => DeliveryFailure): AgentInputWaitReason {
  const failure = waitingFailure(waiting)
  if (!failure) return waiting
  const visit = (source: DeliveryFailure, depth = 0): DeliveryFailure => {
    const current = map(source, depth)
    return source.cause && depth < 2 ? { ...current, cause: visit(source.cause, depth + 1) } : current
  }
  if (waiting.phase === 'native-environment') {
    return { ...waiting, observation: { ...waiting.observation!, failure: visit(failure) } }
  }
  return { ...waiting, failure: visit(failure) } as AgentInputWaitReason
}

function stackRevision(stack: string): string {
  // Hash the JSON bytes so lone surrogate code units also have exact identities.
  return 'sha256:' + createHash('sha256').update(JSON.stringify(stack)).digest('hex')
}

function readOriginalStack(db: DatabaseSync, record: InputControl, candidate: unknown, depth: number): string | undefined {
  const source = candidate as StackSource | null
  if (!source || typeof source !== 'object' || Object.keys(source).length !== 2 || !Number.isSafeInteger(source.sequence) ||
      source.sequence < 1 || source.sequence >= record.sequence ||
      typeof source.revision !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(source.revision)) return
  try {
    const row = db.prepare('SELECT json FROM records WHERE sequence=?').get(source.sequence)
    if (!row) return
    const original = JSON.parse(String(row.json)) as AgentInputWaitJournalRecord
    if (original.kind !== 'input-control' || original.sequence !== source.sequence || !isDeepStrictEqual(original.control.ref, record.control.ref)) return
    // Only the named, physically inline slot can supply the original stack.
    const stack = failureAt(original.control.waiting, depth)?.stack
    if (typeof stack === 'string' && stackRevision(stack) === source.revision) return stack
  } catch { /* The independently addressable diagnostic remains available through its original log ID. */ }
}

/** Compare against the previous control position while it still owns input_intents.control_sequence. */
export function encodeAppendedWaitingControl(db: DatabaseSync, record: InputControl): string {
  const waiting = record.control.waiting
  if (!waitingFailure(waiting)) return JSON.stringify(record)
  const previous = db.prepare(`SELECT r.json FROM input_intents i JOIN records r ON r.sequence=i.control_sequence
    WHERE i.input_id=?`).get(agentInputJournalKey(record.control.ref.key))
  if (!previous) return JSON.stringify(record)
  const original = JSON.parse(String(previous.json)) as AgentInputWaitJournalRecord | StoredWaitingControl
  if (original.kind !== 'input-control' || !isDeepStrictEqual(original.control.ref, record.control.ref)) return JSON.stringify(record)

  const waitingStackSources: Array<StackSource | null> = []
  const compact = mapWaitingFailure(waiting!, (failure, depth) => {
    const { stack, ...facts } = failure
    // Short stacks cost less inline than a checked reference.
    if (typeof stack !== 'string' || stack.length < 256) return failure
    if (failureAt(original.control.waiting, depth)?.stack === stack) {
      waitingStackSources[depth] = { sequence: original.sequence, revision: stackRevision(stack) }
    } else {
      const prior = 'waitingStackSources' in original ? original.waitingStackSources?.[depth] : undefined
      if (!prior || readOriginalStack(db, original, prior, depth) !== stack) return failure
      waitingStackSources[depth] = prior
    }
    return facts
  })
  if (!waitingStackSources.length) return JSON.stringify(record)
  return JSON.stringify({ ...record, control: { ...record.control, waiting: compact }, waitingStackSources })
}

export function decodeReferencedWaitingStacks(db: DatabaseSync, { waitingStackSources, ...record }: StoredWaitingControl): InputControl {
  if (!Array.isArray(waitingStackSources) || !record.control.waiting) return record
  const waiting = mapWaitingFailure(record.control.waiting, (failure, depth) => {
    const source = waitingStackSources[depth]
    if (!source || failure.stack !== undefined) return failure
    const stack = readOriginalStack(db, record, source, depth)
    return stack === undefined ? { ...failure, truncated: true } : { ...failure, stack }
  })
  return { ...record, control: { ...record.control, waiting } }
}

/** Confirm the complete declared dependency of a held or captured record. */
export function hasOriginalWaitingStacks(db: DatabaseSync, rawRecord: unknown): boolean {
  const record = rawRecord as StoredWaitingControl
  if (!record || typeof record !== 'object') return false
  if (!Object.hasOwn(record, 'waitingStackSources')) return true
  const sources = record.waitingStackSources
  if (record.kind !== 'input-control' || !Number.isSafeInteger(record.sequence) || !record.control ||
      !Array.isArray(sources) || !sources.length || sources.length > 3) return false
  return sources.some(source => source !== null) && sources.every((source, depth) => {
    if (source === null) return true
    const failure = failureAt(record.control.waiting, depth)
    return failure !== undefined && failure.stack === undefined && readOriginalStack(db, record, source, depth) !== undefined
  })
}
