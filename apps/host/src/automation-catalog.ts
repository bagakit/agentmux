import { automationRuleKey, isAutomationTime, matchesAutomationQuery, type BatchPlan, type BatchPreview, type Page, type Query, type Row, type RuleRef } from '@agentmux/automation'
import { selectAutomationPage, type Boundary, type Candidate } from '@agentmux/automation/runtime'
import { AgentMuxError, automationHomeRef, canForecastSchedule, continuousProgressRequestDigest as digest, isAgentSchedule, mintObjectId, projectScheduleOccurrences,
  type ContinuousProgressLoop, type ContinuousProgressScheduler, type AutomationHook, type AutomationHookRule } from '@agentmux/core'
import type { HookSubscription } from './context/store.js'
import { automationDefaultName } from './automation-default-name.js'

export type TimingSource = Pick<ContinuousProgressScheduler, 'get' | 'lastSavedOrdinal' | 'savedLoopIdAt' | 'scheduleCandidates'>
  & Partial<Pick<ContinuousProgressScheduler, 'automationNameIndex'>>
type SessionName = (agentSessionId: string) => string | undefined
export type ReadSharing = (after: string, subscriptionId?: string) => {
  items: { subscription: HookSubscription; hook: AutomationHook }[]
  next: string | null
  latestRecording(subscription: HookSubscription): Row['last']
  latestEvent(subscription: HookSubscription, rule: AutomationHookRule): Row['last']
}
type Item = BatchPreview['items'][number]
type Assessment = Pick<BatchPlan['items'][number], 'eligibility' | 'reasonCode'>
const hostId = 'local'

function reference(loop: ContinuousProgressLoop): RuleRef {
  if (isAgentSchedule(loop)) return { hostId, kind: 'schedule', scheduleId: loop.loopId }
  return loop.targetAgentId ? { hostId, kind: 'progress', agentId: loop.targetAgentId, loopId: loop.loopId }
    : { hostId, kind: 'legacy', scopeRef: loop.agentSessionId, sourceRef: loop.loopId }
}

export function executionTarget({ hostId, agentSessionId, providerId, workspacePath }: ContinuousProgressLoop) {
  return { hostId, agentSessionId, providerId, workspacePath }
}

function basis(loop: ContinuousProgressLoop): string {
  return digest([loop.loopId, executionTarget(loop), loop.targetAgentId, loop.moteWork?.mote, loop.moteWork?.kind,
    loop.revision ?? 0, loop.status, loop.pause, loop.managedSource, loop.status === 'paused' && loop.nextCheckAt])
}

function assess(loop: ContinuousProgressLoop, action: BatchPreview['action'], now: number): Assessment {
  if (loop.managedSource || loop.taskSource?.kind === 'goal' || loop.checkIn || loop.subscription)
    return { eligibility: 'managed' }
  if (loop.hostId !== hostId || !loop.creationOperationId || !loop.revision)
    return { eligibility: 'denied', reasonCode: 'original-owner-required' }
  if (loop.moteWork ? loop.moteWork.kind !== 'internal' : !loop.targetAgentId)
    return { eligibility: 'denied', reasonCode: 'original-owner-required' }
  if (loop.status === 'stopped') return { eligibility: 'denied', reasonCode: 'ended' }
  if (loop.lastMutation && 'phase' in loop.lastMutation && loop.lastMutation.phase === 'prepared')
    return { eligibility: 'unknown', reasonCode: 'unsettled' }
  if (action === 'pause') return { eligibility: loop.status === 'active' ? 'ready' : 'unchanged' }
  if (!isAgentSchedule(loop)) return { eligibility: 'denied', reasonCode: 'may-deliver' }
  if (loop.status === 'active') return { eligibility: 'unchanged' }
  if (loop.pause?.reason !== 'manual' || !isAutomationTime(loop.nextCheckAt) || loop.nextCheckAt <= now || loop.pendingCompletion || loop.lastOutcome === 'unknown')
    return { eligibility: 'denied', reasonCode: 'may-deliver' }
  return { eligibility: 'ready' }
}

