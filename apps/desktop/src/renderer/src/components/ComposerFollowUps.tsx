import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentSessionHistoryReadPage } from '@agentmux/core'

const InsertIcon = semanticIconComponent('editor.accept-suggestion')
const MoreIcon = semanticIconComponent('navigation.disclosure')

export type ComposerFollowUpSource = {
  scope: string
  read(signal: AbortSignal): Promise<readonly string[]>
  insert(text: string): Promise<boolean>
}

/** A previous reply never stands in for a later native input or an unread record. */
export function latestFollowUpPrompts(page: AgentSessionHistoryReadPage, expectedTurn?: string): readonly string[] {
  for (let index = page.items.length - 1; index >= 0; index--) {
    const entry = page.items[index]!
    if (entry.kind !== 'item') break
    const item = entry.item
    if (item.turnOutcome?.status === 'failed' || item.turnOutcome?.status === 'interrupted' || item.kind === 'user-message') break
    if (item.kind !== 'assistant-message') continue
    if (item.messagePhase === 'progress' || item.questionRequest ||
      (expectedTurn && item.turnId && item.turnId !== expectedTurn)) break
    return item.followUpPrompts ?? []
  }
  return []
}

export function ComposerFollowUps({ source, onEmptyRetry }: {
  source: ComposerFollowUpSource
  onEmptyRetry(): void
}) {
  const [result, setResult] = useState<{ kind: 'idle' | 'failed' | 'retrying' } | { kind: 'ready'; prompts: readonly string[] }>({ kind: 'idle' })
  const [retry, setRetry] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const extraId = useId()
  const moreButton = useRef<HTMLButtonElement>(null)
  const retryButton = useRef<HTMLButtonElement>(null)
  const firstSuggestion = useRef<HTMLButtonElement>(null)
  const retryFocusOwner = useRef<Document | null>(null)
  const read = useEffectEvent((signal: AbortSignal) => source.read(signal))
  useEffect(() => {
    const controller = new AbortController()
    void read(controller.signal).then(prompts => {
      if (controller.signal.aborted) return
      const button = retryButton.current
      if (button && button.ownerDocument.activeElement === button) retryFocusOwner.current = button.ownerDocument
      setResult({ kind: 'ready', prompts })
    }, () => {
      if (!controller.signal.aborted) setResult({ kind: 'failed' })
    })
    return () => controller.abort()
  }, [source.scope, retry])
  useLayoutEffect(() => {
    const document = retryFocusOwner.current
    retryFocusOwner.current = null
    if (!document || document.activeElement !== document.body) return
    if (firstSuggestion.current) firstSuggestion.current.focus()
    else onEmptyRetry()
  }, [result, onEmptyRetry])

  if (result.kind === 'failed' || result.kind === 'retrying') return <div className="composer-follow-ups__anchor">
    <button ref={retryButton} type="button" className="composer-follow-ups__retry" aria-disabled={result.kind === 'retrying'} onClick={() => {
      if (result.kind === 'retrying') return
      setResult({ kind: 'retrying' })
      setRetry(value => value + 1)
    }}>{result.kind === 'retrying' ? 'Checking follow-ups…' : 'Follow-ups unavailable · Retry'}</button>
  </div>
  if (result.kind !== 'ready') return null
  const [first, ...extra] = result.prompts
  if (first === undefined) return null
  const choice = (text: string, primary = false) => <button type="button" className="composer-follow-ups__choice"
    ref={primary ? firstSuggestion : undefined} aria-label={`Add to draft: ${text}`} title="Add to draft" onClick={() => {
      void source.insert(text).then(inserted => { if (inserted) setExpanded(false) })
    }}><span dir="auto">{text}</span><InsertIcon size={14} aria-hidden="true" /></button>
  return <div className="composer-follow-ups__anchor">
    <section className="composer-follow-ups" aria-label="Suggested follow-ups" onKeyDown={event => {
      if (event.key !== 'Escape' || !expanded) return
      event.preventDefault()
      event.stopPropagation()
      setExpanded(false)
      moreButton.current?.focus()
    }}>
      <div className="composer-follow-ups__row">
        {choice(first, true)}
        {extra.length ? <button ref={moreButton} type="button" className="composer-follow-ups__more" aria-label="More follow-up suggestions"
          aria-expanded={expanded} aria-controls={extraId} onClick={() => setExpanded(value => !value)}>
          <span>More</span><MoreIcon size={12} aria-hidden="true" />
        </button> : null}
      </div>
      {extra.length ? <ul id={extraId} hidden={!expanded}>
        {extra.map(text => <li key={text}>{choice(text)}</li>)}
      </ul> : null}
    </section>
  </div>
}
