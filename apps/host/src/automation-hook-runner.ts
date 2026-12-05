import { AgentMuxError, parseContextSignal, type AutomationHookReceipt, type UserContextCaller, type UserContextChannel } from '@agentmux/core'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import type { AutomationHookRule } from '@agentmux/core'
import type { MoteAutomationWork } from './automation-conversation.js'
import { AutomaticInputNotDispatchedError } from './automatic-input-not-dispatched.js'
import { sourceKey } from './context/human/sources.js'
import { scopeKey } from './automation-hook-journal.js'
import type { AutomationRules } from './automation-rules.js'
import type { createMoteScheduleThreads } from './mote-schedule-threads.js'
import type { ContextMux } from './context/amux/index.js'
import type { MoteContextOptions } from './context/mote/index.js'
import { denied, type ContextStore } from './context/store.js'

type Threads = ReturnType<typeof createMoteScheduleThreads>
export type HookDestination = {
  threads: Pick<Threads,'isDispatching'|'dispatch'|'inspectOccurrence'|'reconcileOccurrence'|'readHistory'> & Partial<Pick<Threads,'ownsInput'|'executionFacts'|'validateDestination'>>
  resource(work:MoteAutomationWork):Promise<{path:string}>
}
type Execution = Pick<ReturnType<ContextStore['hooks']['execution']>, 'id'|'schedule'|'at'|'threadId'|'status'>
type Check = ReturnType<AutomationRules['due']>[number]
type Batch = ReturnType<AutomationRules['ready']>[number]
const destinationFor = (mote: MotePreferencesTarget, rule: AutomationHookRule): MoteAutomationWork =>
  rule.destination ? { kind:'internal',mote,destination:rule.destination } :
    { kind:'internal',mote,thread:rule.thread,...(rule.access ? { readsMessages:true } : {}) }
const retryIssue = 'Live event check unavailable. Check the original account, conversation access and Mote Home.'
const deliveryIssue = 'Input unconfirmed. Keep the original conversation and check this receipt again.'

/** Independent of Main heartbeats. No network, launch or store creation while idle. */
export class HookRunner {
  private readonly stop = new AbortController()
  private timer?: NodeJS.Timeout
  private destination?: HookDestination
  private readonly pages = new Map<string,ReturnType<UserContextChannel['collect']>>()
  private readonly checking = new Set<string>()
  private readonly delivering = new Set<number>()

  constructor(private readonly store:ContextStore,private readonly owner:ContextMux,
    private readonly authorize:(target:MotePreferencesTarget,caller:UserContextCaller)=>Promise<string>,
    private readonly privateAgent:MoteContextOptions['assertPrivateAgent']) {}

  async validateDestination(target:MotePreferencesTarget,rule:AutomationHookRule,caller:UserContextCaller) {
    if (!this.destination?.threads.validateDestination)
      throw new AgentMuxError('Reconnect to the original Automation Host to select a conversation.', 'CONTROL_UNAVAILABLE')
    await this.destination.threads.validateDestination(destinationFor(target,rule),
      id => this.privateAgent(target,{hostId:'local',agentSessionId:id},()=>caller.assertCurrent()))
  }

  async verifyAudience(target:MotePreferencesTarget,agent:NonNullable<UserContextCaller['agent']>,caller:UserContextCaller) {
    await this.privateAgent(target,agent,()=>caller.assertCurrent())
  }

  async verifyExecution(receipt:Execution,agent:NonNullable<UserContextCaller['agent']>,signal?:AbortSignal) {
    const {id,schedule,at,threadId,status}=receipt
    if (!threadId) denied()
    // Core can deliver asynchronously after taking custody. Inspect only the submitted
    // operation, without waiting for a calendar reader or scheduling another input.
    if (status === 'unknown') {
      const ref = await this.destination?.threads.reconcileOccurrence(schedule,at)
      signal?.throwIfAborted()
      this.stop.signal.throwIfAborted()
      if (!ref?.accepted || ref.threadId !== threadId || ref.agentSessionId !== agent.agentSessionId) denied()
    }
    if (!this.ownsInput(schedule,at,threadId,agent)) denied()
    if (status === 'unknown') this.store.hooks.rules?.finish(id,'accepted')
    // A calendar visit must not be necessary to close a completed execution's access.
    const facts=await this.destination?.threads.executionFacts?.(schedule,at)
    signal?.throwIfAborted()
    if (!facts || facts.returnedIdle || facts.delivery!=='terminal-confirmed' && facts.delivery!=='native-admitted' ||
      ['completed','failed','interrupted'].includes(facts.nativeResult.state)) denied()
  }

