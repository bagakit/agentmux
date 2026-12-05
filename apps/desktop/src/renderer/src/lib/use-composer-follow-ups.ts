import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { ComposerFollowUpSource, FollowUpReply } from './composer-follow-up-reading'

type Selection = { original: FollowUpReply; text: string }
type Notice = { message: string; retry?: boolean }
const failed = '追问读取失败，未写入'

/** One reader per original input. Only explicit choices enter the insertion queue. */
export function useComposerFollowUps(source: ComposerFollowUpSource) {
  const [reply, setReply] = useState<FollowUpReply>()
  const [checking, setChecking] = useState<string>()
  const [notice, setNotice] = useState<Notice>()
  const reader = useRef<{ choose(selection: Selection): void; retry(): void } | null>(null)
  const port = useEffectEvent(() => source)
  useEffect(() => {
    const lifetime = new AbortController()
    const { signal } = lifetime
    const { read, observe } = port()
    const queue: Selection[] = []
    let handle: { dispose(): void } | undefined
    let available = true
    let pending: AbortController | undefined
    let invalidated = false

    function stop(notice?: Notice) {
      queue.length = 0
      setChecking(undefined)
      setNotice(notice)
    }

    async function retryRead() {
      if (signal.aborted) return
      if (!available) { stop({ message: '来源中断，未写入' }); return }
      if (!pending) {
        setNotice(undefined)
        return refresh(true)
      }
    }

    async function refresh(retry = false): Promise<void> {
      if (signal.aborted || !available || pending) return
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
        if (queue.length || retry) stop({ message: '回复持续更新，未写入', retry: true })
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
      else if (latest) setNotice(previous => previous?.retry ? { message: '回复已更新，请重选' } : previous)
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
        if (!available || queue.some(item => item.text === selection.text)) return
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

    if (observe) void observe(observable => {
      if (signal.aborted) return
      available = observable
      if (!available) {
        pending?.abort()
        pending = undefined
        if (queue.length) stop({ message: '来源中断，未写入' })
        setReply(undefined)
      } else if (pending) invalidated = true
      else if (handle) void refresh()
    }, signal).then(opened => {
      if (signal.aborted) opened.dispose()
      else { handle = opened; void refresh() }
    }).catch(() => { /* The original reader records observation failure. */ })
    else void refresh()
    return () => {
      reader.current = null
      lifetime.abort()
      pending?.abort()
      handle?.dispose()
    }
  }, [source.scope])

  return { reply, checking, notice, dismiss: () => setNotice(undefined), retry: () => reader.current?.retry(),
    choose: (original: FollowUpReply, text: string) => reader.current?.choose({ original, text }) }
}
