import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'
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

export function ComposerFollowUps({ source }: { source: ComposerFollowUpSource }) {
  const [prompts, setPrompts] = useState<readonly string[]>([])
  const [expanded, setExpanded] = useState(false)
  const extraId = useId()
  const moreButton = useRef<HTMLButtonElement>(null)
  const read = useEffectEvent((signal: AbortSignal) => source.read(signal))
  useEffect(() => {
    const controller = new AbortController()
    void read(controller.signal).then(prompts => {
      if (!controller.signal.aborted) setPrompts(prompts)
    })
    return () => controller.abort()
  }, [source.scope])

  const [first, ...extra] = prompts
  if (first === undefined) return null
  const choice = (text: string) => <button type="button" className="composer-follow-ups__choice"
    aria-label={`Add to draft: ${text}`} title="Add to draft" onClick={() => {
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
        {choice(first)}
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
