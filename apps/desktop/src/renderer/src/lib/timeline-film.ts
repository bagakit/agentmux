/** A key identifies one version of an authorized image on its original Host.
 * Keep it private to this window. The UI never treats the key as a path. */
export type TimelineFrame = Readonly<{
  key: string
  label: string
  load(): Promise<Blob | null>
}>

type Paint = (image: ImageBitmap | null) => void
type Job = { frame: TimelineFrame; paints: Set<Paint>; urgent: boolean; started: boolean }
type Cached = { image: ImageBitmap; bytes: number; expiry: ReturnType<typeof setTimeout> }

export const TIMELINE_FRAME_MAX_BYTES = 2 * 1024 * 1024
const MAX_BYTES = 12 * 1024 * 1024
const MAX_ITEMS = 24

export function acceptsTimelineImage(mimeType: string) {
  return /^image\/(png|jpeg|webp|gif|avif)$/i.test(mimeType)
}

async function decode({ frame, paints }: Job) {
  const blob = await frame.load()
  if (!paints.size || !blob || !blob.size || blob.size > TIMELINE_FRAME_MAX_BYTES || !acceptsTimelineImage(blob.type)) return null
  // Paint a single downsampled still. No original URL, animation, re-encoding
  // or synchronous base64 work on the pointer path.
  const image = await createImageBitmap(blob, { resizeWidth: 560, resizeQuality: 'medium' })
  if (image.height <= 1120) return image
  image.close()
  return null
}

/** One bounded scheduler per owner document. A paint copies pixels during
 * its callback, so even a visible canvas never pins a cache entry. */
export class TimelineFilmPool {
  private readonly jobs = new Map<string, Job>()
  private readonly ready = new Map<string, Cached>()
  private bytes = 0
  private running = 0

  request(frame: TimelineFrame, paint: Paint, urgent = false) {
    const cached = this.ready.get(frame.key)
    if (cached) {
      this.ready.delete(frame.key)
      this.ready.set(frame.key, cached)
      paint(cached.image)
      return () => {}
    }
    let job = this.jobs.get(frame.key)
    if (!job) {
      job = { frame, paints: new Set(), urgent, started: false }
      this.jobs.set(frame.key, job)
    }
    job.paints.add(paint)
    job.urgent ||= urgent
    this.pump()
    return () => {
      job.paints.delete(paint)
      if (!job.started && !job.paints.size) this.jobs.delete(frame.key)
    }
  }

  private pump() {
    while (this.running < 2) {
      let next: Job | undefined
      for (const job of this.jobs.values()) {
        if (job.started) continue
        next ??= job
        if (job.urgent) { next = job; break }
      }
      if (!next) return
      next.started = true
      this.running++
      void this.run(next)
    }
  }

  private async run(job: Job) {
    const { frame, paints } = job
    try {
      const image = await decode(job).catch(() => null)
      if (!paints.size) { image?.close(); return }
      if (image) {
        const bytes = image.width * image.height * 4
        while (this.ready.size && (this.ready.size >= MAX_ITEMS || this.bytes + bytes > MAX_BYTES)) {
          this.evict(this.ready.keys().next().value!)
        }
        this.ready.set(frame.key, { image, bytes, expiry: setTimeout(() => this.evict(frame.key), 15000) })
        this.bytes += bytes
      }
      for (const paint of paints) paint(image)
    } finally {
      this.jobs.delete(frame.key)
      this.running--
      this.pump()
    }
  }

  forget(keys: ReadonlySet<string>) {
    for (const key of keys) {
      this.evict(key)
      this.jobs.get(key)?.paints.clear()
    }
  }

  private evict(key: string) {
    const entry = this.ready.get(key)
    if (!entry) return
    this.ready.delete(key)
    this.bytes -= entry.bytes
    clearTimeout(entry.expiry)
    entry.image.close()
  }
}

type Viewport = {
  pool: TimelineFilmPool
  callbacks: Map<Element, (visible: boolean) => void>
  observer: IntersectionObserver
}
const viewports = new WeakMap<Document, Viewport>()

export function forgetTimelineFrames(document: Document, keys: ReadonlySet<string>) {
  viewports.get(document)?.pool.forget(keys)
}

function viewport(document: Document): Viewport {
  const held = viewports.get(document)
  if (held) return held
  const callbacks: Viewport['callbacks'] = new Map()
  // Re-observe when a background window becomes visible. Intersection
  // geometry alone cannot tell us that the document was restored.
  document.addEventListener('visibilitychange', () => {
    for (const [element, visible] of callbacks) {
      if (document.hidden) visible(false)
      else { observer.unobserve(element); observer.observe(element) }
    }
  })
  const observer = new document.defaultView!.IntersectionObserver(entries => {
    for (const entry of entries) callbacks.get(entry.target)?.(entry.isIntersecting &&
      entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0)
  }, { threshold: [0, .01] })
  const next = { callbacks, observer, pool: new TimelineFilmPool() }
  viewports.set(document, next)
  return next
}

/** A quick scroll past a poster should cost neither an IPC nor a decode. */
export function observeTimelineFrame(canvas: HTMLCanvasElement, frame: TimelineFrame, large: boolean) {
  const doc = canvas.ownerDocument
  if (!doc.defaultView?.IntersectionObserver) return
  const { observer, pool, callbacks } = viewport(doc)
  let timer: ReturnType<typeof setTimeout> | undefined
  let cancel: (() => void) | undefined
  const reset = () => {
    clearTimeout(timer)
    cancel?.()
    cancel = undefined
    canvas.width = canvas.height = 1
    canvas.dataset.state = 'idle'
  }
  const draw: Paint = image => {
    const context = image && canvas.getContext('2d', { alpha: false })
    if (!image || !context) { canvas.dataset.state = 'unavailable'; return }
    canvas.width = large ? image.width : 112
    canvas.height = large ? image.height : 68
    const scale = Math.max(canvas.width / image.width, canvas.height / image.height)
    const w = image.width * scale, h = image.height * scale
    context.drawImage(image, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h)
    canvas.dataset.state = 'ready'
  }
  let inView = false
  callbacks.set(canvas, visible => {
    visible &&= !doc.hidden
    if (visible === inView) return
    inView = visible
    reset()
    if (!visible) return
    if (large) {
      if (canvas.isConnected) cancel = pool.request(frame, draw, true)
      return
    }
    timer = setTimeout(() => {
      if (canvas.isConnected && !doc.hidden) cancel = pool.request(frame, draw, large)
    }, 110)
  })
  observer.observe(canvas)
  return () => { observer.unobserve(canvas); callbacks.delete(canvas); reset() }
}
