import type { SpaceMountMethods } from '../../../shared/space-mount'
import { isSpaceIconId } from './space-object-appearance'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from './api'

type Method = SpaceMountMethods['folderAppearance']
export type FolderImageSnapshot = { appearance?: Method['result'] | undefined; issue?: string }
type Consumer = (result: FolderImageSnapshot) => void
type Read = { revision: number; input: Method['input']; consumers: Set<Consumer>; controller?: AbortController }

// One slow connection must not indefinitely hold a slot, even when a transport
// cannot interrupt its pending read. This deadline never applies to navigation.
async function readImage(input: Method['input'], controller: AbortController) {
  const { signal } = controller
  const deadline = setTimeout(() => controller.abort(Error('The original device did not respond in time.')), 15_000)
  try {
    return await Promise.race([
      api.spaceMounts.call('folderAppearance', input, signal),
      new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    ])
  } finally { clearTimeout(deadline) }
}

// The Space rail and project groups share the same reads. Keep at most 32 of
// Main's bounded thumbnails and recheck on next use, never by polling.
export function createSpaceFolderImages() {
  const ready = new Map<string, { value: Method['result']; time: number; revision: number }>()
  const reads = new Map<string, Read>()
  const watching = new Map<Element, (visible: boolean) => void>()
  let observer: IntersectionObserver | undefined
  let running = 0

  function pump() {
    for (const [key, read] of reads) {
      if (running >= 3) break
      if (read.controller) continue
      read.controller = new AbortController()
      running++
      void readImage(read.input, read.controller).then(appearance => {
        if (reads.get(key) !== read) return
        if (appearance.glyph !== undefined && !isSpaceIconId(appearance.glyph)) throw Error('Unknown project glyph.')
        ready.delete(key)
        ready.set(key, { value: appearance, time: Date.now(), revision: read.revision })
        if (ready.size > 32) ready.delete(ready.keys().next().value!)
        for (const receive of read.consumers) receive({ appearance })
      }).catch(cause => {
        if (reads.get(key) !== read) return
        const issue = 'Project icon unavailable. Refresh devices to retry. ' + presentError(cause)
        for (const receive of read.consumers) receive({ appearance: ready.get(key)?.value, issue })
      }).finally(() => {
        if (reads.get(key) === read) reads.delete(key)
        running--
        pump()
      })
    }
  }

  function observe(node: Element, key: string, input: Method['input'], revision: number, receive: Consumer) {
    let retained: Read | undefined
    function release() {
      if (!retained) return
      retained.consumers.delete(receive)
      if (retained.consumers.size === 0 && reads.get(key) === retained) {
        reads.delete(key)
        retained.controller?.abort()
      }
      retained = undefined
    }
    let inView = false
    function demand(visible: boolean) {
      if (inView === visible) return
      inView = visible
      if (!visible) { release(); receive({}); return }
      const cached = ready.get(key)
      if (cached) {
        receive({ appearance: cached.value })
        if (cached.revision === revision && Date.now() - cached.time < 60_000) return
      }
      retained = reads.get(key) ?? { input, revision, consumers: new Set() }
      retained.consumers.add(receive)
      reads.set(key, retained)
      pump()
    }
    const Observer = node.ownerDocument.defaultView?.IntersectionObserver
    if (Observer) {
      observer ??= new Observer(entries => {
        for (const entry of entries) watching.get(entry.target)?.(entry.isIntersecting)
      })
      watching.set(node, demand)
      observer.observe(node)
    } else demand(true)
    return () => {
      release()
      watching.delete(node)
      observer?.unobserve(node)
      if (!watching.size) { observer?.disconnect(); observer = undefined }
    }
  }

  return { observe, peek: (key: string) => ready.get(key)?.value,
    invalidate(key: string, appearance: Method['result']) {
      if (ready.get(key)?.value === appearance) ready.delete(key)
    } }
}
