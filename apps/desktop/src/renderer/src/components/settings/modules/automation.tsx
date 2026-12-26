import { normalizeAgentContinuityPolicy } from '@agentmux/core/agent-session-recovery'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { resolveAutomationPreferences } from '../../../../../shared/automation-preferences'
import { AutomationMattersPane } from '../automation/AutomationMattersPane'
import { AutomationHooksPane } from '../automation/AutomationHooksPane'
import { CheckInDefaultsPane, ProgressDefaultsPane, ScheduleDefaultsPane } from '../automation/TaskDefaults'
import { ContinuationSettingsPane } from '../ContinuationSettingsPane'
import { saveContinuitySettings } from '../save-continuity-settings'
import type { SettingsModule } from '../settings-catalog'

const automation = { group: 'toolkit', branch: 'Automation' } as const

export const schedulesSettingsModule = {
  // Keep the original public settings destination for the first Automation page.
  id: 'automation', archetype: 'preference', ...automation, title: 'Schedules', icon: semanticIconComponent('object.schedule'),
  description: 'Choose the timezone for new scheduled tasks.',
  keywords: 'calendar schedule time zone arrangement 自动化 日历 安排 定时 时区',
  searchTargets: [{ id: 'calendarTimezone', title: 'Default arrangement timezone', keywords: 'calendar system IANA local 时区 安排 定时任务 默认时区' }],
  savedSummary: config => resolveAutomationPreferences(config.automation).calendarTimezone || 'System timezone',
  Pane: ScheduleDefaultsPane
} as const satisfies SettingsModule

export const hooksSettingsModule = {
  id: 'automation-hooks', archetype: 'console', ...automation, title: 'Hooks', icon: semanticIconComponent('object.workflow'),
  description: 'Choose which new chats and subscribed sources can start work for a Mote.',
  keywords: 'Mote event trigger heartbeat source subscription calendar mention group direct prompt thread account discovery command reaction @all triage follow-up 自动化 事件触发 消息触发 来源 订阅 日历 私聊 群聊 提示词 账户发现 账号发现 本人命令 表情 全体成员 分诊 跟进',
  savedSummary: () => 'Events by Mote and source',
  Pane: AutomationHooksPane
} as const satisfies SettingsModule

export const mattersSettingsModule = {
  id: 'automation-matters', archetype: 'console', ...automation, title: 'Follow-ups', icon: semanticIconComponent('object.schedule'),
  description: 'Review private suggestions, next steps and commitments for each Mote.',
  keywords: 'Mote follow-up triage board commitment promise overdue due date owner waiting 事项跟进 跟进看板 承诺 到期 逾期 任务 负责人 待办 建议',
  savedSummary: () => 'Private plans and commitments',
  Pane: AutomationMattersPane
} as const satisfies SettingsModule

export const progressSettingsModule = {
  id: 'automation-progress', archetype: 'preference', ...automation, title: 'Continuous Progress', icon: semanticIconComponent('object.automation-continuous'),
  description: 'Set the interval and prompt for new progress tasks.',
  keywords: 'periodic minutes interval instruction 自动化 持续推进',
  searchTargets: [
    { id: 'progressIntervalMs', title: 'Default progress interval', keywords: 'periodic minutes check interval 周期 持续推进 推进间隔' },
    { id: 'progressPrompt', title: 'Default progress prompt', keywords: 'periodic instruction 提示词 推进提示词' }
  ],
  savedSummary: config => `${resolveAutomationPreferences(config.automation).progressIntervalMs / 60_000} min`,
  Pane: ProgressDefaultsPane
} as const satisfies SettingsModule

export const continuationSettingsModule = {
  id: 'automation-continuation', archetype: 'preference', ...automation, title: 'Continuation', icon: semanticIconComponent('action.resume'),
  description: 'Choose whether to continue interrupted work after recovery.',
  keywords: 'interruption recovery fallback 自动化 续行 中断 恢复',
  searchTargets: [
    { id: 'continuationEnabled', title: 'Continue interrupted work', keywords: 'send continuation after recovery 续行 恢复后继续 恢复后续行' },
    { id: 'activeInterruptionFallback', title: 'Use active state when interruption detection is unsupported', keywords: 'provider unsupported active fallback off 兜底 中断' }
  ],
  savedSummary: config => normalizeAgentContinuityPolicy(config.continuity).continuationEnabled ? 'Continue interrupted work' : 'No continuation',
  Pane: ({ config }) => <ContinuationSettingsPane preferences={config.continuity} onSave={saveContinuitySettings} />
} as const satisfies SettingsModule

export const checkInSettingsModule = {
  id: 'automation-check-in', archetype: 'preference', ...automation, title: 'Check-in', icon: semanticIconComponent('action.reply'),
  description: 'Set quiet hours and follow-up limits for new schedules.',
  keywords: 'check in quiet follow-up silence interval budget 自动化 静默时段 安静时段 自动跟进',
  searchTargets: [
    { id: 'checkInQuietStart', title: 'Quiet period starts', keywords: 'follow-up quiet start 静默' },
    { id: 'checkInQuietEnd', title: 'Quiet period ends', keywords: 'follow-up quiet end 静默' },
    { id: 'checkInSilenceMs', title: 'Minimum silence before follow-up', keywords: 'quiet follow-up hours 沉默' },
    { id: 'checkInMinIntervalMs', title: 'Minimum follow-up interval', keywords: 'quiet follow-up hours 跟进间隔' },
    { id: 'checkInDailyBudget', title: 'Daily follow-up budget', keywords: 'quiet follow-up local day attempts 每日预算 跟进次数' }
  ],
  savedSummary: config => `Up to ${resolveAutomationPreferences(config.automation).checkInDailyBudget} per day`,
  Pane: CheckInDefaultsPane
} as const satisfies SettingsModule
