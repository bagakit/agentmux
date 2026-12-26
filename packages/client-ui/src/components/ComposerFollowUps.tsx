import { useId, useRef, useState } from 'react'
import { SemanticIcon, semanticIconComponent } from '../theme/icons.js'
import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import { followUpAlreadyInDraftLines, followUpDraftLines, followUpLine, type ComposerFollowUpSource } from '../lib/composer-follow-up-reading.js'
import { useComposerFollowUps } from '../lib/use-composer-follow-ups.js'

export { composerFollowUpReading, followUpInsertion, type ComposerFollowUpSource, type FollowUpTarget } from '../lib/composer-follow-up-reading.js'

const InsertIcon = semanticIconComponent('editor.accept-suggestion')
const IncludedIcon = semanticIconComponent('action.confirm')
const WaitingIcon = semanticIconComponent('status.waiting')
const MoreIcon = semanticIconComponent('navigation.disclosure')

export function ComposerFollowUps({ source, draft, surface, onSurface, language }: {
  source: ComposerFollowUpSource; draft: string; surface: React.RefObject<HTMLElement | null>; onSurface?: React.RefCallback<HTMLElement> | undefined; language?: 'zh' | undefined
}) {
  const { reply, checking, notice, choose, dismiss, retry } = useComposerFollowUps(source, surface)
  if (!reply && !notice) return null
  return <FollowUpChoices onSurface={onSurface} language={language} key={reply?.recordId} prompts={reply?.prompts ?? []} draft={draft} checking={checking}
    onChoose={text => { if (reply) choose(reply, text) }}
    status={notice ? <FollowUpNotice message={notice.message} compact={notice.retry === 'unavailable'}
      retry={notice.retry ? retry : undefined} dismiss={dismiss} /> : null} />
}

function FollowUpNotice({ message, compact, retry, dismiss }: {
  message: string; compact: boolean; retry: (() => void) | undefined; dismiss(): void
}) {
  const [expanded, setExpanded] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const collapse = () => {
    setExpanded(false)
    trigger.current?.focus({ preventScroll: true })
  }
  const status = <div role="status" className="composer-follow-ups__status">
    <span>{message}</span>
    {retry ? <button type="button" className="composer-follow-ups__retry" onClick={() => {
      if (compact) collapse()
      retry()
    }}>重新读取</button> : null}
    <button type="button" className="icon-button" aria-label="关闭追问提示" onClick={dismiss}><SemanticIcon name="action.close" size={12} /></button>
  </div>
  // Keep the outcome of an explicit insertion visible. Only passive outages start collapsed.
  if (!compact) return status
  return <div className="composer-follow-ups__availability"
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false) }}
    onKeyDown={event => {
      if (!expanded || event.key !== 'Escape' || isImeOwnedKeyboardEvent(event.nativeEvent)) return
      event.preventDefault()
      event.stopPropagation()
      collapse()
    }}>
    <button ref={trigger} type="button" className="composer-follow-ups__info" aria-label={message} title={message}
      aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      <SemanticIcon name="status.info" size={14} aria-hidden="true" />
    </button>
    {expanded ? status : null}
  </div>
}

function FollowUpChoices({ prompts, draft, checking, status, onChoose, onSurface, language }: {
  onSurface?: React.RefCallback<HTMLElement> | undefined; language?: 'zh' | undefined
  prompts: readonly string[]; draft: string; checking: string | undefined; status: React.ReactNode; onChoose(text: string): void
}) {
  const zh = language === 'zh'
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
    const label = zh ? included ? '已在草稿中' : busy ? '核对追问中' : '加入草稿' : included ? 'Already in draft' : busy ? 'Checking suggestion' : 'Add to draft'
    const Icon = included ? IncludedIcon : busy ? WaitingIcon : InsertIcon
    return <button type="button" className="composer-follow-ups__choice" data-in-draft={included} aria-busy={busy}
      aria-label={`${label}: ${line}`} title={label} onClick={() => {
        if (open) setExpanded(true)
        if (!included && !busy) onChoose(text)
      }}><span dir="auto">{line}</span><Icon size={14} aria-hidden="true" /></button>
  }
  return <div className="composer-follow-ups__anchor">
    <section ref={onSurface} className="composer-follow-ups" aria-label={zh ? '推荐追问' : 'Suggested follow-ups'} data-expanded={open} data-stack={extra.length}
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
        {extra.length ? <button ref={moreButton} type="button" className="composer-follow-ups__more" aria-label={zh ? expanded ? '收起追问' : `还有 ${extra.length} 条追问` : expanded ? 'Collapse follow-up suggestions' : `${extra.length} more follow-up suggestions`}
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
