import type { ContextSource } from '@agentmux/core'
import type { ContextStore } from '../store.js'
import type { HumanContext } from './index.js'

/** User opt-in survives reopening. Neither a Mote nor an Agent timer is required.
 * Manual backfills own their frozen windows; a background tick never drains them. */
export class PersonalChecks {
  private readonly stop = new AbortController()
  private timer?: NodeJS.Timeout
  private busy=false
  constructor(private readonly store:ContextStore,private readonly human:HumanContext) {}

  wake(ms=1000) {
    if (this.stop.signal.aborted) return
    clearTimeout(this.timer)
    this.timer=setTimeout(()=>{
      void this.tick().catch(()=>{
        if (!this.stop.signal.aborted) {
          console.warn('Personal collection unconfirmed. Keeping saved positions for the next check.')
          this.wake(60000)
        }
      })
    },ms)
    this.timer.unref()
  }

  close() {
    this.stop.abort()
    clearTimeout(this.timer)
  }

  private async tick() {
    if (this.busy || this.stop.signal.aborted || !this.store.exists) return
    this.busy=true
    try {
      const page=this.store.sources.due(Date.now(),4)
      await Promise.all(page.map(source=>this.check(source)))
    } finally {
      this.busy=false
      if (!this.stop.signal.aborted) {
        const next=this.store.sources.nextCheck()
        if (next!==undefined) this.wake(Math.min(60000,Math.max(1000,next-Date.now())))
      }
    }
  }

  private async check(source:ContextSource) {
    const sources=this.store.sources
    const observed=sources.info(source)
    // Bound retries even if a process exits before the downstream acknowledgment.
    sources.delay(source,Date.now()+60000)
    if (!observed.continuous || !observed.enabled || observed.range && observed.coverage==='partial') return
    const signal=AbortSignal.any([this.stop.signal,AbortSignal.timeout(30000)])
    try {
      const result=await this.human.personal({source,expectedRevision:observed.revision},{
        signal,assertCurrent:async()=>this.stop.signal.throwIfAborted()
      }, 'scheduled')
      if (result.more && !result.issue && !this.stop.signal.aborted) sources.delay(source,Date.now()+1000)
    } catch {
      // Authority or revision changed. Re-read on the next tick, never resubmit this stale page.
      if (!this.stop.signal.aborted && sources.info(source).revision===observed.revision)
        console.warn('Personal source check unavailable. Check the account and source settings.')
    }
  }
}
