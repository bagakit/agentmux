import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { MoteChatDiagnosis, MoteChatDiagnosisIntake, MoteChatTarget } from '@agentmux/core/mote-chat'
import type { MoteConnectionRef } from '@agentmux/core/mote-preferences'
import { sameConnectionApplication } from '@agentmux/core/connections'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import type { ConnectionHostingTarget } from '../../../shared/contracts'
import { api } from '../lib/api'
import { ConnectorIdentityField } from './ConnectorEntityIdentity'

const RefreshIcon = semanticIconComponent('action.refresh')
const ChatIcon = semanticIconComponent('object.conversation')
const isMemberRefusal = (row: MoteChatDiagnosisIntake) => row.state === 'refused' && row.code === 'INGRESS_ACTOR_NOT_AUTHORIZED' && row.preparation === 'not-admitted'

function matchingRefusalSources(summary: MoteChatDiagnosis, details: MoteChatDiagnosis) {
  const original = summary.configuration?.connection, observed = details.configuration?.connection
  if (!original || !observed || summary.targetKey !== details.targetKey || summary.configuration?.revision !== details.configuration?.revision ||
    original.connectionId !== observed.connectionId || !sameConnectionApplication(original.application, observed.application)) return []
  return details.incoming?.rows ?? []
}

/** These labels explain the original bounded diagnosis; they never grant or retry an input. */
function intakeLabel(row: MoteChatDiagnosisIntake): { title: string; detail: string } {
  const input = row.input
  if (row.preparation === 'other-route') return { title: 'Another private-chat route', detail: 'This message belongs to a different saved Mote route.' }
  if (input.status === 'admitted') return { title: 'Agent received the message', detail: '' }
  if (input.status === 'launch-carried') return { title: 'Message carried by recovery startup', detail: 'The Agent has not yet confirmed receiving it. This message will not be sent again.' }
  if (input.status === 'terminal-confirmed') return { title: 'Sent to the terminal', detail: 'The Agent has not yet confirmed receiving this input.' }
  if (input.status === 'stopped') return { title: 'Waiting stopped', detail: 'The original message is kept.' }
  if (input.status === 'not-applied') return { title: 'Message was not accepted', detail: 'The original input receipt confirms it was not applied.' }
  if (input.status === 'unknown' || input.observation === 'unavailable') return { title: 'Delivery could not be checked', detail: 'The original message is kept. Open its conversation below to inspect the input.' }
  if (input.status === 'waiting') {
    const detail = input.preparationReason === 'context-compaction' ? 'The Agent is arranging its context.'
      : input.preparationReason === 'native-busy' ? 'The Agent is busy with its current input.'
        : input.failureCode === 'AGENT_INTERACTION_PENDING' ? 'The Agent has an unanswered question or permission request.'
          : input.failureCode === 'AGENT_PROMPT_SUBMISSION_BUSY' ? 'Another input is still being submitted.'
            : input.runtime?.target === 'original' && input.runtime.state === 'exited' ? 'The original Run has ended; this message still belongs to that Run.'
              : input.runtime?.target === 'original' && input.runtime.state === 'interrupted' ? 'The original conversation was interrupted. This message is kept with its original Run.'
                : input.waiting?.reason === 'original-target-changed' ? 'The original input target changed; the saved message has not been redirected.'
                  : input.waiting?.phase === 'runtime' ? 'Waiting for the original Runtime connection to return.'
                  : input.waiting?.reason === 'native-session-starting' ? 'Waiting for the Agent to finish starting; the message then goes out once.'
                : input.waiting?.phase === 'authorization' ? 'The original sender’s permission needs confirmation.'
                  : input.waiting?.phase === 'observer' || input.receiptObservation === 'rejoin-needed' ? 'The original input is saved, but its waiting observer is not attached.'
                    : 'The original input environment is not confirmed yet.'
    return { title: 'Message saved · waiting for Agent', detail }
  }
  if (row.state === 'refused') return { title: 'Message not submitted', detail: row.code === 'MOTE_CHAT_QUOTA_EXHAUSTED' ? 'This person has no remaining message allowance.'
    : row.code === 'MOTE_CHAT_EXECUTOR_REQUIRED' ? 'Choose an Executor for new chat below.'
      : row.code === 'MOTE_CHAT_GROUP_PARTICIPANTS_UNCONFIRMED' ? 'The platform has not confirmed the group members. Direct mentions still reach this Mote.'
      : row.code === 'INGRESS_INPUT_OUTSIDE_SCOPE' ? 'The current group policy only submits messages that mention this bot.'
      : row.code === 'INGRESS_ACTOR_NOT_AUTHORIZED' ? 'The sender does not have input access for this request.'
      : row.code === 'MOTE_CHAT_ROUTE_DISABLED' ? 'Private chat was off when this message arrived.'
        : 'The original intake was refused. Its recorded reason is available in details.' }
  if (row.preparation === 'reserved' || row.preparation === 'prepared' || row.preparation === 'creation-dispatched') return { title: 'Preparing a conversation', detail: 'The message is received; Agent input has not started.' }
  return { title: 'Message received', detail: 'Agent input has not started yet.' }
}

