import { AgentMuxError, type UserContextCaller, type ContinuousProgressLoop, type UserContextPort, type UserContextResultMap } from '@agentmux/core'
import type { MoteMainReader, MoteMainSnapshot } from '@agentmux/core/mote-dialogue'
import { motePresenceSourceId, sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { denied } from '../store.js'

export type MoteContextOptions = {
  main: MoteMainReader
  assertPrivateAgent(target: MotePreferencesTarget, agent: NonNullable<UserContextCaller['agent']>, assertCurrent: UserContextCaller['assertCurrent']): Promise<void>
}

type Subscriptions = UserContextPort & {
  hasSubscriptions(target: MotePreferencesTarget): boolean
  isRevoked(subscriptionId: string): boolean
}

/** The original Main, membership and schedule remain authoritative for this Mote. */
export function createMoteContext(options: MoteContextOptions) {
  const shutdown = new AbortController()
  async function authorize(target: MotePreferencesTarget, caller: UserContextCaller & { scheduledMain?: MoteMainSnapshot }) {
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
      await options.assertPrivateAgent(target, caller.agent, caller.assertCurrent)
      await options.main.assertCurrent(original,caller.signal)
    }
    return original.identity.moteId
  }

  // Join duplicate notifications while the check is running. A failed check remains retryable.
  const latest = new Map<string, { occurrence: string; check: Promise<boolean> }>()
  async function heartbeat(owner: Subscriptions, target: MotePreferencesTarget, loop: ContinuousProgressLoop) {
    const source = loop.managedSource, ref = loop.lastInputRef
    if (!source || loop.status !== 'active' || loop.pendingCompletion || loop.lastOutcome !== 'sent' ||
        !ref || ref.managedSource?.sourceId !== source.sourceId || ref.managedSource.revision !== source.revision ||
        ref.inputKey.agentSessionId !== loop.agentSessionId || loop.hostId !== 'local' || !owner.hasSubscriptions(target)) return false
    const occurrence = JSON.stringify([source.revision,loop.agentSessionId,ref.inputKey.submissionId])
    const previous = latest.get(source.sourceId)
    if (previous?.occurrence === occurrence) return previous.check
    const check = sync(owner, target, source, loop.agentSessionId)
    latest.set(source.sourceId, { occurrence, check })
    let checked = false
    try {
      checked = await check
      return checked
    } finally {
      if (!checked && latest.get(source.sourceId)?.check === check) latest.delete(source.sourceId)
    }
  }
  async function sync(owner: Subscriptions, target: MotePreferencesTarget, source: NonNullable<ContinuousProgressLoop['managedSource']>, agentSessionId: string) {
    const signal = shutdown.signal
    const main = await options.main.readCurrentMoteMain(target,signal)
    if (main.status !== 'ready' || !main.identity)
      throw new AgentMuxError('The original heartbeat role is unconfirmed. Recheck this Mote Home.', 'CONTROL_UNAVAILABLE')
    if (motePresenceSourceId(main.identity) !== source.sourceId || main.roleRevision !== source.revision ||
      main.current?.sessionId !== agentSessionId || main.current.hostId !== 'local') return false
    const caller = { agent: { agentSessionId, hostId: 'local' }, signal, scheduledMain: main,
      assertCurrent: async () => signal.throwIfAborted() }
    let after: string | null = null
    do {
      const page: UserContextResultMap['context.ls'] = await owner.call('context.ls',{target,...(after ? { after } : {})},caller)
      for (const { subscriptionId } of page.subscriptions) {
        try { await owner.call('context.sync',{ subscriptionId },caller) }
        catch (error) {
          signal.throwIfAborted()
          // Only a proven revocation can be skipped. An audience denial must leave this tick retryable.
          if (!(error instanceof AgentMuxError && error.code === 'CONTROL_PERMISSION_DENIED' && owner.isRevoked(subscriptionId))) throw error
          await options.main.assertCurrent(main,signal)
        }
      }
      after = page.next
    } while (after)
    return true
  }
  return { authorize, heartbeat, close() { shutdown.abort(); latest.clear() } }
}
