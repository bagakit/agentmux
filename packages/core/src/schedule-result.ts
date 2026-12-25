import { AgentMuxError } from './errors.js'
import { isNoteJournalDay } from './note-format-metadata.js'
import { rpcRecord } from './rpc-data.js'
import { parseScheduleDefinitionReference, type ScheduleDefinitionReference } from './agent-schedule-plugin.js'

export type ScheduleOccurrenceReference = {
  scheduleId: string
  occurrenceAt: number
  inputOperationId: string
}

export type TimelineObservation = {
  day: string
  kind: 'observation' | 'inference' | 'correction' | 'withdrawal'
  text: string
  sources: string[]
}

export function isPersonalTrajectory(reference: ScheduleDefinitionReference): boolean {
  return reference.pluginId === 'agentmux.builtins' && reference.scheduleId === 'personal-trajectory'
}

/** A report attributable to the original Agent. Evidence references are authored claims. */
export type ScheduleBusinessResult =
  | { kind: 'summary'; summary: string; sources: string[]; observations?: TimelineObservation[] }
  | { kind: 'no-candidate'; reason: string }
  | { kind: 'method-candidate'; problem: string; method: string; scope: string; falsifier: string; sources: string[]; replaces?: string }

export type ScheduleResultActor = { hostId: string; agentSessionId: string; runId: string }
export type ScheduleResultPublish = { reference: ScheduleOccurrenceReference; result: ScheduleBusinessResult }
export type ScheduleResultRecord = ScheduleResultPublish & {
  definition: ScheduleDefinitionReference
  author: ScheduleResultActor
  publishedAt: number
}

function invalid(code: string): never {
  throw new AgentMuxError('Supply one exact schedule occurrence and a valid business result.', code)
}

function text(value: unknown, max: number, code: string): string {
  return typeof value === 'string' && value.trim() && value.length <= max && !value.includes('\0') ? value : invalid(code)
}

function time(value: unknown, code: string): number {
  return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) < 8_640_000_000_000_000 ? Number(value) : invalid(code)
}

function sources(value: unknown, code: string): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 16) return invalid(code)
  return value.map(source => text(source, 1024, code))
}

export function parseScheduleOccurrenceReference(value: unknown, code: string): ScheduleOccurrenceReference {
  const p = rpcRecord(value, ['scheduleId', 'occurrenceAt', 'inputOperationId'], code)
  return { scheduleId: text(p.scheduleId, 4096, code), occurrenceAt: time(p.occurrenceAt, code),
    inputOperationId: text(p.inputOperationId, 4096, code) }
}

export const MAX_TIMELINE_OBSERVATIONS = 32

export function parseTimelineObservation(value: unknown, code: string): TimelineObservation {
  const p = rpcRecord(value, ['day', 'kind', 'text', 'sources'], code)
  if (!isNoteJournalDay(p.day) || (p.kind !== 'observation' && p.kind !== 'inference' &&
      p.kind !== 'correction' && p.kind !== 'withdrawal')) invalid(code)
  return { day: p.day, kind: p.kind, text: text(p.text, 1024, code), sources: sources(p.sources, code) }
}

function parseScheduleBusinessResult(value: unknown, code: string): ScheduleBusinessResult {
  const kind = rpcRecord(value).kind
  if (kind === 'summary') {
    const p = rpcRecord(value, ['kind', 'summary', 'sources', 'observations'], code)
    const summary = text(p.summary, 4096, code), evidence = sources(p.sources, code)
    if (p.observations === undefined) return { kind, summary, sources: evidence }
    if (!Array.isArray(p.observations) || !p.observations.length || p.observations.length > MAX_TIMELINE_OBSERVATIONS) invalid(code)
    const observations = p.observations.map(item => parseTimelineObservation(item, code))
    if (observations.some(item => item.sources.some(source => !evidence.includes(source)))) invalid(code)
    return { kind, summary, sources: evidence, observations }
  }
  if (kind === 'no-candidate') {
    const p = rpcRecord(value, ['kind', 'reason'], code)
    return { kind, reason: text(p.reason, 4096, code) }
  }
  if (kind === 'method-candidate') {
    const p = rpcRecord(value, ['kind', 'problem', 'method', 'scope', 'falsifier', 'sources', 'replaces'], code)
    return { kind, problem: text(p.problem, 4096, code), method: text(p.method, 4096, code), scope: text(p.scope, 4096, code),
      falsifier: text(p.falsifier, 4096, code), sources: sources(p.sources, code),
      ...(p.replaces === undefined ? {} : { replaces: text(p.replaces, 1024, code) }) }
  }
  return invalid(code)
}

export function parseScheduleResultPublish(value: unknown, code: string): ScheduleResultPublish {
  const p = rpcRecord(value, ['reference', 'result'], code)
  return { reference: parseScheduleOccurrenceReference(p.reference, code), result: parseScheduleBusinessResult(p.result, code) }
}

export function parseScheduleResultRecord(value: unknown, code: string): ScheduleResultRecord {
  const p = rpcRecord(value, ['reference', 'result', 'definition', 'author', 'publishedAt'], code)
  const a = rpcRecord(p.author, ['hostId', 'agentSessionId', 'runId'], code)
  return { ...parseScheduleResultPublish({ reference: p.reference, result: p.result }, code),
    definition: parseScheduleDefinitionReference(p.definition, code),
    author: { hostId: text(a.hostId, 4096, code), agentSessionId: text(a.agentSessionId, 4096, code), runId: text(a.runId, 4096, code) },
    publishedAt: time(p.publishedAt, code) }
}
