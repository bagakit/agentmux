import { AgentMuxError, CONTEXT_PRESENTATION_BYTES, contextTableText, type ContextMessageDetail,
  type ContextMessagePresentation, type ContextSignal } from '@agentmux/core'
import { feishuMessageParts } from './feishu-content.js'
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
  const children = new Map<string, FeishuNode>()
  for (const row of rows) {
    if (row.upper_message_id !== event.id || typeof row.message_id !== 'string' || !/^om_[\w-]+$/u.test(row.message_id)) continue
    if (children.has(row.message_id)) return
    children.set(row.message_id, row)
  }
  const title = shareBody(event)?.title
  const view: Forward = { kind:'forward', entries:[], total:children.size, ...(shareLabel(title) && {title:title.trim()}) }
  // Reserve the flag and array separators before decoding previews. Keep
  // plain display text only. Never issue reads for nested groups or resources.
  let remaining = CONTEXT_PRESENTATION_BYTES - Buffer.byteLength(JSON.stringify({ ...view, truncated:true }))
  for (const row of children.values()) {
    if (view.entries.length >= 50) break
    const child = original(row)
    if (!child || child.kind === 'other' && !child.nativeType && row.msg_type !== 'system') continue
    let text = excerpt(child)
    if (!text) continue
    if (text.length > 2048) {
      text = text.slice(0, 2047).replace(/[\ud800-\udbff]$/u, '') + '…'
      view.truncated = true
    }
    const author = child.senderName
    const entry = { text, at:child.at, ...(shareLabel(author) && author.length <= 128 && {author}) }
    remaining -= Buffer.byteLength(JSON.stringify(entry)) + 1
    if (remaining < 0) break
    view.entries.push(entry)
  }
  if (!view.entries.length) return
  if (view.entries.length < children.size) view.truncated = true
  return view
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