function currentNotice(row: MoteChatDiagnosisIntake): string | null {
  if (row.noticeCode === 'MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE') return 'This Connector owner currently has a sharing relationship for Main. New private inputs wait until you inspect and explicitly resolve that sharing; earlier input receipts are unchanged.'
  if (row.noticeCode === 'MOTE_CHAT_MAIN_UNCONFIRMED') return 'This Connector owner’s current Main sharing relationships could not be checked. Original messages and Main remain available.'
  if (row.noticeCode === 'MOTE_CHAT_REPLY_ROUTE_UNCONFIRMED') return 'The execution Host checks the return route when replying. If the route is unavailable, keep the original message and reply operation so you can check it again.'
  return null
}

function groupPublicationLabel(effect: NonNullable<MoteChatDiagnosis['publications'][number]['effects']>[number]): string {
  const removing = effect.effect === 'withdraw', action = removing ? 'Removal' : 'Publication'
  if (effect.receipt?.state === 'confirmed') return removing ? 'Removed from the group' : 'Published to the group'
  if (effect.receipt?.state === 'unknown' || effect.state === 'unknown' || effect.state === 'confirmed') return action + ' unconfirmed'
  if (effect.receipt?.state === 'not-applied' || effect.state === 'not-applied') return action + ' did not apply'
  if (effect.state === 'cancelled' || effect.state === 'superseded') return action + ' ' + effect.state
  return action + ' pending'
}

function replyLabel(reply: MoteChatDiagnosisIntake['reply']): string | undefined {
  if (!reply) return
  if (reply.state === 'not-started') return 'Reply has not been submitted to the platform'
  if (reply.state === 'unavailable') return 'Reply could not be checked'
  if (reply.confirmed > 0 && reply.confirmed < reply.total) {
    const remaining = reply.state === 'saved' ? 'remaining delivery pending'
      : reply.state === 'not-applied' ? 'remaining delivery failed' : 'remaining delivery unconfirmed'
    return `Reply · ${reply.confirmed} of ${reply.total} parts delivered · ${remaining}`
  }
  return { confirmed: 'Reply delivered', saved: 'Reply saved · awaiting delivery',
    unconfirmed: 'Reply delivery unconfirmed', 'not-applied': 'Reply could not be delivered' }[reply.state]
}

