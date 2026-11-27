import { conversationReplySourceKey, type ConversationReplySource, type PromptReactionDefinition, type PromptReactionIcon } from '@agentmux/core/prompt-reaction'
import { ConversationMenuCommand, ConversationMenuContribution } from './ConversationActionMenu.js'
import { SemanticIcon } from '../theme/icons.js'
import { cloneElement, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom'
import { useClientUiPlatform } from '../platform.js'
import { useModalOverlayContainer } from './Modal.js'

const glyphs = { check: 'action.confirm', play: 'action.start', 'message-circle': 'object.conversation' } as const

/** The same bounded SVG vocabulary in replies and the Prompt editor. */
export function PromptReactionIconView({ icon, size = 15 }: { icon: PromptReactionIcon; size?: number }) {
  const semantic = glyphs[icon]
  return <SemanticIcon name={semantic} size={size} aria-hidden="true" />
}

export type ConversationReactionSend = (
  definition: PromptReactionDefinition,
  source: ConversationReplySource,
  onRejected: (error: unknown) => void
) => Promise<boolean>

function ReactionChoice({ children, hint }: {
  children: ReactElement<{ 'aria-describedby'?: string | undefined }>
  hint: ReactNode
}) {
  const platform = useClientUiPlatform(), id = useId()
  const overlayContainer = useModalOverlayContainer(platform.overlayContainer())
  const anchor = useRef<HTMLSpanElement>(null), panel = useRef<HTMLSpanElement>(null)
  const [hovered, setHovered] = useState(false), [focused, setFocused] = useState(false)
  const open = hovered || focused
  useLayoutEffect(() => {
    if (!open || !anchor.current || !panel.current) return
    let current = true
    const reference = anchor.current, surface = panel.current
    const closeIfUnavailable = () => {
      if (!current) return true
      if (reference.isConnected && !reference.closest('[hidden], [inert], [aria-hidden="true"]')) return false
      setHovered(false); setFocused(false)
      return true
    }
    // Retained messages can hide or move without unmounting this Portal.
    // Observe only this open hint's original ancestor chain, never the whole tree.
    const visibility = new MutationObserver(() => {
      if (!closeIfUnavailable()) observeSource()
    })
    function observeSource() {
      visibility.disconnect()
      for (let node: HTMLElement | null = reference; node; node = node.parentElement) {
        visibility.observe(node, { attributes: true, attributeFilter: ['hidden', 'inert', 'aria-hidden'], childList: true })
      }
    }
    if (closeIfUnavailable()) return
    observeSource()
    const update = async () => {
      if (closeIfUnavailable()) return
      const { x, y } = await computePosition(reference, surface, {
        strategy: 'fixed', placement: 'top-end', middleware: [offset(6), flip({ padding: 10 }), shift({ padding: 10 })]
      })
      if (!closeIfUnavailable()) Object.assign(surface.style, { left: `${x}px`, top: `${y}px`, visibility: 'visible' })
    }
    const stop = autoUpdate(reference, surface, () => { void update() })
    return () => { current = false; visibility.disconnect(); stop() }
  }, [open, overlayContainer])
  return <span ref={anchor} className="conversation-reactions__choice"
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
    onFocusCapture={() => setFocused(true)} onBlurCapture={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
    }} onKeyDownCapture={event => { if (event.key === 'Escape') { setHovered(false); setFocused(false) } }}>
    {cloneElement(children, { 'aria-describedby': open ? id : undefined })}
    {open && overlayContainer ? createPortal(<span ref={panel} id={id} className="conversation-reactions__hint" role="tooltip" style={{ visibility: 'hidden' }}>{hint}</span>, overlayContainer) : null}
  </span>
}

