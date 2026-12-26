import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react'
import type { ComposerFollowUpSource, FollowUpReply } from './composer-follow-up-reading.js'

type Selection = { original: FollowUpReply; text: string }
type Notice = { message: string; retry?: 'changed' | 'interrupted' | 'unavailable' }
const unavailable: Notice = { message: '追问暂时无法读取', retry: 'unavailable' }
const failed = '追问读取失败，未写入'

/** One reader per original input. Only explicit choices enter the insertion queue. */
export function useComposerFollowUps(source: ComposerFollowUpSource, surface: RefObject<HTMLElement | null>) {
  const [reply, setReply] = useState<FollowUpReply>()
  const [checking, setChecking] = useState<string>()
  const [connection, reconnect] = useState<{ afterSelection: boolean }>()
  const [notice, setNotice] = useState<Notice>()
  const reader = useRef<{ choose(selection: Selection): void; retry(afterSelection: boolean): void; recover(invalidate?: boolean): void; cancelRecovery(): void } | null>(null)
  const port = useEffectEvent(() => source)
  useEffect(() => {
    const lifetime = new AbortController()
    const { signal } = lifetime
    const { read, observe, settled } = port()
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

    function retryRead(afterSelection: boolean) {
      if (signal.aborted || pending) return
      // Reopening the source does not imply an attempt to insert a suggestion.
      if (afterSelection) setNotice(undefined)
      if (availability !== 'ready') reconnect({ afterSelection })
      else void refresh(afterSelection)
    }

    async function refresh(afterSelection = false): Promise<void> {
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
        stop(queue.length || afterSelection ? { message: '回复持续更新，未写入', retry: 'changed' } : unavailable)
        return
      }

      if (latest === null || latest === 'source-changed') {
        pending = undefined
        setReply(undefined)
        if (queue.length || afterSelection) stop({ message: failed, retry: 'interrupted' })
        else stop(latest === null ? unavailable : undefined)
        return
      }
      setReply(latest)
      if (afterSelection) setNotice(latest ? undefined : { message: '建议已撤回，未写入' })
      else setNotice(previous => {
        if (previous?.retry === 'unavailable') return undefined
        if (!latest || !previous?.retry) return previous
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
      retry: retryRead,
      cancelRecovery() {
        pending?.abort()
        pending = undefined
      },
      recover(invalidate) {
        if (pending && invalidate) invalidated = true
        else void refresh()
      }
    }

    function interrupt(closed: boolean) {
      if (signal.aborted) return
      availability = closed ? 'closed' : 'unavailable'
      pending?.abort()
      pending = undefined
      setReply(undefined)
      if (queue.length) stop({ message: '来源中断，未写入', retry: 'interrupted' })
      else if (closed || handle || connection) stop(unavailable)
    }

    // A transient outage can resume on this handle. A closed handle needs a
    // new effect lifetime and a fresh read, never a replay of an earlier click.
    const disconnected = () => interrupt(true)
    if (settled) void refresh()
    else void observe(observable => {
      if (signal.aborted || availability === 'closed') return
      if (!observable) { interrupt(false); return }
      availability = 'ready'
      if (pending) invalidated = true
      else if (handle) void refresh()
    }, signal).then(opened => {
      if (signal.aborted) { opened?.dispose(); return }
      if (!opened) {
        availability = 'ready'
        void refresh(connection?.afterSelection)
        return
      }
      handle = opened
      if (opened.closed?.aborted) { disconnected(); return }
      opened.closed?.addEventListener('abort', disconnected, { once: true })
      void refresh(connection?.afterSelection)
    }, disconnected)
    return () => {
      reader.current = null
      pending?.abort()
      handle?.closed?.removeEventListener('abort', disconnected)
      availability = 'closed'
      if (handle) handle.dispose()
      else lifetime.abort()
    }
  }, [source.scope, connection])

  // A finished turn normally needs one snapshot. Only a failed snapshot borrows
  // an observation. Its availability never gates an explicit history read.
  const passiveOutage = notice?.retry === 'unavailable'
  const recovering = source.settled && passiveOutage
  useEffect(() => {
    if (!recovering) return
    const lifetime = new AbortController()
    const { signal } = lifetime
    const element = surface.current
    const focus = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && event.target.isContentEditable) reader.current?.recover()
    }
    element?.addEventListener('focusin', focus)
    let handle: { dispose(): void } | undefined
    let ready = true
    let disposed = false
    void port().observe(available => {
      if (disposed) return
      ready = available
      if (handle && ready) reader.current?.recover(true)
    }, signal).then(opened => {
      if (!opened) return
      if (signal.aborted) { opened.dispose(); return }
      handle = opened
      if (ready && !opened.closed?.aborted) reader.current?.recover(true)
    }, () => { /* The read notice and direct retry remain available. */ })
    return () => {
      disposed = true
      element?.removeEventListener('focusin', focus)
      if (handle) handle.dispose()
      else lifetime.abort()
    }
  }, [recovering, source.scope, surface])

  return { reply, checking, notice,
    dismiss() {
      if (passiveOutage) reader.current?.cancelRecovery()
      setNotice(undefined)
    },
    retry: () => recovering ? reader.current?.recover() : reader.current?.retry(!passiveOutage),
    choose: (original: FollowUpReply, text: string) => reader.current?.choose({ original, text }) }
}
