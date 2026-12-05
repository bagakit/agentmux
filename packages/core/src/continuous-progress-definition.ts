import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import type { ContinuousProgressLoop } from './continuous-progress-scheduler.js'

export type SchedulePromptSelection =
  | { scope: 'single'; originalAt: number }
  | { scope: 'future'; from: number }
  | { scope: 'all' }

export function parsePromptSelection(value: unknown, code: string): SchedulePromptSelection {
  const p = rpcRecord(value, ['scope', 'originalAt', 'from'], code)
  if (p.scope === 'single' && p.from === undefined) return { scope: 'single', originalAt: time(p.originalAt, code) }
  if (p.scope === 'future' && p.originalAt === undefined) return { scope: 'future', from: time(p.from, code) }
  if (p.scope === 'all' && p.from === undefined && p.originalAt === undefined) return { scope: 'all' }
  return invalid(code)
}

export type ContinuousProgressDefinitionReference = { intentId: string; operationId: string }
/** A selected immutable definition. The original creation operation keeps its own identity. */
export type ContinuousProgressDefinition = ContinuousProgressDefinitionReference & { baseIntentId: string; guidanceRevision: string }
/** Original-operation bookkeeping on the existing loop; never an input or permission receipt. */
export type ContinuousProgressGuidanceAdoption = {
  operationId: string
  requestDigest: string
  actor: { kind: 'user' | 'device'; id: string }
  expectedRevision: number
  oldDefinition: ContinuousProgressDefinitionReference
  newDefinition: ContinuousProgressDefinition
  preparedAt: number
  state: 'prepared' | 'adopted' | 'unconfirmed' | 'refused'
  publishedAt?: number
  issue: string | null
} & ({ guidance: string; prompt?: never } | { prompt: string; guidance?: never; selection?: SchedulePromptSelection })
const invalid = (code: string): never => { throw new AgentMuxError('The original guidance definition or adoption receipt is invalid.', code) }
function id(value: unknown, code: string): string {
  return typeof value === 'string' && !!value.trim() && !/[\0\r\n]/u.test(value) ? value : invalid(code)
}
function time(value: unknown, code: string, minimum = 0): number {
  return Number.isSafeInteger(value) && Number(value) >= minimum ? Number(value) : invalid(code)
}
export function parseContinuousProgressDefinitionReference(value: unknown, code = 'CONTROL_PROTOCOL_ERROR'): ContinuousProgressDefinitionReference {
  const p = rpcRecord(value, ['intentId', 'operationId'], code)
  return { intentId: id(p.intentId, code), operationId: id(p.operationId, code) }
}
export function parseContinuousProgressDefinition(value: unknown, code = 'CONTROL_PROTOCOL_ERROR'): ContinuousProgressDefinition {
  const p = rpcRecord(value, ['intentId', 'operationId', 'baseIntentId', 'guidanceRevision'], code)
  return { intentId: id(p.intentId, code), operationId: id(p.operationId, code), baseIntentId: id(p.baseIntentId, code), guidanceRevision: id(p.guidanceRevision, code) }
}
export function parseContinuousProgressGuidanceAdoption(value: unknown, code = 'CONTROL_PROTOCOL_ERROR'): ContinuousProgressGuidanceAdoption {
  const p = rpcRecord(value, ['operationId', 'requestDigest', 'actor', 'expectedRevision', 'oldDefinition', 'newDefinition', 'guidance', 'prompt', 'selection', 'preparedAt', 'state', 'publishedAt', 'issue'], code)
  const actor = rpcRecord(p.actor, ['kind', 'id'], code)
  if (actor.kind !== 'user' && actor.kind !== 'device' || typeof p.requestDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(p.requestDigest) ||
      (p.guidance === undefined) === (p.prompt === undefined) || typeof p.prompt === 'string' && p.prompt.length > 64 * 1024 ||
      typeof (p.prompt ?? p.guidance) !== 'string' || !String(p.prompt ?? p.guidance).trim() || String(p.prompt ?? p.guidance).includes('\0') ||
      !['prepared', 'adopted', 'unconfirmed', 'refused'].includes(String(p.state)) || !(p.issue === null || typeof p.issue === 'string')) return invalid(code)
  const oldDefinition = parseContinuousProgressDefinitionReference(p.oldDefinition, code), newDefinition = parseContinuousProgressDefinition(p.newDefinition, code)
  const preparedAt = time(p.preparedAt, code), publishedAt = p.publishedAt === undefined ? undefined : time(p.publishedAt, code)
  if (p.selection !== undefined && p.prompt === undefined) return invalid(code)
  if (oldDefinition.intentId === newDefinition.intentId || oldDefinition.operationId === newDefinition.operationId ||
      p.state === 'adopted' && (publishedAt === undefined || p.issue !== null) ||
      (p.state === 'prepared' || p.state === 'refused') && publishedAt !== undefined ||
      (p.state === 'unconfirmed' || p.state === 'refused') && (typeof p.issue !== 'string' || !p.issue.trim())) return invalid(code)
  return { operationId: id(p.operationId, code), requestDigest: p.requestDigest, actor: { kind: actor.kind, id: id(actor.id, code) },
    expectedRevision: time(p.expectedRevision, code, 1), oldDefinition, newDefinition,
    ...(p.prompt === undefined ? { guidance: p.guidance as string } : { prompt: p.prompt as string, ...(p.selection === undefined ? {} : { selection: parsePromptSelection(p.selection, code) }) }),
    preparedAt, state: p.state as ContinuousProgressGuidanceAdoption['state'], ...(publishedAt === undefined ? {} : { publishedAt }), issue: p.issue as string | null }
}
export function parseContinuousProgressGuidanceAdoptions(value: unknown, code = 'CONTROL_PROTOCOL_ERROR'): ContinuousProgressGuidanceAdoption[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1) return invalid(code)
  const records = Array.from(value, item => parseContinuousProgressGuidanceAdoption(item, code))
  if (new Set(records.map(item => item.operationId)).size !== records.length) return invalid(code)
  return records
}

