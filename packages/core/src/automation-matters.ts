import { isConversationName } from './context/discovery.js'
import type { AutomationHookEvent, AutomationHookExecution } from './automation-hooks.js'
import { contextEvents, hookStatuses, id, integer, parseContextSource, type ContextSource } from './context/human.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'

export type AutomationCommitment = {
  id: string; text: string; owner: 'me'|'mote'|'other'; dueAt?: number
  state: 'open'|'kept'|'cancelled'
}
export type AutomationMatterPlan = {
  title: string; state: 'open'|'working'|'waiting'|'closed'
  nextStep?: string; commitments: AutomationCommitment[]
}
export type AutomationMatter = {
  displayName?:string; source?:ContextSource; requestedReceiptId?:number
  receiptId:number; subscriptionId:string; event: AutomationHookEvent; at:number
  latestReceiptId:number; latestAt:number; status: AutomationHookExecution['status']
  observingUntil?: number; revision:number; updatedAt:number
  plan?:AutomationMatterPlan; proposal?:AutomationMatterPlan
}
export type AutomationMatterFilter = 'all'|'active'|'review'|'open'|'working'|'waiting'|'closed'|'promises'|'overdue'
export type AutomationMatterQuery = {filter?:AutomationMatterFilter; before?:number; limit?:number}
export type AutomationMatterRequest = {receiptId:number; change?:
  {revision:number; action:'save'|'propose'; plan:AutomationMatterPlan} |
  {revision:number; action:'accept'|'dismiss'}
}

export type AutomationMatterPage = {items: AutomationMatter[]; next:number|null; nextDueAt?:number}

const request = 'INVALID_CONTROL_REQUEST'
const response = 'CONTROL_PROTOCOL_ERROR'
type Code = typeof request | typeof response
function invalid(code:Code): never {
  throw new AgentMuxError('Check the original follow-up, revision, commitments and status.',code)
}

const filters: readonly AutomationMatterFilter[] = ['all','active','review','open','working','waiting','closed','promises','overdue']
export function checkMatterQuery(query:Record<string,unknown>) {
  if ('filter' in query && !filters.some(value=>query.filter===value)) invalid(request)
  if ('before' in query) integer(query.before,request,1)
  if ('limit' in query && integer(query.limit,request,1)>50) invalid(request)
}

function plan(value:unknown,code:Code):AutomationMatterPlan {
  const row=rpcRecord(value,['title','state','nextStep','commitments'],code)
  const {nextStep,commitments}=row
  if (id(row.title,code).length>160 || !['open','working','waiting','closed'].includes(id(row.state,code)) ||
      ('nextStep' in row && (typeof nextStep!=='string' || !nextStep.trim() || nextStep.length>1000 || nextStep.includes('\0'))) ||
      !Array.isArray(commitments) || commitments.length>20) invalid(code)
  const seen=new Set<string>()
  for (const value of commitments) {
    const item=rpcRecord(value,['id','text','owner','dueAt','state'],code)
    const key=id(item.id,code)
    if (!/^[A-Za-z0-9_-]{1,64}$/u.test(key) || seen.has(key) ||
        id(item.text,code).length>500 || !['me','mote','other'].includes(id(item.owner,code)) ||
        !['open','kept','cancelled'].includes(id(item.state,code)) ||
        row.state==='closed' && item.state==='open' ||
        'dueAt' in item && integer(item.dueAt,code,1)>8_640_000_000_000_000) invalid(code)
    seen.add(key)
  }
  return row as AutomationMatterPlan
}

export function checkMatterRequest(input:Record<string,unknown>) {
  integer(input.receiptId,request,1)
  if (!('change' in input)) return
  const change=rpcRecord(input.change,['revision','action','plan'],request)
  if (integer(change.revision,request)===Number.MAX_SAFE_INTEGER) invalid(request)
  if (change.action==='save' || change.action==='propose') plan(change.plan,request)
  else if ('plan' in change || change.action!=='accept' && change.action!=='dismiss') invalid(request)
}

function parseRow(value:unknown) {
  const row=rpcRecord(value,['source','displayName','receiptId','requestedReceiptId','subscriptionId','event','at','latestReceiptId','latestAt',
    'status','observingUntil','revision','updatedAt','plan','proposal'],response)
  const root=integer(row.receiptId,response,1)
  if (integer(row.latestReceiptId,response,1)<root ||
      !contextEvents.some(event=>row.event===event) || !hookStatuses.some(status=>row.status===status)) invalid(response)
  id(row.subscriptionId)
  for (const key of ['at','latestAt','updatedAt','revision']) integer(row[key])
  if ('requestedReceiptId' in row && (integer(row.requestedReceiptId,response,1)<=root ||
      Number(row.requestedReceiptId)>Number(row.latestReceiptId))) invalid(response)
  if ('displayName' in row && (!isConversationName(row.displayName) || !row.source)) invalid(response)
  if ('source' in row) parseContextSource(row.source)
  if ('observingUntil' in row) integer(row.observingUntil)
  for (const key of ['plan','proposal']) if (key in row) plan(row[key],response)
  return row as AutomationMatter
}

function samePlan(a:AutomationMatterPlan|undefined,b:AutomationMatterPlan) {
  return a?.title===b.title && a.state===b.state && a.nextStep===b.nextStep &&
    a.commitments.length===b.commitments.length && a.commitments.every((item,index)=>{
      const other=b.commitments[index]!
      return item.id===other.id && item.text===other.text && item.state===other.state &&
        item.owner===other.owner && item.dueAt===other.dueAt
    })
}

export function parseMatter(value:unknown,input:AutomationMatterRequest) {
  const row=parseRow(value)
  const {change}=input
  if ((row.requestedReceiptId ?? row.receiptId)!==input.receiptId) invalid(response)
  if (change && (row.revision!==change.revision+1 ||
      change.action==='propose' && (!samePlan(row.proposal,change.plan) || row.plan) ||
      change.action!=='propose' && row.proposal ||
      change.action==='accept' && !row.plan ||
      change.action==='save' && !samePlan(row.plan,change.plan))) invalid(response)
  return row
}

export function parseMatters(value:unknown,input:AutomationMatterQuery) {
  const page=rpcRecord(value,['items','next','nextDueAt'],response)
  if ('nextDueAt' in page && (input.filter!=='overdue' || integer(page.nextDueAt,response,1)>8_640_000_000_000_000)) invalid(response)
  const limit=input.limit ?? 20
  if (!Array.isArray(page.items) || page.items.length>limit) invalid(response)
  let before=input.before
  for (const value of page.items) {
    const item=parseRow(value)
    if (item.requestedReceiptId!==undefined || before!==undefined && item.receiptId>=before) invalid(response)
    before=item.receiptId
  }
  if (page.next!==null && (page.items.length!==limit || page.next!==before)) invalid(response)
  return page as AutomationMatterPage
}
