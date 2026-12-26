import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError, parseContextSource, type AutomationHookParamsMap, type AutomationHookResultMap,
  type AutomationMatter, type AutomationMatterFilter, type AutomationMatterPlan, type UserContextCaller } from '@agentmux/core'
import { denied } from './context/store.js'
import { matchReceipt } from './automation-matches.js'
import { decodeRule } from './automation-rules.js'

type Item = AutomationHookParamsMap['automation.matter']
type Query = AutomationHookParamsMap['automation.matters']
type Filter = AutomationMatterFilter

// Keep only the root identity and private decisions. Source, observation,
// delivery and subsequent receipts still belong to the original journal.
const install = `
  CREATE TABLE hook_matters (
    root INTEGER PRIMARY KEY REFERENCES hook_batches(id), scope TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0, editedAt INTEGER, plan TEXT, proposal TEXT,
    retired INTEGER NOT NULL DEFAULT 0, promises INTEGER NOT NULL DEFAULT 0, due INTEGER,
    state TEXT AS (coalesce(json_extract(plan,'$.state'),'open')),
    listed INTEGER AS (NOT retired OR plan IS NOT NULL OR proposal IS NOT NULL));
  INSERT INTO hook_matters(root,scope,retired)
    SELECT b.id,r.scope,b.status IN ('cancelled','failed')
    FROM hook_batches b JOIN context_ready r ON r.id=b.id AND r.schedule=b.rule
    WHERE b.matter!='' AND b.following IS NULL;
  CREATE INDEX matter_all ON hook_matters(scope,root) WHERE listed;
  CREATE INDEX matter_active ON hook_matters(scope,root) WHERE listed AND state!='closed';
  CREATE INDEX matter_review ON hook_matters(scope,root) WHERE listed AND (plan IS NULL OR proposal IS NOT NULL);
  CREATE INDEX matter_state ON hook_matters(scope,state,root) WHERE listed;
  CREATE INDEX matter_promises ON hook_matters(scope,root) WHERE listed AND promises;
  CREATE INDEX matter_due ON hook_matters(scope,due,root) WHERE listed AND due IS NOT NULL;
  CREATE TRIGGER matter_arrival AFTER INSERT ON hook_batches
    WHEN NEW.matter!='' AND NEW.following IS NULL BEGIN
    INSERT INTO hook_matters(root,scope) SELECT NEW.id,scope FROM context_ready WHERE id=NEW.id AND schedule=NEW.rule;
  END;
  CREATE TRIGGER matter_retirement AFTER UPDATE OF status ON hook_batches
    WHEN NEW.matter!='' AND NEW.following IS NULL AND NEW.status IN ('cancelled','failed') BEGIN
    UPDATE hook_matters SET retired=1 WHERE root=NEW.id;
  END;`

// First use only. A Host without triage never needs a migration. Installing
// the indexes and connecting live arrivals share the same write transaction.
export function prepareMatters(db:DatabaseSync) {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hook_matters'").get()) return true
  if (!db.prepare("SELECT 1 FROM pragma_table_info('hook_batches') WHERE name='matter'").get()) return false
  db.exec(install)
  return true
}

const indexes: Record<Filter,[string,string]> = {
  all:['matter_all',''],
  active:['matter_active'," AND state!='closed'"],
  review:['matter_review',' AND (plan IS NULL OR proposal IS NOT NULL)'],
  open:['matter_state'," AND state='open'"],
  working:['matter_state'," AND state='working'"],
  waiting:['matter_state'," AND state='waiting'"],
  closed:['matter_state'," AND state='closed'"],
  promises:['matter_promises',' AND promises'],
  overdue:['matter_due',' AND due IS NOT NULL AND due<=?']
}

// Overdue seeks only open deadlines that have arrived. There is no periodic
// status rewrite, so a clock correction immediately changes the answer.
export function matterPage(filter:Filter) {
  const [index,where]=indexes[filter]
  return `SELECT root FROM hook_matters INDEXED BY ${index} WHERE scope=? AND root<? AND listed${where}
    ORDER BY root DESC LIMIT ?`
}

const details = `SELECT m.root AS receiptId,original.subscription AS subscriptionId,b.event,original.at,
    recent.id AS latestReceiptId,recent.at AS latestAt,last.status,
    m.revision,coalesce(m.editedAt,recent.at) AS updatedAt,m.plan,m.proposal,s.source,p.display_name,
    CASE WHEN b.status NOT IN ('cancelled','failed') AND b.observingUntil>?
      AND s.active AND coalesce(d.receiving,1) AND (i.expires IS NULL OR i.expires>?)
      AND (b.event IN ('document','document-mention') OR coalesce(p.retention,'full')='full')
      AND json_extract(q.body,'$.triageEnabled') AND json_extract(q.body,'$.revision')=b.revision
      THEN b.observingUntil END AS observingUntil
  FROM hook_matters m JOIN hook_batches b ON b.id=m.root
  JOIN context_ready original ON original.id=b.id AND original.scope=m.scope AND original.schedule=b.rule
  JOIN subscriptions s ON s.id=original.subscription
  LEFT JOIN personal_sources p ON p.source=s.source
  LEFT JOIN context_delivery d ON d.subscription=s.id
  LEFT JOIN hook_intake_sources i ON i.subscription=s.id
  LEFT JOIN hook_rules q ON q.id=b.rule AND q.subscription=s.id AND q.event=b.event
  JOIN hook_batches last ON last.id=coalesce((SELECT id FROM hook_batches WHERE following=m.root ORDER BY id DESC LIMIT 1),m.root)
    AND last.rule=b.rule AND last.revision=b.revision AND last.matter=b.matter
  JOIN context_ready recent ON recent.id=last.id AND recent.scope=m.scope AND recent.subscription=s.id AND recent.schedule=b.rule
  WHERE m.root=? AND m.scope=?`