export function qualify(loop: ContinuousProgressLoop | undefined, item: Item, action: BatchPreview['action'], now: number): Assessment {
  if (item.ref.hostId !== hostId) return { eligibility: 'denied', reasonCode: 'wrong-host' }
  if (item.ref.kind !== 'schedule' && item.ref.kind !== 'progress') return { eligibility: 'denied', reasonCode: 'original-owner-required' }
  if (!loop) return { eligibility: 'unknown', reasonCode: 'unavailable' }
  if (automationRuleKey(reference(loop)) !== automationRuleKey(item.ref) || basis(loop) !== item.basis)
    return { eligibility: 'conflict', reasonCode: 'changed' }
  return assess(loop, action, now)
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
function timingTitle(loop: ContinuousProgressLoop, calendarTime: string, timing: TimingSource, sessionName?: SessionName): string {
  const schedule = isAgentSchedule(loop)
  if (schedule && loop.displayTitle) return loop.displayTitle
  if (loop.subscription?.definition.title) return firstLine(loop.subscription.definition.title)
  if (sessionName && loop.hostId === hostId && loop.agentSessionId && !loop.moteWork) {
    const label = sessionName(loop.agentSessionId)
    const title = label && automationDefaultName(loop, label, timing.automationNameIndex?.(loop.loopId))
    if (title) return title
  }
  const category = loop.taskSource?.kind === 'goal' ? 'Goal supervision' : loop.managedSource ? 'Mote heartbeat'
    : loop.checkIn ? 'Quiet follow-up' : loop.moteWork?.kind === 'group' ? 'Group assignment'
    : loop.moteWork?.kind === 'direct' ? 'Private assignment' : !schedule ? 'Continuous progress' : undefined
  if (loop.calendar) {
    const { kind } = loop.calendar
    const recurrence = kind[0]!.toUpperCase() + kind.slice(1)
    return (category ? category + ' · ' + kind : recurrence) + ' · ' + calendarTime
  }
  if (loop.afterMs !== undefined) {
    const when = isAutomationTime(loop.nextCheckAt)
      ? new Date(loop.nextCheckAt).toISOString().split('.')[0]!.replace('T', ' ') + ' UTC'
      : 'after ' + duration(loop.afterMs)
    return (category ?? 'Once') + ' · ' + when
  }
  return (category ? category + ' · every ' : 'Every ') + duration(loop.everyMs ?? loop.intervalMs)
}

type Titles = ReadonlyMap<string, string>
function named(row: Row, titles?: Titles): Row {
  if (titles?.size) row.title = titles.get(automationRuleKey(row.ref)) ?? row.title
  return row
}

function timingRow(loop: ContinuousProgressLoop, now: number, timing: TimingSource, sessionName?: SessionName, titles?: Titles): Row {
  const ref = reference(loop)
  const goalId = loop.taskSource?.kind === 'goal' ? loop.taskSource.goalId : undefined
  const spaceId = loop.moteWork?.mote.spaceId ?? loop.threadSpace?.spaceId
  const homeRef = spaceId && automationHomeRef(spaceId)
  const target: Row['target'] = loop.moteWork ? { kind: 'mote', id: homeRef!, label: 'Mote' }
    : loop.targetAgentId ? { kind: 'agent', id: loop.targetAgentId, label: loop.targetAgentId }
    : { kind: 'legacy', id: loop.agentSessionId, label: loop.agentSessionId }
  const origin = goalId ? 'goal' : loop.managedSource ? 'heartbeat' : loop.subscription ? 'subscription' : 'manual'
  const { calendar, lastTickAt, lastOutcome, lastTickId } = loop
  // Preparation can fail before the first occurrence. Keep that fact separate
  // from the recorded pause state, without inventing a tick or a timestamp.
  const invalidNext = loop.status !== 'stopped' && !isAutomationTime(loop.nextCheckAt)
  const invalidLast = lastTickAt !== undefined && !isAutomationTime(lastTickAt)
  const issue = invalidNext || invalidLast || loop.pause?.reason === 'timing-unrepresentable' ? 'invalid-time'
    : loop.pause?.reason === 'preparation' && lastOutcome === 'unknown' ? 'preparation-unconfirmed' : undefined
  const outcome = loop.pendingCompletion || !lastOutcome ? 'unknown' : lastOutcome === 'sent' ? 'submitted' : lastOutcome
  const interval = loop.everyMs ?? loop.afterMs ?? loop.intervalMs
  const weekday = calendar?.weekday && ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][calendar.weekday - 1]
  const monthDay = calendar?.day && (calendar.month ? calendar.month + '/' + calendar.day : 'day ' + calendar.day)
  const calendarTime = calendar ? [calendar.date, weekday, monthDay, calendar.time].filter(Boolean).join(' ') : ''
  const ruleLabel = calendar ? calendar.kind + ' ' + calendarTime + ' ' + calendar.timezone
    : (loop.afterMs ? 'once · ' : '') + (interval % 60000 === 0 ? interval / 60000 + ' min' : interval / 1000 + ' s')
  const actions = ['inspect']
  if (!loop.managedSource && !goalId) actions.push('manage')
  for (const action of ['pause','resume-schedule'] as const) if (assess(loop, action, now).eligibility === 'ready') actions.push(action)
  const title = titles?.size ? titles.get(automationRuleKey(ref)) : undefined
  return { ref, target, title: title ?? timingTitle(loop, calendarTime, timing, sessionName), ruleLabel,
    origin, basis: basis(loop), state: loop.status, actions, targetHostId: loop.hostId,
    ...(loop.agentSessionId && { agentSessionId: loop.agentSessionId }), ...(homeRef && { homeRef }), ...(goalId && { goalId }),
    ...(issue && { issue }),
    ...(loop.status === 'active' && !invalidNext && { nextEligibleAt: loop.nextCheckAt }),
    ...(lastTickAt !== undefined && !invalidLast && { last: { at: lastTickAt, kind: outcome,
      ...(lastTickId && outcome !== 'skipped' && { occurrenceRef: lastTickId }) } }) }
}

