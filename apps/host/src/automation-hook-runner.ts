import { AgentMuxError, isDocumentOnlyChannel, type ContextSubscription, type AutomationHookReceipt, type UserContextCaller, type UserContextChannel } from '@agentmux/core'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import type { AutomationHookRule } from '@agentmux/core'
import { AutomationRuntime } from '@agentmux/automation/runtime'
import { conversationContentionTarget, ManualInputYield, type MoteAutomationWork } from './automation-conversation.js'
import { AutomaticInputNotDispatchedError } from './automatic-input-not-dispatched.js'
import { supportsRange } from './context/connectors/human.js'
import { verifiedPage } from './context/human/index.js'
import { sourceKey } from './context/human/sources.js'
import { IntakeRunner } from './automation-intake.js'
import { scopeKey } from './automation-hook-journal.js'
import { collectReactions, recheckReactions } from './automation-reactions.js'
import { liveIntervalMs, type AutomationRules } from './automation-rules.js'
import type { createMoteScheduleThreads } from './mote-schedule-threads.js'
import type { ContextMux } from './context/amux/index.js'
import type { MoteContextOptions } from './context/mote/index.js'
import { denied, type ContextStore } from './context/store.js'

type Threads = ReturnType<typeof createMoteScheduleThreads>
export type HookDestination = {
  threads: Pick<Threads,'isDispatching'|'dispatch'|'inspectOccurrence'|'reconcileOccurrence'|'readHistory'> & Partial<Pick<Threads,'readInputEpoch'|'ownsInput'|'executionFacts'|'validateDestination'|'resumeWaiting'|'withPreparation'|'waitingForInput'>>
  resource(work:MoteAutomationWork):Promise<{path:string}>
}
type Execution = Pick<ReturnType<ContextStore['hooks']['execution']>, 'id'|'schedule'|'at'|'threadId'|'status'|'agentSessionId'>
type Check = ReturnType<AutomationRules['due']>[number]
type Batch = ReturnType<AutomationRules['ready']>[number]
type Original = ReturnType<AutomationRules['originals']>[number]
type VersionCheck = {
  turns: number
  protectedTurns: number
  after: number
  groups: Original[][]
  window?: {
    cursor: string
    checkpoint: string
    pages: number
    expected: Map<string, Original>
    missing: Set<string>
  }
}
const versionPagesPerTurn = 32
const versionProgressLimit = 16
const destinationFor = (mote: MotePreferencesTarget, rule: AutomationHookRule): MoteAutomationWork =>
  rule.destination ? { kind:'internal',mote,destination:rule.destination } :
    { kind:'internal',mote,thread:rule.thread,...(rule.access ? { readsMessages:true } : {}) }
const versionIssue = 'Original message versions unconfirmed. Retained for another check.'
function versionUnavailable():never {throw new AgentMuxError(versionIssue,'CONTEXT_VERSION_UNCONFIRMED')}
const retryIssue = 'Live event check unavailable. Check the original account, conversation access and Mote Home.'
const deliveryIssue = 'Input unconfirmed. Keep the original conversation and check this receipt again.'
const historyObservationPageBudget = 4
const historyObservationInitialBackoffMs = 1000
const historyObservationMaxBackoffMs = 30000
const historyObservationCacheLimit = 256
type HistoryObservation = {
  attempts: number
  nextAt: number
  inFlight: Promise<AutomationHookReceipt['execution'] | undefined> | undefined
}
type HistoryObservationCandidate = {
  event: AutomationHookReceipt
  execution: NonNullable<AutomationHookReceipt['execution']>
  state: HistoryObservation | undefined
}

/** Independent of Main heartbeats. No network, launch or store creation while idle. */
export class HookRunner {
  private readonly stop = new AbortController()
  private destination?: HookDestination
  private readonly pages = new Map<string,ReturnType<UserContextChannel['collect']>>()
  private readonly checking = new Set<string>()
  private inspectAfter = 0
  private inspectAt = 0
  private readonly delivering = new Set<number>()
  private readonly versions = new Map<number,VersionCheck>()
  private readonly historyObservations = new Map<number,HistoryObservation>()
  private historyObservationCursor = 0