/** Only feedback is local. The host's original message queue owns input and delivery. */
export function ConversationReactionActions({ definitions, source, onSend, pending = [] }: {
  definitions: readonly PromptReactionDefinition[]
  source: ConversationReplySource
  onSend: ConversationReactionSend
  pending?: readonly { code: string; status: 'queued' | 'restoring' | 'deferred' | 'failed'; error?: string }[]
}) {
  const busy = useRef(false)
  const sourceKey = conversationReplySourceKey(source)
  const activeSource = useRef(sourceKey)
  activeSource.current = sourceKey
  const [feedback, setFeedback] = useState<{ source: string; code: string; state: 'preparing' | 'queued' | 'failed'; error?: string } | null>(null)
  const queuedError = pending.find(entry => entry.status === 'failed' || entry.status === 'deferred')
  const currentFeedback = queuedError ? { source: sourceKey, code: queuedError.code, state: 'failed' as const,
    error: `${queuedError.error ?? 'Delivery is unconfirmed.'} Check the Outbox before retrying.` } : feedback?.source === sourceKey ? feedback : null
  if (!definitions.length) return null

  async function send(definition: PromptReactionDefinition): Promise<void> {
    if (busy.current) return
    busy.current = true
    const originalSource = sourceKey
    const reject = (error: unknown) => {
      if (activeSource.current === originalSource) setFeedback({ source: originalSource, code: definition.keyword,
        state: 'failed', error: error instanceof Error ? error.message : String(error) })
    }
    setFeedback({ source: originalSource, code: definition.keyword, state: 'preparing' })
    try {
      const accepted = await onSend(definition, source, reject)
      if (activeSource.current === originalSource && accepted) setFeedback(current => current?.state === 'failed'
        ? current : { source: originalSource, code: definition.keyword, state: 'queued' })
    } catch (error) { reject(error) }
    finally { busy.current = false }
  }

  const unavailable = (definition: PromptReactionDefinition) => currentFeedback?.state === 'preparing' || pending.some(entry => entry.code === definition.keyword)
  return <span className="conversation-reactions" aria-label="Quick replies">
    <ConversationMenuContribution section="replies">{() => definitions.map(definition =>
      <ConversationMenuCommand key={definition.id} label={definition.label} icon={glyphs[definition.reactionIcon]} disabled={unavailable(definition)}
        onSelect={() => { void send(definition) }} />)}</ConversationMenuContribution>
    {definitions.map(definition => <ReactionChoice key={definition.id} hint={<><strong>{definition.label}</strong>
      <span>{definition.body}</span><small>{definition.keyword} · 作为新消息发送</small></>}>
      <button type="button" className="log-turn__action conversation-reactions__button"
        aria-label={`回复：${definition.label}`} disabled={unavailable(definition)}
        onClick={() => { void send(definition) }}>
        <PromptReactionIconView icon={definition.reactionIcon} />
      </button>
    </ReactionChoice>)}
    {currentFeedback ? <ReactionChoice hint={<><strong>{`${definitions.find(item => item.keyword === currentFeedback.code)?.label ?? currentFeedback.code} · `}{currentFeedback.state === 'failed' ? '回复未确认' : currentFeedback.state === 'preparing' ? '准备回复…' : '已加入发件箱'}</strong>
      <span>{currentFeedback.state === 'failed' ? currentFeedback.error : currentFeedback.state === 'preparing' ? '正在核对当前含义与原对话。' : '原发件箱会保留这条回复的含义与目标。'}</span></>}>
      <span className="conversation-reactions__feedback"
      role={currentFeedback.state === 'failed' ? 'alert' : 'status'} tabIndex={currentFeedback.state === 'failed' ? 0 : undefined}
      data-reaction-status={currentFeedback.state}>
      {currentFeedback.state === 'preparing' ? <SemanticIcon name="status.loading" animation="spin" size={13} aria-hidden="true" />
        : currentFeedback.state === 'queued' ? <SemanticIcon name="action.confirm" size={13} aria-hidden="true" /> : <SemanticIcon name="status.warning" size={13} aria-hidden="true" />}
      <span className="conversation-reactions__sr">{currentFeedback.state === 'preparing' ? '准备回复…'
        : currentFeedback.state === 'queued' ? '已加入发件箱' : currentFeedback.error}</span>
      </span>
    </ReactionChoice> : null}
  </span>
}
