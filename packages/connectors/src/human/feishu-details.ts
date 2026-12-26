import { AgentMuxError, CONTEXT_PRESENTATION_BYTES, contextTableText, type ContextMessageDetail,
  type ContextMessagePresentation, type ContextSignal } from '@agentmux/core'
import { feishuMessageParts, feishuMessagePresentation } from './feishu-content.js'
import { projectFeishuMessage } from './feishu-history.js'
import { object, type FeishuNode } from './feishu-projection.js'
import { shareBody, shareLabel, sharePresentation } from './feishu-shares.js'

type Forward = Extract<ContextMessagePresentation, { kind:'forward' }>
type Target = { event: ContextSignal; chatId?: string }
type Read = (target: Target) => Promise<FeishuNode>

function target(event: ContextSignal): Target | undefined {
  if (!/^om_[\w-]+$/u.test(event.id)) return
  const body = shareBody(event)
  if (!body) return
  if (event.nativeType === 'merge_forward') return { event }
  if (event.nativeType === 'share_chat' && typeof body.chat_id === 'string' && /^oc_[\w-]+$/u.test(body.chat_id) &&
    ![body.chat_name, body.name, body.title].some(shareLabel)) return { event, chatId:body.chat_id }
}
export function needsFeishuDetails(event: ContextSignal) {
  return !!target(event)
}

function sharedGroup(event: ContextSignal, chatId: string, chat: FeishuNode): ContextMessagePresentation | undefined {
  if (chat.chat_id !== undefined && chat.chat_id !== chatId || !shareLabel(chat.name) ||
    chat.chat_mode !== undefined && chat.chat_mode !== 'group' && chat.chat_mode !== 'topic') return
  // Do not project the newly fetched group's description, membership or avatar.
  return sharePresentation('share_chat', { ...shareBody(event), chat_name:chat.name })
}

function original(row: FeishuNode) {
  if (row.deleted || typeof row.create_time !== 'string' || !/^\d+$/u.test(row.create_time)) return
  const at = Number(row.create_time)
  if (!Number.isSafeInteger(at) || at > 8_640_000_000_000_000) return
  try { return projectFeishuMessage(row, at) }
  catch { /* Unusable child metadata must not invalidate its visible siblings. */ }
}

function excerpt(child: ContextSignal) {
  // The linear projection preserves separators between adjacent columns.
  const parts = feishuMessageParts(child, 'styled')
  const text = parts?.map(part => {
    if ('text' in part) return part.text
    if (part.kind === 'table') return contextTableText(part)
    if (part.kind === 'columns') return ''
    return part.name || '[' + part.kind + ']'
  }).join('') ?? (child.kind === 'text' ? child.text : '')
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/gu, ' ').trim()
}

type Entry = Forward['entries'][number]
type Remaining = { count:number; bytes:number }
const bytes = (value:unknown) => Buffer.byteLength(JSON.stringify(value))

function richEntry(child: ContextSignal, clipped: boolean) {
  const parts = feishuMessageParts(child, 'structured')
  if (!parts) return child.kind === 'text' && clipped
    ? {parts:[{kind:'text' as const, text:child.text, format:'literal' as const}]} : undefined
  // The supplemental GET grants no resource handles. Keep each slot in
  // place so column, disclosure and action indices still match the card.
  const visible = parts.map(part => {
    if (part.kind === 'text' && part.style?.mentionId) {
      const {mentionId:_, ...style} = part.style
      return {...part,style}
    }
    if (!('resourceId' in part)) return part
    const type = {image:'Image',file:'File',video:'Video',audio:'Audio'}[part.kind]
    const text = type + ' not saved' + (part.name && part.name !== part.resourceId ? ' · ' + part.name : '')
    return {kind:'text' as const, text, format:'literal' as const, style:{role:'note' as const}}
  })
  const card = feishuMessagePresentation(child, parts)
  return {parts:visible, ...(card?.kind === 'card' && {card})}
}

