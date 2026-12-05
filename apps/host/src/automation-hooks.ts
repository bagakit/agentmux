import { parseAutomationHookParams, type AutomationHookMethod, type AutomationHookParamsMap, type AutomationHookPort, type AutomationHookReceipt,
  type AutomationHookResultMap, type ContextSubscription, type UserContextCaller } from '@agentmux/core'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { denied, type ContextStore } from './context/store.js'

export type HookOccurrence = Pick<AutomationHookReceipt, 'scheduleId' | 'submissionId'>

/** Automation owns the switch and event journal. Context owns the grant, audience and read position. */
export class AutomationHooks implements AutomationHookPort {
  constructor(private readonly context: Pick<ContextStore, 'exists' | 'list' | 'hooks'>,
    private readonly authorize: (target: MotePreferencesTarget, caller: UserContextCaller) => Promise<string>) {}

  async call<M extends AutomationHookMethod>(method: M, raw: AutomationHookParamsMap[M], caller: UserContextCaller): Promise<AutomationHookResultMap[M]> {
    if (caller.agent) denied()
    const params = structuredClone(parseAutomationHookParams(method, raw))
    await caller.assertCurrent()
    // Even an empty calendar must distinguish an unverified Home from a confirmed empty window.
    const mote = await this.authorize(params.target, caller)
    await caller.assertCurrent()
    if ('enabled' in params) {
      if (!this.context.exists) denied()
      return this.context.hooks.set(params, mote) as AutomationHookResultMap[M]
    }
    if ('from' in params) {
      const page = this.context.exists ? this.context.hooks.history(params, mote) : { events: [], next: null, buckets: [] }
      return page as AutomationHookResultMap[M]
    }
    const page = this.context.exists ? this.context.list(params.target, mote, params.after) : { subscriptions: [], next: null }
    const hooks = page.subscriptions.length ? this.context.hooks.list(page.subscriptions) : []
    return { hooks, next: page.next } as AutomationHookResultMap[M]
  }

  /** Only the original delivered heartbeat checks its private Main and grant before recording. */
  record(sub: ContextSubscription, mote: string, tick: HookOccurrence) {
    this.context.hooks.record(sub, mote, tick)
  }
}
