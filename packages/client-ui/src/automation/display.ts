import { automationRuleKey, isAutomationAttention as needsReview, type Query, type Row } from '@agentmux/automation'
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
export { needsReview }

/** Eligibility is a fact about this Host's snapshot, independent of the last
 * receipt. A timer cannot tell us whether the Agent's work has stalled. */
export function progressCheckDue(row: Row, observedAt: number | undefined) {
  return observedAt !== undefined && (row.ref.kind === 'progress' || row.ref.kind === 'legacy') &&
    hasTime(row) && row.nextEligibleAt <= observedAt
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
    ['pending', t('Pending', '待处理')],
    ['completed', t('Turn ended', '回合已结束')],
    ['cancelled', t('Cancelled', '已取消')],
  ])
  const pauses = new Map<NonNullable<Row['checkPause']>, readonly [string, string]>([
    ['input-unconfirmed', [t('Check input', '核对输入'),
      t('Check the original input receipt before sending again.', '再次发送前，请核对原输入的接纳回执。')]],
    ['persistence-unconfirmed', [t('Save unconfirmed', '保存结果未确认'),
      t('Refresh to verify what the original Host saved before editing again.', '再次修改前，请刷新并核对原主机实际保存的内容。')]],
    ['source-changed', [t('Source changed', '来源已变更'),
      t('Review the changes at the original source before resuming.', '恢复前，请到原目标确认来源发生了哪些变化。')]],
    ['execution-ended', [t('Run ended', '运行已结束'),
      t('Open the original Session to check recovery options.', '请打开原会话查看可用的恢复方式。')]],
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
      if (row.state === 'paused' && row.checkPause === 'manual') return t('Paused manually', '手动暂停')
      if (row.state === 'paused' && row.checkPause === 'goal-wait') return t('Waiting on Goal', '等待目标')
      if (row.state === 'paused' && row.checkPause === 'source-disabled') return t('Source disabled', '来源已停用')
      if (row.state !== 'active') return states[row.state]
      if (row.ref.kind === 'event' || row.ref.kind === 'recording') return t('On event', '事件触发')
      return hasTime(row) ? stamp(row.nextEligibleAt, now) : t('Not known', '时间未确认')
    },
    issue(row: Row) {
      const issue = row.issue === 'preparation-unconfirmed' ? t('Preparation unconfirmed', '准备结果未确认')
        : row.issue === 'invalid-time' ? t('Check timing', '请核对时间')
        : row.checkPause ? pauses.get(row.checkPause)?.[0] : undefined
      if (!row.inputUnconfirmed) return issue
      const input = row.origin === 'goal' ? t('Initial input unconfirmed', '首次输入待核对')
        : row.assignment ? t('Publication unconfirmed', '发布结果未确认') : t('Input unconfirmed', '接纳结果未确认')
      return issue ? issue + ' · ' + input : input
    },
    decision(row: Row) {
      if (row.assignment && row.last?.kind === 'submitted') return t('Assignment submitted', '指派已提交')
      return row.last ? (decisions.get(row.last.kind) ?? row.last.kind) : t('No record', '暂无记录')
    },
    reviewHint(row: Row) {
      if (row.issue === 'invalid-time')
        return t('Check the timing on the original rule before changing it.', '先到原规则核对检查时间，再决定是否修改。')
      if (row.inputUnconfirmed && row.origin === 'goal')
        return t('Open the original Goal to verify the first input before sending again.', '再次发送前，请先打开原目标核对首次输入。')
      const pause = row.checkPause && pauses.get(row.checkPause)
      if (pause) return pause[1]
      if (row.last?.kind === 'unknown' && !row.issue && !row.inputUnconfirmed)
        return t('Check the original record before retrying. The action may have taken effect.',
          '请先核对原记录再决定是否重试。上次操作可能已经生效。')
      if (row.state === 'unknown')
        return t('Refresh to confirm whether this rule is enabled.', '刷新以核对这条规则是否启用。')
      if (row.last?.kind === 'failed')
        return t('Review the failed attempt at its source before retrying.', '重试前请到原目标查看上次失败的原因。')
      if (row.last?.kind === 'blocked')
        return t('Check the original rule for the condition that blocked the last attempt.', '请到原规则核对上次操作受阻的条件。')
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
