import type { MoteGroupDiscussion, MoteGroupMember, MoteGroupMessage } from '@agentmux/core/mote/group'
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { conversationReplyPreview } from '../lib/conversation-reply-preview.js'
import { MoteGroupMemberAvatar, type RenderMoteGroupAvatar } from './MoteGroupSettings.js'
import { AnchoredChoice } from './AnchoredChoice.js'
import { Button } from './Button.js'
import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import type { Placement } from '@floating-ui/dom'

const milestones = {
  pending: ['等待接收', '原会话尚未确认接收'],
  continuation: ['待接续', '原消息已保存，可继续投递'],
  accepted: ['已送达', '读取待确认'],
  failed: ['投递失败', '可重试这次投递'],
  unknown: ['投递待核对', '可查看原投递回执'],
  working: ['处理中', '该成员正在处理这条消息'],
  ended: ['本轮已结束', '暂未公开回复'],
  interrupted: ['本轮已中断', '暂未公开回复'],
  turnFailed: ['本轮未完成', '成员处理时出错'],
  reported: ['已回报', ''],
} as const

function milestone(delivery: MoteGroupMessage['deliveries'][number], replied: boolean): keyof typeof milestones {
  if (replied) return 'reported'
  if (delivery.turn === 'working' || delivery.turn === 'interrupted') return delivery.turn
  if (delivery.turn === 'failed') return 'turnFailed'
  if (delivery.turn === 'completed' || delivery.turn === 'idle') return 'ended'
  if (delivery.status === 'pending' && delivery.continuation) return 'continuation'
  return delivery.status
}

const discussionState: Record<MoteGroupDiscussion['state'], string> = {
  queued: '已入收件箱', notified: '已通知', delivered: '已送达', accepted: '已接收',
  replied: '已接话', failed: '投递失败', 'timed-out': '已超时', cancelled: '已取消', unconfirmed: '待核对'
}

function GroupReplyPreview({ reply, onOpenReply }: { reply: MoteGroupMessage; onOpenReply(messageId: string): void }) {
  const preview = useMemo(() => conversationReplyPreview(reply.body), [reply.body])
  return <button className="mote-group__progress-preview" type="button" title="打开原回复" onClick={() => onOpenReply(reply.id)}>{preview || '打开原回复'}</button>
}

const receiptViewport = (trigger: HTMLButtonElement) => trigger.closest('.mote-group__timeline')

function receiptGap(trigger: HTMLButtonElement, placement: Placement): number {
  const gap = 4
  if (!placement.startsWith('top')) return gap
  const bubble = trigger.closest('.mote-group__message-content')?.querySelector('.mote-group__bubble')
  const viewport = receiptViewport(trigger)
  if (!bubble || !viewport) return gap
  // Give the original message room below a flipped popup. A long message can
  // share the viewport with the receipt instead of using up all of its height.
  return gap + Math.min(trigger.getBoundingClientRect().top - bubble.getBoundingClientRect().top, viewport.clientHeight / 3)
}

