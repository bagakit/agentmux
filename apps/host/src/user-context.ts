import { AgentMuxError, parseContextSignal, parseUserContextParams, parseUserContextResult,
  type UserContextCaller, type UserContextChannel, type UserContextMethod, type UserContextParamsMap,
  type UserContextPort, type UserContextResultMap, type ContextSubscription } from '@agentmux/core'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { resolveUserProfile, type UserProfile } from './mote-user-profile.js'
import { denied, sourceKey, UserContextStore } from './user-context-store.js'

type Options = {
  path: string
  channels: readonly UserContextChannel[]
  profile(): Promise<Partial<UserProfile> | undefined>
  /** Exact current Mote identity. Also check private membership when an Agent is calling. */
  authorize(target: MotePreferencesTarget, caller: UserContextCaller): Promise<string>
}

export class UserContext implements UserContextPort {
  private readonly store: UserContextStore
  private readonly collecting = new Map<string, Promise<void>>()
  constructor(private readonly options: Options) { this.store = new UserContextStore(options.path) }
  close() { this.store.close() }
  hasSubscriptions(target: MotePreferencesTarget) { return this.store.hasSubscriptions(target) }
  private channel(adapterId: string) {
    const matches = this.options.channels.filter(channel => channel.adapterId === adapterId)
    if (matches.length !== 1) throw new AgentMuxError('Check the user channel adapter on the original Host. Saved events are retained.', 'CONTROL_UNAVAILABLE')
    return matches[0]!
  }
  private async collect(sub: ContextSubscription, cursor: string | null, current: () => Promise<void>, signal?: AbortSignal) {
    const key = sourceKey(sub.source), existing = this.collecting.get(key)
    if (existing) return existing
    const next = (async () => {
      try {
        const page = await this.channel(sub.source.adapterId).collect({ ...sub.source }, cursor, signal)
        if (!page.cursor || typeof page.cursor !== 'string' || typeof page.more !== 'boolean' ||
          (page.more && page.cursor === cursor) || !Array.isArray(page.events) || page.events.length > 50)
          throw new AgentMuxError('Invalid channel page. The previous cursor is retained.', 'CONTROL_PROTOCOL_ERROR')
        const events = page.events.map(parseContextSignal)
        await current()
        this.store.append(sub,cursor,{ cursor: page.cursor, more: page.more, events })
      } catch {
        // A failed source must not hide already committed events or leak provider errors to readers.
        this.store.fail(sub.source,cursor)
      }
    })()
    this.collecting.set(key,next)
    try { await next } finally { this.collecting.delete(key) }
  }
  private async execute(method: UserContextMethod, input: UserContextParamsMap[UserContextMethod], caller: UserContextCaller) {
    await caller.assertCurrent()
    if (caller.agent && (method === 'context.subscribe' || method === 'context.approve' || method === 'context.revoke')) denied()
    if ('target' in input) {
      const mote = await this.options.authorize(input.target,caller)
      await caller.assertCurrent()
      if ('source' in input) {
        this.channel(input.source.adapterId)
        return this.store.grant(input,mote)
      }
      return this.store.list(input.target,mote,input.after)
    }
    if (method === 'context.revoke') return this.store.revoke(input.subscriptionId)
    const { subscription: sub, mote, cursor } = this.store.get(input.subscriptionId)
    if (!caller.agent && method === 'context.inspect' && 'operationId' in input) return this.store.action(sub,input.operationId)
    const current = async () => {
      if (!sub.active || await this.options.authorize(sub.target,caller) !== mote) denied()
      await caller.assertCurrent()
      if (!this.store.get(sub.subscriptionId).subscription.active) denied()
    }
    await current()
    switch (method) {
      case 'context.profile': {
        const { displayName, about, shareWithAgents } = resolveUserProfile(await this.options.profile())
        await current()
        return { userId: 'local', profile: caller.agent && shareWithAgents !== true ? null : { displayName, about } }
      }
      case 'context.sync':
        await this.collect(sub,cursor,current,caller.signal)
        await current()
        return this.store.get(sub.subscriptionId).subscription
      case 'context.events': {
        const p = input as UserContextParamsMap['context.events']
        return this.store.events(this.store.get(sub.subscriptionId).subscription,p.after,p.limit)
      }
      case 'context.read': return this.store.read(sub,(input as UserContextParamsMap['context.read']).sequence)
      case 'context.review': return this.store.review(sub,(input as UserContextParamsMap['context.review']).sequence)
      case 'context.approve': return this.store.approve(sub,input as UserContextParamsMap['context.approve'])
      case 'context.inspect': return this.store.action(sub,(input as UserContextParamsMap['context.inspect']).operationId)
      case 'context.send': {
        const { operationId } = input as UserContextParamsMap['context.send']
        const receipt = this.store.action(sub,operationId)
        if (receipt.status !== 'approved') return receipt
        const channel = this.channel(sub.source.adapterId)
        // The adapter authenticates its account first, then calls this exactly once at
        // the external write boundary. The durable claim prevents concurrent replays.
        let admitted = false
        const beforeSend = async () => {
          await current()
          if (!this.store.claim(sub,operationId)) denied()
          admitted = true
        }
        try {
          const result = await channel.send({ ...sub.source },{ operationId, text: receipt.text },beforeSend,caller.signal)
          if (admitted && typeof result.messageId === 'string' && result.messageId.trim() && !/[\0-\x1f\x7f]/u.test(result.messageId))
            this.store.sent(sub,operationId,result.messageId)
        } catch {
          if (!admitted && this.store.action(sub,operationId).status === 'approved')
            throw new AgentMuxError('No message was submitted. Check the original user credential and approval, then inspect this operation.', 'CONTROL_UNAVAILABLE')
          // Once admitted only a platform receipt may replace unknown.
        }
        await current()
        return this.store.action(sub,operationId)
      }
      default: return denied()
    }
  }
  async call<M extends UserContextMethod>(method: M, raw: UserContextParamsMap[M], caller: UserContextCaller): Promise<UserContextResultMap[M]> {
    const input = parseUserContextParams(method,raw)
    const result = await this.execute(method,input,caller)
    return parseUserContextResult(method,result,input)
  }
}
