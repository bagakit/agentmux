import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentSessionHistoryReadPage } from '@agentmux/core'

const InsertIcon = semanticIconComponent('editor.accept-suggestion')
const MoreIcon = semanticIconComponent('navigation.disclosure')

export type ComposerFollowUpSource = {
  scope: string
  read(signal: AbortSignal): Promise<FollowUpReply | undefined>
  observe?(onChange: (available: boolean) => void, signal: AbortSignal): Promise<{ dispose(): void }>
  insert(text: string, isCurrent: () => boolean): Promise<void>
}
type FollowUpReply = NonNullable<AgentSessionHistoryReadPage['followUpReply']> & { revision: string }

const singleLine = (text: string) => text.split(/\r\n?|\n|\u2028|\u2029/u).map(line => line.trim()).filter(Boolean).join(' ')

export function followUpInsertion(draft: string, suggestion: string): string | null {
  const line = singleLine(suggestion)
  if (!line || singleLine(draft).includes(line)) return null
  return draft && !draft.endsWith('\n') ? `\n${line}` : line
}

export function ComposerFollowUps({ source }: { source: ComposerFollowUpSource }) {
  const [reply, setReply] = useState<FollowUpReply>()
  const [expanded, setExpanded] = useState(false)
  const [preview, setPreview] = useState(false)
  const extraId = useId()
  const moreButton = useRef<HTMLButtonElement>(null)
  const current = useRef<{ signal: AbortSignal; generation: number } | null>(null)
  const selections = useRef(Promise.resolve())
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
      if (!original || original.signal.aborted) return
      if (open) setExpanded(true)
      const generation = original.generation
      const isCurrent = () => !original.signal.aborted && original.generation === generation
      selections.current = selections.current.then(async () => {
        if (!isCurrent()) return
        const latest = await source.read(original.signal)
        if (!isCurrent()) return
        if (latest?.recordId !== reply.recordId || latest.revision !== reply.revision) { setReply(latest); return }
        await source.insert(text, isCurrent)
      })
    }}><span dir="auto">{text}</span><InsertIcon size={14} aria-hidden="true" /></button>
  return <div className="composer-follow-ups__anchor">
    <section className="composer-follow-ups" aria-label="Suggested follow-ups" data-expanded={open} data-stack={extra.length}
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
        {extra.length ? <button ref={moreButton} type="button" className="composer-follow-ups__more" aria-label={`${extra.length} more follow-up suggestions`}
          aria-expanded={open} aria-controls={extraId} onClick={() => { if (expanded) close(); else setExpanded(true) }}>
          <span aria-hidden="true">+{extra.length}</span>
          <MoreIcon size={12} aria-hidden="true" />
        </button> : null}
      </div>
      {extra.length ? <ul id={extraId} hidden={!open}>
        {extra.map(text => <li key={text}>{choice(text)}</li>)}
      </ul> : null}
    </section>
  </div>
}
