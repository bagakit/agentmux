import { AgentMuxError, parseContextSignal, type ContextSource, type UserContextChannel } from '@agentmux/core'
import { sourceKey, type ContextStore } from '../store.js'
import { resolveUserProfile, type UserProfile } from './profile.js'

type SourceAccess = { source: ContextSource; subscriptionId: string }
export type HumanContextOptions = {
  channel(adapterId: string): UserContextChannel
  profile(): Promise<Partial<UserProfile> | undefined>
}

/** Shared per human source. The caller supplies access checks, never a Mote identity or a bot token. */
export class HumanContext {
  private readonly collecting = new Map<string, Promise<void>>()

  constructor(private readonly options: HumanContextOptions,
    private readonly store: Pick<ContextStore, 'get' | 'begin' | 'fail' | 'append'>) {}

  async profile(sharedOnly: boolean) {
    const { displayName, about, shareWithAgents } = resolveUserProfile(await this.options.profile())
    return sharedOnly && shareWithAgents !== true ? null : { displayName, about }
  }

  async collect(sub: SourceAccess, restart: boolean, current: () => Promise<void>, signal?: AbortSignal) {
    const key = sourceKey(sub.source)
    // Share a confirmed page or source failure, never another caller's cancellation or loss of authority.
    while (this.collecting.has(key)) {
      const shared = await this.collecting.get(key)!.then(() => true, () => false)
      await current()
      if (shared && !restart) return
    }
    const channel = this.options.channel(sub.source.adapterId)
    const { subscription, cursor } = this.store.get(sub.subscriptionId)
    if (restart && (!channel.openWindow || !subscription.more || !subscription.issue))
      throw new AgentMuxError('Only a failed continuation on a windowed channel may be reopened. Inspect the original subscription.', 'INVALID_CONTROL_REQUEST')
    const start = channel.openWindow && (cursor === null || restart) ? channel.openWindow(sub.source,cursor) : cursor
    if (cursor === null && start !== null) this.store.begin(sub.source,start)
    const prior = cursor ?? start
    const next = this.fetchPage(channel, sub, start, prior, current, signal)
    this.collecting.set(key,next)
    try { await next } finally { this.collecting.delete(key) }
  }

  private async fetchPage(channel: UserContextChannel, sub: SourceAccess, start: string | null, prior: string | null,
    current: () => Promise<void>, signal?: AbortSignal) {
    let authorityFailure: { error: unknown } | undefined
    const beforeRead = async () => {
      try { await current() }
      catch (error) { authorityFailure = { error }; throw error }
    }
    let page: Awaited<ReturnType<UserContextChannel['collect']>>
    try {
      const result = await channel.collect({ ...sub.source }, start, beforeRead, signal)
      if (!result.cursor || typeof result.cursor !== 'string' || typeof result.more !== 'boolean' ||
          (result.more && result.cursor === start) || !Array.isArray(result.events) || result.events.length > 50)
        throw new AgentMuxError('Invalid channel page. The previous cursor is retained.', 'CONTROL_PROTOCOL_ERROR')
      page = { cursor: result.cursor, more: result.more, events: result.events.map(parseContextSignal) }
    } catch {
      // Keep private authority failures out of shared diagnostics. Never return raw platform errors.
      if (authorityFailure) throw authorityFailure.error
      await current()
      this.store.fail(sub.source,prior)
      return
    }
    await current()
    this.store.append(sub,prior,page)
  }
}
