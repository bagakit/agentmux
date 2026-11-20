import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentSessionHistoryReadPage } from '@agentmux/core'

const InsertIcon = semanticIconComponent('navigation.disclosure')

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

export function ComposerFollowUps({ source, onInserted, onEmptyRetry }: {
  source: ComposerFollowUpSource
  onInserted(): void
  onEmptyRetry(): void
}) {
  const [result, setResult] = useState<{ kind: 'idle' | 'failed' | 'retrying' } | { kind: 'ready'; prompts: readonly string[] }>({ kind: 'idle' })
  const [retry, setRetry] = useState(0)
  const retryButton = useRef<HTMLButtonElement>(null)
  const firstSuggestion = useRef<HTMLButtonElement>(null)
  const transferFocus = useRef(false)
  const read = useEffectEvent((signal: AbortSignal) => source.read(signal))
  useEffect(() => {
    const controller = new AbortController()
    void read(controller.signal).then(prompts => {
      if (controller.signal.aborted) return
      transferFocus.current = document.activeElement === retryButton.current
      setResult({ kind: 'ready', prompts })
    }, () => {
      if (!controller.signal.aborted) setResult({ kind: 'failed' })
    })
    return () => controller.abort()
  }, [source.scope, retry])
  useLayoutEffect(() => {
    if (!transferFocus.current) return
    transferFocus.current = false
    if (document.activeElement !== document.body) return
    if (firstSuggestion.current) firstSuggestion.current.focus()
    else onEmptyRetry()
  }, [result, onEmptyRetry])

  if (result.kind === 'failed' || result.kind === 'retrying') return <button ref={retryButton} type="button" className="composer-follow-ups__retry" aria-disabled={result.kind === 'retrying'} onClick={() => {
    if (result.kind === 'retrying') return
    setResult({ kind: 'retrying' })
    setRetry(value => value + 1)
  }}>{result.kind === 'retrying' ? 'Checking follow-ups…' : 'Follow-ups unavailable · Retry'}</button>
  if (result.kind !== 'ready' || !result.prompts.length) return null
  return <section className="composer-follow-ups" aria-label="Suggested follow-ups">
    <div className="composer-follow-ups__heading">
      <strong>Suggested follow-ups</strong>
      <span>Add to draft</span>
    </div>
    <ul>
      {result.prompts.map((text, index) => <li key={text}>
        <button ref={index === 0 ? firstSuggestion : undefined} type="button" aria-label={`Add to draft: ${text}`} onClick={() => {
          void source.insert(text).then(inserted => { if (inserted) onInserted() })
        }}>
          <span dir="auto">{text}</span><InsertIcon size={13} aria-hidden="true" />
        </button>
      </li>)}
    </ul>
  </section>
}
