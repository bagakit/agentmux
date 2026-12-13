import type { MoteGroupDiscussion, MoteGroupMember, MoteGroupMessage } from '@agentmux/core/mote/group'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { conversationReplyPreview } from '../lib/conversation-reply-preview.js'
import { MoteGroupMemberAvatar, type RenderMoteGroupAvatar } from './MoteGroupSettings.js'
import { AnchoredChoice } from './AnchoredChoice.js'
import { NoticeDiagnostics } from './feedback/Notice.js'
import { Button } from './Button.js'
import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import { SemanticIcon } from '../theme/semantic-icon.js'
import type { Placement } from '@floating-ui/dom'

const milestones = {
  pending: ['等待接收', 'var(--text-3)', ''],
  continuation: ['待接续', 'var(--amber)', ''],
  accepted: ['已送达', 'var(--blue)', '读取待确认'],
  read: ['已读', 'var(--green)', ''],
  failed: ['投递失败', 'var(--red)', ''],
  unknown: ['投递待核对', 'color-mix(in srgb, var(--amber) 52%, var(--text-3))', ''],
  working: ['处理中', 'var(--purple)', ''],
  ended: ['本轮已结束', 'color-mix(in srgb, var(--blue) 42%, var(--text-3))', '暂未公开回复'],
  interrupted: ['本轮已中断', 'color-mix(in srgb, var(--red) 50%, var(--amber))', '暂未公开回复'],
  turnFailed: ['本轮未完成', 'color-mix(in srgb, var(--red) 60%, var(--purple))', '成员处理时出错'],
  reported: ['已回报', 'color-mix(in srgb, var(--green) 55%, var(--blue))', ''],
} as const

type Delivery = MoteGroupMessage['deliveries'][number]
type Milestone = keyof typeof milestones
const phases: readonly Milestone[] = ['read', 'reported', 'working', 'accepted', 'ended', 'pending', 'continuation', 'unknown', 'failed', 'turnFailed', 'interrupted']
const receiptActions: Partial<Record<Milestone, string>> = {
  pending: '核对投递', unknown: '核对投递', continuation: '继续投递', failed: '重试',
}