function *sharingRows(read: ReadSharing, query: Query, after = '', titles?: Titles, exact?: string): Generator<Candidate> {
  // Resolve the inventory filter before consulting either receipt journal.
  // Attention and chronology still use the final row, with its own receipt.
  const filter = { ...query, view: 'all' as const }
  while (true) {
    const page = read(after, exact)
    for (const { subscription, hook } of page.items) {
      const homeRef = automationHomeRef(subscription.target.spaceId)
      const { subscriptionId } = subscription
      // A single subscription can span pages. Resume from its predecessor
      // and skip only the already returned rules on this subscription.
      const resumeAfter = after
      after = subscriptionId
      const target = { kind: 'mote' as const, id: homeRef, label: 'Mote' }
      const prefix = '1:' + Buffer.from(subscriptionId).toString('hex') + '!'
      const receiving = subscription.active && subscription.receiving !== false && hook.context?.receiving !== false
      const common = { homeRef, target, origin: 'subscription' as const, actions: ['inspect', 'manage'] }
      const source = hook.source.adapterId
      if (hook.enabled && query.view !== 'attention') {
        const row: Row = {
          ...common, title: source, ruleLabel: 'Recording', state: receiving ? 'active' : 'paused',
          ref: { kind: 'recording', hostId, homeRef, subscriptionId },
          basis: digest([subscriptionId, subscription.deliveryRevision, hook.enabled, receiving]),
        }
        if (matchesAutomationQuery(filter, named(row, titles))) {
          const last = exact === undefined && page.latestRecording(subscription)
          if (last) row.last = last
          yield { resumeAfter, position: prefix, row }
        }
      }
      if (query.kind === 'recording') continue
      for (const rule of [...(hook.rules ?? [])].sort((a,b) => a.event < b.event ? -1 : a.event === b.event ? 0 : 1)) {
        const { destination, event } = rule
        const id = destination?.kind === 'agent' ? destination.agentId : destination?.kind === 'thread' ? destination.threadId : undefined
        const kind = destination?.kind
        const row: Row = {
          ...common, ...(id && kind && { target: { kind, id, label: id } }),
          title: source, ruleLabel: event,
          state: rule.issue || hook.executable === false && rule.enabled ? 'unknown' : receiving && rule.enabled ? 'active' : 'paused',
          ref: { kind: 'event', hostId, homeRef, subscriptionId, event },
          basis: digest([subscriptionId, subscription.deliveryRevision, receiving, event, rule.revision]),
        }
        if (!matchesAutomationQuery(filter, named(row, titles))) continue
        const last = exact === undefined && page.latestEvent(subscription,rule)
        if (last) row.last = last
        yield { resumeAfter, position: prefix + event, row }
      }
    }
    if (exact !== undefined || !page.next) return
    after = page.next
  }
}

type Cursor = { binding: string; after: Boundary; through: number | undefined; end: string | undefined; resumeAfter: string | undefined }

export class AutomationCatalog {
  private readonly cursors = new Map<string, Cursor>()
  constructor(private readonly timing: () => TimingSource | undefined, private readonly sharing?: ReadSharing) {}