  ownsInput(schedule:string,at:number,thread:string,agent:NonNullable<UserContextCaller['agent']>) {
    return !!agent.runId && !!this.destination?.threads.ownsInput?.(schedule,at,thread,agent.agentSessionId,agent.runId)
  }

  start(destination:HookDestination) {
    this.destination = destination
    this.wake()
  }

  wake() {
    if (this.timer || !this.destination || this.stop.signal.aborted) return
    this.timer = setTimeout(() => {
      delete this.timer
      void this.poll().catch(() => {
        this.wake()
        if (!this.stop.signal.aborted) console.warn('Automation event check unconfirmed. Retaining saved positions.')
      })
    },1000)
    this.timer.unref()
  }

  close() { this.stop.abort(); clearTimeout(this.timer) }

  async poll() {
    if (!this.destination || this.stop.signal.aborted || !this.store.exists) return
    const rules = this.store.hooks.rules
    if (!rules) return
    const tasks:Promise<void>[] = []
    const run = (batch:Batch) => {
      this.delivering.add(batch.id)
      tasks.push(this.deliver(rules,batch,this.destination!).finally(() => this.delivering.delete(batch.id)))
    }
    for (const batch of rules.preparing(Date.now())) {
      if (this.delivering.has(batch.id) || this.delivering.size >= 4) continue
      const ref = this.destination.threads.inspectOccurrence(batch.schedule,batch.at)
      if (ref?.accepted) rules.finish(batch.id,'accepted',ref)
      else if (ref) run(batch)
      else rules.retry(batch,true)
    }
    if (!rules.active()) { await Promise.all(tasks);return }
    this.wake()
    for (const check of rules.due(Date.now())) {
      if (this.checking.has(check.subscription) || this.checking.size >= 4) continue
      this.checking.add(check.subscription)
      tasks.push(this.collect(rules,check).finally(() => this.checking.delete(check.subscription)))
    }
    for (const batch of rules.ready(Date.now())) {
      if (this.delivering.has(batch.id) || this.delivering.size >= 4) continue
      run(batch)
    }
    await Promise.all(tasks)
  }

  private async grant(id:string) {
    const signal = this.stop.signal
    signal.throwIfAborted()
    const {subscription,mote} = this.store.get(id)
    if (!subscription.receiving || subscription.scope?.range || !this.owner.supportsAutomation(subscription.source.adapterId)) denied()
    const current = await this.authorize(subscription.target,{ signal,assertCurrent:async () => signal.throwIfAborted() })
    signal.throwIfAborted()
    if (mote !== current || !this.store.receiving(id,subscription.deliveryRevision)) denied()
    return { subscription,mote }
  }

  private async collect(rules:AutomationRules,{subscription:id,cursor,since,more,revision}:Check) {
    const signal = AbortSignal.any([this.stop.signal,AbortSignal.timeout(30000)])
    const check = async () => {
      await this.grant(id)
      signal.throwIfAborted()
      if (!this.store.receiving(id,revision)) denied()
      rules.current(id,cursor)
    }
    try {
      const {subscription:sub,mote} = await this.grant(id)
      const adapter = this.owner.automationChannel(sub.source.adapterId)
      await check()
      if (cursor === null && adapter.openWindow) {
        const first = adapter.openLiveWindow?.(sub.source,since) ?? adapter.openWindow(sub.source,null)
        rules.freeze(id,null,first)
        cursor = first
      }
      const start = cursor
      // A fetch is shareable only for the same verified account, conversation and frozen cut.
      // Each consumer retains its own watch, authorization recheck and commit transaction.
      const pageKey=JSON.stringify([sourceKey(sub.source),start,start===null ? since : null])
      let fetch=this.pages.get(pageKey)
      if (!fetch) {
        fetch=adapter.collect({...sub.source},start,check,signal,{automation:true})
          .finally(()=>this.pages.delete(pageKey))
        this.pages.set(pageKey,fetch)
      }
      const page = await fetch
      await check()
      if (page.automationIssue) {
        rules.postpone(id,cursor,'Native event classification unavailable. Verify conversation type and account permissions.',Date.now()+60000)
        return
      }
      if (!page.cursor || typeof page.cursor !== 'string' || typeof page.more !== 'boolean' ||
          page.more && start === page.cursor || !Array.isArray(page.events) || page.events.length > 50) denied()
      rules.page(sub,scopeKey(sub.target,mote),cursor,page.cursor,page.more,page.events.map(parseContextSignal))
    } catch (error) {
      if (this.stop.signal.aborted || !this.store.receiving(id,revision)) return
      if (cursor && more && error instanceof Error && !('retryAt' in error)) {
        try {
          const reopened = this.owner.automationChannel(this.store.get(id).subscription.source.adapterId)
            .openWindow?.(this.store.get(id).subscription.source,cursor)
          if (reopened) { rules.freeze(id,cursor,reopened); cursor = reopened }
        } catch { /* Keep the original continuation if even the frozen window is unavailable. */ }
      }
      const retry = error instanceof Error && 'retryAt' in error ? error.retryAt : undefined
      rules.postpone(id,cursor,retryIssue,typeof retry === 'number' && Number.isSafeInteger(retry) && retry > Date.now()
        ? retry : Date.now()+30000)
    }
  }

