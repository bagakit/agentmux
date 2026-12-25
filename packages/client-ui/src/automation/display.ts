import { automationRuleKey, isAutomationAttention, type Query, type Row } from '@agentmux/automation'
import type { SemanticIconId } from '../theme/icon-catalog.js'

/** Never infer a decision or deadline from a label, a host name or an old receipt. */
export function rowKey(row: Row) {
  return automationRuleKey(row.ref)
}
/** A public title is optional and not unique. Keep the original identifier visible through batch review. */
export function repeatedTitles(rows: readonly Row[]) {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const { title } of rows) {
    if (seen.has(title)) repeated.add(title)
    seen.add(title)
  }
  return repeated
}

export function ruleReference({ ref }: Row): string {
  switch (ref.kind) {
    case 'schedule':
      return ref.scheduleId
    case 'progress':
      return ref.loopId
    case 'recording':
      return ref.homeRef + ' / ' + ref.subscriptionId
    case 'event':
      return ref.homeRef + ' / ' + ref.subscriptionId + ' / ' + ref.event
    case 'legacy':
      return ref.scopeRef + ' / ' + ref.sourceRef
  }
}

/** Display only. Keep the catalog label intact for saved queries, RPC validation and actions. */
export function automationRuleLabel({ ref, ruleLabel }: Row): string {
  if (ref.kind !== 'schedule' && ref.kind !== 'progress' && ref.kind !== 'legacy') return ruleLabel
  // Split just the fixed units emitted by the catalog. Carry the fractional digits verbatim.
  const match = /^(once · )?(?:([1-9]\d{0,11}) min|([1-9]\d{0,12})(\.\d{1,3})? s)$/.exec(ruleLabel)
  if (!match) return ruleLabel
  const [, once, minutes, seconds, fraction] = match
  const whole = minutes ? Number(minutes) * 60 : Number(seconds)
  if (whole < (minutes ? 3600 : 60) || !Number.isSafeInteger(whole * 1000)) return ruleLabel
  const h = Math.floor(whole / 3600)
  const m = Math.floor(whole / 60) % 60
  const s = whole % 60
  const parts = [h && h + ' h', m && m + ' min', (s || fraction) && s + (fraction ?? '') + ' s']
  return (once ?? '') + parts.filter(Boolean).join(' ')
}

export function kindOf(row: Row) {
  return row.origin === 'goal' || row.origin === 'heartbeat' ? row.origin : row.ref.kind
}
export type Kind = ReturnType<typeof kindOf>
export const symbols: Record<Kind, SemanticIconId> = {
  schedule: 'object.schedule',
  progress: 'object.automation-continuous',
  goal: 'object.goal',
  heartbeat: 'object.heartbeat',
  recording: 'object.activity',
  event: 'object.broadcast',
  legacy: 'object.automation',
}

export function hasTime(row: Row): row is Row & { nextEligibleAt: number } {
  return (
    row.state === 'active' &&
    row.ref.kind !== 'recording' &&
    row.ref.kind !== 'event' &&
    row.nextEligibleAt !== undefined
  )
}
/** The calendar projection may carry an unresolved input before any recorded tick. */
export function needsReview(row: Row) {
  return !!row.inputUnconfirmed || isAutomationAttention(row)
}

export function views(rows: readonly Row[], now: number) {
  return {
    all: rows,
    attention: rows.filter(needsReview),
    upcoming: rows
      .filter(hasTime)
      .filter((row) => row.nextEligibleAt >= now)
      .sort((a, b) => a.nextEligibleAt - b.nextEligibleAt),
    latest: rows.filter((row) => row.last).sort((a, b) => b.last!.at - a.last!.at),
  } satisfies Record<Query['view'], readonly Row[]>
}

export function presentation(locale = 'en', timeZone?: string) {
  const zh = /^zh\b/i.test(locale)
  const t = (en: string, cn: string) => (zh ? cn : en)
  const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...options, timeZone })
  const clock = format({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const calendar = format({ month: 'short', day: 'numeric', weekday: 'short' })
  const date = format({ month: 'short', day: 'numeric' })
  const types: Record<Kind, string> = {
    schedule: t('Schedule', '定时安排'),
    progress: t('Continuous', '持续推进'),
    goal: t('Goal loop', 'Goal 监督'),
    heartbeat: t('Heartbeat', '心跳'),
    recording: t('Recording', '仅记录'),
    event: t('Event', '事件规则'),
    legacy: t('Original target', '原目标'),
  }
  const states = {
    active: t('Enabled', '已启用'),
    paused: t('Paused', '已暂停'),
    stopped: t('Stopped', '已停用'),
    unknown: t('State unknown', '状态未确认'),
  }
  const decisions = new Map([
    ['delivered', t('Delivered', '已投递')],
    ['submitted', t('Submitted', '已提交')],
    ['skipped', t('Skipped', '已跳过')],
    ['failed', t('Failed', '失败')],
    ['unknown', t('Unconfirmed', '结果未确认')],
    ['recorded', t('Recorded', '已记录')],
    ['blocked', t('Blocked', '受阻')],
  ])
  const day = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone })
  const dayKey = (at: number) => day.format(at)
  function stamp(at: number, now: number) {
    return (
      (dayKey(at) === dayKey(now) ? '' : date.format(at) + ' ') + clock.format(at)
    )
  }
  return {
    t,
    types,
    states,
    clock,
    calendar,
    timeZone: clock.resolvedOptions().timeZone,
    stamp,
    dayKey,
    relative(at: number, now: number) {
      const minutes = Math.floor(at / 60_000) - Math.floor(now / 60_000)
      if (minutes < 1) return t('This minute', '本分钟')
      const hours = Math.floor(minutes / 60)
      const rest = minutes % 60
      const parts = [hours && hours + t(' h', ' 小时'), rest && rest + t(' min', ' 分钟')]
      return parts.filter(Boolean).join(' ') + t(' away', '后')
    },
    next(row: Row, now: number) {
      if (row.state !== 'active') return states[row.state]
      if (row.ref.kind === 'event' || row.ref.kind === 'recording') return t('On event', '事件触发')
      return hasTime(row) ? stamp(row.nextEligibleAt, now) : t('Not known', '时间未确认')
    },
    issue(row: Row) {
      const schedule = row.issue === 'preparation-unconfirmed' ? t('Preparation unconfirmed', '准备结果未确认')
        : row.issue === 'invalid-time' ? t('Check timing', '请核对时间') : undefined
      if (!row.inputUnconfirmed) return schedule
      const input = row.assignment ? t('Publication unconfirmed', '发布结果未确认') : t('Input unconfirmed', '接纳结果未确认')
      return schedule ? schedule + ' · ' + input : input
    },
    decision(row: Row) {
      if (row.assignment && row.last?.kind === 'submitted') return t('Assignment submitted', '指派已提交')
      return row.last ? (decisions.get(row.last.kind) ?? row.last.kind) : t('No record', '暂无记录')
    },
    tabs: {
      all: t('All', '全部规则'),
      attention: t('Needs review', '需处理'),
      upcoming: t('Upcoming', '即将检查'),
      latest: t('Recent', '最近记录'),
    },
  }
}
export type Display = ReturnType<typeof presentation>
