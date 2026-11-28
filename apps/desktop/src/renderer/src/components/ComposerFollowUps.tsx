import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentSessionHistoryReadPage } from '@agentmux/core'

const InsertIcon = semanticIconComponent('editor.accept-suggestion')
const MoreIcon = semanticIconComponent('navigation.disclosure')

export type ComposerFollowUpSource = {
  scope: string
  read(signal: AbortSignal): Promise<FollowUpReply | undefined>
  observe?(onChange: (available: boolean) => void, signal: AbortSignal): Promise<{ dispose(): void }>
  insert(text: string, isCurrent: () => boolean): Promise<boolean>
}
type FollowUpReply = NonNullable<AgentSessionHistoryReadPage['followUpReply']> & { revision: string }

export function ComposerFollowUps({ source }: { source: ComposerFollowUpSource }) {
  const [reply, setReply] = useState<FollowUpReply>()
  const [expanded, setExpanded] = useState(false)
  const [preview, setPreview] = useState(false)
  const extraId = useId()
  const moreButton = useRef<HTMLButtonElement>(null)
  const current = useRef<{ signal: AbortSignal; generation: number } | null>(null)
  const selecting = useRef(false)
  const port = useEffectEvent(() => source)
  useEffect(() => {
    const controller = new AbortController()
    const lifetime = { signal: controller.signal, generation: 0 }
    current.current = lifetime
    const { read, observe } = port()
    let handle: { dispose(): void } | undefined, reading = false, available = true
    const refresh = () => {
      if (controller.signal.aborted || reading || !available) return
      reading = true
      const original = lifetime.generation
      void read(controller.signal).then(value => {
        reading = false
        if (controller.signal.aborted) return
        if (lifetime.generation === original) setReply(value)
        else refresh()
      })
    }
    if (observe) void observe(observable => {
      if (controller.signal.aborted) return
      available = observable
      lifetime.generation++
      setReply(undefined)
      if (handle) refresh()
    }, controller.signal).then(opened => {
      if (controller.signal.aborted) opened.dispose()
      else { handle = opened; refresh() }
    }).catch(() => { /* The exact reader reports observation failure before declining suggestions. */ })
    else refresh()
    return () => { controller.abort(); handle?.dispose() }
  }, [source.scope])

  if (!reply) return null
  const [first, ...extra] = reply.prompts
  if (first === undefined) return null
  const open = extra.length > 0 && (expanded || preview)
  const close = () => { setExpanded(false); setPreview(false) }
  const choice = (text: string) => <button type="button" className="composer-follow-ups__choice"
    aria-label={`Add to draft: ${text}`} title="Add to draft" onClick={() => {
      const original = current.current
      if (!original || original.signal.aborted || selecting.current) return
      const generation = original.generation
      const isCurrent = () => !original.signal.aborted && original.generation === generation
      selecting.current = true
      void source.read(original.signal).then(async latest => {
        if (!isCurrent()) return
        if (latest?.recordId !== reply.recordId || latest.revision !== reply.revision) { setReply(latest); return }
        if (await source.insert(text, isCurrent) && isCurrent()) close()
      }).finally(() => { selecting.current = false })
    }}><span dir="auto">{text}</span><InsertIcon size={14} aria-hidden="true" /></button>
  return <div className="composer-follow-ups__anchor">
    <section className="composer-follow-ups" aria-label="Suggested follow-ups" data-expanded={open}
      onPointerEnter={event => { if (event.pointerType === 'mouse' && extra.length) setPreview(true) }}
      onPointerLeave={() => setPreview(false)} onKeyDown={event => {
      if (event.key !== 'Escape' || !open) return
      event.preventDefault()
      event.stopPropagation()
      close()
      moreButton.current?.focus()
    }}>
      <div className="composer-follow-ups__row">
        {choice(first)}
        {extra.length ? <button ref={moreButton} type="button" className="composer-follow-ups__more" aria-label="More follow-up suggestions"
          aria-expanded={open} aria-controls={extraId} onClick={() => { if (open) close(); else setExpanded(true) }}>
          <MoreIcon size={12} aria-hidden="true" />
        </button> : null}
      </div>
      {extra.length ? <ul id={extraId} hidden={!open}>
        {extra.map(text => <li key={text}>{choice(text)}</li>)}
      </ul> : null}
    </section>
  </div>
}
