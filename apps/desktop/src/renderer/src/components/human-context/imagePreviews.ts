import { observeVisibleWork } from '@agentmux/client-ui/use-visible-work'

type Preview = { loading: true } | { image: Blob } | { error: unknown }
type Target = {
  key: string; revision: string | undefined
  load: () => Promise<Blob>; receive: (result: Preview) => void
}
type Job = { targets: Set<Target>; result: Preview }

// A conversation can unmount before its Host calls settle. Keep those calls
// charged to the window until settlement, without retaining completed bytes.
const windows = new WeakMap<Document, ReturnType<typeof createWindowBudget>>()
function createWindowBudget(owner: Document) {
  const connection = (owner.defaultView?.navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string }
  } | undefined)?.connection
  const constrained = connection?.saveData || connection?.effectiveType?.endsWith('2g')
  const limit = constrained ? 1 : 3
  const readers = new Set<() => void>()
  const pending = new Map<string, Promise<Blob>>()
  let running = 0

  function request(target: Target) {
    // Only the Host source revision covers generation as well as identity.
    // Without that token, deduplication stays within this reader.
    const token = target.revision && JSON.stringify([target.revision, target.key])
    const existing = token && pending.get(token)
    if (existing) return existing
    if (running >= limit) return
    running++
    const task = target.load().finally(() => {
      if (token) pending.delete(token)
      running--
      for (const resume of readers) resume()
      if (!running && !readers.size) windows.delete(owner)
    })
    if (token) pending.set(token, task)
    return task
  }

  function attach(resume: () => void) {
    readers.add(resume)
    return () => {
      readers.delete(resume)
      if (!running && !readers.size) windows.delete(owner)
    }
  }
  return { request, attach, margin: constrained ? '0px' : '160px 0px' }
}

// The open conversation and its thread share settled thumbnails until
// their last mounted reader leaves. The Host owns the durable cache.
export function createImagePreviews() {
  const cards = new Map<Element, Target>()
  const queue = new Map<Target, Element>()
  const jobs = new Map<string, Job>()
  let observer: IntersectionObserver | undefined
  let disconnect: (() => void) | undefined

  function connect(node: Element) {
    const owner = node.ownerDocument
    const budget = windows.get(owner) ?? createWindowBudget(owner)
    windows.set(owner, budget)
    function drain() {
      if (owner.visibilityState === 'hidden') return
      for (const [target, pane] of queue) {
        if (pane.checkVisibility?.({ visibilityProperty: true }) === false) continue
        const existing = jobs.get(target.key)
        if (existing) {
          queue.delete(target)
          existing.targets.add(target)
          target.receive(existing.result)
          continue
        }
        const task = budget.request(target)
        if (!task) break
        queue.delete(target)
        const job: Job = { targets: new Set([target]), result: { loading: true } }
        jobs.set(target.key, job)
        target.receive(job.result)
        const finish = (result: Preview) => {
          if (jobs.get(target.key) !== job) return
          job.result = result
          for (const row of job.targets) row.receive(result)
        }
        void task.then(image => finish({ image }), error => finish({ error }))
      }
    }

    const detach = budget.attach(drain)
    const options = { rootMargin: budget.margin, scrollMargin: budget.margin }
    observer = observeVisibleWork(owner, entries => {
      for (const entry of entries) {
        const row = cards.get(entry.target)
        if (!row) continue
        if (!entry.isIntersecting) queue.delete(row)
        else if (!jobs.get(row.key)?.targets.has(row)) {
          queue.set(row, entry.target.closest('.hi-stream, .hi-thread') ?? entry.target)
        }
      }
      drain()
    }, options)
    owner.addEventListener('visibilitychange', drain)

    // The stream stays mounted behind a narrow thread. CSS visibility
    // changes with the container width or thread state, not intersection.
    const timeline = node.closest('.hi-timeline')
    const view = owner.defaultView
    const thread = timeline && view && new view.MutationObserver(drain)
    const width = timeline && view && new view.ResizeObserver(drain)
    if (timeline) {
      thread?.observe(timeline, { attributes: true, attributeFilter: ['data-thread'] })
      width?.observe(timeline)
    }
    return () => {
      detach()
      observer?.disconnect()
      thread?.disconnect()
      width?.disconnect()
      owner.removeEventListener('visibilitychange', drain)
    }
  }

  function observe(node: Element, target: Target) {
    if (!cards.size) disconnect = connect(node)
    cards.set(node, target)
    observer?.observe(node)
    return () => {
      observer?.unobserve(node)
      cards.delete(node)
      queue.delete(target)
      const job = jobs.get(target.key)
      if (job?.targets.delete(target) && !job.targets.size) jobs.delete(target.key)
      if (!cards.size) {
        disconnect?.()
        observer = undefined
        disconnect = undefined
      }
    }
  }
  function withdraw(key: string) {
    jobs.delete(key)
    for (const row of queue.keys()) if (row.key === key) queue.delete(row)
  }
  return { observe, withdraw, reset: () => jobs.clear() }
}
