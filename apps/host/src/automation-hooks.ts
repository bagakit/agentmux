import { parseAutomationHookParams, type AutomationHook, type AutomationHookEvent, type AutomationHookMethod, type AutomationHookParamsMap, type AutomationHookPort, type AutomationHookReceipt,
  type AutomationHookResultMap, type ContextSubscription, type UserContextCaller } from '@agentmux/core'
import type { createMoteContext } from './context/mote/index.js'
import { denied, type ContextStore } from './context/store.js'

import { previewRule } from './automation-triage.js'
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
    return hook.executable && hook.context
      ? { ...hook,triageSupported:true,...(events && {eventTypes:[...events]}) }
      : events ? { ...hook, eventTypes: [...events] } : hook
  }

  async call<M extends AutomationHookMethod>(method: M, raw: AutomationHookParamsMap[M], caller: UserContextCaller): Promise<AutomationHookResultMap[M]> {
    const parsed = structuredClone(parseAutomationHookParams(method, raw))
    await caller.assertCurrent()
    if (method==='automation.matters') {
      if (caller.agent) return denied()
      const query=parsed as AutomationHookParamsMap['automation.matters']
      return this.role.withHookRole(query.target,caller,mote=>
        (this.context.exists ? this.context.hooks.matters(query,mote) : {items:[],next:null}) as AutomationHookResultMap[M])
    }
    if (method==='automation.matter') {
      const input=parsed as AutomationHookParamsMap['automation.matter']
      if (!this.context.exists || input.change && (input.change.action==='propose')!==!!caller.agent) return denied()
      const confirm=caller.agent ? async(mote:string)=>{
        const receipt=this.context.hooks.execution(input,mote,'main')
        if (receipt.status==='unknown') {
          if (!this.runner) return denied()
          await this.runner.verifyExecution(receipt,'main',caller.signal)
        }
      } : undefined
      return this.role.withHookRole(input.target,caller,mote=>
        this.context.hooks.matter(input,mote,caller.agent) as AutomationHookResultMap[M],confirm)
    }
    const params=parsed as AutomationHookParamsMap[Exclude<AutomationHookMethod,'automation.matters'|'automation.matter'>]
    if ('accountId' in params) {
      const runner=this.runner
      if (caller.agent || !runner) return denied()
      const result=await this.role.withHookRole(params.target,caller,
        mote=>runner.intake.settings(params,mote),async()=>{
          if (params.policy?.enabled) {
            await runner.validateDestination(params.target,{destination:{kind:'mote'},event:params.event,
              prompt:params.policy.prompt,debounceMs:0,maxWaitMs:1000,revision:0},caller)
            await runner.intake.validate(params,caller)
          }
        })
      if (params.policy) runner.wake()
      return result as AutomationHookResultMap[M]
    }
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
    if (caller.agent && method !== 'automation.hooks' && !('rule' in params) && !('followUp' in params)) denied()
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
      if (!this.runner || caller.agent && (params.rule.triage || params.rule.destination.kind !== 'mote')) denied()
      if (!caller.agent && params.enabled) await this.runner.validateDestination(params.target,params.rule,caller)
    }
    // The private Main can receive the prompt before the journal receives its
    // acknowledgement. Consult the original Core input outside the role lock.
    const followUp = 'followUp' in params ? params.followUp : undefined
    const confirmFollowUp = caller.agent && followUp && 'subscriptionId' in params ? async (mote:string) => {
      if (!this.context.exists || !this.runner) denied()
      const receipt = this.context.hooks.execution({target:params.target,receiptId:followUp.receiptId},mote,'main')
      if (receipt.subscription!==params.subscriptionId) denied()
      if (receipt.status==='unknown') await this.runner.verifyExecution(receipt,'main',caller.signal)
    } : undefined
    return this.role.withHookRole(params.target, caller, mote => {
      if ('enabled' in params) {
        if (!this.context.exists) denied()
        const result = this.context.hooks.set(params, mote, ({ scope, source }) => {
          if (scope?.range || !this.supported(source.adapterId)) return false
          if (params.enabled && params.rule) {
            const events = this.eventTypes?.(source.adapterId)
            if (!(events ?? ['group','mention','direct']).includes(params.rule.event)) denied()
          }
          return true
        }, !!caller.agent)
        if (result.context?.receiving !== false && params.rule && params.enabled) this.runner?.wake()
        return this.describe(result) as AutomationHookResultMap[M]
      }
      if (params.preview && caller.agent) denied()
      const page = this.context.exists ? this.context.list(params.target, mote, params.after,params.subscriptionId,!!caller.agent) : { subscriptions: [], next: null }
      const hooks = page.subscriptions.length ? this.context.hooks.list(page.subscriptions,this.supported,!!caller.agent) : []
      const items = hooks.map(hook => this.describe(hook))
      if (params.preview && items[0]) {
        const rules = this.context.hooks.rules
        const watch = params.preview.event==='reaction' && rules?.reactions.state(items[0].subscriptionId)
        const collecting = !!watch || !!(params.preview.event==='reaction' && rules?.reactions.collecting(items[0].subscriptionId))
        const self = items[0].executable ? params.preview.senderId && this.runner?.senderId(items[0].source) : undefined
        const preview = previewRule(items[0],params.preview,collecting,self)
        if (preview.ruleEvent==='reaction' && !watch && preview.outcome==='match') preview.outcome='unconfirmed'
        if (preview.ruleEvent==='reaction' && watch && rules) {
          const latest = rules.reactions.latest(items[0].subscriptionId,watch)
          if (latest) {
            const execution = latest.receiptId && rules.execution(latest.receiptId)
            if (execution && execution.revision===watch.revision) preview.latest={...latest,execution}
            else if (!latest.receiptId) preview.latest=latest
            else {
              const {receiptId:_,...observed}=latest
              preview.latest={...observed,reason:'previously-handled'}
            }
          }
        }
        return { hooks:items, next:page.next, preview } as AutomationHookResultMap[M]
      }
      return { hooks: items, next: page.next } as AutomationHookResultMap[M]
    },confirmFollowUp)
  }

  /** Only the original delivered heartbeat checks its private Main and grant before recording. */
  record(sub: ContextSubscription, mote: string, tick: HookOccurrence) {
    this.context.hooks.record(sub, mote, tick)
  }
}