export function MoteGroupProgress({ deliveries, discussions = [], members, replies, renderAvatar, retrying, onRetry, onOpenReply, onObserve, active, own }: {
  deliveries: MoteGroupMessage['deliveries']; members: ReadonlyMap<string, MoteGroupMember>;
  discussions?: readonly MoteGroupDiscussion[] | undefined;
  replies?: ReadonlyMap<string, MoteGroupMessage> | undefined; renderAvatar?: RenderMoteGroupAvatar | undefined;
  retrying: boolean; onRetry(memberId: string): void; onOpenReply(messageId: string): void; onObserve(): void
  active: boolean; own: boolean
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const restoreFocus = useRef(true)
  useEffect(() => { if (!active) setOpen(false) }, [active])
  const states = deliveries.map(delivery => ({ delivery, phase: milestone(delivery, Boolean(replies?.get(delivery.moteId))) }))
  const counts = new Map<keyof typeof milestones, number>()
  let delivered = 0, read = 0
  for (const { phase, delivery } of states) {
    counts.set(phase, (counts.get(phase) ?? 0) + 1)
    if (delivery.status === 'accepted') delivered++
    if (delivery.read) read++
  }
  const phases = ['failed', 'continuation', 'unknown', 'turnFailed', 'interrupted', 'working', 'reported', 'ended', 'accepted', 'pending'] as const
  const exchanges = [...new Map(discussions.map(entry => [JSON.stringify([entry.senderMoteId, entry.recipientMoteId]), entry])).values()]
  const latest = discussions.at(-1)
  const peer = (id: string) => members.get(id) ?? { moteId: id, name: id }
  return <AnchoredChoice open={active && open} onOpenChange={next => {
    setOpen(next)
    if (next) { restoreFocus.current = true; onObserve() }
  }}
    label="投递进展" placement={own ? 'bottom-end' : 'bottom-start'} boundary={receiptViewport} dismissWhenAnchorHidden anchorGap={receiptGap}
    onPlaced={() => heading.current?.focus({ preventScroll: true })}
    surface={{
      className: 'mote-group__receipt-popover',
      onOpenAutoFocus: event => event.preventDefault(),
      onCloseAutoFocus: event => {
        event.preventDefault()
        if (active && restoreFocus.current) trigger.current?.focus({ preventScroll: true })
      },
      onInteractOutside: () => { restoreFocus.current = false },
      onKeyDown: event => { if (event.key === 'Escape' && !isImeOwnedKeyboardEvent(event)) event.stopPropagation() }
    }}
    trigger={<button ref={trigger} type="button" className="mote-group__progress">
      {deliveries.length ? <span className="mote-group__receipt-ring" aria-hidden="true" style={{
        '--receipt-read': `${read / deliveries.length * 100}%`,
        '--receipt-delivered': `${delivered / deliveries.length * 100}%`,
      } as CSSProperties} /> : null}
      <span className="mote-group__progress-summary">
      {read ? <span data-status="read"><span>{read} 位成员</span>已读</span> : null}
      {phases.flatMap(phase => counts.has(phase)
      ? [<span key={phase} data-status={phase}><span>{counts.get(phase)} 位成员</span>{milestones[phase][0]}</span>] : [])}
      {latest ? <span className="mote-group__exchange-summary">
        {deliveries.length ? <span>讨论</span> : <span className="mote-group__exchange-preview">
          <MoteGroupMemberAvatar member={peer(latest.senderMoteId)} render={renderAvatar} size="small" />
          <span>{peer(latest.senderMoteId).name} → {peer(latest.recipientMoteId).name}</span>
        </span>}
        <small>{discussionState[latest.state]}</small>
        {exchanges.length > 1 ? <small>+{exchanges.length - 1}</small> : null}
      </span> : null}
    </span></button>}>
    <h3 className="mote-group__receipt-heading" ref={heading} tabIndex={-1}>投递进展</h3>
    {states.length ? <ul className="mote-group__receipts" aria-label="投递进展">{states.map(({ delivery, phase }) => {
    const member = members.get(delivery.moteId)
    const name = member?.name ?? delivery.moteId
    const reply = replies?.get(delivery.moteId)
    const [title, fallback] = milestones[phase]
    return <li key={delivery.moteId} data-status={phase} title={delivery.issue}>
      <MoteGroupMemberAvatar member={member ?? { moteId: delivery.moteId, name }} render={renderAvatar} size="small" />
      <div className="mote-group__progress-copy">
        <span><strong>{name}</strong><span className="mote-group__milestone" key={phase}><i aria-hidden="true" />{title}</span>
          {delivery.status === 'accepted' && (delivery.read || phase !== 'accepted') ?
            <span className="mote-group__member-read" data-confirmed={delivery.read}>{phase === 'accepted' ? '已读'
              : delivery.read ? '已送达 · 已读' : '已送达 · 读取待确认'}</span> : null}
        </span>
        {reply ? <GroupReplyPreview reply={reply} onOpenReply={messageId => {
          restoreFocus.current = false
          setOpen(false)
          onOpenReply(messageId)
        }} />
          : phase === 'accepted' && delivery.read ? null : <small className={delivery.issue ? 'mote-group__delivery-issue' : undefined}>
            {delivery.issue ?? fallback}
          </small>}
      </div>
      {phase === 'failed' || phase === 'unknown' || phase === 'continuation' ? <Button className="mote-group__receipt-action" disabled={retrying} onClick={() => onRetry(delivery.moteId)}>
        {phase === 'failed' ? '重试' : phase === 'continuation' ? '继续投递' : '核对'}
      </Button> : null}
    </li>
    })}</ul> : null}
    {exchanges.length ? <ul className="mote-group__receipts mote-group__exchanges" aria-label="群内讨论进展">{exchanges.map(entry => {
      const sender = peer(entry.senderMoteId), recipient = peer(entry.recipientMoteId)
      return <li key={entry.messageId} data-status={entry.state === 'queued' ? 'pending' : entry.state}>
        <MoteGroupMemberAvatar member={sender} render={renderAvatar} size="small" />
        <span className="mote-group__progress-copy">
          <strong>{sender.name} → {recipient.name}</strong>
          <small className="mote-group__milestone"><i aria-hidden="true" />{discussionState[entry.state]}</small>
        </span>
      </li>
    })}</ul> : null}
  </AnchoredChoice>
}