  constructor(private readonly store:ContextStore,private readonly owner:ContextMux,
    private readonly authorize:(target:MotePreferencesTarget,caller:UserContextCaller)=>Promise<string>,
    private readonly privateAgent:MoteContextOptions['assertPrivateAgent'],
    private readonly automation = new AutomationRuntime()) {
    this.intake = new IntakeRunner(store,owner,authorize,this.stop.signal)
  }

  readonly intake: IntakeRunner

  async validateDestination(target:MotePreferencesTarget,rule:AutomationHookRule,caller:UserContextCaller) {
    if (!this.destination?.threads.validateDestination)
      throw new AgentMuxError('Reconnect to the original Automation Host to select a conversation.', 'CONTROL_UNAVAILABLE')
    await this.destination.threads.validateDestination(destinationFor(target,rule),
      id => this.privateAgent(target,{hostId:'local',agentSessionId:id},()=>caller.assertCurrent()))
  }

  async verifyAudience(target:MotePreferencesTarget,agent:NonNullable<UserContextCaller['agent']>,caller:UserContextCaller) {
    await this.privateAgent(target,agent,()=>caller.assertCurrent())
  }

  private reconcile(threads:HookDestination['threads'],id:number,schedule:string,at:number) {
    const original = this.store.hooks.rules?.submission(id)
    return original ? threads.reconcileOccurrence(schedule,at,original) : threads.reconcileOccurrence(schedule,at)
  }

  async verifyExecution(receipt:Execution,agent:NonNullable<UserContextCaller['agent']>|'main',signal?:AbortSignal) {
    const {id,schedule,at,threadId,status}=receipt
    // An input can reach the Agent before the journal hears back from Core.
    // Inspect the one original submission. Never wait for a calendar visit or resubmit it.
    if (status==='unknown') {
      const ref=this.destination && await this.reconcile(this.destination.threads,id,schedule,at)
      signal?.throwIfAborted()
      this.stop.signal.throwIfAborted()
      if (!ref?.accepted || 'detached' in ref || (ref.threadId ?? null)!==threadId || ref.agentSessionId!==receipt.agentSessionId) denied()
    }
    if (agent!=='main' && (!threadId || !this.ownsInput(schedule,at,threadId,agent))) denied()
    if (status==='unknown') this.store.hooks.rules?.finish(id,'accepted')
    if (agent==='main') return
    // A calendar visit must not be necessary to close a completed execution's access.
    const facts=await this.destination?.threads.executionFacts?.(schedule,at)
    signal?.throwIfAborted()
    if (!facts || facts.returnedIdle || facts.delivery!=='terminal-confirmed' && facts.delivery!=='native-admitted' ||
      ['completed','failed','interrupted'].includes(facts.nativeResult.state)) denied()
  }

  ownsInput(schedule:string,at:number,thread:string,agent:NonNullable<UserContextCaller['agent']>) {
    return !!agent.runId && !!this.destination?.threads.ownsInput?.(schedule,at,thread,agent.agentSessionId,agent.runId)
  }

  senderId(source:ContextSubscription['source']) {
    return this.owner.automationChannel(source.adapterId).selfSenderId?.(source.accountId) ?? source.accountId
  }

  start(destination:HookDestination) {
    this.destination = destination
    this.wake()
  }

  private readonly onWake = () => {
    void this.poll().catch(() => {
      this.wake()
      if (!this.stop.signal.aborted) console.warn('Automation event check unconfirmed. Retaining saved positions.')
    })
  }

  wake() {
    if (this.destination && !this.stop.signal.aborted) this.automation.wake(this.onWake)
  }

  close() {
    this.stop.abort()
    this.automation.cancel(this.onWake)
    this.versions.clear()
    this.historyObservations.clear()
    this.historyObservationCursor = 0
  }

