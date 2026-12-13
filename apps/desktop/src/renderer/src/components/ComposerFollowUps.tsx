import { useId, useRef, useState } from 'react'
import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { followUpAlreadyInDraftLines, followUpDraftLines, followUpLine, type ComposerFollowUpSource } from '../lib/composer-follow-up-reading'
import { useComposerFollowUps } from '../lib/use-composer-follow-ups'

const InsertIcon = semanticIconComponent('editor.accept-suggestion')
const IncludedIcon = semanticIconComponent('action.confirm')
const WaitingIcon = semanticIconComponent('status.waiting')
const MoreIcon = semanticIconComponent('navigation.disclosure')

export function ComposerFollowUps({ source, draft, surface, onSurface }: {
  source: ComposerFollowUpSource; draft: string; surface: React.RefObject<HTMLElement | null>; onSurface: React.RefCallback<HTMLElement>
}) {
  const { reply, checking, notice, choose, dismiss, retry } = useComposerFollowUps(source, surface)
  if (!reply && !notice) return null
  return <FollowUpChoices onSurface={onSurface} key={reply?.recordId} prompts={reply?.prompts ?? []} draft={draft} checking={checking}
    onChoose={text => { if (reply) choose(reply, text) }}
    status={notice ? <div role="status" className="composer-follow-ups__status">
      {notice.message}
      {notice.retry ? <button type="button" className="composer-follow-ups__retry" onClick={retry}>重新读取</button> : null}
      <button type="button" className="icon-button" aria-label="关闭追问提示" onClick={dismiss}><SemanticIcon name="action.close" size={12} /></button>
    </div> : null} />
}

function FollowUpChoices({ prompts, draft, checking, status, onChoose, onSurface }: {
  onSurface: React.RefCallback<HTMLElement>
  prompts: readonly string[]; draft: string; checking: string | undefined; status: React.ReactNode; onChoose(text: string): void
}) {
  const [expanded, setExpanded] = useState(false)
  const [preview, setPreview] = useState(false)
  const extraId = useId()
  const moreButton = useRef<HTMLButtonElement>(null)
  const [first, ...extra] = prompts
  const draftLines = followUpDraftLines(draft)
  const open = extra.length > 0 && (expanded || preview)
  const close = () => { setExpanded(false); setPreview(false) }
  const choice = (text: string) => {
    const line = followUpLine(text)
    const included = followUpAlreadyInDraftLines(draftLines, line)
    const busy = checking === text && !included
    const label = included ? 'Already in draft' : busy ? 'Checking suggestion' : 'Add to draft'
    const Icon = included ? IncludedIcon : busy ? WaitingIcon : InsertIcon
    return <button type="button" className="composer-follow-ups__choice" data-in-draft={included} aria-busy={busy}
      aria-label={`${label}: ${line}`} title={label} onClick={() => {
        if (open) setExpanded(true)
        if (!included && !busy) onChoose(text)
      }}><span dir="auto">{line}</span><Icon size={14} aria-hidden="true" /></button>
  }
  return <div className="composer-follow-ups__anchor">
    <section ref={onSurface} className="composer-follow-ups" aria-label="Suggested follow-ups" data-expanded={open} data-stack={extra.length}
      onPointerEnter={event => { if (event.pointerType === 'mouse' && extra.length) setPreview(true) }}
      onPointerLeave={() => setPreview(false)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) close() }}
      onKeyDown={event => {
        if (!open || isImeOwnedKeyboardEvent(event.nativeEvent)) return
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
      {status}
      {first !== undefined ? <div className="composer-follow-ups__row">
        {choice(first)}
        {extra.length ? <button ref={moreButton} type="button" className="composer-follow-ups__more" aria-label={expanded ? 'Collapse follow-up suggestions' : `${extra.length} more follow-up suggestions`}
          aria-expanded={open} aria-controls={extraId} onClick={() => { if (expanded) close(); else setExpanded(true) }}>
          <span aria-hidden="true">+{extra.length}</span>
          <MoreIcon size={12} aria-hidden="true" />
        </button> : null}
      </div> : null}
      {extra.length ? <ul id={extraId} hidden={!open}>
        {extra.map(text => <li key={text}>{choice(text)}</li>)}
      </ul> : null}
    </section>
  </div>
}