export function MoteChatActivity({ target, hostingTarget, active, revision, conversationKind, account, awaitingAccount, onReviewGroupSettings, onReviewMemberAccess }: {
  target: MoteChatTarget; hostingTarget: ConnectionHostingTarget; active: boolean; revision: number | null; conversationKind?: 'group'
  account?: ReactNode; awaitingAccount?: boolean; onReviewGroupSettings?(): void
  onReviewMemberAccess?: ((connection: MoteConnectionRef) => void) | undefined
}) {
  const group = conversationKind === 'group', kind = group ? 'group' : 'private'
  const [report, setReport] = useState<MoteChatDiagnosis | null>(null), [reading, setReading] = useState(false), [issue, setIssue] = useState('')
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [sourceRead, setSourceRead] = useState<{ summary: MoteChatDiagnosis; rows: readonly MoteChatDiagnosisIntake[] } | null>(null)
  const lifetime = useRef(0)
  const read = useCallback(async () => {
    const epoch = ++lifetime.current
    setReading(true); setIssue('')
    try {
      const result = await api.moteChat.call('space.mote.chat.diagnose', { target, ...(conversationKind ? { conversationKind } : {}) }, hostingTarget)
      if (lifetime.current === epoch) setReport(result)
    } catch (error) { if (lifetime.current === epoch) setIssue(presentError(error)) }
    finally { if (lifetime.current === epoch) setReading(false) }
  }, [target, hostingTarget, conversationKind])
  useEffect(() => { if (active) void read(); return () => { lifetime.current++ } }, [active, revision, read])
  const rows = report?.incoming?.rows ?? [], latest = rows[0], status = latest ? intakeLabel(latest) : null
  const hasRefusal = group && rows.some(isMemberRefusal)
  const accessConnection = hasRefusal ? report?.configuration?.connection : null
  useEffect(() => {
    if (!active || !detailsOpen || !hasRefusal || !report || reading) return
    let current = true
    void api.moteChat.call('space.mote.chat.diagnose', { target, conversationKind: 'group', includeSource: true }, hostingTarget)
      .then(
        details => { if (current) setSourceRead({ summary: report, rows: matchingRefusalSources(report, details) }) },
        () => { if (current) setSourceRead({ summary: report, rows: [] }) }
      )
    return () => { current = false }
  }, [active, detailsOpen, hasRefusal, report, reading, target, hostingTarget])
  const detailRows = detailsOpen && sourceRead?.summary === report ? sourceRead.rows : null
  const sourceFor = (row: MoteChatDiagnosisIntake) => isMemberRefusal(row)
    ? detailRows?.find(detail => detail.key === row.key)?.source : undefined
  const unrouted = report?.unroutedGroupMessages
  const channelOff = report?.configuration?.revision === revision && report?.configuration?.enabled === false && !!report.configuration.connection
  const linkSuggested = awaitingAccount && latest?.code === 'MOTE_CHAT_QUOTA_EXHAUSTED'
  return <section className="mote-chat-activity" aria-label={group ? 'Group chat message activity' : 'Private chat message activity'} aria-busy={reading}>
    <header><span><ChatIcon size={13} />{group ? 'Recent group requests' : 'Recent messages'}</span><IconButton type="button" aria-label={`Refresh ${kind} chat activity`} title={`Refresh ${kind} chat activity`} disabled={reading} onClick={() => void read()}><RefreshIcon size={13} animation={reading ? 'spin' : undefined} /></IconButton></header>
    {channelOff ? <p role="status">{group ? 'Group requests are off for this Mote.' : 'Private chat is off for this Mote.'}</p> : null}
    {unrouted && unrouted.count > 0 ? <p role="status">{unrouted.more ? `At least ${unrouted.count}` : unrouted.count} earlier group {unrouted.count === 1 ? 'message reached' : 'messages reached'} this bot without a route. To link a channel to a specific Agent, use Connect group in that Agent’s menu.</p> : null}
    {group && channelOff && onReviewGroupSettings ? <Button type="button" onClick={onReviewGroupSettings}>Review group settings</Button> : null}
    {status ? <div className="mote-chat-activity__latest" role="status"><strong>{linkSuggested ? 'Private message received' : status.title}</strong>{latest?.reply ? <p>{replyLabel(latest.reply)}</p> : null}{linkSuggested ? <p>If you sent this message, link your account to chat with Main.</p> : status.detail ? <p>{status.detail}</p> : null}{latest && currentNotice(latest) ? <p><strong>Current route notice</strong> · {currentNotice(latest)}</p> : null}</div>
      : !unrouted?.count && !channelOff ? <p role="status">{reading ? 'Checking recent messages…' : !report ? 'Recent messages could not be checked.' : report.incoming ? `No ${kind} messages in the current reading window.` : report.configuration?.connection ? 'Recent message records are unavailable.' : 'Choose a bot and save to start receiving messages.'}</p> : null}
    {account}
    {issue ? <p className="mote-details__issue" role="status">{report ? 'Previously read status is kept. ' : ''}{issue}</p> : null}
    {report ? <details onToggle={event => {
      const open = event.currentTarget.open
      setDetailsOpen(open)
      if (!open) setSourceRead(null)
    }}><summary>Message details{reading ? ' · refreshing' : ''}</summary>
      {rows.length ? <ol className={group ? 'mote-chat-activity__group-rows' : undefined}>{rows.map((row, index) => {
        const view = intakeLabel(row), source = sourceFor(row)
        return <li key={row.key}>
          <strong>{index === 0 ? 'Latest' : 'Earlier'} · {view.title}</strong>
          {row.reply ? <p>{replyLabel(row.reply)}</p> : null}
          {view.detail ? <p>{view.detail}</p> : null}
          {currentNotice(row) ? <p><strong>Current route notice</strong> · {currentNotice(row)}</p> : null}
          {row.input.failureCode || row.code ? <code>{row.input.failureCode ?? row.code}</code> : null}
          {source ? <details className="mote-chat-activity__source">
            <summary>Sender and message IDs</summary>
            {source.receivedAt !== null ? <p>Received {new Date(source.receivedAt).toLocaleString()}</p> : null}
            <ConnectorIdentityField identityKey={row.key} label={`Sender ID (${source.actor.idType})`} value={source.actor.userId} />
            <ConnectorIdentityField identityKey={row.key} label="Message ID" value={source.externalMessageId} />
            <ConnectorIdentityField identityKey={row.key} label="Group ID" value={source.externalConversationId} />
          </details> : null}
        </li>
      })}</ol> : null}
      {hasRefusal && detailRows === null ? <p role="status">Reading sender and message IDs…</p> : null}
      {hasRefusal && detailRows !== null && rows.some(row => isMemberRefusal(row) && !sourceFor(row))
        ? <p role="status">Some sender and message IDs are unavailable. Refresh group activity to check again.</p> : null}
      {accessConnection && onReviewMemberAccess ? <Button type="button" onClick={() => onReviewMemberAccess(accessConnection)}>Review bot member access</Button> : null}
      {group && report.publications.length ? <ul aria-label="Group publication activity">{report.publications.flatMap(source => (source.effects ?? []).filter(effect => effect.kind === 'conversation').map((effect, index) => <li key={`${source.generationKey}:${index}`}>{groupPublicationLabel(effect)}</li>))}</ul> : null}
      {report.readiness.state === 'unavailable' ? <p>New conversation preparation is unavailable{report.readiness.code ? <code> · {report.readiness.code}</code> : '.'}</p> : null}
      {report.issues.length ? <p>Some observations are unavailable: {report.issues.join(', ')}.</p> : null}
      <p>Only the latest {report.limit} recorded intakes are checked. Saved settings do not confirm delivery.</p>
    </details> : null}
  </section>
}