function reader(db:DatabaseSync,scope:string,now:number) {
  const get=db.prepare(details)
  return (root:number):AutomationMatter=>{
    const row=get.get(now,now,root,scope)
    if (!row) return denied()
    return {receiptId:root,subscriptionId:String(row.subscriptionId),source:parseContextSource(JSON.parse(String(row.source))),
      event:row.event as AutomationMatter['event'],at:Number(row.at),latestReceiptId:Number(row.latestReceiptId),
      latestAt:Number(row.latestAt),status:row.status as AutomationMatter['status'],revision:Number(row.revision),updatedAt:Number(row.updatedAt),
      ...(typeof row.display_name==='string' && {displayName:row.display_name}),
      ...(row.observingUntil!=null && {observingUntil:Number(row.observingUntil)}),
      ...(row.plan!=null && {plan:JSON.parse(String(row.plan))}),
      ...(row.proposal!=null && {proposal:JSON.parse(String(row.proposal))})}
  }
}

export function listMatters(db:DatabaseSync,scope:string,{filter='active',before,limit=20}:Query):
    AutomationHookResultMap['automation.matters'] {
  if (!prepareMatters(db)) return {items:[],next:null}
  const now=Date.now()
  const rows=db.prepare(matterPage(filter)).all(scope,before??Number.MAX_SAFE_INTEGER,...(filter==='overdue'?[now]:[]),limit+1)
  const read=reader(db,scope,now)
  const items=rows.slice(0,limit).map(row=>read(Number(row.root)))
  // An empty overdue view cannot infer the next transition from its rows.
  // Seek the first future deadline without scanning or scheduling any work.
  const nextDueAt = filter==='overdue' ? db.prepare(`SELECT due FROM hook_matters INDEXED BY matter_due
    WHERE scope=? AND listed AND due IS NOT NULL AND due>? ORDER BY due LIMIT 1`).get(scope,now)?.due : undefined
  return {items,next:rows.length>limit ? items.at(-1)!.receiptId : null,
    ...(typeof nextDueAt==='number' && {nextDueAt})}
}

function conflict():never {
  throw new AgentMuxError('Review the latest matter, its proposal and existing commitments before saving.', 'INVALID_CONTROL_REQUEST')
}

function save(db:DatabaseSync,prev:AutomationMatter,change:NonNullable<Item['change']>,now:number) {
  if (prev.revision!==change.revision) conflict()
  if ((change.action==='dismiss'||change.action==='accept') && !prev.proposal) conflict()
  const args=[now,prev.receiptId,prev.revision]
  if (change.action==='dismiss' || change.action==='propose') {
    const proposal=change.action==='propose' ? JSON.stringify(change.plan) : null
    if (!db.prepare(`UPDATE hook_matters SET proposal=?,revision=revision+1,editedAt=? WHERE root=? AND revision=?`)
      .run(proposal,...args).changes) conflict()
    return
  }
  const plan:AutomationMatterPlan=change.action==='save' ? change.plan : prev.proposal!
  const ids=new Set(plan.commitments.map(item=>item.id))
  const open=plan.commitments.filter(item=>item.state==='open')
  if (prev.plan?.commitments.some(item=>!ids.has(item.id)) || plan.state==='closed' && open.length) conflict()
  const dates=open.flatMap(item=>item.dueAt==null ? [] : [item.dueAt])
  if (!db.prepare(`UPDATE hook_matters SET plan=?,proposal=NULL,promises=?,due=?,revision=revision+1,editedAt=?
    WHERE root=? AND revision=?`).run(JSON.stringify(plan),open.length,dates.length?Math.min(...dates):null,...args).changes) conflict()
}

export function accessMatter(db:DatabaseSync,scope:string,input:Item,agent:UserContextCaller['agent'],
  checkGrant:(subscription:string,event:AutomationMatter['event'])=>boolean):AutomationMatter {
  const {receiptId,change}=input
  if (change && (change.action==='propose')!==!!agent) return denied()
  if (!prepareMatters(db)) return denied()
  const receipt=matchReceipt(db,input,scope,agent?'main':undefined)
  const link=db.prepare(`SELECT coalesce(b.following,b.id) AS root FROM hook_batches b
    JOIN hook_batches root ON root.id=coalesce(b.following,b.id) AND root.rule=b.rule
      AND root.revision=b.revision AND root.matter=b.matter
    WHERE b.id=? AND b.matter!='' AND json_extract(b.destination,'$.kind')='mote'`).get(receiptId)
  if (!link) return denied()
  const now=Date.now(),read=reader(db,scope,now)
  let result=read(Number(link.root))
  if (result.subscriptionId!==receipt.subscription) return denied()
  if (agent) {
    const rule=receipt.body && decodeRule(receipt.body)
    if (!rule || !rule.triage || !checkGrant(receipt.subscription,result.event) ||
        rule.triage.followUpMs && !result.observingUntil) return denied()
  }
  if (change) {
    save(db,result,change,now)
    result=read(result.receiptId)
  }
  if (result.receiptId!==receiptId) result.requestedReceiptId=receiptId
  if (agent) {
    delete result.plan
    delete result.displayName
    delete result.source
  }
  return result
}
