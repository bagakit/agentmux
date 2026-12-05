import { AgentMuxError, type ContinuousProgressLoop, type UserContextChannel, type UserContextResultMap } from '@agentmux/core'
import type { MoteMainReader } from '@agentmux/core/mote-dialogue'
import { motePresenceSourceId, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { createUserContextChannels, type ConnectionServices } from '@agentmux/connectors'
import { readOriginalMoteConfiguration } from './mote-resources.js'
import { UserContext } from './user-context.js'
import { denied } from './user-context-store.js'
import type { UserProfile } from './mote-user-profile.js'

export function createHostUserContext(options: {
  path: string; configurationPath: string; main: MoteMainReader
  services(): Promise<Pick<ConnectionServices,'assertOwnAgent'>>
  channels?: readonly UserContextChannel[]
}) {
  const shutdown = new AbortController()
  const owner = new UserContext({
    path: options.path, channels: options.channels ?? createUserContextChannels(),
    async profile() {
      const config = await readOriginalMoteConfiguration(options.configurationPath)
      if (!config || typeof config !== 'object') denied()
      return (config as { profile?: Partial<UserProfile> }).profile
    },
    async authorize(target,caller) {
      const original = await options.main.readCurrentMoteMain(target,caller.signal)
      if (original.status !== 'ready' || original.identity?.hostId !== 'local' || original.transition)
        throw new AgentMuxError('Recheck the original Mote Home and Main role. No subscription was changed.', 'CONTROL_UNAVAILABLE')
      if (caller.agent) {
        const { hostId,agentSessionId } = caller.agent
        if (hostId !== 'local' || original.current?.hostId !== hostId || original.current.sessionId !== agentSessionId) denied()
        const { assertOwnAgent } = await options.services()
        if (!assertOwnAgent) denied()
        await assertOwnAgent(target,{ agentHostId: hostId, actor: { kind:'agent',id:agentSessionId },assertCurrent: caller.assertCurrent })
        await options.main.assertCurrent(original,caller.signal)
      }
      return original.identity.moteId
    }
  })
  // A schedule may publish several projections of the same occurrence. Only the latest
  // input key per original source is needed. Channel pages remain idempotent across restarts.
  const last = new Map<string,string>()
  async function heartbeat(target: MotePreferencesTarget, loop: ContinuousProgressLoop) {
    const source = loop.managedSource, ref = loop.lastInputRef
    if (!source || loop.status !== 'active' || loop.pendingCompletion || loop.lastOutcome !== 'sent' ||
        !ref || ref.managedSource?.sourceId !== source.sourceId || ref.managedSource.revision !== source.revision ||
        ref.inputKey.agentSessionId !== loop.agentSessionId || loop.hostId !== 'local' || !owner.hasSubscriptions(target)) return
    const occurrence = ref.inputKey.submissionId
    if (last.get(source.sourceId) === occurrence) return
    last.set(source.sourceId,occurrence)
    const signal = shutdown.signal
    const main = await options.main.readCurrentMoteMain(target,signal)
    if (!main.identity || motePresenceSourceId(main.identity) !== source.sourceId || main.roleRevision !== source.revision ||
      main.current?.sessionId !== loop.agentSessionId || main.current.hostId !== loop.hostId) return
    const caller = { agent: { agentSessionId: loop.agentSessionId,hostId: loop.hostId }, signal,
      assertCurrent: async () => { signal.throwIfAborted(); await options.main.assertCurrent(main,signal) } }
    let after: string | null = null
    do {
      const page: UserContextResultMap['context.ls'] = await owner.call('context.ls',{target,...(after ? { after } : {})},caller)
      for (const { subscriptionId } of page.subscriptions) {
        try { await owner.call('context.sync',{ subscriptionId },caller) }
        catch (error) {
          signal.throwIfAborted()
          // A subscription may be revoked after listing. Recheck the original role before continuing.
          await options.main.assertCurrent(main,signal)
          if (!(error instanceof AgentMuxError && error.code === 'CONTROL_PERMISSION_DENIED')) throw error
        }
      }
      after = page.next
    } while (after)
  }
  return { owner, heartbeat, close() { shutdown.abort(); owner.close() } }
}
