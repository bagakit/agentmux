import { hash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError, type AutomationHookRule, type AutomationHook, type AutomationHookSample, type AutomationHookPreview, type ContextSignal, type ContextSubscription } from '@agentmux/core'

type Triage = NonNullable<AutomationHookRule['triage']>
type Event = AutomationHookRule['event']
export type Matter = { key:string; shortcut:number; since:number; following?:number; until?:number; commentId?:string }

// Install only on the first explicit opt-in. The default empty key preserves
// the old one-open-batch invariant for every ordinary rule in the same file.
export function installTriage(db:DatabaseSync) {
  if (db.prepare("SELECT 1 FROM pragma_table_info('hook_batches') WHERE name='matter'").get()) return
  db.exec(`
    ALTER TABLE hook_batches ADD COLUMN commentId TEXT;
    ALTER TABLE hook_batches ADD COLUMN matter TEXT NOT NULL DEFAULT '';
    ALTER TABLE hook_batches ADD COLUMN shortcut INTEGER NOT NULL DEFAULT -1;
    ALTER TABLE hook_batches ADD COLUMN observedAt INTEGER;
    ALTER TABLE hook_batches ADD COLUMN observingUntil INTEGER;
    ALTER TABLE hook_batches ADD COLUMN following INTEGER;
    DROP INDEX IF EXISTS hook_open;
    CREATE UNIQUE INDEX hook_open ON hook_batches(rule,matter,shortcut) WHERE status='pending';
    CREATE INDEX hook_observations ON hook_batches(rule,revision,matter,id) WHERE observingUntil IS NOT NULL;
    CREATE INDEX hook_shortcuts ON hook_batches(rule,revision,matter,shortcut,id)
      WHERE shortcut>=0 AND observingUntil IS NOT NULL;
    CREATE INDEX hook_following ON hook_batches(following) WHERE following IS NOT NULL;
  `)
}

// Only the adapter can establish that the incoming signal is native. Preview
// starts at that boundary with a hypothetical event and never supplies evidence.
export function eventRule<T extends {rule:AutomationHookRule}>(event:Event,
  find:(type:Event)=>T|undefined, mentionReserved?:()=>boolean) {
  const exact=find(event)
  if (exact) return exact
  if (event==='mention' && !mentionReserved?.()) return find('group')
  if (event==='broadcast') {
    const group=find('group')
    if (!group?.rule.triage) return group
  }
}

function matchTriage(triage:Triage, event:AutomationHookSample) {
  if (event.senderId && triage.excludedSenderIds?.includes(event.senderId)) return 'excluded'
  if (event.event!=='command' && event.event!=='reaction') return -1
  const index=triage.shortcuts?.findIndex(item=>item.key===event.key) ?? -1
  return index<0 ? 'unlisted-key' : index
}

export function previewRule(hook:AutomationHook, sample:AutomationHookSample, collecting:boolean,self?:string):AutomationHookPreview {
  const {context,rules}=hook
  if (!context) return {outcome:'unconfirmed'}
  if (!context.receiving || context.archive) return {outcome:'not-receiving'}
  if (!hook.executable || !(hook.eventTypes ?? ['group','mention','direct']).includes(sample.event))
    return {outcome:'unsupported'}
  const selected=eventRule(sample.event,event=>{
    const rule=rules?.find(candidate=>candidate.enabled && candidate.event===event)
    return rule && {rule}
  })
  if (!selected) return {outcome:rules?.some(rule=>rule.event===sample.event) ? 'paused' : 'no-rule'}
  const {event:ruleEvent,triage,issue}=selected.rule
  if (sample.senderId && sample.senderId===self) return {ruleEvent,outcome:'excluded'}
  if (triage) {
    if (!canTriage({scope:{read:context.read}},context.retention,ruleEvent))
      return {ruleEvent,outcome:'insufficient-access'}
    if (ruleEvent==='reaction' && !collecting) return {ruleEvent,outcome:'collection-required'}
    const key=matchTriage(triage,sample)
    if (typeof key!=='number') return {ruleEvent,outcome:key}
  }
  return {ruleEvent,outcome:issue ? 'unconfirmed' : 'match'}
}

export function textRequired(event: Event) {
  return event !== 'document' && event !== 'document-mention'
}

export function canTriage(sub: Pick<ContextSubscription,'scope'>, retention: string, event: Event) {
  return !sub.scope?.range && (!textRequired(event) || (sub.scope?.read ?? 'full') === 'full' && retention === 'full')
}

const denied = (): never => { throw new AgentMuxError('Check the original rule, observation, private Main and reading limits.', 'CONTROL_PERMISSION_DENIED') }