  private async deliver(rules:AutomationRules,batch:Batch,{threads,resource}:HookDestination) {
    const {id,subscription,schedule:scheduleId,at:occurrenceAt,submission:operationId} = batch
    const check = async () => { await this.grant(subscription); rules.verify(batch) }
    let claimed = batch.status === 'unknown'
    try {
      const { subscription:sub } = await this.grant(subscription)
      if (!claimed) rules.prune(batch)
      const rule = rules.verify(batch)
      const work = destinationFor(sub.target,rule)
      if (threads.isDispatching(work,scheduleId,occurrenceAt)) return rules.defer(batch)
      const {path} = await resource(work)
      await check()
      if (threads.isDispatching(work,scheduleId,occurrenceAt)) return rules.defer(batch)
      if (!claimed && !rules.claim(batch)) return
      claimed = true
      const note = renderAmuxProtocol('schedule-input','mote-event',{event:rule.event,count:String(batch.size),
        receipt:String(id),rule:scheduleId,revision:String(batch.revision)})
      const guide = rule.access ? '\n'+renderAmuxProtocol('schedule-input','mote-event-access',{
        request:JSON.stringify({target:sub.target,receiptId:id}),access:rule.access}) : ''
      const result = await threads.dispatch(work,rule.prompt+'\n\n'+note+guide,{scheduleId,occurrenceAt,operationId},check,false,path,
        undefined,undefined,undefined,async agentSessionId => {
          await this.privateAgent(sub.target,{hostId:'local',agentSessionId},check)
          await check()
        },ref => rules.beginSubmission(id,ref,deliveryIssue))
      if (!this.stop.signal.aborted && result.agentSessionId)
        rules.finish(id,'accepted',{...(!rule.destination || rule.destination.kind === 'thread' ? {threadId:result.conversationId} : {}),agentSessionId:result.agentSessionId})
    } catch (error) {
      if (this.stop.signal.aborted) return
      const ref = threads.inspectOccurrence(scheduleId,occurrenceAt)
      const revoked = error instanceof AgentMuxError && error.code === 'CONTROL_PERMISSION_DENIED'
      if (error instanceof AutomaticInputNotDispatchedError) rules.finish(id,'cancelled',ref,'Core confirmed no input was delivered.')
      else if (ref?.accepted) rules.finish(id,'accepted',ref)
      else if (ref || revoked) {
        if (claimed || rules.claim(batch)) rules.settlePreparation(id,revoked)
      } else rules.retry(batch,claimed)
    }
  }

  /** Read-only with respect to Core. A lost acknowledgement never creates another input. */
  async observe(events:AutomationHookReceipt[],caller:UserContextCaller) {
    const threads = this.destination?.threads
    if (!threads) return
    for (const event of events) {
      const {execution,scheduleId,at,id} = event
      if (!execution || this.delivering.has(id) || !['unknown','accepted'].includes(execution.status)) continue
      await caller.assertCurrent()
      try {
        const ref = await threads.reconcileOccurrence(scheduleId,at)
        if (ref?.refused) {
          const rules = this.store.hooks.rules!
          rules.finish(id,'cancelled',ref,'Core confirmed no input was delivered.')
          event.execution = rules.execution(id)!
          continue
        }
        if (!ref?.accepted) continue
        const page = await threads.readHistory({scheduleId,from:at,to:at+1,limit:1},caller.signal)
        const entry = page.entries.find(row => row.operationId === event.submissionId && row.agentSessionId === ref.agentSessionId)
        const state = entry?.nativeResult.state
        const status = state === 'completed' ? 'completed' : state === 'failed' || state === 'interrupted' ? 'failed' : 'accepted'
        await caller.assertCurrent()
        if (this.stop.signal.aborted) return
        const rules = this.store.hooks.rules!
        rules.finish(id,status,ref,state === 'interrupted' ? 'Interrupted' : undefined)
        event.execution = rules.execution(id)!
      } catch { caller.signal?.throwIfAborted() }
    }
  }
}