/** Exact immutable content for a Core intent, including a preparation not yet published. */
export function scheduleIntentPrompt(loop: Pick<ContinuousProgressLoop, 'prompt' | 'currentDefinition' | 'guidanceAdoptions'>): string {
  const definition = loop.currentDefinition
  return (definition && loop.guidanceAdoptions?.find(receipt => receipt.newDefinition.intentId === definition.intentId &&
    receipt.newDefinition.operationId === definition.operationId)?.prompt) ?? loop.prompt
}

type PromptRevision = {
  prompt: string
  from: number
  originalAt: number | undefined
  adoption: ContinuousProgressGuidanceAdoption | undefined
}

// The publication instant itself is read-only. Older unscoped revisions are series edits.
function revision(prompt: string, changedAt: number, selection?: SchedulePromptSelection,
  adoption?: ContinuousProgressGuidanceAdoption): PromptRevision {
  return { prompt, adoption, from: Math.max(changedAt + 1, selection?.scope === 'future' ? selection.from : 0),
    originalAt: selection?.scope === 'single' ? selection.originalAt : undefined }
}

/** Newest first, across migration. Only the exact intent reader may see unpublished content. */
export function* schedulePromptRevisions(loop: ContinuousProgressLoop): Generator<PromptRevision> {
  const thread = loop.threadPromptRevisions ?? []
  for (let i = thread.length - 1; i >= 0; i--) {
    const edit = thread[i]!
    yield revision(edit.prompt, edit.recordedAt, edit.selection)
  }
  const migration = loop.threadMigration
  if (migration?.prompt !== undefined) yield revision(migration.prompt, migration.recordedAt)
  const direct = loop.guidanceAdoptions ?? []
  for (let i = direct.length - 1; i >= 0; i--) {
    const edit = direct[i]!
    if (edit.publishedAt !== undefined && edit.prompt !== undefined)
      yield revision(edit.prompt, edit.publishedAt, edit.selection, edit)
  }
}

export function scheduleOriginalAt(loop: ContinuousProgressLoop, at: number): number {
  return loop.occurrenceOverrides?.entries.find(entry => entry.at === at)?.originalAt ?? at
}

function selectedPrompt(loop: ContinuousProgressLoop, at: number): PromptRevision | undefined {
  if (!loop.guidanceAdoptions && !loop.threadPromptRevisions && !loop.threadMigration) return
  const originalAt = scheduleOriginalAt(loop, at)
  let series: PromptRevision | undefined
  for (const edit of schedulePromptRevisions(loop)) {
    if (at < edit.from) continue
    if (edit.originalAt === originalAt) return edit
    if (edit.originalAt === undefined) series ??= edit
  }
  return series
}

/** Lifecycle writes cover each still-selectable direct intent once, including restorable skips. */
export function* liveScheduleIntents(loop: ContinuousProgressLoop, now: number): Generator<ContinuousProgressLoop> {
  if (!loop.currentDefinition || loop.managedSource) { yield loop; return }
  const moves = new Map<number, number>()
  let earliest = loop.nextCheckAt
  for (const { originalAt, at } of loop.occurrenceOverrides?.entries ?? []) {
    if (at !== null) moves.set(originalAt, at)
    else if (originalAt > Math.max(now, loop.lastOccurrenceAt ?? -1)) earliest = Math.min(earliest, originalAt)
  }
  const singles = new Set<number>()
  let from = Infinity
  for (const { adoption, originalAt, from: start } of schedulePromptRevisions(loop)) {
    if (!adoption) continue
    if (originalAt !== undefined) {
      const at = moves.get(originalAt) ?? originalAt
      if (singles.has(originalAt) || at < earliest || at < start) continue
      singles.add(originalAt)
    } else {
      if (from <= earliest || start >= from) continue
      from = start
    }
    // This projection is for a single Core save. Avoid rescanning the entire history per intent.
    yield { ...loop, futureIntentId: adoption.newDefinition.intentId, currentDefinition: adoption.newDefinition,
      guidanceAdoptions: [adoption] }
  }
  if (from > earliest) {
    const { currentDefinition, ...base } = loop
    yield { ...base, futureIntentId: currentDefinition.baseIntentId }
  }
}

/** A due read selects one immutable intent without repointing the arrangement or rewriting history. */
export function scheduleOccurrenceIntent(loop: ContinuousProgressLoop): ContinuousProgressLoop {
  if (!loop.currentDefinition || loop.managedSource || loop.threadSpace || loop.moteWork) return loop
  const selected = selectedPrompt(loop, loop.nextCheckAt)?.adoption?.newDefinition
  if (selected?.intentId === loop.currentDefinition.intentId) return loop
  const { currentDefinition, ...rest } = loop
  return selected ? { ...rest, futureIntentId: selected.intentId, currentDefinition: selected }
    : { ...rest, futureIntentId: currentDefinition.baseIntentId }
}

export function scheduleDefinitionPrompt(loop: ContinuousProgressLoop, at = loop.nextCheckAt): string {
  if (loop.pendingCompletion?.prompt !== undefined && at === loop.nextCheckAt) return loop.pendingCompletion.prompt
  return selectedPrompt(loop, at)?.prompt ?? loop.prompt
}
