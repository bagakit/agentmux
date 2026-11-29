import type { MotePresenceReading } from '@agentmux/core/mote-preferences'
import { moteMainRoleRevision } from '@agentmux/core/mote-dialogue'
import type { SavedMoteQuickMode } from './mote-quick-mode'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'

/** A later check can keep an earlier input reference. A pending operation owns its own key. */
export function moteHeartbeatInputMatchesCheck(schedule: ContinuousProgressLoop): boolean {
  const ref = schedule.lastInputRef, pending = schedule.pendingCompletion
  if (!ref) return false
  if (pending) return pending.operationId === ref.inputKey.submissionId &&
    pending.condition?.expectedRun.runId === ref.inputKey.expectedRun.runId &&
    pending.futureIntent?.intentId === ref.futureIntent.intentId && pending.futureIntent?.occurrenceAt === ref.futureIntent.occurrenceAt
  return schedule.lastTickId === ref.inputKey.submissionId ||
    schedule.lastOutcome === 'sent' && schedule.lastOccurrenceAt === ref.futureIntent.occurrenceAt
}

export type MoteHeartbeatPresentation = { state: 'active' | 'paused' | 'attention' | 'unknown' | 'off' | 'unbound'; label: string; detail: string }
/** A stale original reading is retained, but cannot describe a later Main's arrangement. */
export function moteHeartbeatReadingMatchesSource(saved: SavedMoteQuickMode | null) {
  const reading = saved?.maintenance, schedule = reading?.schedule, main = saved?.defaults.conversation
  const changed = schedule && (reading?.status === 'active' || reading?.status === 'paused') && (!main ||
    main.hostId !== schedule.hostId || main.sessionId !== schedule.agentSessionId ||
    schedule.managedSource?.revision !== undefined && schedule.managedSource.revision !== moteMainRoleRevision(saved!.defaults, saved!.document?.revision ?? null))
  return !changed
}
export function moteHeartbeatReadingPresentation(saved: SavedMoteQuickMode | null, unavailable: boolean) {
  if (!unavailable && saved?.defaults.presence?.enabled === false) return moteHeartbeatPresentation({ status: 'disabled', schedule: saved.maintenance?.schedule ?? null, issue: null }, false)
  return moteHeartbeatPresentation(saved?.maintenance, unavailable || !moteHeartbeatReadingMatchesSource(saved))
}
/** Labels describe the original arrangement, never the Agent's health or completed work. */
export function moteHeartbeatPresentation(reading: MotePresenceReading | undefined, unavailable: boolean): MoteHeartbeatPresentation {
  if (unavailable || !reading || reading.status === 'unconfirmed') return { state: 'unknown', label: '巡查状态待核对',
    detail: '暂未确认原巡查安排。可以继续聊天或重新核对。' }
  if (reading.status === 'disabled') return { state: 'off', label: 'Care off', detail: 'Automatic care is switched off in this Mote’s settings.' }
  if (reading.status === 'unbound') return { state: 'unbound', label: 'Care not set up', detail: 'Choose this Mote’s main Agent to arrange automatic checks.' }
  const schedule = reading.schedule
  if (!schedule) return { state: 'unknown', label: '巡查状态待核对', detail: '暂未核对到原巡查安排。' }
  if (schedule.status === 'stopped') return { state: 'off', label: 'Care stopped', detail: 'This original heartbeat arrangement has stopped.' }
  if (schedule.status === 'active') return schedule.lastOutcome === 'unknown'
    ? { state: 'attention', label: '巡查待核对', detail: '还不能确认这次巡查是否送达，可以核对原记录。' }
    : { state: 'active', label: 'Care on', detail: 'Automatic checks are scheduled. A scheduled check does not confirm completed work.' }
  const reason = schedule.pause?.reason
  if (reason === 'manual') return { state: 'paused', label: 'Care paused', detail: 'This arrangement was explicitly paused. Opening it does not resume checks.' }
  if (reason === 'source-disabled') return { state: 'off', label: 'Care off', detail: 'Automatic care was switched off in the original settings.' }
  if (reason === 'source-changed') return { state: 'paused', label: 'Care paused', detail: 'The original heartbeat target changed. This arrangement has not been reassigned.' }
  if (reason === 'execution-ended') return { state: 'paused', label: 'Care paused', detail: 'The original Agent execution ended. Continue through its original recovery options.' }
  if (reason === 'preparation') return { state: 'unknown', label: '巡查准备中', detail: '原安排仍在准备，可以稍后核对。' }
  if (reason === 'input-unconfirmed') return { state: 'attention', label: '巡查待核对', detail: '还不能确认这次巡查是否送达，可以核对原记录。' }
  if (reason === 'persistence-unconfirmed') return { state: 'attention', label: '巡查待核对', detail: '原设备尚未确认保存巡查安排。' }
  if (reason === 'timing-unrepresentable') return { state: 'attention', label: '巡查待核对', detail: '原安排无法计算下一次巡查时间。' }
  return { state: 'unknown', label: '巡查状态待核对', detail: '旧记录没有确认暂停原因，可以核对原安排。' }
}
