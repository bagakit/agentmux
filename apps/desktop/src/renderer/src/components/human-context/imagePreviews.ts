import { observeVisibleWork } from '@agentmux/client-ui/use-visible-work'

type Preview = { image: Blob } | { error: unknown }
type Target = { key: string; load: () => Promise<Blob>; receive: (result: Preview) => void }
type Job = { targets: Set<Target>; result?: Preview }

// Shared by the open conversation, its thread, and its search views. The
// Host owns the durable cache. Release a card's bytes with its last reader.
export function createImagePreviews() {
  const cards = new Map<Element, Target>()
  const queue = new Set<Target>()
  const jobs = new Map<string, Job>()
  let observer: IntersectionObserver | undefined
  let owner: Document | undefined
  let running = 0
  let limit = 3

  function drain() {
    if (!owner || owner.visibilityState === 'hidden') return
    for (const target of queue) {
      const existing = jobs.get(target.key)
      if (!existing && running >= limit) break
      queue.delete(target)
      if (existing) {
        existing.targets.add(target)
        if (existing.result) target.receive(existing.result)
        continue
      }
      const job: Job = { targets: new Set([target]) }
      jobs.set(target.key, job)
      running++
      const finish = (result: Preview) => {
        running--
        if (jobs.get(target.key) === job) {
          if (!job.targets.size) jobs.delete(target.key)
          else {
            job.result = result
            for (const row of job.targets) row.receive(result)
          }
        }
        drain()
      }
      void target.load().then(image => finish({ image }), error => finish({ error }))
    }
  }

  function observe(node: Element, target: Target) {
    if (!owner) {
      owner = node.ownerDocument
      const connection = (owner.defaultView?.navigator as Navigator & {
        connection?: { saveData?: boolean; effectiveType?: string }
      } | undefined)?.connection
      const constrained = connection?.saveData || connection?.effectiveType?.endsWith('2g')
      limit = constrained ? 1 : 3
      // scrollMargin also reaches the inner timeline and thread scrollports.
      // Older engines still load the intersecting rows.
      const margin = constrained ? '0px' : '160px 0px'
      const options = { rootMargin: margin, scrollMargin: margin }
      observer = observeVisibleWork(owner, entries => {
        for (const entry of entries) {
          const row = cards.get(entry.target)
          if (!row) continue
          if (!entry.isIntersecting) queue.delete(row)
          else if (!jobs.get(row.key)?.targets.has(row)) queue.add(row)
        }
        drain()
      }, options)
      owner.addEventListener('visibilitychange', drain)
    }
    cards.set(node, target)
    observer?.observe(node)
    return () => {
      observer?.unobserve(node)
      cards.delete(node)
      queue.delete(target)
      const job = jobs.get(target.key)
      if (job?.targets.delete(target) && !job.targets.size && job.result) jobs.delete(target.key)
      if (!cards.size) {
        observer?.disconnect()
        owner?.removeEventListener('visibilitychange', drain)
        owner = undefined
      }
    }
  }
  function withdraw(key: string) {
    jobs.delete(key)
    for (const row of queue) if (row.key === key) queue.delete(row)
  }
  return { observe, withdraw, reset: () => jobs.clear() }
}
