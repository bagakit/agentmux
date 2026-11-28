import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RulerRecord } from './conversation-ruler'

type Media = HTMLImageElement | HTMLVideoElement | HTMLCanvasElement
type Frame = { version: unknown; src: string; observation: object }
const EMPTY = new Map<string, Frame>()
const EMPTY_PREVIEWS: ReadonlyMap<string, string> = new Map()
// Only authored visual content, never avatars or a second rendering of an unloaded page.
const selector = '.md-diagram-image__thumb, .md-conversation-image__thumb, [data-conversation-keyframe] video, [data-conversation-keyframe] canvas'

/** A reading surface retains tiny decoded observations, not source bytes, DOM or page owners. */
export function useConversationKeyframes(feed: HTMLElement | null, sessionId: string, active: boolean, records: readonly RulerRecord[]): ReadonlyMap<string, string> {
  const scope = useMemo(() => ({}), [feed, sessionId])
  // Weak keys preserve paint admission across a record refresh or visibility handoff without
  // retaining the original media/DOM. A new record array is not evidence of a new video frame.
  const paints = useMemo(() => new WeakMap<Media, { token: string; ready: boolean; recordId?: string; observation?: object }>(), [scope])
  const sources = useMemo(() => new Map(records.flatMap(record => record.sourceKey ? [[record.sourceKey, {
    id: record.id, version: record.revision ?? ('contentParts' in record.record ? record.record.contentParts : 'content' in record.record ? record.record.content : undefined)
  }] as const] : [])), [records])
  const versions = useMemo(() => new Map(Array.from(sources.values(), record => [record.id, record.version])), [sources])
  const [state, setState] = useState<{ scope: object; frames: Map<string, Frame> }>({ scope, frames: EMPTY })
  const frames = state.scope === scope ? state.frames : EMPTY
  const retainedFrames = useRef(frames)
  useLayoutEffect(() => { retainedFrames.current = frames }, [frames])
  const current = useMemo(() => {
    if (!frames.size) return EMPTY_PREVIEWS
    const previews = new Map<string, string>()
    for (const [id, frame] of frames) {
      if (versions.has(id) && versions.get(id) === frame.version) previews.set(id, frame.src)
    }
    return previews
  }, [frames, versions])

  useEffect(() => {
    setState(previous => {
      if (!previous.frames.size) return previous
      if (previous.scope !== scope) return { scope, frames: EMPTY }
      let next: Map<string, Frame> | undefined
      for (const [id, frame] of previous.frames) {
        if (versions.has(id) && versions.get(id) === frame.version) continue
        next ??= new Map(previous.frames)
        next.delete(id)
      }
      return next ? { scope, frames: next } : previous
    })
  }, [scope, versions])

  useEffect(() => {
    if (!active || !feed) return
    let alive = true
    const visible = new Set<Media>(), registered = new Set<Media>()
    const token = (media: Media) => JSON.stringify([media.getAttribute('src'), 'currentSrc' in media ? media.currentSrc : null,
      media.closest('[data-conversation-keyframe]')?.getAttribute('data-conversation-keyframe')])
    const source = (media: Media) => {
      const key = media.closest<HTMLElement>('[data-message-source-key]')?.dataset.messageSourceKey
      return key ? sources.get(key) : undefined
    }
    const forget = (media: Media) => {
      const record = source(media)
      if (record) setState(previous => {
        if (previous.scope !== scope || !previous.frames.has(record.id)) return previous
        const next = new Map(previous.frames); next.delete(record.id)
        return { scope, frames: next }
      })
    }
    const capture = (media: Media, force = false) => {
      if (!alive || !feed.contains(media) || feed.ownerDocument.hidden || !media.getClientRects().length ||
          media.closest('[hidden], [inert], details:not([open])')) return
      const paint = paints.get(media)
      if (!paint?.ready || paint.token !== token(media)) return
      const record = source(media)
      if (!record) return
      // A new observer's initial callback is not a new paint. Skip only while this exact
      // observation remains in the current cache; eviction must allow a later capture.
      const cached = retainedFrames.current.get(record.id)
      if (!force && cached && paint.recordId === record.id && cached.version === record.version &&
          cached.observation === paint.observation) return
      // Retained workfaces can belong to another Window document with different DOM constructors.
      const image = media.tagName === 'IMG' ? media as HTMLImageElement : null
      const video = media.tagName === 'VIDEO' ? media as HTMLVideoElement : null
      const width = image ? image.complete ? image.naturalWidth : 0 : video ? video.readyState >= 2 ? video.videoWidth : 0 : (media as HTMLCanvasElement).width
      const height = image ? image.naturalHeight : video ? video.videoHeight : (media as HTMLCanvasElement).height
      if (width <= 0 || height <= 0) return
      try {
        const canvas = feed.ownerDocument.createElement('canvas')
        const ratio = Math.min(1, 128 / width, 80 / height)
        canvas.width = Math.max(1, Math.round(width * ratio)); canvas.height = Math.max(1, Math.round(height * ratio))
        const context = canvas.getContext('2d')
        if (!context) return
        context.drawImage(media, 0, 0, canvas.width, canvas.height)
        const src = canvas.toDataURL('image/webp', .65)
        if (!src.startsWith('data:image/')) return
        const frame = { version: record.version, src, observation: {} }
        paint.recordId = record.id; paint.observation = frame.observation
        setState(previous => {
          const next = new Map(previous.scope === scope ? previous.frames : EMPTY)
          next.set(record.id, frame)
          return { scope, frames: next }
        })
      } catch { /* A missing or tainted visual observation never affects the original message. */ }
    }
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const media = entry.target as Media
        if (entry.isIntersecting) { visible.add(media); capture(media) }
        else if (visible.delete(media)) capture(media, media.tagName === 'VIDEO' || media.tagName === 'CANVAS')
      }
    }, { root: feed, threshold: 0 })
    const observe = (media: Media) => {
      if (registered.has(media)) return
      const currentToken = token(media), previous = paints.get(media)
      if (!previous) paints.set(media, { token: currentToken, ready: true })
      else if (previous.token !== currentToken) { paints.set(media, { token: currentToken, ready: false }); forget(media) }
      registered.add(media); observer.observe(media)
    }
    const register = (element: Element) => {
      if (element.matches(selector) && !registered.has(element as Media)) {
        observe(element as Media)
      }
      element.querySelectorAll<Media>(selector).forEach(observe)
    }
    const loaded = (event: Event) => {
      const media = event.target as Media
      if (registered.has(media)) {
        paints.set(media, { token: token(media), ready: true })
        if (visible.has(media)) capture(media, true)
      }
    }
    feed.addEventListener('load', loaded, true); feed.addEventListener('loadeddata', loaded, true)
    register(feed)
    const mutations = new MutationObserver(entries => {
      for (const entry of entries) {
        if (entry.type === 'attributes') {
          const target = entry.target as Element
          // A new URL/navigation invalidates the old frame; metadata alone does not prove a new paint.
          const invalidate = (media: Media) => { paints.set(media, { token: token(media), ready: false }); forget(media) }
          if (registered.has(target as Media)) invalidate(target as Media)
          else target.querySelectorAll<Media>(selector).forEach(invalidate)
        }
        for (const added of entry.addedNodes) if (added.nodeType === 1) register(added as Element)
        for (const removed of entry.removedNodes) if (removed.nodeType === 1) {
          for (const media of registered) if (removed === media || removed.contains(media)) {
            observer.unobserve(media); registered.delete(media); visible.delete(media)
          }
        }
      }
    })
    mutations.observe(feed, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'data-conversation-keyframe'] })
    return () => { alive = false; mutations.disconnect(); observer.disconnect(); visible.clear(); registered.clear()
      feed.removeEventListener('load', loaded, true); feed.removeEventListener('loadeddata', loaded, true) }
  }, [feed, scope, active, sources])
  return current
}