  async poll() {
    if (!this.destination || this.stop.signal.aborted || !this.store.exists) return
    const intake = this.intake.tick(async()=>this.destination?.threads.readInputEpoch?.())
    if (intake) this.wake()
    const rules = this.store.hooks.rules
    if (!rules) { await intake; return }
    const now = Date.now()
    const batches = rules.preparing(now)
    if (!rules.active() && !batches.length) { await intake; return }
    this.wake()
    const tasks:Promise<void>[] = []
    const {threads} = this.destination
    if (threads.resumeWaiting && now>=this.inspectAt) {
      const rows = rules.submitted(this.inspectAfter)
      this.inspectAfter = rows.length===4 ? rows[3]!.id : 0
      this.inspectAt = now + (this.inspectAfter ? 1000 : liveIntervalMs)
      for (const batch of rows) {
        if (!batch.agentSessionId || this.delivering.has(batch.id)) continue
        // Leave dispatch capacity for new work, even with a large backlog.
        if (this.delivering.size>=3) {
          this.inspectAfter = batch.id-1
          this.inspectAt = now+1000
          break
        }
        this.delivering.add(batch.id)
        tasks.push(this.inspectSubmission(rules,batch,threads)
          .finally(()=>this.delivering.delete(batch.id)))
      }
    }
    for (const check of rules.due(now)) {
      if (this.checking.has(check.subscription) || this.checking.size >= 4) continue
      this.checking.add(check.subscription)
      tasks.push(this.collect(rules,check).finally(() => this.checking.delete(check.subscription)))
    }
    // Share the four slots by due time across both bounded windows. Repeated
    // original checks and fresh events can each keep arriving every turn.
    batches.push(...rules.ready(now))
    batches.sort((a,b) => a.nextAttemptAt - b.nextAttemptAt || a.id - b.id)
    for (const batch of batches) {
      if (this.delivering.size >= 4) break
      if (this.delivering.has(batch.id)) continue
      const progress = this.versions.get(batch.id)
      if (progress) progress.turns++
      if (batch.status === 'unknown') {
        try {
          const ref = threads.inspectOccurrence(batch.schedule,batch.at)
          if (ref?.accepted) { rules.finish(batch.id,'accepted',ref); continue }
        } catch { rules.settlePreparation(batch.id,false); continue }
      }
      tasks.push(this.deliver(rules,batch,this.destination))
    }
    await Promise.all([...tasks,intake])
  }

