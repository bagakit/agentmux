import type { DatabaseSync } from 'node:sqlite'
import type { AutomationHit, AutomationHookParamsMap, AutomationHookResultMap,
  ContextReadScope, ContextSignal, ContextSubscription, UserContextCaller } from '@agentmux/core'
import { moteScheduleInputOperationId } from '@agentmux/core/schedule-rpc'
import { allowsSummaryText, preview } from './context/human/signals.js'
import { adjacentSignals } from './context/human/query.js'
import { sourceKey } from './context/human/sources.js'
import { decodeRule } from './automation-rules.js'
import { denied } from './context/store.js'

export type MatchRequest = AutomationHookParamsMap['automation.hits'|'automation.hit']
type Receipt = { id:number; due:number; subscription:string; schedule:string; submission:string; at:number; status:string; revision:number
  agentSessionId:string|null; threadId:string|null; body:string|null }

export function matchReceipt(db:DatabaseSync, input: MatchRequest, scope:string, agent?:UserContextCaller['agent']|'main',
  purpose: 'read' | 'verify' = 'read') {
  const row = db.prepare(`SELECT r.id,r.subscription,r.schedule,r.submission,r.at,b.status,b.due,b.revision,b.agentSessionId,b.threadId,q.body
    FROM context_ready r JOIN hook_batches b ON b.id=r.id AND b.rule=r.schedule
    LEFT JOIN hook_rules q ON q.id=b.rule AND q.subscription=r.subscription AND q.event=b.event
    WHERE r.id=? AND r.scope=?`).get(input.receiptId,scope) as Receipt|undefined
  if (!row || row.submission!==moteScheduleInputOperationId(row.schedule,row.at)) denied()
  if (!agent) return row
  const rule = row.body ? decodeRule(row.body) : null
  if (!rule?.enabled || rule.revision!==row.revision) denied()
  // Only verification can consult an unconfirmed submission. Reading still requires acceptance.
  const submitted = purpose === 'verify' && row.status === 'unknown' && row.due === 0
  if (agent==='main') {
    if (rule.destination?.kind!=='mote' ||
        row.status!=='accepted' && row.status!=='completed' && !submitted ||
        'sequence' in input && (input.before || input.after)) denied()
  } else {
    if (rule.thread!=='reuse' || !rule.access ||
        agent.hostId!=='local' || !agent.runId || row.agentSessionId!==agent.agentSessionId ||
        row.submission!==agent.submissionId || (row.status!=='accepted' && !submitted) || !row.threadId ||
        'sequence' in input && (input.before || input.after) && rule.access!=='around') denied()
  }
  return row
}

function describe(sequence:number, event:ContextSignal|undefined, read:ContextReadScope['read'], nativeMention=false):AutomationHit {
  if (!event || event.deleted) return {sequence,state:'unavailable',issue:'Original changed or withdrawn.'}
  const issue = event.retained ? 'Only metadata was retained.' : read==='metadata' ? 'Metadata access only.' :
    read==='summary' && (nativeMention || !allowsSummaryText(event))
      ? 'Preview withheld for mentions, attachments or structured content.' : undefined
  if (issue) return {sequence,state:'current',issue}
  const item = preview(event,read)
  return {sequence,state:'current',preview:item.text,truncated:item.truncated}
}

/** Join the exact batch members, not a high-water mark or a copy of message bodies. */
export function readMatches(db:DatabaseSync, input:MatchRequest, sub:ContextSubscription):
    AutomationHookResultMap['automation.hits'|'automation.hit'] {
  const {source,subscriptionId} = sub
  if (!sub.active || sub.scope?.range) denied()
  const read = sub.scope?.read ?? 'full'
  const {receiptId} = input
  const mention=read==='summary' && db.prepare('SELECT event FROM hook_batches WHERE id=?').get(receiptId)?.event==='mention'
  const prefix = `SELECT h.seq,s.data FROM hook_hits h LEFT JOIN signals s ON s.seq=h.seq AND s.source=?
    WHERE h.batch=? AND h.subscription=? AND h.seq`
  const key = sourceKey(source)
  const args = [key,receiptId,subscriptionId] as const
  if ('sequence' in input) {
    const {sequence,before=0,after=0} = input
    const row = db.prepare(prefix+'=?').get(...args,sequence)
    if (!row) denied()
    const event:ContextSignal|undefined = row.data ? JSON.parse(String(row.data)) : undefined
    const hit = describe(sequence,event,read,mention)
    if (!event || hit.state==='unavailable') return {receiptId,source,hit}
    const result:AutomationHookResultMap['automation.hit'] = {receiptId,source,hit}
    // A document observation consists only of its native metadata. Never
    // project another field, even when the subscription allows full text.
    if (event.kind === 'document') {
      const {id, at, senderId} = event
      result.event = {id, at, senderId, kind:'document', text:''}
    } else if (read==='full' && !event.retained) result.event = event
    if (before || after) {
      const {prior,following} = adjacentSignals(db,key,sequence,before,after)
      const mentions = read==='summary' && db.prepare(`SELECT 1 FROM hook_hits JOIN hook_batches ON hook_batches.id=hook_hits.batch
        WHERE hook_hits.subscription=? AND hook_hits.seq=? AND hook_batches.event='mention'`)
      result.neighbors = [...prior.reverse(),...following].map(row => {
        const position = Number(row.seq)
        return describe(position,JSON.parse(String(row.data)),read,mentions && !!mentions.get(subscriptionId,position))
      })
    }
    return result
  }
  const limit=input.limit ?? 10
  const rows=db.prepare(prefix+'>? ORDER BY h.seq LIMIT ?').all(...args,input.after ?? 0,limit+1)
  const items=rows.slice(0,limit).map(row=>describe(Number(row.seq),row.data ? JSON.parse(String(row.data)) : undefined,read,mention))
  return {receiptId,source,items,next:rows.length>limit ? items.at(-1)!.sequence : null}
}
