import type { AutomaticInputSource } from './automatic-input-source.js'
import type { ScheduleHistoryReading, ScheduleHistoryQuery } from './public-rpc-schedules.js'

type Target = { agentSessionId: string; providerId: string; workspacePath: string }
export type ScheduledPromptHistoryRequest = {
  query: ScheduleHistoryQuery
  target: Target
  definitions: { intentId: string; operationId: string }[]
  managedSource?: AutomaticInputSource
}
export type ScheduledPromptHistory = ScheduleHistoryReading