  /** Resolve the original reference without reading activity or projecting occurrences. */
  current(ref: RuleRef, asOf: number, saved: (id: string) => ContinuousProgressLoop | undefined, sessionName?: SessionName): Row | undefined {
    if (ref.kind === 'event' || ref.kind === 'recording') {
      if (!this.sharing) return
      const query = { scope: { kind: 'authorized' }, view: 'all', kind: ref.kind } as const
      for (const { row } of sharingRows(this.sharing, query, '', undefined, ref.subscriptionId))
        if (automationRuleKey(row.ref) === automationRuleKey(ref)) return row
      return
    }
    const id = ref.kind === 'schedule' ? ref.scheduleId : ref.kind === 'progress' ? ref.loopId : ref.sourceRef
    const timing = this.timing()
    if (!timing) return
    const loop = timing.get(id)
    const durable = loop && saved(id)
    if (loop && durable && basis(loop) === basis(durable)) return timingRow(durable, asOf, timing, sessionName)
  }

  list(actor: string, query: Query, asOf: number, titles?: Titles, sessionName?: SessionName): Page {
    const { cursor, ...filter } = query
    const binding = digest([actor, filter])
    const previous = cursor ? this.cursors.get(cursor) : undefined
    const timing = previous && previous.through === undefined ? undefined : this.timing()
    const through = previous?.through ?? timing?.lastSavedOrdinal()
    const end = through === undefined ? undefined : timing?.savedLoopIdAt(through)
    if (cursor && (!previous || previous.binding !== binding || previous.end !== end))
      throw new AgentMuxError('Refresh the original Automation view before continuing.', 'SCHEDULE_LIST_SCOPE_CHANGED')
    const coverage: Page['coverage'] = []
    const sharing = this.sharing
    const natural = query.view === 'all' || query.view === 'attention'
    const start = natural ? previous?.after[1] : undefined
    function *source(): Generator<Candidate> {
      if (!query.kind || !['event', 'recording'].includes(query.kind)) {
        const status: Page['coverage'][number] = { source: 'timing', state: timing ? 'complete' : 'unavailable' }
        coverage.push(status)
        if (timing && through !== undefined && query.scope.kind !== 'thread' && !start?.startsWith('1:')) {
          const scope = query.scope.kind === 'agent' ? { targetAgentId: query.scope.id } : {}
          for (const { record, ordinal } of timing.scheduleCandidates(scope, start ? Number(start.slice(2)) : -1, through)) {
            if (query.kind && reference(record).kind !== query.kind) continue
            const row = timingRow(record, asOf, timing, sessionName, titles)
            const candidate: Candidate = { position: '0:' + String(ordinal).padStart(16, '0'), row }
            if (query.window && row.ref.kind === 'schedule') candidate.project = window => {
              const work = record.moteWork
              const assignment = work && work.kind !== 'internal' ? { kind: work.kind } : undefined
              try {
                const occurrences = [...projectScheduleOccurrences([record], window, asOf)]
                const publishedAt = record.lastMotePublication?.occurrenceAt
                return { occurrences,
                  ...(assignment && { assignment: publishedAt !== undefined && occurrences.some(item =>
                    item.kind === 'last-accepted' && item.at === publishedAt) ? { ...assignment, publishedAt } : assignment }),
                  forecastBlocked: !canForecastSchedule(record),
                  ...(record.status === 'paused' && record.pause?.reason === 'input-unconfirmed' && { inputUnconfirmed: true as const }) }
              } catch {
                // A calendar can become unreadable after admission. Retain the
                // rule itself and distinguish missing evidence from an empty window.
                status.state = 'partial'
                status.issue = 'schedule-occurrences-unconfirmed'
                return { forecastBlocked: true, ...(assignment && { assignment }) }
              }
            }
            yield candidate
          }
        }
      }
      if (!query.kind || query.kind === 'event' || query.kind === 'recording') {
        const status: Page['coverage'][number] = { source: 'subscriptions', state: sharing ? 'complete' : 'unavailable' }
        coverage.push(status)
        if (sharing && query.view !== 'upcoming') {
          try { yield* sharingRows(sharing,query,previous?.resumeAfter,titles) }
          catch { status.state = 'partial'; status.issue = 'subscription-read-unconfirmed' }
        }
      }
    }
    const { rows, next, resumeAfter } = selectAutomationPage(query, source(), previous?.after)
    if (!next) return { asOf, rows, coverage }
    const nextCursor = mintObjectId()
    if (this.cursors.size >= 64) this.cursors.delete(this.cursors.keys().next().value!)
    this.cursors.set(nextCursor, { binding, after: next, through, end, resumeAfter })
    return { asOf, rows, coverage, nextCursor }
  }
}
