import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentSessionHistoryReadPage } from '@agentmux/core'

const InsertIcon = semanticIconComponent('editor.accept-suggestion')
const IncludedIcon = semanticIconComponent('action.confirm')
const WaitingIcon = semanticIconComponent('status.waiting')
const MoreIcon = semanticIconComponent('navigation.disclosure')

export type ComposerFollowUpSource = {
  scope: string
  /** A successful empty page withdraws the choices. A failed check can be retried. */
  read(signal: AbortSignal): Promise<FollowUpReply | undefined | null>
  observe?(onChange: (available: boolean) => void, signal: AbortSignal): Promise<{ dispose(): void }>
  report(message: string, retry?: () => Promise<void>): void
  insert(text: string, isCurrent: () => boolean): Promise<void>
}
type FollowUpReply = NonNullable<AgentSessionHistoryReadPage['followUpReply']> & { revision: string }

const singleLine = (text: string) => text.split(/\r\n?|\n|\u2028|\u2029/u).map(line => line.trim()).filter(Boolean).join(' ')

export function followUpInsertion(draft: string, suggestion: string): string | null {
  const line = singleLine(suggestion)
  if (!line || singleLine(draft).includes(line)) return null
  return draft && !draft.endsWith('\n') ? `\n${line}` : line
}

export function ComposerFollowUps({ source, draft }: { source: ComposerFollowUpSource; draft: string }) {
  const [reply, setReply] = useState<FollowUpReply>()
  const [checking, setChecking] = useState<string>()
  const [changed, setChanged] = useState(false)
  type Reading = { reply: FollowUpReply | undefined | null; isCurrent(): boolean }
  const current = useRef<{ signal: AbortSignal; interruptions: number; refresh(): Promise<Reading | undefined> } | null>(null)
  const selections = useRef(Promise.resolve())
  const port = useEffectEvent(() => source)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const { read, observe } = port()
    let handle: { dispose(): void } | undefined, available = true, generation = 0
    let reading: Promise<Reading | undefined> | undefined
    // A tail notification asks for a newer check. Only its result can say that
    // the original reply has changed. Share one read and coalesce bursts.
    async function readLatest(): Promise<Reading | undefined> {
      try {
        while (!signal.aborted && available) {
          const original = generation
          const reply = await read(signal)
          const isCurrent = () => !signal.aborted && available && generation === original
          if (!isCurrent()) continue
          setReply(reply ?? undefined)
          return { reply, isCurrent }
        }
      } finally { reading = undefined }
    }
    function refresh() {
      generation++
      if (signal.aborted || !available) return Promise.resolve(undefined)
      return reading ??= readLatest()
    }
    const lifetime = { signal, interruptions: 0, refresh }
    current.current = lifetime
    if (observe) void observe(observable => {
      if (signal.aborted) return
      available = observable
      if (!available) {
        lifetime.interruptions++
        setChanged(false)
        setReply(undefined)
      } else if (handle) void refresh()
    }, signal).then(opened => {
      if (signal.aborted) opened.dispose()
      else { handle = opened; void refresh() }
    }).catch(() => { /* The exact reader reports observation failure before declining suggestions. */ })
    else void refresh()
    return () => { controller.abort(); handle?.dispose() }
  }, [source.scope])

  if (!reply) return null
  return <FollowUpChoices key={reply.recordId} prompts={reply.prompts} draft={draft} checking={checking} changed={changed}
    onChoose={text => {
      const original = current.current
      if (!original || original.signal.aborted) return
      const interruptions = original.interruptions
      const active = () => !original.signal.aborted && original.interruptions === interruptions
      selections.current = selections.current.then(async () => {
        if (!active()) return
        setChecking(text)
        setChanged(false)
        try {
          const latest = await original.refresh()
          if (!active() || !latest?.isCurrent()) return
          if (latest.reply === null) {
            const message = 'Could not confirm this suggestion. Retry checks for suggestions without editing your draft.'
            source.report(message, async () => {
              const refreshed = await original.refresh()
              if (active() && refreshed?.reply === null) throw new Error(message)
            })
            return
          }
          if (latest.reply?.recordId !== reply.recordId || latest.reply.revision !== reply.revision) {
            setChanged(Boolean(latest.reply))
            return
          }
          await source.insert(text, latest.isCurrent)
        } finally { setChecking(undefined) }
      })
    }} />
}

function FollowUpChoices({ prompts, draft, checking, changed, onChoose }: {
  prompts: readonly string[]; draft: string; checking: string | undefined; changed: boolean; onChoose(text: string): void
}) {
  const [expanded, setExpanded] = useState(false)
  const [preview, setPreview] = useState(false)
  const extraId = useId()
  const moreButton = useRef<HTMLButtonElement>(null)
  const [first, ...extra] = prompts
  if (first === undefined) return null
  const normalized = singleLine(draft)
  const open = extra.length > 0 && (expanded || preview)
  const close = () => { setExpanded(false); setPreview(false) }
  const choice = (text: string) => {
    const line = singleLine(text)
    const included = normalized.includes(line)
    const busy = checking === text && !included
    const label = included ? 'Already in draft' : busy ? 'Checking suggestion' : 'Add to draft'
    const Icon = included ? IncludedIcon : busy ? WaitingIcon : InsertIcon
    return <button type="button" className="composer-follow-ups__choice" data-in-draft={included} aria-busy={busy}
      aria-label={`${label}: ${line}`} title={label} onClick={() => {
        if (open) setExpanded(true)
        onChoose(text)
      }}><span dir="auto">{line}</span><Icon size={14} aria-hidden="true" /></button>
  }
  return <div className="composer-follow-ups__anchor">
    <section className="composer-follow-ups" aria-label="Suggested follow-ups" data-expanded={open} data-stack={extra.length}
      onPointerEnter={event => { if (event.pointerType === 'mouse' && extra.length) setPreview(true) }}
      onPointerLeave={() => setPreview(false)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) close() }}
      onKeyDown={event => {
        if (!open || event.nativeEvent.isComposing) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          close()
          moreButton.current?.focus()
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault()
          event.stopPropagation()
          setExpanded(true)
          // The first button sits below the list. Wrapping upward reaches the last extra.
          const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.composer-follow-ups__choice'))
          const index = event.target === moreButton.current ? 0 : rows.indexOf(event.target as HTMLButtonElement)
          rows[(index + (event.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length]?.focus()
        }
      }}>
      {changed ? <div role="status" className="composer-follow-ups__status">Reply changed. Choose again.</div> : null}
      <div className="composer-follow-ups__row">
        {choice(first)}
        {extra.length ? <button ref={moreButton} type="button" className="composer-follow-ups__more" aria-label={expanded ? 'Collapse follow-up suggestions' : `${extra.length} more follow-up suggestions`}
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
