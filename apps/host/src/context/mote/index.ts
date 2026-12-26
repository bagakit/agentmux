import { AgentMuxError, type UserContextCaller, type ContinuousProgressLoop, type UserContextPort, type UserContextResultMap } from '@agentmux/core'
import type { MoteMainReader, MoteMainSnapshot } from '@agentmux/core/mote-dialogue'
import { motePresenceSourceId, sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { moteTargetKey } from '../../mote-main-observation.js'
import { denied } from '../store.js'
import type { AutomationHooks, HookOccurrence } from '../../automation-hooks.js'

export type MoteContextOptions = {
  main: MoteMainReader
  assertPrivateAgent(target: MotePreferencesTarget, agent: NonNullable<UserContextCaller['agent']>, assertCurrent: UserContextCaller['assertCurrent']): Promise<void>
}

type Subscriptions = UserContextPort & {
  isTemporary?(subscriptionId:string): boolean
  hasSubscriptions(target: MotePreferencesTarget): boolean
  receiving(subscriptionId: string, revision?: number): boolean
}

// Limit channel I/O across Homes. A page holds up to 50 signals. A busy source
// yields after a bounded burst, keeping its original cursor for the next check.
const parallelSources = 4
const pagesPerSource = 4

type Check = { tick: HookOccurrence; result: Promise<boolean> }
type ActiveCheck = Check & { next?: Check }

/** The original Main, membership and schedule remain authoritative for this Mote. */
export function createMoteContext(options: MoteContextOptions) {
  const shutdown = new AbortController()
  async function qualify(target: MotePreferencesTarget, caller: UserContextCaller & { scheduledMain?: MoteMainSnapshot }) {
    // A scheduled call already has a role snapshot. Recheck that same revision at each
    // authorization boundary instead of nesting a new role lookup inside every assertion.
    const original = caller.scheduledMain ?? await options.main.readCurrentMoteMain(target,caller.signal)
    if (!sameMotePreferencesTarget(original.target, target)) denied()
    // A saved transition records the start of this role. The Main reader verifies
    // its current identity and generation even while that marker stays on disk.
    if (original.status !== 'ready' || original.identity?.hostId !== 'local')
      throw new AgentMuxError('Recheck the original Mote Home and Main role. No subscription was changed.', 'CONTROL_UNAVAILABLE')
    if (caller.agent) {
      const { hostId,agentSessionId } = caller.agent
      if (hostId !== 'local' || original.current?.hostId !== hostId || original.current.sessionId !== agentSessionId) denied()
    }
    const confirm = async () => {
      if (!caller.agent) return
      await options.assertPrivateAgent(target, caller.agent, caller.assertCurrent)
      await options.main.assertCurrent(original, caller.signal)
    }
    const mote = original.identity.moteId
    // One request can yield for profile or platform I/O. Reuse its original
    // role generation, locking only the final recheck and synchronous action.
    const withRole = <T>(work: () => Promise<T>) =>
      caller.agent && options.main.withRole ? options.main.withRole(target, work) : work()
    const recheck = async () => {
      await caller.assertCurrent()
      await confirm()
    }
    const apply = <T>(work: (mote: string) => T) => withRole(async () => {
      await recheck()
      return work(mote)
    })
    const roleKey = JSON.stringify([moteTargetKey(target), mote, original.resource?.zonePath, original.roleRevision, original.current])
    return { confirm, mote, apply, withRole, recheck, roleKey }
  }

  async function authorize(target: MotePreferencesTarget, caller: UserContextCaller & { scheduledMain?: MoteMainSnapshot }) {
    const { confirm, mote } = await qualify(target, caller)
    await confirm()
    return mote
  }

  // Delegation belongs to the subscription. A Main request belongs to one role
  // generation. Serialize only its final checks and synchronous store access with Main changes.
  async function withHookRole<T>(target: MotePreferencesTarget, caller: UserContextCaller, apply: (mote: string) => T,
    prepare?: (mote: string) => Promise<void>) {
    const role = await qualify(target, caller)
    if (prepare) {
      await role.confirm()
      await prepare(role.mote)
    }
    return role.apply(apply)
  }

  // Only coalesce notifications for the same original Home, Main and schedule.
  // A later heartbeat arriving during a slow page still gets a fresh check.
  const active = new Map<string, ActiveCheck>()
  const completed = new Map<string, string>()
  async function heartbeat(owner: Subscriptions, hooks: AutomationHooks, target: MotePreferencesTarget, loop: ContinuousProgressLoop) {
    shutdown.signal.throwIfAborted()
    const { managedSource: source, lastInputRef: ref, agentSessionId } = loop
    if (!source || loop.status !== 'active' || loop.pendingCompletion || loop.lastOutcome !== 'sent' ||
        !ref || ref.managedSource?.sourceId !== source.sourceId || ref.managedSource.revision !== source.revision ||
        ref.inputKey.agentSessionId !== agentSessionId || loop.hostId !== 'local' || !owner.hasSubscriptions(target)) return false
    const tick = { scheduleId: loop.loopId, submissionId: ref.inputKey.submissionId }
    const key = JSON.stringify([moteTargetKey(target), source.sourceId, source.revision, agentSessionId, tick.scheduleId])
    const occurrence = (item: HookOccurrence) => JSON.stringify([key, item.submissionId])
    if (completed.get(source.sourceId) === occurrence(tick)) return true

    const start = (item: HookOccurrence) => {
      const result = sync(owner, hooks, target, source, agentSessionId, item).then(checked => {
        if (checked) completed.set(source.sourceId, occurrence(item))
        return checked
      }).finally(() => {
        if (!active.get(key)?.next) active.delete(key)
      })
      active.set(key, { tick: item, result })
      return result
    }
    const current = active.get(key)
    if (!current) return start(tick)
    if (current.tick.submissionId === tick.submissionId) return current.result
    if (current.next) current.next.tick = tick
    else {
      const resume = () => start(current.next!.tick)
      current.next = { tick, result: current.result.then(resume, resume) }
    }
    return current.next.result
  }

  let inFlight = 0
  const waiting: (() => void)[] = []
  async function sync(owner: Subscriptions, hooks: AutomationHooks, target: MotePreferencesTarget,
    source: NonNullable<ContinuousProgressLoop['managedSource']>, agentSessionId: string, tick: HookOccurrence) {
    const signal = shutdown.signal
    signal.throwIfAborted()
    const main = await options.main.readCurrentMoteMain(target, signal)
    if (main.status !== 'ready' || !main.identity)
      throw new AgentMuxError('The original heartbeat role is unconfirmed. Recheck this Mote Home.', 'CONTROL_UNAVAILABLE')
    if (motePresenceSourceId(main.identity) !== source.sourceId || main.roleRevision !== source.revision ||
      main.current?.sessionId !== agentSessionId || main.current.hostId !== 'local') return false
    const caller = { agent: { agentSessionId, hostId: 'local' }, signal, scheduledMain: main,
      assertCurrent: async () => signal.throwIfAborted() }
    const mote = main.identity.moteId
    async function check(subscriptionId: string, revision?: number) {
      let checked: UserContextResultMap['context.sync']
      let pages = 0
      try {
        do {
          if (!owner.receiving(subscriptionId,revision)) return
          checked = await owner.call('context.sync', { subscriptionId }, caller)
          signal.throwIfAborted()
          pages++
        } while (checked.more && !checked.issue && pages < pagesPerSource)
      } catch (error) {
        signal.throwIfAborted()
        // A pause or revocation invalidates this check. Audience failures remain retryable.
        if (!(error instanceof AgentMuxError && error.code === 'CONTROL_PERMISSION_DENIED' && !owner.receiving(subscriptionId,revision))) throw error
        return options.main.assertCurrent(main, signal)
      }
      // Re-read the committed, authorized position inside the receipt transaction.
      // A previous page can still be unread even when a continuation failed.
      try { hooks.record(checked, mote, tick) }
      catch { throw new AgentMuxError(
        'The Context ready calendar entry is unconfirmed. Check automation history and Host storage. The next heartbeat can retry unread changes.',
        'AUTOMATION_HOOK_WRITE_UNCONFIRMED') }
    }

    // Stream grant pages across the same slots. A blocked source must not hold
    // the rest of its page or prevent discovery of the following page.
    const jobs = new Set<Promise<void>>()
    let failure: { error: unknown } | undefined
    let after: string | null = null
    try {
      do {
        const page: UserContextResultMap['context.ls'] = await owner.call('context.ls', { target, ...(after ? { after } : {}) }, caller)
        for (const { subscriptionId, receiving, deliveryRevision } of page.subscriptions) {
          if (receiving === false || owner.isTemporary?.(subscriptionId)) continue
          if (inFlight < parallelSources) inFlight++
          else await new Promise<void>(resolve => waiting.push(resolve))
          signal.throwIfAborted()
          const job = check(subscriptionId,deliveryRevision).catch(error => { failure ??= { error } }).finally(() => {
            jobs.delete(job)
            const next = waiting.shift()
            if (next) next()
            else inFlight--
          })
          jobs.add(job)
        }
        after = page.next
      } while (after)
    } finally { await Promise.all(jobs) }
    if (failure) throw failure.error
    return true
  }

  return { authorize, withHookRole, qualify, heartbeat, close() {
    shutdown.abort()
    for (const resume of waiting.splice(0)) resume()
    active.clear()
    completed.clear()
  } }
}
