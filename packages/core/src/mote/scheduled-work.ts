import { normalizeScheduleDisplayTitle, parseAgentScheduleTiming, type AgentScheduleTiming } from '../agent-schedule.js'
import { continuousProgressRequestDigest } from '../continuous-progress-scheduler.js'
import { AgentMuxError } from '../errors.js'
import { rpcRecord } from '../rpc-data.js'
import { parseMotePreferencesTarget, type MotePreferencesTarget } from './preferences.js'
import type { ScheduleParamsMap, ScheduleResultMap } from '../public-rpc-schedules.js'

export type MoteAssignmentSchedule = AgentScheduleTiming & { checkIn?: never; displayTitle?: string }
export const moteAssignmentScheduleFields = ['calendar', 'afterMs', 'everyMs', 'displayTitle'] as const

/** Normalize the public title before request matching. Never infer it from the assignment body. */
export function parseMoteAssignmentSchedule(p: Record<string, unknown>): Record<string, unknown> {
  parseAgentScheduleTiming({ calendar: p.calendar, afterMs: p.afterMs, everyMs: p.everyMs })
  if (p.displayTitle === undefined) return p
  const displayTitle = normalizeScheduleDisplayTitle(p.displayTitle)
  if (!displayTitle) throw new AgentMuxError('Choose a single-line public schedule title of 1–80 characters.', 'INVALID_CONTROL_REQUEST')
  return { ...p, displayTitle }
}

/** An authorized assignment follows the coordinating Mote, independently of Main rotation. */
export type MoteScheduledRecipient = { moteId: string; generation: string }
export type MoteScheduleThreadPolicy = 'reuse' | 'shared' | 'per-occurrence'
export function isMoteScheduleThreadPolicy(value: unknown): value is MoteScheduleThreadPolicy {
  return value === 'reuse' || value === 'shared' || value === 'per-occurrence'
}
export type MoteInternalSchedule = { kind: 'internal'; mote: MotePreferencesTarget; thread: MoteScheduleThreadPolicy }
export type MoteScheduledWork = { mote: MotePreferencesTarget } & (
  MoteInternalSchedule |
  { kind: 'direct'; peer: MotePreferencesTarget } |
  { kind: 'group'; groupId: string; recipients: MoteScheduledRecipient[] })

export type MoteWorkOccurrence = {
  scheduleId: string
  occurrenceAt: number
  operationId: string
}

export function moteScheduleInputOperationId(scheduleId: string, occurrenceAt: number): string {
  return 'schedule-input-' + continuousProgressRequestDigest([scheduleId, occurrenceAt])
}

export type MoteWorkPublication = Omit<MoteWorkOccurrence, 'scheduleId'> & {
  conversationId: string
  messageId: string
  agentSessionId?: string
  runId?: string
}

export type MoteScheduleContext = {
  schedule(input: ScheduleParamsMap['schedule.create'], work?: MoteScheduledWork): Promise<ScheduleResultMap['schedule.create']>
  readSchedule(input: ScheduleParamsMap['schedule.inspect']): Promise<ScheduleResultMap['schedule.inspect']>
}

export function parseMoteScheduledWork(value: unknown): MoteScheduledWork {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const invalid = (): never => { throw new AgentMuxError('The original Mote assignment audience is invalid.', code) }
  const entry = rpcRecord(value, ['kind', 'mote', 'peer', 'groupId', 'recipients', 'thread'], code)
  const mote = parseMotePreferencesTarget(entry.mote, code)
  if (entry.kind === 'internal') {
    if (entry.peer !== undefined || entry.groupId !== undefined || entry.recipients !== undefined ||
        !isMoteScheduleThreadPolicy(entry.thread)) return invalid()
    return { kind: 'internal', mote, thread: entry.thread }
  }
  if (entry.thread !== undefined) return invalid()
  if (entry.kind === 'direct') {
    const peer = parseMotePreferencesTarget(entry.peer, code)
    if (mote.spaceId === peer.spaceId || entry.groupId !== undefined || entry.recipients !== undefined) return invalid()
    return { kind: entry.kind, mote, peer }
  }
  const id = (input: unknown) => typeof input === 'string' && input.length > 0 && input.length <= 512 && !/[\0\r\n]/u.test(input) ? input : invalid()
  if (entry.kind !== 'group' || entry.peer !== undefined || !Array.isArray(entry.recipients) || entry.recipients.length < 1 || entry.recipients.length > 32) return invalid()
  const recipients = Array.from(entry.recipients, value => {
    const member = rpcRecord(value, ['moteId', 'generation'], code)
    return { moteId: id(member.moteId), generation: id(member.generation) }
  })
  if (recipients.some(recipient => recipient.moteId === mote.spaceId) || new Set(recipients.map(recipient => recipient.moteId)).size !== recipients.length) return invalid()
  return { kind: entry.kind, mote, groupId: id(entry.groupId), recipients }
}