// Native relationships only. Never group by text, inferred topic, display name
// or proximity. The rule already belongs to one subscription and source.
function matterKey(db:DatabaseSync, rule:string, revision:number, event:ContextSignal) {
  // An adapter may only supply a direct parent. Follow its already checked
  // membership instead of scanning the archive, even after a restart.
  if (!event.threadId && event.parentId && (event.automationEvent==='group' || event.automationEvent==='mention')) {
    const parent = db.prepare(`SELECT b.matter FROM hook_rules r
      JOIN subscriptions s ON s.id=r.subscription JOIN signals p ON p.source=s.source AND p.native=?
      JOIN hook_hits h ON h.subscription=s.id AND h.seq=p.seq JOIN hook_batches b ON b.id=h.batch
      WHERE r.id=? AND b.rule=r.id AND b.revision=? AND b.matter!='' ORDER BY h.batch DESC LIMIT 1`)
      .get(event.parentId,rule,revision)
    if (parent?.matter) return String(parent.matter)
  }
  const direct = event.automationEvent === 'direct'
  return hash('sha256', JSON.stringify(direct ? ['peer',event.senderId] :
    ['topic',event.threadId ?? event.parentId ?? event.id]))
}

export function selectMatter(db:DatabaseSync, id:string, revision:number, triage:Triage,
  event:ContextSignal, now:number, continuationOnly:boolean, current?:(root:number)=>boolean): Matter|undefined {
  if (!event.automationEvent) return
  const shortcut = matchTriage(triage,{event:event.automationEvent,senderId:event.senderId,
    ...(event.automationKey && {key:event.automationKey})})
  if (typeof shortcut!=='number') return
  if (event.automationEvent==='document-mention' && !event.threadId) return
  const comment = event.automationEvent==='document-mention' ? {commentId:event.threadId!} : {}
  const key = matterKey(db,id,revision,event)
  const keyed = event.automationEvent === 'command' || event.automationEvent === 'reaction'
  if (triage.followUpMs) {
    const root = db.prepare(`SELECT id,shortcut,observedAt,observingUntil,status FROM hook_batches
      WHERE rule=? AND revision=? AND matter=? AND observingUntil IS NOT NULL
      ${keyed ? 'AND shortcut>=0 AND shortcut=?' : ''} ORDER BY id DESC LIMIT 1`)
      .get(id,revision,key,...(keyed ? [shortcut] : []))
    if (root && root.status !== 'cancelled' && root.status !== 'failed' &&
        event.at >= Number(root.observedAt) && now < Number(root.observingUntil) &&
        (!keyed || root.shortcut === shortcut) && (!current || current(Number(root.id))))
      return {...comment,key,shortcut:Number(root.shortcut),since:Number(root.observedAt),following:Number(root.id)}
  }
  if (continuationOnly) return
  return {...comment,key,shortcut,since:event.at,...(triage.followUpMs && {until:now+triage.followUpMs})}
}

// All descendants refer to the first receipt. A reply never extends its own
// window, and a stop on an older receipt cannot cancel a later observation.
export function changeObservation(db:DatabaseSync, sub:ContextSubscription, receiptId:number, action:'renew'|'stop',
  agent:boolean, retention:string, ruleFor:(id:string,revision:number)=>AutomationHookRule) {
  const row = db.prepare(`SELECT b.* FROM hook_batches b JOIN context_ready r USING(id)
    WHERE b.id=? AND r.subscription=? AND b.rule=r.schedule`).get(receiptId,sub.subscriptionId)
  if (!row?.matter || agent && row.status !== 'accepted' && row.status !== 'completed') return denied()
  const rule = ruleFor(String(row.rule),Number(row.revision))
  if (!rule.triage?.followUpMs || rule.destination?.kind !== 'mote' || !sub.receiving) return denied()
  const id = Number(row.following ?? row.id)
  const root = db.prepare(`SELECT b.status,b.observingUntil,r.at FROM hook_batches b JOIN context_ready r USING(id)
    WHERE b.id=? AND b.rule=? AND b.revision=? AND b.matter=?`).get(id,row.rule!,row.revision!,row.matter)
  if (!root || root.observingUntil == null || root.status === 'cancelled' || root.status === 'failed') return denied()
  if (action === 'stop') {
    db.prepare('UPDATE hook_batches SET observingUntil=0 WHERE id=? AND observingUntil>0').run(id)
    db.prepare(`UPDATE hook_batches SET status='cancelled',due=0 WHERE following=?
      AND (status='pending' OR (status='unknown' AND due<0))`).run(id)
  } else {
    const now = Date.now()
    if (!canTriage(sub,retention,rule.event) || Number(root.observingUntil) <= now) return denied()
    // Renewal is explicit and bounded from the original match even if the
    // recipient repeatedly retries. Never shorten an already confirmed window.
    const limit = Number(root.at) + Math.min(86_400_000,3*rule.triage.followUpMs)
    const until = Math.min(limit,now+rule.triage.followUpMs)
    db.prepare('UPDATE hook_batches SET observingUntil=? WHERE id=? AND observingUntil<?').run(until,id,until)
  }
  db.prepare(`UPDATE hook_intake_sources SET expires=coalesce((SELECT max(b.observingUntil)
    FROM hook_batches b JOIN context_ready r USING(id) JOIN hook_rules q ON q.id=b.rule
    WHERE r.subscription=? AND b.observingUntil IS NOT NULL AND b.status NOT IN ('cancelled','failed')
      AND json_extract(q.body,'$.revision')=b.revision),0)
    WHERE subscription=? AND expires IS NOT NULL`).run(sub.subscriptionId,sub.subscriptionId)
}
