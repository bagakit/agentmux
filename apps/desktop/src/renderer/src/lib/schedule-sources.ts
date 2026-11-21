import type { ScheduleCreator } from '@agentmux/core/continuous-progress-scheduler'

export function scheduleCreatorKey(creator: ScheduleCreator): string {
  return JSON.stringify([creator.hostId, creator.agentSessionId])
}
