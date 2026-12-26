import { AgentMuxError } from '@agentmux/core'
import type { ConnectionApplication, ConnectionApiResponse, MeetingPage } from '@agentmux/core/connections'
import type { MeetingAdapter, MeetingInvitation } from '../../meeting.js'

const row = (x:unknown):Record<string,unknown> => x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string,unknown> : {}
const string = (x:unknown, limit = 1024) => typeof x === 'string' && x && x.length <= limit && !/[\p{Cc}]/u.test(x) ? x : undefined
const openId = (x:unknown) => string(row(x).id) ?? string(row(row(x).id).open_id) ?? string(row(x).open_id)
const validNumber = (x:unknown):x is string => typeof x === 'string' && /^\d{9}$/.test(x)
export function meetingInvite(raw:string, application:ConnectionApplication, bot:string): MeetingInvitation | undefined {
  const payload = row(JSON.parse(raw)), header = row(payload.header), e = row(payload.event)
  const number = row(e.meeting).meeting_no, userId = openId(e.inviter)
  const callId = string(e.call_id), eventId = string(header.event_id), at = Number(header.create_time)
  if (payload.schema !== '2.0' || header.app_id !== application.appId || header.event_type !== 'vc.bot.meeting_invited_v1' ||
      !validNumber(number) || !userId || openId(e.bot) !== bot || !callId || !eventId || !Number.isSafeInteger(at)) return
  const meetingId = string(row(e.meeting).id)
  return { number, ...(meetingId && {meetingId}), callId, eventId, at, inviter:{application,idType:'open_id',userId} }
}

const base = '/open-apis/vc/v1/bots/'
function result(response:ConnectionApiResponse) {
  const data = response.body.format === 'json' && !response.redacted ? row(response.body.value) : {}
  if (typeof data.code === 'number' && Number.isSafeInteger(data.code) && data.code !== 0) return {status:'refused' as const,code:data.code}
  if (response.status !== 200 || data.code !== 0) return {status:'unknown' as const}
  return {status:'ok' as const,body:row(data.data)}
}
export const meetings:MeetingAdapter = {
  numberFromLink(link, {domain,issuer}) {
    // Match the original path so dot segments and escaped separators cannot change the target.
    if (issuer !== undefined || link.indexOf('://', 8) !== -1) return
    const match = /^https:\/\/vc(?:-[a-z]{2,8})?\.(feishu\.cn|larkoffice\.com|larksuite\.com)(?=\/)/i.exec(link)
    if (!match) return
    const deployment = match[1]!.toLowerCase() === 'larksuite.com' ? 'open.larksuite.com' : 'open.feishu.cn'
    if (domain === deployment) return /^\/j\/([0-9]{9})\/?(?:[?#]|$)/u.exec(link.slice(match[0].length))?.[1]
  },
  join(number, invitation) {
    if (!validNumber(number)) throw new AgentMuxError('Use the nine digit meeting number.', 'INVALID_CONNECTION_API_DATA')
    return {method:'POST',path:base+'join',body:{join_type:1,join_identify:{meeting_no:number},...(invitation && {call_id:invitation.callId})}}
  },
  leave(meetingId) { return {method:'POST',path:base+'leave',body:{meeting_id:meetingId}} },
  events(meetingId, cursor) { return {method:'GET',path:base+'events',query:{meeting_id:meetingId,page_size:20,...(cursor && {page_token:cursor})}} },
  joined(operation, expected) {
    if (operation.request.path !== base+'join' || operation.request.method !== 'POST' || operation.state !== 'responded') return {status:'unknown'}
    const response = result(operation.response)
    if (response.status !== 'ok') return response
    const meeting = row(response.body.meeting), meetingId = string(meeting.id)
    if (expected && ((meeting.meeting_no !== undefined && meeting.meeting_no !== expected.number) ||
        (expected.meetingId && expected.meetingId !== meetingId))) return {status:'unknown'}
    return meetingId && /^\d+$/.test(meetingId) ? {status:'accepted',meetingId} : {status:'unknown'}
  },
  left(operation) {
    if (operation.request.path !== base+'leave' || operation.state !== 'responded') return {status:'unknown'}
    const response = result(operation.response)
    return response.status === 'ok' ? {status:'left'} : response
  },
  page(response,meetingId) {
    const r = result(response)
    return r.status === 'ok' ? readPage(r.body,meetingId) : r
  }
}

function readPage(data:Record<string,unknown>, meetingId:string): ReturnType<MeetingAdapter['page']> {
  const wrong = (value:unknown) => value !== undefined && value !== meetingId
  if (wrong(row(data.meeting).id) || wrong(data.meeting_id)) return {status:'unknown'}
  const events = Array.isArray(data.events) ? data.events : data.items
  const cursor = string(data.page_token,4096)
  if (!Array.isArray(events) || typeof data.has_more !== 'boolean' || data.has_more && !cursor) return {status:'unknown'}
  const page:MeetingPage = {entries:[],more:data.has_more,...(cursor && {cursor})}
  if (String(row(data.meeting).status ?? data.status) === '3') page.ended = true
  for (const raw of events) {
    const e = row(raw), nested = row(e.payload)
    if (wrong(row(nested.meeting).id) || wrong(row(e.meeting).id) || wrong(e.meeting_id)) return {status:'unknown'}
    const event = nested.activity_event_type ?? e.event_type ?? e.activity_event_type
    if (event === 'meeting_ended' || event === 'participant_meeting_ended') { page.ended = true; continue }
    const caption = event === 'transcript_received'
    if (!caption && event !== 'chat_received') { page.partial = true; continue }
    const key = caption ? 'transcript_received_items' : 'chat_received_items'
    const items = nested[key] ?? e[key]
    if (!Array.isArray(items)) { page.partial = true; continue }
    for (const entry of items) {
      const item = row(entry), text = item.text ?? item.content
      if (typeof text !== 'string' || !text.trim() || text.length > 65536 || page.entries.length >= 1024) { page.partial = true; continue }
      const sender = row(caption ? item.speaker : item.sender ?? item.operator)
      const author = string(sender.user_name) ?? string(sender.name), id = string(caption ? item.sentence_id : item.message_id)
      page.entries.push({kind:caption ? 'caption' : 'chat',text,...(author && {author}),...(id && {id})})
    }
  }
  return {status:'page',page}
}
