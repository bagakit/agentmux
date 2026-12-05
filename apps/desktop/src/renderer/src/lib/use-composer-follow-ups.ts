import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { ComposerFollowUpSource, FollowUpReply } from './composer-follow-up-reading'

type Selection = { original: FollowUpReply; text: string }
type Notice = { message: string; retry?: 'changed' | 'interrupted' | 'unavailable' }
const failed = '追问读取失败，未写入'

/** One reader per original input. Only explicit choices enter the insertion queue. */
export function useComposerFollowUps(source: ComposerFollowUpSource) {
  const [reply, setReply] = useState<FollowUpReply>()
  const [checking, setChecking] = useState<string>()
  const [connection, reconnect] = useState(0)
  const [notice, setNotice] = useState<Notice>()
  const reader = useRef<{ choose(selection: Selection): void; retry(): void } | null>(null)
  const port = useEffectEvent(() => source)
  useEffect(() => {
    const lifetime = new AbortController()
    const { signal } = lifetime
    const { read, observe } = port()
    const queue: Selection[] = []
    let handle: { closed?: AbortSignal; dispose(): void } | undefined
    let availability: 'ready' | 'unavailable' | 'closed' = 'ready'
    let pending: AbortController | undefined
    let invalidated = false

    function stop(notice?: Notice) {
      queue.length = 0
      setChecking(undefined)
      setNotice(notice)
    }

    async function retryRead() {
      if (signal.aborted) return
      if (availability !== 'ready') {
        setNotice(undefined)
        reconnect(value => value + 1)
        return
      }
      if (!pending) {
        setNotice(undefined)
        return refresh(true)
      }
    }

    async function refresh(retry = false): Promise<void> {
      if (signal.aborted || availability !== 'ready' || pending) return
      const request = new AbortController()
      pending = request
      const active = () => !request.signal.aborted
      let selection = queue[0]
      setChecking(selection?.text)
      // A notification invalidates a snapshot, not the user's intent. Merge a
      // burst into one fresh check without chasing a moving tail indefinitely.
      invalidated = false
      let latest = await read(request.signal)
      if (!active()) return
      if (invalidated) {
        selection = queue[0]
        invalidated = false
        latest = await read(request.signal)
        if (!active()) return
      }
      if (invalidated) {
        pending = undefined
        setReply(undefined)
        if (queue.length || retry) stop({ message: '回复持续更新，未写入', retry: 'changed' })
        return
      }

      setReply(latest ?? undefined)
      if (latest === null && (queue.length || retry)) {
        pending = undefined
        stop()
        port().report(failed, retryRead)
        return
      }
      if (retry) setNotice(latest ? undefined : { message: '建议已撤回，未写入' })
      else if (latest) setNotice(previous => {
        if (!previous?.retry) return previous
        if (previous.retry === 'unavailable') return undefined
        return { message: previous.retry === 'interrupted' ? previous.message : '回复已更新，请重选' }
      })
      const original = queue[0]?.original
      if (original && !latest) stop({ message: '建议已撤回，未写入' })
      else if (original && latest && (latest.recordId !== original.recordId || latest.revision !== original.revision)) {
        stop({ message: '回复已更新，请重选' })
      } else if (selection) {
        await port().insert(selection.text, () => active() && !invalidated)
        if (!active()) return
        queue.shift()
        setChecking(undefined)
      }
      pending = undefined
      if (queue.length || invalidated) void refresh()
    }

    reader.current = {
      choose(selection) {
        if (availability !== 'ready' || queue.some(item => item.text === selection.text)) return
        setNotice(undefined)
        if (!queue.length && pending) {
          // A background read started before this click cannot confirm it.
          invalidated = true
          setChecking(selection.text)
        }
        queue.push(selection)
        void refresh()
      },
      retry: retryRead
    }

    function interrupt(closed: boolean) {
      if (signal.aborted) return
      availability = closed ? 'closed' : 'unavailable'
      pending?.abort()
      pending = undefined
      setReply(undefined)
      if (queue.length) stop({ message: '来源中断，未写入', retry: 'interrupted' })
      else if (closed || handle || connection > 0) stop({ message: '追问来源暂不可用', retry: 'unavailable' })
    }

    // A transient outage can resume on this handle. A closed handle needs a
    // new effect lifetime and a fresh read, never a replay of an earlier click.
    const disconnected = () => interrupt(true)
    if (observe) void observe(observable => {
      if (signal.aborted || availability === 'closed') return
      if (!observable) { interrupt(false); return }
      availability = 'ready'
      if (pending) invalidated = true
      else if (handle) void refresh()
    }, signal).then(opened => {
      if (!opened) return
      if (signal.aborted) { opened.dispose(); return }
      handle = opened
      if (opened.closed?.aborted) { disconnected(); return }
      opened.closed?.addEventListener('abort', disconnected, { once: true })
      void refresh(connection > 0)
    }, disconnected)
    else void refresh()
    return () => {
      reader.current = null
      lifetime.abort()
      pending?.abort()
      handle?.closed?.removeEventListener('abort', disconnected)
      handle?.dispose()
    }
  }, [source.scope, connection])

  return { reply, checking, notice, dismiss: () => setNotice(undefined), retry: () => reader.current?.retry(),
    choose: (original: FollowUpReply, text: string) => reader.current?.choose({ original, text }) }
}
