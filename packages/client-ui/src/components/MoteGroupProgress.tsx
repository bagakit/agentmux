import type { MoteGroupDiscussion, MoteGroupMember, MoteGroupMessage } from '@agentmux/core/mote/group'
import { useMemo } from 'react'
import { conversationReplyPreview } from '../lib/conversation-reply-preview.js'
import { MoteGroupMemberAvatar, type RenderMoteGroupAvatar } from './MoteGroupSettings.js'

const milestones = {
  pending: ['等待接收', '原会话尚未确认接收'],
  continuation: ['待接续', '原消息已保存，可继续投递'],
  accepted: ['已接收', '等待成员回报'],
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

export function MoteGroupProgress({ deliveries, discussions = [], members, replies, contextual, renderAvatar, retrying, onRetry, onOpenReply, onObserve }: {
  deliveries: MoteGroupMessage['deliveries']; members: ReadonlyMap<string, MoteGroupMember>;
  discussions?: readonly MoteGroupDiscussion[] | undefined;
  contextual: boolean; replies?: ReadonlyMap<string, MoteGroupMessage> | undefined; renderAvatar?: RenderMoteGroupAvatar | undefined;
  retrying: boolean; onRetry(memberId: string): void; onOpenReply(messageId: string): void; onObserve(): void
}) {
  const states = deliveries.map(delivery => ({ delivery, phase: milestone(delivery, Boolean(replies?.get(delivery.moteId))) }))
  const counts = new Map<keyof typeof milestones, number>()
  for (const { phase } of states) counts.set(phase, (counts.get(phase) ?? 0) + 1)
  const phases = ['failed', 'continuation', 'unknown', 'turnFailed', 'interrupted', 'working', 'reported', 'ended', 'accepted', 'pending'] as const
  const exchanges = [...new Map(discussions.map(entry => [JSON.stringify([entry.senderMoteId, entry.recipientMoteId]), entry])).values()]
  const latest = discussions.at(-1)
  const peer = (id: string) => members.get(id) ?? { moteId: id, name: id }
  return <details className="mote-group__progress" data-deliveries={states.length ? true : undefined} onToggle={event => { if (event.currentTarget.open) onObserve() }}>
    <summary><span className="mote-group__progress-summary">{phases.flatMap(phase => counts.has(phase)
      ? [<span key={phase} data-status={phase}><span>{counts.get(phase)} 位成员</span>{milestones[phase][0]}</span>] : [])}
      {latest ? <span className="mote-group__exchange-summary">
        <span className="mote-group__exchange-preview">
          <MoteGroupMemberAvatar member={peer(latest.senderMoteId)} render={renderAvatar} size="small" />
          <span>{peer(latest.senderMoteId).name} → {peer(latest.recipientMoteId).name}</span>
        </span>
        <small>{discussionState[latest.state]}</small>
        {exchanges.length > 1 ? <small>+{exchanges.length - 1}</small> : null}
      </span> : null}
    </span></summary>
    {states.length ? <ul className="mote-group__receipts" aria-label="投递进展">{states.map(({ delivery, phase }) => {
    const member = members.get(delivery.moteId)
    const name = member?.name ?? delivery.moteId
    const reply = replies?.get(delivery.moteId)
    const [title, fallback] = milestones[phase]
    return <li key={delivery.moteId} data-status={phase} title={delivery.issue}>
      <MoteGroupMemberAvatar member={member ?? { moteId: delivery.moteId, name }} render={renderAvatar} size="small" />
      <div className="mote-group__progress-copy">
        <span><strong>{name}</strong><span className="mote-group__milestone" key={phase}><i aria-hidden="true" />{title}</span></span>
        {reply ? <GroupReplyPreview reply={reply} onOpenReply={onOpenReply} />
          : <small className={delivery.issue ? 'mote-group__delivery-issue' : undefined}>
            {delivery.issue ?? (contextual && phase === 'accepted' ? '可以按需回应' : fallback)}
          </small>}
      </div>
      {phase === 'failed' || phase === 'unknown' || phase === 'continuation' ? <button type="button" disabled={retrying} onClick={() => onRetry(delivery.moteId)}>
        {phase === 'failed' ? '重试' : phase === 'continuation' ? '继续投递' : '核对'}
      </button> : null}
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
  </details>
}
