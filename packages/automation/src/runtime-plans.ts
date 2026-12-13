import type { BatchApply, BatchPlan, BatchPreview } from './index.js'

type Item = BatchPreview['items'][number]
export type Selection = {
  action: BatchPreview['action']
  items: (Item & { operationId: string })[]
}
type Prepared = Pick<BatchPlan, 'batchId' | 'expiresAt'> & {
  actor: string
  action: BatchPreview['action']
  ready: Map<string, Item>
}

/** Preview tokens are short-lived and have no authority. Only the original
 * Host can accept an exact subset, rechecking each item before mutation. */
export class AutomationPlans {
  private readonly plans = new Map<string, Prepared>()

  constructor(private readonly hostId: string, private readonly id: () => string,
    private readonly now: () => number = Date.now) {}

  preview(actor: string, input: BatchPreview,
    qualify: (item: Item, action: BatchPreview['action']) => Omit<BatchPlan['items'][number], 'itemId' | 'effect'>): BatchPlan {
    const planId = this.id()
    const { batchId, action } = input
    const ready = new Map<string, Item>()
    const items = input.items.map(item => {
      const assessment = qualify(item, action)
      if (assessment.eligibility !== 'ready') return { itemId: item.itemId, ...assessment }
      ready.set(item.itemId, structuredClone(item))
      const effect = action === 'pause' ? 'pause-future' as const : action
      return { itemId: item.itemId, eligibility: assessment.eligibility, effect }
    })
    const now = this.now()
    const expiresAt = now + 120_000
    for (const [id, plan] of this.plans) if (now >= plan.expiresAt) this.plans.delete(id)
    if (ready.size) {
      if (this.plans.size >= 32) this.plans.delete(this.plans.keys().next().value!)
      this.plans.set(planId, { actor, batchId, expiresAt, action, ready })
    }
    return { hostId: this.hostId, batchId, planId, expiresAt, items }
  }

  select(actor: string, input: BatchApply): Selection | undefined {
    const plan = this.plans.get(input.planId)
    if (!plan || plan.actor !== actor || plan.batchId !== input.batchId || this.now() >= plan.expiresAt) return
    const items: Selection['items'] = []
    for (const { itemId, operationId } of input.items) {
      const original = plan.ready.get(itemId)
      if (!original) return
      items.push({ ...original, ref: { ...original.ref }, operationId })
    }
    return { action: plan.action, items }
  }
}
