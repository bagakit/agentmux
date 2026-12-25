import { normalizeAutomationTitle } from '@agentmux/automation'
import { automationNameKind, usesAutomationCalendarCaption, type AutomationNameKind, type ContinuousProgressLoop } from '@agentmux/core'

const tasks = {
  once: '一次性任务', calendar: '日历任务', loop: 'LOOP任务', progress: '持续推进任务',
  heartbeat: '心跳任务', 'check-in': '跟进任务', goal: '目标监督任务', group: '群组指派', direct: '私聊指派'
} satisfies Record<AutomationNameKind, string>

// Older Agent-created calendar entries already have a public subject and civil time.
// Preserve the original time even for a moved occurrence.
function calendarCaption(calendar: NonNullable<ContinuousProgressLoop['calendar']>): string {
  const { kind, time } = calendar
  switch (kind) {
    case 'once': return calendar.date + ' ' + time
    case 'daily': return '每天 ' + time
    case 'weekly': return '每周' + '一二三四五六日'[calendar.weekday! - 1] + ' ' + time
    case 'monthly': return '每月' + calendar.day + '日 ' + time
    case 'yearly': return '每年' + calendar.month + '月' + calendar.day + '日 ' + time
  }
}

/** A default is a presentation of the original rule. It never edits the
 * creation payload and cannot overwrite a user name or a subscribed title. */
export function automationDefaultName(loop: Readonly<ContinuousProgressLoop>, label: string | undefined,
  index: number | undefined): string | undefined {
  if (loop.displayTitle || loop.subscription || !label) return
  const subject = label.trim()
  if (!subject || [loop.agentSessionId, loop.targetAgentId, loop.loopId, loop.workspacePath].includes(subject) ||
      /^(?:[~/]|[A-Za-z]:[\\/]|file:|\.\.?\/)/iu.test(subject)) return
  const caption = usesAutomationCalendarCaption(loop)
  if (!caption && !index) return
  const suffix = caption
    ? ' · ' + calendarCaption(loop.calendar)
    : '的' + tasks[automationNameKind(loop)] + '-' + String(index).padStart(2, '0')
  const prefix = Array.from(subject)
  const budget = 80 - Array.from(suffix).length
  return normalizeAutomationTitle((prefix.length > budget ? prefix.slice(0, budget - 1).join('') + '…' : subject) + suffix)
}