function milestone(delivery: Delivery, replied: boolean): Milestone {
  if (replied) return 'reported'
  if (delivery.turn === 'working' || delivery.turn === 'interrupted') return delivery.turn
  if (delivery.turn === 'failed') return 'turnFailed'
  if (delivery.read) return 'read'
  if (delivery.turn === 'completed' || delivery.turn === 'idle') return 'ended'
  if (delivery.continuation) return 'continuation'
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

export function MoteGroupProgress({ deliveries, discussions = [], members, replies, renderAvatar, retrying, retryIssues, onRetry, onOpenReply, onObserve, active, own, messageSurface, readingViewport }: {
  deliveries: MoteGroupMessage['deliveries']; members: ReadonlyMap<string, MoteGroupMember>;
  discussions?: readonly MoteGroupDiscussion[] | undefined;
  replies?: ReadonlyMap<string, MoteGroupMessage> | undefined; renderAvatar?: RenderMoteGroupAvatar | undefined;
  retryIssues: ReadonlyMap<string, string>
  retrying: boolean; onRetry(delivery: Delivery): void; onOpenReply(messageId: string): void; onObserve(): void
  active: boolean; own: boolean
  messageSurface: RefObject<HTMLDivElement | null>; readingViewport: RefObject<HTMLDivElement | null>
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const restoreFocus = useRef(true)
  const boundary = useCallback(() => readingViewport.current, [readingViewport])
  const anchorGap = useCallback((button: HTMLButtonElement, placement: Placement) => {
    const gap = 4, bubble = messageSurface.current, viewport = readingViewport.current
    if (!placement.startsWith('top') || !bubble || !viewport) return gap
    // A flipped popup leaves the short original message readable.
    return gap + Math.max(0, Math.min(button.getBoundingClientRect().top - bubble.getBoundingClientRect().top, viewport.clientHeight / 3))
  }, [messageSurface, readingViewport])
  useEffect(() => { if (!active) setOpen(false) }, [active])
  const byStatus = new Map<Milestone, Delivery[]>()
  for (const delivery of deliveries) {
    const phase = milestone(delivery, Boolean(replies?.get(delivery.moteId)))
    const list = byStatus.get(phase)
    if (list) list.push(delivery)
    else byStatus.set(phase, [delivery])
  }
  const columns = phases.flatMap(phase => {
    const list = byStatus.get(phase)
    return list ? [{ phase, list }] : []
  })
  let covered = 0
  const sectors = columns.map(({ phase, list }) => {
    const start = covered / deliveries.length * 100
    covered += list.length
    return `${milestones[phase][1]} ${start}% ${covered / deliveries.length * 100}%`
  }).join(', ')
  const fill = columns.length === 1 ? milestones[columns[0]!.phase][1] : `conic-gradient(${sectors})`
  const exchanges = open ? [...new Map(discussions.map(entry => [JSON.stringify([entry.senderMoteId, entry.recipientMoteId]), entry])).values()] : []
  const latest = discussions.at(-1)
  const peer = (id: string) => members.get(id) ?? { moteId: id, name: id }
  const label = [
    ...columns.map(({ phase, list }) => `${list.length} 位成员${milestones[phase][0]}`),
    ...(latest ? [`${peer(latest.senderMoteId).name} → ${peer(latest.recipientMoteId).name} ${discussionState[latest.state]}`] : []),
  ].join(' · ')
  return <AnchoredChoice open={active && open} onOpenChange={next => {
    setOpen(next)
    if (next) { restoreFocus.current = true; onObserve() }
  }}
    label="投递进展" placement={own ? 'bottom-start' : 'bottom-end'} boundary={boundary} dismissWhenAnchorHidden anchorGap={anchorGap}
    onPlaced={() => heading.current?.focus({ preventScroll: true })}
    surface={{
      className: 'mote-group__receipt-popover',
      'data-columns': Math.min(columns.length, 3),
      onOpenAutoFocus: event => event.preventDefault(),
      onCloseAutoFocus: event => {
        event.preventDefault()
        if (active && restoreFocus.current) trigger.current?.focus({ preventScroll: true })
      },
      onInteractOutside: () => { restoreFocus.current = false },
      onKeyDown: event => { if (event.key === 'Escape' && !isImeOwnedKeyboardEvent(event)) event.stopPropagation() }
    }}
    trigger={<button ref={trigger} type="button" className="mote-group__progress" aria-label={`投递进展：${label}`} title={label}>
      {deliveries.length ? <span className="mote-group__receipt-pie" aria-hidden="true" style={{ '--receipt-fill': fill } as CSSProperties} /> : <SemanticIcon name="object.team" size={13} aria-hidden="true" />}
    </button>}>
    <h3 className="mote-group__receipt-heading" ref={heading} tabIndex={-1}>投递进展</h3>
    {open && columns.length ? <div className="mote-group__receipt-columns" aria-label="投递进展">{columns.map(({ phase, list }) => {
      const [title, color, fallback] = milestones[phase]
      const action = receiptActions[phase]
      return <section key={phase} className="mote-group__receipt-column" data-status={phase} aria-label={title}>
        <h4><i aria-hidden="true" style={{ color }} /><strong>{list.length}</strong> {title}</h4>
        <ul className="mote-group__receipts">{list.map(delivery => {
          const member = peer(delivery.moteId)
          const reply = replies?.get(delivery.moteId)
          const retryIssue = delivery.status !== 'accepted' && retryIssues.get(delivery.operationId)
          const status = delivery.status === 'accepted' && phase !== 'read' && phase !== 'accepted'
            ? delivery.read ? '已读' : '读取待确认' : fallback
          return <li key={delivery.operationId}>
            <MoteGroupMemberAvatar member={member} render={renderAvatar} size="small" />
            <div className="mote-group__progress-copy">
              <div className="mote-group__progress-line">
                <strong>{member.name}</strong>
                {delivery.participation === 'contextual' ? <small>按需参与</small> : null}
                {status ? <small>{status}</small> : null}
                {action ? <Button className="mote-group__receipt-action" disabled={retrying} onClick={phase === 'pending' || phase === 'unknown' ? onObserve : () => onRetry(delivery)}>{action}</Button> : null}
              </div>
              {retryIssue ? <>
                <small role="status">本次投递结果未确认</small>
                {phase !== 'unknown' && phase !== 'pending' ? <Button className="mote-group__receipt-action" onClick={onObserve}>核对投递</Button> : null}
                <NoticeDiagnostics text={retryIssue} identity={delivery.operationId} />
              </> : null}
              {reply ? <GroupReplyPreview reply={reply} onOpenReply={messageId => {
                restoreFocus.current = false
                setOpen(false)
                onOpenReply(messageId)
              }} /> : delivery.issue ? <small>{delivery.issue}</small> : null}
            </div>
          </li>
        })}</ul>
      </section>
    })}</div> : null}
    {exchanges.length ? <ul className="mote-group__receipts mote-group__exchanges" aria-label="群内讨论进展">{exchanges.map(entry => {
      const sender = peer(entry.senderMoteId), recipient = peer(entry.recipientMoteId)
      return <li key={entry.messageId} data-status={entry.state === 'queued' ? 'pending' : entry.state}>
        <MoteGroupMemberAvatar member={sender} render={renderAvatar} size="small" />
        <span className="mote-group__progress-copy mote-group__progress-line">
          <strong>{sender.name} → {recipient.name}</strong>
          <small className="mote-group__milestone"><i aria-hidden="true" />{discussionState[entry.state]}</small>
        </span>
      </li>
    })}</ul> : null}
  </AnchoredChoice>
}
