import { expect, it } from 'vitest'
import { AutomationQueue, type AutomationTarget } from '../src/index.js'

it('looks up only the exact destination while thousands of other lanes wait, then releases each lane', async () => {
  const queue = new AutomationQueue()
  const blocked = Promise.withResolvers<void>()
  const active = ['conversation','active'] as const
  const independent = ['conversation','independent'] as const
  const pending = [queue.enqueue(active, () => blocked.promise)]
  const unrelated: AutomationTarget[] = Array.from({ length: 4096 }, (_, n) => ['conversation', String(n)])
  const probe = () => {
    let hits = 0
    const start = performance.now()
    for (let n = 0; n < 2048; n++) {
      if (queue.busy(active)) hits++
      if (queue.busy(independent)) hits++
    }
    const elapsed = performance.now() - start
    expect(hits).toBe(2048)
    return elapsed
  }
  probe()
  const median = () => Array.from({ length: 5 }, probe).sort((a,b) => a-b)[2]!
  const baseline = median()
  try {
    for (const key of unrelated) pending.push(queue.enqueue(key, () => blocked.promise))
    await queue.enqueue(independent, async () => true)
    await Promise.resolve() // let the queue remove the settled tail
    const loaded = median()
    console.log(JSON.stringify({ probe: 'cadence-target-lookup', unrelated: unrelated.length, lookups: 4096, baseline, loaded }))
    // A full scan would visit 16 million unrelated keys per sample. Give
    // heavily scheduled CI ample slack over the same-process quiet baseline.
    expect(loaded).toBeLessThan(Math.max(30, baseline * 15))
  } finally {
    blocked.resolve()
    await Promise.all(pending)
  }
  expect(queue.busy(active)).toBe(false)
  expect(unrelated.some(key => queue.busy(key))).toBe(false)
})