  private async inspectSubmission(rules:AutomationRules,batch:ReturnType<AutomationRules['submitted']>[number],threads:HookDestination['threads']) {
    const {id,subscription,schedule,at,threadId,agentSessionId} = batch
    if (!agentSessionId || !threads.resumeWaiting) return
    try {
      const expected = rules.submission(id) ?? {threadId,agentSessionId}
      const work = this.store.get(subscription).subscription.active && await this.grant(subscription)
        .then(({subscription:sub}) => destinationFor(sub.target,rules.rule(batch))).catch(() => undefined)
      if (this.stop.signal.aborted || work && threads.isDispatching(work,schedule,at)) return
      const check = async()=>{ await this.grant(subscription); rules.verify(batch) }
      const ref = work
        ? await threads.resumeWaiting(work,schedule,at,expected,check,
          session=>this.privateAgent(work.mote,{hostId:'local',agentSessionId:session},check))
        : await threads.reconcileOccurrence(schedule,at,expected)
      if (this.stop.signal.aborted) return
      if (ref?.accepted) rules.finish(id,'accepted',ref)
      else if (ref?.refused) rules.finish(id,'cancelled',ref,'Core confirmed no input was delivered.')
    } catch { /* The durable unknown receipt stays available for inspection. */ }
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
      const documents = isDocumentOnlyChannel(adapter.capabilities)
      const automationEvents = rules.enabledEvents(id).filter(event => !documents || adapter.automationEvents?.includes(event))
      if (!automationEvents.length) return versionUnavailable()
      if (cursor === null && adapter.openWindow) {
        const first = adapter.openLiveWindow?.(sub.source,since) ?? adapter.openWindow(sub.source,null)
        rules.freeze(id,null,first)
        cursor = first
      }
      const start = cursor
      // A fetch is shareable only for the same verified account, conversation and frozen cut.
      // Each consumer retains its own watch, authorization recheck and commit transaction.
      const pageKey=JSON.stringify([sourceKey(sub.source),start,start===null ? since : null,automationEvents])
      let fetch=this.pages.get(pageKey)
      if (!fetch) {
        fetch=adapter.collect({...sub.source},start,check,signal,{automation:true,automationEvents})
          .finally(()=>this.pages.delete(pageKey))
        this.pages.set(pageKey,fetch)
      }
      const page = await fetch
      await check()
      const {events}=verifiedPage(page, start, null, adapter.capabilities)
      if (documents && events.some(event => event.automationEvent && !adapter.automationEvents?.includes(event.automationEvent)))
        return versionUnavailable()
      if (page.automationIssue) {
        rules.changes(sub,events)
        rules.postpone(id,cursor,'Native event classification unavailable. Verify conversation type and account permissions.',Date.now()+60000)
        return
      }
      let inputEpoch: string | undefined
      if (events.some(event => event.automationEvent && !event.deleted && !event.edited)) {
        rules.changes(sub,events,true)
        inputEpoch = await this.destination!.threads.readInputEpoch?.()
        await check()
      }
      const scope=scopeKey(sub.target,mote)
      const admission=rules.page(sub,scope,cursor,page.cursor,page.more,events,inputEpoch,
        this.senderId(sub.source),
        page.automationWarning ? 'Some native events could not be checked. Review access for this source.' : undefined)
      if (!page.more && admission.advance && automationEvents.includes('reaction'))
        await collectReactions(adapter,rules,sub,scope,async()=>{
          await this.grant(id)
          if(!this.store.receiving(id,revision)) denied()
        },this.stop.signal,async()=>this.destination!.threads.readInputEpoch?.())
    } catch (error) {
      if (this.stop.signal.aborted || !this.store.receiving(id,revision)) return
      if (cursor && more && error instanceof AgentMuxError && error.code==='CONTEXT_CONTINUATION_INVALID') {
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

  /** A live cursor is not evidence that an earlier hit survived its debounce.
   * Reuse the channel's range reader without touching any collection cursor. */
  private async recheck(rules:AutomationRules,batch:Batch,sub:ContextSubscription,check:()=>Promise<void>) {
    const adapter = this.owner.automationChannel(sub.source.adapterId)
    if (isDocumentOnlyChannel(adapter.capabilities) && !adapter.automationEvents?.includes(batch.event))
      return versionUnavailable()
    const commentId = batch.event==='document-mention' ? rules.commentId(batch) : undefined
    if (batch.event==='reaction' && rules.triage(batch,rules.rule(batch))?.triggered)
      await recheckReactions(adapter,rules,sub,batch.id,check,this.stop.signal)
    const capabilities = adapter.capabilities
    if (!commentId && !capabilities?.some(c=>c==='edits' || c==='deletions')) return true
    if (!commentId && !supportsRange(adapter)) return versionUnavailable()
    // A frozen batch owns these cursors. Never keep response bodies, promises
    // or credentials. A failure, eviction or restart simply rechecks from zero.
    const state: VersionCheck = this.versions.get(batch.id) ?? { after:0, groups:[], turns:1, protectedTurns:2 }
    const signal = AbortSignal.any([this.stop.signal,AbortSignal.timeout(30000)])
    const yieldAt = Date.now()+15000
    const current = async()=>{ await check(); signal.throwIfAborted() }
    for (let pages=0;;pages++) {
      if (!state.groups.length) {
        const originals = rules.originals(batch,state.after)
        if (!originals.length) return true
        state.after = originals.at(-1)!.seq
        // Group contiguous native seconds only. A burst between sparse hits
        // must cost no extra pages.
        let last = -Infinity
        for (const item of originals.sort((a,b)=>a.at-b.at)) {
          const second = Math.floor(item.at/1000)
          if (second>last+1) state.groups.push([])
          state.groups.at(-1)!.push(item)
          last = second
        }
      }
      if (pages>=versionPagesPerTurn || pages>0 && Date.now()>=yieldAt) {
        // Short checks finish without a slot. Keep existing cursors reserved
        // across awaits so the next group cannot evict an entire window.
        if (!this.versions.has(batch.id) && this.versions.size >= versionProgressLimit) {
          const idle = [...this.versions].filter(([id]) => !this.delivering.has(id))
          const retired = rules.retiredPreparation(idle.map(([id]) => id))
          if (retired !== undefined) this.versions.delete(retired)
          else {
            // Rotate endless checks only under pressure. A growing allowance
            // lets finite checks of any length eventually keep their cursor.
            const slot = idle.find(([,saved]) => saved.turns >= saved.protectedTurns)
            if (!slot) return versionUnavailable()
            state.protectedTurns = slot[1].protectedTurns * 2
            this.versions.delete(slot[0])
          }
        }
        this.versions.set(batch.id,state)
        return false
      }
      const group = state.groups[0]!
      const range = {from:group[0]!.at,to:group.at(-1)!.at+1}
      if (!state.window) {
        const cursor = commentId ? '' : adapter.openWindow!(sub.source,null,range)
        const expected = new Map(group.map(item=>[item.id,item]))
        state.window = {cursor, checkpoint:cursor, pages:0, expected, missing:new Set(expected.keys())}
      }
      const window = state.window
      await current()
      const result = commentId
        ? await adapter.collect({...sub.source},window.cursor || null,current,signal,
          {automation:true,automationEvents:['document-mention'],commentId})
        : await adapter.collect({...sub.source},window.cursor,current,signal)
      await current()
      if (commentId && result.automationIssue) return versionUnavailable()
      const page = verifiedPage(result, window.cursor, commentId ? null : range, adapter.capabilities)
      // Apply confirmed edits and tombstones even if the continuation loops.
      const issue = rules.changes(sub,page.events.filter(event=>{
        const hit = window.expected.get(event.id)
        if (!hit || event.at!==hit.at || event.senderId!==hit.sender) return false
        if (commentId && !event.deleted && !event.edited &&
          (event.automationEvent!=='document-mention' || event.threadId!==commentId)) return false
        window.missing.delete(event.id)
        return true
      }))
      if (issue) throw new AgentMuxError(issue,'CONTEXT_STORAGE_QUOTA_EXCEEDED')
      if (page.more) {
        // Brent's cycle check. Compare against one cursor for successively
        // longer runs. Long healthy chains need neither a Set nor a page cap.
        if (page.cursor===window.checkpoint) return versionUnavailable()
        window.pages++
        if (window.pages>=2 && Number.isInteger(Math.log2(window.pages))) window.checkpoint = page.cursor
        window.cursor = page.cursor
      } else {
        if (window.missing.size) return versionUnavailable()
        delete state.window
        state.groups.shift()
      }
    }
  }

  private async deliver(rules:AutomationRules,batch:Batch,{threads,resource}:HookDestination) {
    const {id,subscription,schedule:scheduleId,at:occurrenceAt,submission:operationId} = batch
    const checkRule = async () => { await this.grant(subscription); rules.rule(batch) }
    const check = async () => { await this.grant(subscription); rules.verify(batch) }
    let checkingVersions = false
    let claimed = batch.status === 'unknown'
    let admitted = false
    try {
      // Select from the saved grant without waiting for an external owner.
      // A busy conversation cannot occupy another delivery slot.
      const original = this.store.get(subscription)
      const rule = rules.rule(batch)
      const work = destinationFor(original.subscription.target,rule)
      const target = conversationContentionTarget('local', work, scheduleId, occurrenceAt)
      if (this.automation.busy(target) || threads.isDispatching(work,scheduleId,occurrenceAt)) return rules.defer(batch)
      this.delivering.add(id)
      admitted = true
      await this.automation.dispatch(target,async () => {
        if (threads.isDispatching(work,scheduleId,occurrenceAt)) return rules.defer(batch)
        const prepare = async (dispatch:Threads['dispatch'])=>{
          const {subscription:sub,mote} = await this.grant(subscription)
          if (mote !== original.mote || !sameMotePreferencesTarget(sub.target,original.subscription.target)) denied()
          rules.rule(batch)
          const {path} = await resource(work)
          await checkRule()
          if (!claimed && await threads.waitingForInput?.(work,scheduleId,occurrenceAt)) return rules.defer(batch)
          await checkRule()
          if (!claimed && !rules.claim(batch)) return
          claimed = true
          checkingVersions = true
          if (!await this.recheck(rules,batch,sub,checkRule)) {
            rules.settlePreparation(id,false,'Checking the remaining original messages.',Date.now()+1000)
            return
          }
          this.versions.delete(id)
          checkingVersions = false
          if (batch.status==='pending' || !threads.inspectOccurrence(scheduleId,occurrenceAt)) rules.prune(batch)
          const sequence = rules.verify(batch)
          const note = renderAmuxProtocol('schedule-input','mote-event',{event:rule.event,count:String(batch.size),
            receipt:String(id),rule:scheduleId,revision:String(batch.revision)})
          const receipt = {target:sub.target,receiptId:id}
          const guide = rule.destination?.kind==='mote'
            ? '\n'+renderAmuxProtocol('schedule-input','mote-event-main',{
                action:sequence===undefined?'hits':'hit',request:JSON.stringify({...receipt,sequence})})
            : rule.access ? '\n'+renderAmuxProtocol('schedule-input','mote-event-access',{
                request:JSON.stringify(receipt),access:rule.access}) : ''
          const triage = rules.triage(batch,rule)
          const request = {target:sub.target,subscriptionId:sub.subscriptionId,enabled:true,followUp:{receiptId:id,action:'stop'}}
          const instructions = triage ? '\n'+renderAmuxProtocol('schedule-input','mote-event-triage',{
            matter:JSON.stringify(receipt),following:String(triage.following || 'none'),observingUntil:String(triage.observingUntil || 'none'),request:JSON.stringify(request)}) : ''
          // A reply can join an unsubmitted batch. Only the reacted-to originals anchor the shortcut.
          const originals = rule.event==='reaction' && triage?.triggered
            ? sequence===undefined ? rules.reactions.evidence(subscription,id).map(item=>item.seq) : [sequence] : []
          const context = originals.length ? renderAmuxProtocol('schedule-input','mote-reaction-context',{
            request:originals.map(sequence=>JSON.stringify({subscriptionId:subscription,sequence})).join('\n')}) : ''
          const prompt = [rule.prompt,triage?.prompt,note+guide+instructions,context].filter(Boolean).join('\n\n')
          const result = await dispatch(work,prompt,{scheduleId,occurrenceAt,operationId,
            ...(batch.inputEpoch != null && { inputEpoch:batch.inputEpoch }),
            ...(batch.status === 'unknown' && { recheck:'pending' })},check,false,path,
            undefined,undefined,undefined,async agentSessionId => {
              await this.privateAgent(sub.target,{hostId:'local',agentSessionId},check)
              await check()
            },ref => rules.beginSubmission(id,ref,deliveryIssue))
          if (!this.stop.signal.aborted && 'agentSessionId' in result && result.agentSessionId)
            rules.finish(id,'accepted',{...(!rule.destination || rule.destination.kind === 'thread' ? {threadId:result.conversationId} : {}),agentSessionId:result.agentSessionId})
        }
        if (threads.withPreparation) await threads.withPreparation(work,scheduleId,occurrenceAt,prepare)
        else await prepare(threads.dispatch)
      },this.stop.signal)
    } catch (error) {
      this.versions.delete(id)
      if (this.stop.signal.aborted) return
      let ref
      try { ref = threads.inspectOccurrence(scheduleId,occurrenceAt) }
      catch { /* The journal's submission marker remains authoritative. */ }
      const revoked = error instanceof AgentMuxError && error.code === 'CONTROL_PERMISSION_DENIED'
      if (error instanceof AutomaticInputNotDispatchedError) rules.finish(id,'cancelled',ref,'Core confirmed no input was delivered.')
      else if (ref?.accepted) rules.finish(id,'accepted',ref)
      else if (claimed || revoked && rules.claim(batch)) {
        // No Thread record is expected when a version check was interrupted.
        // Only a negative due value still authorizes preparation of this input.
        const retryAt = error instanceof Error && 'retryAt' in error && typeof error.retryAt === 'number'
          ? error.retryAt : undefined
        const explain = error instanceof ManualInputYield || error instanceof AgentMuxError &&
          (error.code === 'AGENT_PROMPT_INPUT_UNCONFIRMED' || error.code === 'CONTEXT_STORAGE_QUOTA_EXCEEDED')
        rules.settlePreparation(id,revoked,explain ? error.message : checkingVersions ? versionIssue : undefined,retryAt)
      } else rules.retry(batch)
    } finally { if (admitted) this.delivering.delete(id) }
  }

  private rememberHistoryObservation(id:number,state:HistoryObservation) {
    this.historyObservations.set(id,state)
    while (this.historyObservations.size>historyObservationCacheLimit) {
      const evict = [...this.historyObservations].find(([candidateId,candidate]) =>
        candidateId!==id && !candidate.inFlight)
      if (!evict) return
      this.historyObservations.delete(evict[0])
    }
  }

  private deferHistoryObservation(id:number,state:HistoryObservation) {
    state.inFlight = undefined
    state.attempts++
    const exponent = Math.min(state.attempts-1,5)
    state.nextAt = Date.now() + Math.min(historyObservationInitialBackoffMs * 2 ** exponent,historyObservationMaxBackoffMs)
    this.rememberHistoryObservation(id,state)
  }

  private async observeReceipt(event:AutomationHookReceipt,threads:HookDestination['threads']) {
    const {execution,scheduleId,at,id} = event
    if (!execution) return
    try {
      this.stop.signal.throwIfAborted()
      const ref = await this.reconcile(threads,id,scheduleId,at)
      if (ref?.refused) {
        const rules = this.store.hooks.rules!
        rules.finish(id,'cancelled',ref,'Core confirmed no input was delivered.')
        event.execution = rules.execution(id)!
        return event.execution
      }
      if (!ref?.accepted) {
        if (execution.status==='accepted') execution.issue = 'Original receipt unavailable. Refresh to check again.'
        return event.execution
      }
      // Do not make a confirmed acceptance depend on the separate result read.
      if (execution.status==='unknown') {
        this.stop.signal.throwIfAborted()
        const rules = this.store.hooks.rules!
        rules.finish(id,'accepted',ref)
        event.execution = rules.execution(id)!
      }
      if ('detached' in ref) {
        event.execution!.issue = 'Original input confirmed. Restore the original Thread for execution history.'
        return event.execution
      }
      const page = await threads.readHistory({scheduleId,from:at,to:at+1,limit:1},this.stop.signal)
      const entry = page.entries.find(row => row.operationId === event.submissionId && row.agentSessionId === ref.agentSessionId)
      if (!entry || page.coverage==='unconfirmed') {
        event.execution!.issue = 'Original result unconfirmed. Refresh to check again.'
        return event.execution
      }
      const state = entry.nativeResult.state
      const status = state === 'completed' ? 'completed' : state === 'failed' || state === 'interrupted' ? 'failed' : 'accepted'
      this.stop.signal.throwIfAborted()
      const rules = this.store.hooks.rules!
      rules.finish(id,status,ref,state === 'interrupted' ? 'Interrupted' : undefined)
      event.execution = rules.execution(id)!
    } catch (error) {
      if (this.stop.signal.aborted) throw error
      event.execution!.issue = 'Original receipt unavailable. Refresh to check again.'
    }
    return event.execution
  }

  private rotateHistoryObservationCandidates(candidates:HistoryObservationCandidate[]) {
    const ordered = [...candidates].sort((left,right)=>left.event.id-right.event.id)
    if (!ordered.length) return ordered
    const pivot = ordered.findIndex(candidate=>candidate.event.id>=this.historyObservationCursor)
    const start = pivot<0 ? 0 : pivot
    return ordered.slice(start).concat(ordered.slice(0,start))
  }

  /** Read-only with respect to Core. A lost acknowledgement never creates another input. */
  async observe(events:AutomationHookReceipt[],caller:UserContextCaller) {
    const threads = this.destination?.threads
    if (!threads) return
    const waiting: { event:AutomationHookReceipt; execution:NonNullable<AutomationHookReceipt['execution']>; state:HistoryObservation }[] = []
    const candidates: HistoryObservationCandidate[] = []
    for (const event of events) {
      const {execution,id} = event
      if (!execution || this.delivering.has(id) || !['unknown','accepted'].includes(execution.status)) {
        if (execution && (execution.status==='cancelled' || execution.status==='completed' || execution.status==='failed'))
          this.historyObservations.delete(id)
        continue
      }
      await caller.assertCurrent()
      const saved = this.historyObservations.get(id)
      if (saved?.inFlight) {
        waiting.push({event,execution,state:saved})
        continue
      }
      if (saved && saved.nextAt>Date.now()) {
        event.execution = this.store.hooks.rules?.execution(id) ?? execution
        continue
      }
      candidates.push({event,execution,state:saved})
    }
    for (const {event,state} of waiting) {
      const observed = await state.inFlight
      await caller.assertCurrent()
      if (observed) event.execution = observed
    }
    const unobserved = candidates.filter(candidate=>!candidate.state)
    const due = candidates.filter(candidate=>!!candidate.state)
    const ordered = [...this.rotateHistoryObservationCandidates(unobserved),
      ...this.rotateHistoryObservationCandidates(due)]
    let budget = historyObservationPageBudget
    for (const {event,execution} of ordered) {
      const {id} = event
      const current = this.historyObservations.get(id)
      if (current?.inFlight) {
        const observed = await current.inFlight
        await caller.assertCurrent()
        event.execution = observed ?? this.store.hooks.rules?.execution(id) ?? execution
        continue
      }
      if (current && current.nextAt>Date.now()) {
        event.execution = this.store.hooks.rules?.execution(id) ?? execution
        continue
      }
      if (!budget) continue
      budget--
      this.historyObservationCursor = id + 1
      const state = current ?? { attempts:0, nextAt:0, inFlight:undefined }
      const attempt = this.observeReceipt(event,threads)
      state.inFlight = attempt
      this.rememberHistoryObservation(id,state)
      let observed: AutomationHookReceipt['execution'] | undefined
      try {
        observed = await attempt
      } catch (error) {
        if (state.inFlight===attempt) state.inFlight = undefined
        if (this.historyObservations.get(id)===state) this.historyObservations.delete(id)
        throw error
      }
      state.inFlight = undefined
      const latest = observed ?? this.store.hooks.rules?.execution(id) ?? execution
      event.execution = latest
      if (latest.status==='cancelled' || latest.status==='completed' || latest.status==='failed') {
        if (this.historyObservations.get(id)===state) this.historyObservations.delete(id)
      } else this.deferHistoryObservation(id,state)
      await caller.assertCurrent()
    }
  }
}