// Reserve direct summaries before spending the remaining budget on any
// structured entry. Embedded groups share the outer byte and count limits.
function group(parent: ContextSignal, rows: FeishuNode[], budget: Remaining, depth: number, partial = false): Forward | undefined {
  const children = rows.filter(row => row.upper_message_id === parent.id)
  const title = shareBody(parent)?.title
  const view: Forward = {kind:'forward',entries:[], ...(!partial && {total:children.length}),
    ...(shareLabel(title) && {title:title.trim()}), ...(partial && {truncated:true})}
  const local = {...budget, bytes:budget.bytes - bytes({...view,truncated:true})}
  const indices = new Map<string, number>()
  const saved: {child: ContextSignal; clipped:boolean}[] = []
  for (const row of children) {
    if (!local.count) break
    const child = original(row)
    if (!child || child.kind === 'other' && !child.nativeType && row.msg_type !== 'system') continue
    let text = excerpt(child)
    if (!text) continue
    const clipped = text.length > 2048
    if (clipped) text = text.slice(0, 2047).replace(/[\ud800-\udbff]$/u, '') + '…'
    const author = child.senderName
    const entry: Entry = {text,at:child.at,...(shareLabel(author) && author.length <= 128 && {author}),
      ...(child.parentId && {replyTo:indices.get(child.parentId) ?? null})}
    const size = bytes(entry) + 1
    if (size > local.bytes) break
    local.bytes -= size
    local.count--
    indices.set(child.id, view.entries.length)
    view.entries.push(entry)
    saved.push({child,clipped})
  }
  if (!saved.length) return
  if (saved.length < children.length) view.truncated = true
  for (const [i,{child,clipped}] of saved.entries()) {
    const entry = view.entries[i]!
    if (child.nativeType === 'merge_forward') {
      const field = bytes({forward:{}}) - 2
      const nested = {...local, bytes:local.bytes-field}
      const forward = depth < 3 && nested.count && group(child,rows,nested,depth+1)
      if (forward) {
        entry.forward = forward
        Object.assign(local,nested)
        continue
      }
    } else {
      const extra = richEntry(child,clipped)
      if (!extra && !clipped) continue
      if (extra && bytes(extra) <= local.bytes) {
        local.bytes -= bytes(extra)
        Object.assign(entry,extra)
        continue
      }
    }
    view.truncated = true
    const flag = bytes({truncated:true})
    if (local.bytes >= flag) {
      entry.truncated = true
      local.bytes -= flag
    }
  }
  Object.assign(budget,local)
  return view
}

// GET message returns one root and its native children. Neither adjacency,
// parent_id (replies), nor a body-supplied list proves a forward relationship.
function forward(event: ContextSignal, channelId: string, data: FeishuNode): Forward | undefined {
  if (!Array.isArray(data.items) || data.items.length > 101) return
  const rows = data.items.filter(object)
  const roots = rows.filter(row => row.message_id === event.id)
  if (roots.length !== 1 || roots[0]!.chat_id !== channelId || roots[0]!.upper_message_id) return
  const root = original(roots[0]!)
  if (!root || root.nativeType !== 'merge_forward' || root.at !== event.at || root.senderId !== event.senderId ||
    root.edited !== event.edited || (root.updatedAt ?? root.at) !== (event.updatedAt ?? event.at)) return
  const seen = new Set<string>()
  const accepted: FeishuNode[] = []
  for (const row of rows) {
    if (typeof row.message_id !== 'string' || !/^om_[\w-]+$/u.test(row.message_id)) continue
    if (seen.has(row.message_id)) return
    seen.add(row.message_id)
    accepted.push(row)
  }
  return group(event,accepted,{count:50,bytes:CONTEXT_PRESENTATION_BYTES},1,data.has_more === true)
}

export async function feishuMessageDetails(channelId: string, events: readonly ContextSignal[], open: () => Promise<Read>,
  current: () => Promise<void>, signal: AbortSignal): Promise<ContextMessageDetail[]> {
  signal.throwIfAborted()
  if (events.length > 50) return []
  const requests = new Map<string, Target[]>()
  const ids = new Set<string>()
  for (const event of events) {
    const item = target({ ...event })
    if (!item) continue
    if (ids.has(event.id)) return []
    ids.add(event.id)
    const key = item.chatId ?? event.id
    const group = requests.get(key) ?? []
    group.push(item)
    requests.set(key, group)
  }
  if (!requests.size) return []
  await current()
  signal.throwIfAborted()
  const read = await open()
  const groups = [...requests.values()]
  const result: ContextMessageDetail[] = []
  // Pin a single authenticated source and bound both OS processes and GETs.
  // Settle each wave, discard on revocation and isolate a missing share.
  for (let start = 0; start < groups.length; start += 3) {
    const batch = groups.slice(start, start + 3)
    const replies = await Promise.allSettled(batch.map(group => read(group[0]!)))
    signal.throwIfAborted()
    await current()
    signal.throwIfAborted()
    for (const [index, reply] of replies.entries()) {
      if (reply.status === 'rejected') {
        if (reply.reason instanceof AgentMuxError && (reply.reason.code === 'FEISHU_CLI_READ_UNCONFIRMED' ||
          reply.reason.code === 'FEISHU_CONTEXT_READ_UNCONFIRMED')) continue
        throw reply.reason
      }
      for (const { event, chatId } of batch[index]!) {
        const presentation = chatId ? sharedGroup(event, chatId, reply.value) : forward(event, channelId, reply.value)
        if (presentation) result.push({ messageId:event.id, presentation })
      }
    }
  }
  return result
}
