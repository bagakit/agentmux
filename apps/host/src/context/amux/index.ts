import { AgentMuxError, parseUserContextParams, parseUserContextResult, requiresLocalContextUser,
  type UserContextChannel, type UserContextCaller, type UserContextMethod, type UserContextParamsMap,
  type UserContextPort, type UserContextResultMap } from '@agentmux/core'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { HumanContext, type HumanContextOptions } from '../human/index.js'
import { userChannelLookup } from '../connectors/human.js'
import { denied, ContextStore } from '../store.js'

type Options = {
  channels?: readonly UserContextChannel[]
  profile: HumanContextOptions['profile']
  path: string
  authorize(target: MotePreferencesTarget, caller: UserContextCaller): Promise<string>
}

/** AMUX owns cross-identity grants, review positions and single-use action claims. */
export class ContextMux implements UserContextPort {
  private readonly store: ContextStore
  private readonly human: HumanContext
  private readonly channel: HumanContextOptions['channel']

  constructor(private readonly options: Options) {
    this.store = new ContextStore(options.path)
    this.channel = userChannelLookup(options.path, options.channels)
    this.human = new HumanContext({ profile: options.profile, channel: this.channel }, this.store)
  }

  close() { this.store.close() }
  isRevoked(id: string) { return !this.store.get(id).subscription.active }
  hasSubscriptions(target: MotePreferencesTarget) { return this.store.hasSubscriptions(target) }

  private async execute(method: UserContextMethod, input: UserContextParamsMap[UserContextMethod], caller: UserContextCaller) {
    await caller.assertCurrent()
    if (caller.agent && requiresLocalContextUser(method)) denied()
    if ('adapterId' in input) {
      const channel = this.channel(input.adapterId)
      const accountId = await channel.account(caller.signal)
      await caller.assertCurrent()
      return { adapterId: channel.adapterId, accountId }
    }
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
    const { subscription: sub, mote } = this.store.get(input.subscriptionId)
    if (!caller.agent && method === 'context.inspect' && 'operationId' in input) return this.store.action(sub,input.operationId)
    const current = async () => {
      if (!sub.active || await this.options.authorize(sub.target,caller) !== mote) denied()
      await caller.assertCurrent()
      if (this.isRevoked(sub.subscriptionId)) denied()
    }
    await current()
    switch (method) {
      case 'context.profile': {
        const profile = await this.human.profile(Boolean(caller.agent))
        await current()
        return { userId: 'local', profile }
      }
      case 'context.sync':
        await this.human.collect(sub,'restartWindow' in input,current,caller.signal)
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
        let authorityFailure: { error: unknown } | undefined
        const beforeSend = async () => {
          try { await current() }
          catch (error) { authorityFailure = { error }; throw error }
          if (!this.store.claim(sub,operationId)) denied()
          admitted = true
        }
        try {
          const result = await channel.send({ ...sub.source },{ operationId, text: receipt.text },beforeSend,caller.signal)
          if (admitted && typeof result.messageId === 'string' && result.messageId.trim() && !/[\0-\x1f\x7f]/u.test(result.messageId))
            this.store.sent(sub,operationId,result.messageId)
        } catch {
          if (authorityFailure) throw authorityFailure.error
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
