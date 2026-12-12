import { parseAutomationHookParams, type AutomationHook, type AutomationHookEvent, type AutomationHookMethod, type AutomationHookParamsMap, type AutomationHookPort, type AutomationHookReceipt,
  type AutomationHookResultMap, type ContextSubscription, type UserContextCaller } from '@agentmux/core'
import type { createMoteContext } from './context/mote/index.js'
import { denied, type ContextStore } from './context/store.js'

import type { HookRunner } from './automation-hook-runner.js'

export type HookOccurrence = Pick<AutomationHookReceipt, 'scheduleId' | 'submissionId'>

/** Automation owns the switch and event journal. Context owns the grant, audience and read position. */
export class AutomationHooks implements AutomationHookPort {
  constructor(private readonly context: Pick<ContextStore, 'exists' | 'list' | 'hooks' | 'get'>,
    private readonly role: Pick<ReturnType<typeof createMoteContext>, 'authorize' | 'withHookRole'>,
    private readonly supported: (adapter:string) => boolean = () => false, private readonly runner?:HookRunner,
    private readonly eventTypes?: (adapter:string) => readonly AutomationHookEvent[] | undefined) {}

  private describe(hook: AutomationHook): AutomationHook {
    const events = hook.executable && this.eventTypes?.(hook.source.adapterId)
    return events ? { ...hook, eventTypes: [...events] } : hook
  }

  async call<M extends AutomationHookMethod>(method: M, raw: AutomationHookParamsMap[M], caller: UserContextCaller): Promise<AutomationHookResultMap[M]> {
    const params = structuredClone(parseAutomationHookParams(method, raw))
    await caller.assertCurrent()
    if ('receiptId' in params) {
      if (!this.context.exists) denied()
      const {agent,...local} = caller
      // A watch addressed to this Mote follows the private Main across handoffs.
      // The receipt selects the route. The current role and subscription authorize the read.
      const execution = agent && this.context.hooks.rules?.execution(params.receiptId)
      if (execution?.destination?.kind==='mote') {
        const confirm = async (mote:string)=>{
          if (!this.runner) denied()
          const receipt=this.context.hooks.execution(params,mote,'main')
          await this.runner.verifyExecution(receipt,'main',caller.signal)
        }
        return this.role.withHookRole(params.target,caller,mote=>
          this.context.hooks.matches(params,mote,'main',id=>this.context.get(id).subscription) as AutomationHookResultMap[M],
          execution.status==='unknown' ? confirm : undefined)
      }
      // Dedicated Threads need their own live input, even at the same Home.
      if (agent) {
        if (!this.runner) denied()
        await this.runner.verifyAudience(params.target,agent,caller)
      }
      const home = () => this.role.authorize(params.target,{...local,assertCurrent:()=>caller.assertCurrent()})
      const mote = await home()
      if (agent) {
        const receipt=this.context.hooks.execution(params,mote,agent)
        await this.runner!.verifyExecution(receipt,agent,caller.signal)
        // Both reconciliation and an already accepted input's live facts can
        // outlast the private audience or the identity at this Home address.
        await this.runner!.verifyAudience(params.target,agent,caller)
        if (await home() !== mote) denied()
      }
      await caller.assertCurrent()
      return this.context.hooks.matches(params,mote,agent,id=>this.context.get(id).subscription,
        (schedule,at,thread)=>!!agent && !!this.runner?.ownsInput(schedule,at,thread,agent)) as AutomationHookResultMap[M]
    }
    if (caller.agent && method !== 'automation.hooks' && !('rule' in params)) denied()
    if ('from' in params) {
      // Even an empty calendar must distinguish an unverified Home from a confirmed empty window.
      const mote = await this.role.authorize(params.target, caller)
      await caller.assertCurrent()
      const page = this.context.exists ? this.context.hooks.history(params, mote) : { events: [], next: null, buckets: [] }
      await this.runner?.observe(page.events,caller)
      return page as AutomationHookResultMap[M]
    }
    if ('enabled' in params && params.rule?.destination) {
      // The original Mote is qualified by withHookRole. A delegated caller
      // cannot use target validation to inspect other Agents or Threads.
      if (!this.runner || caller.agent && params.rule.destination.kind !== 'mote') denied()
      if (!caller.agent && params.enabled) await this.runner.validateDestination(params.target,params.rule,caller)
    }
    return this.role.withHookRole(params.target, caller, mote => {
      if ('enabled' in params) {
        if (!this.context.exists) denied()
        const { subscription } = this.context.get(params.subscriptionId)
        const executable = !subscription.scope?.range && this.supported(subscription.source.adapterId)
        if (params.enabled && params.rule && executable) {
          const events = this.eventTypes?.(subscription.source.adapterId)
          if (events ? !events.includes(params.rule.event) : params.rule.event === 'document') denied()
        }
        const result = this.context.hooks.set(params, mote, executable, !!caller.agent,subscription)
        if (subscription.receiving && params.rule && params.enabled) this.runner?.wake()
        return this.describe(result) as AutomationHookResultMap[M]
      }
      const page = this.context.exists ? this.context.list(params.target, mote, params.after,params.subscriptionId,!!caller.agent) : { subscriptions: [], next: null }
      const hooks = page.subscriptions.length ? this.context.hooks.list(page.subscriptions,this.supported,!!caller.agent) : []
      return { hooks: hooks.map(hook => this.describe(hook)), next: page.next } as AutomationHookResultMap[M]
    })
  }

  /** Only the original delivered heartbeat checks its private Main and grant before recording. */
  record(sub: ContextSubscription, mote: string, tick: HookOccurrence) {
    this.context.hooks.record(sub, mote, tick)
  }
}
