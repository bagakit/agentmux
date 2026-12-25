import { win32 } from 'node:path'
import { isAutomationTime, normalizeAutomationTitle } from '@agentmux/automation'
import { automationNameKind, isAgentSchedule, usesAutomationCalendarCaption,
  type AutomationNameKind, type ContinuousProgressLoop, type ContinuousProgressScheduler } from '@agentmux/core'

const tasks: Record<AutomationNameKind, { name: string; category?: string }> = {
  once: { name: '一次性任务' },
  calendar: { name: '日历任务' },
  loop: { name: 'LOOP任务' },
  progress: { name: '持续推进任务', category: 'Continuous progress' },
  heartbeat: { name: '心跳任务', category: 'Mote heartbeat' },
  'check-in': { name: '跟进任务', category: 'Quiet follow-up' },
  goal: { name: '目标监督任务', category: 'Goal supervision' },
  group: { name: '群组指派', category: 'Group assignment' },
  direct: { name: '私聊指派', category: 'Private assignment' }
}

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

function subjectTitle(loop: Readonly<ContinuousProgressLoop>, label: string | undefined, suffix: string): string | undefined {
  if (loop.displayTitle || loop.subscription || !label) return
  const subject = label.trim()
  if (!subject || [loop.agentSessionId, loop.targetAgentId, loop.loopId, loop.workspacePath].includes(subject) ||
      win32.isAbsolute(subject) || /^(?:file:|(?:~|\.{1,2})(?:[\\/]|$))/iu.test(subject)) return
  const prefix = Array.from(subject)
  const budget = 80 - Array.from(suffix).length
  if (budget < 2) return
  return normalizeAutomationTitle((prefix.length > budget ? prefix.slice(0, budget - 1).join('') + '…' : subject) + suffix)
}

/** A default is a presentation of the original rule. It never edits the
 * creation payload and cannot overwrite a user name or a subscribed title. */
export function automationDefaultName(loop: Readonly<ContinuousProgressLoop>, label: string | undefined,
  index: number | undefined): string | undefined {
  if (usesAutomationCalendarCaption(loop)) return subjectTitle(loop, label, ' · ' + calendarCaption(loop.calendar))
  if (index) return subjectTitle(loop, label, '的' + tasks[automationNameKind(loop)].name + '-' + String(index).padStart(2, '0'))
}

function singleTime(at: number) {
  if (isAutomationTime(at)) return new Date(at).toISOString().split('.')[0]!.replace('T', ' ') + ' UTC'
}

/** A suggestion uses the same verified public recipient as the default.
 * A heartbeat describes a check, never the private work it might trigger. */
export function automationNameSuggestion(loop: ContinuousProgressLoop, label: string | undefined) {
  const kind = automationNameKind(loop)
  const calendar = loop.calendar
  const instant = loop.afterMs !== undefined ? singleTime(loop.nextCheckAt) : undefined
  const when = calendar ? calendarCaption(calendar) + ' ' + calendar.timezone
    : loop.afterMs !== undefined ? instant ?? '延时 ' + duration(loop.afterMs)
    : '间隔 ' + duration(loop.everyMs ?? loop.intervalMs)
  const category = calendar && (kind === 'once' || kind === 'calendar') ? '' : tasks[kind].name + ' · '
  const suggestedTitle = subjectTitle(loop, label, ' · ' + category + when)
  return suggestedTitle
    ? { reason: calendar || instant ? 'target-time' : 'target-kind', suggestedTitle } as const
    : { reason: 'needs-purpose' } as const
}

function firstLine(text: string): string {
  const line = text.trimStart().slice(0, 120).split(/[\r\n]/u, 1)[0]!
  return Array.from(line).slice(0, 60).join('').trimEnd()
}

function duration(ms: number): string {
  const h = Math.floor(ms / 3600000)
  const m = Math.floor(ms / 60000) % 60
  const s = (ms % 60000) / 1000
  return [h && h + ' h', m && m + ' min', s && s + ' s'].filter(Boolean).join(' ')
}

// Only the saved execution Session owns this name. A creator, successor,
// remote namesake or the coordinator of a Mote assignment cannot supply it.
export function timingTitle(loop: ContinuousProgressLoop, calendarTime: string,
  timing: Pick<ContinuousProgressScheduler, 'automationNameIndex'>, sessionName?: (id: string) => string | undefined): string {
  if (isAgentSchedule(loop) && loop.displayTitle) return loop.displayTitle
  if (loop.subscription?.definition.title) return firstLine(loop.subscription.definition.title)
  if (sessionName && loop.hostId === 'local' && loop.agentSessionId && !loop.moteWork) {
    const label = sessionName(loop.agentSessionId)
    const title = label && automationDefaultName(loop, label, timing.automationNameIndex(loop.loopId))
    if (title) return title
  }
  const category = tasks[automationNameKind(loop)].category
  if (loop.calendar) {
    const { kind } = loop.calendar
    const recurrence = kind[0]!.toUpperCase() + kind.slice(1)
    return (category ? category + ' · ' + kind : recurrence) + ' · ' + calendarTime
  }
  if (loop.afterMs !== undefined) {
    const when = singleTime(loop.nextCheckAt) ?? 'after ' + duration(loop.afterMs)
    return (category ?? 'Once') + ' · ' + when
  }
  return (category ? category + ' · every ' : 'Every ') + duration(loop.everyMs ?? loop.intervalMs)
}
