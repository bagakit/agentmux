import { AgentMuxError, type ContextSignal } from '@agentmux/core'
import { chatEvents, commandKey } from './automation.js'
import { record, type messagePage } from './feishu-history.js'
import { object } from './feishu-projection.js'

export const feishuEvents = [...chatEvents, 'reaction'] as const
export const openIdPattern = /^ou_[\w-]+$/u

type Row = Record<string, unknown>
type Page = ReturnType<typeof messagePage>

// Native authorship and version checks apply to inbound messages and to
// commands alike. Display names, local labels and summaries play no role.
function authored(row: Row, event: ContextSignal) {
  if (row.msg_type === 'system' || row.update_time === '0') return false
  const sender = record(row.sender)
  return sender.sender_type === 'user' && sender.id_type === 'open_id' && !sender.open_bot_id &&
    openIdPattern.test(event.senderId) && !event.deleted &&
    (row.updated === undefined || row.updated === false) && (event.updatedAt === undefined || event.updatedAt === event.at) &&
    (event.kind !== 'other' || ['sticker','share_chat','share_user','folder','merge_forward','location'].includes(String(row.msg_type)))
}

function command(event: ContextSignal, mentions: Row[], self: string) {
  const target = (id: string) => {
    const matches = mentions.filter(m => m.key === id || id === self && m.id === id)
    return matches.length === 1 && matches[0]!.id_type === 'open_id' && matches[0]!.id === self
  }
  if (event.kind === 'text') {
    const text = event.text.trimStart()
    const key = /^@_user_\d+/u.exec(text)?.[0]
    // A literal copy of the key and a real mention later in the text
    // cannot be distinguished using a placeholder table.
    if (key && target(key) && !text.includes(key, key.length)) return commandKey(text.slice(key.length))
  }
  if (event.kind !== 'post') return
  const body: unknown = JSON.parse(event.text)
  if (!object(body) || body.title || body.content_v2 || !Array.isArray(body.content)) return
  const first = body.content[0]
  if (!Array.isArray(first)) return
  const [at, next] = first
  if (at?.tag !== 'at' || typeof at.user_id !== 'string' || !target(at.user_id) ||
      next?.tag !== 'text' || typeof next.text !== 'string' || next.style && (!Array.isArray(next.style) || next.style.includes('code'))) return
  // Do not truncate a token across rich text runs.
  if (first.length > 2 && !/\s/u.test(next.text.trimStart())) return
  return commandKey(next.text)
}

export function classifyFeishuMessage(row: Row, event: ContextSignal, self: string) {
  if (!authored(row, event)) return
  const mentions = Array.isArray(row.mentions) ? row.mentions.map(record) : []
  if (event.senderId === self) {
    const key = command(event, mentions, self)
    if (key) return { key }
    return
  }
  const personal = mentions.some(m => m.id_type === 'open_id' && m.id === self)
  const broadcast = mentions.some(m => m.key === '@_all' && (m.id === '' || m.id == null || m.id === 'all'))
  return { personal, broadcast }
}

export async function classifyFeishuPage(page: Page, data: Row, self: string, automation: boolean,
  lookup: () => Promise<Row>, signal?: AbortSignal) {
  const { rows, events, result } = page.decode(data)
  if (!automation || page.window.range) return result
  const candidates = rows.map((row, i) => {
    const event = events[i]!
    if (event.at < (page.window.liveFrom ?? 0)) return
    return classifyFeishuMessage(row, event, self)
  })
  if (!candidates.some(Boolean)) return result
  const chat = await lookup().catch(error => {
    // Never turn revocation, cancellation or a profile switch into a successful page.
    if (error instanceof AgentMuxError && ['FEISHU_CONTEXT_READ_UNCONFIRMED', 'FEISHU_CONTEXT_PERMISSION_DENIED',
      'FEISHU_CONTEXT_CREDENTIAL_EXPIRED', 'FEISHU_CONTEXT_CREDENTIAL_REJECTED', 'FEISHU_CLI_READ_UNCONFIRMED'].includes(error.code)) return
    throw error
  })
  signal?.throwIfAborted()
  if (!chat || chat.chat_id !== undefined && chat.chat_id !== page.params.container_id ||
      chat.chat_status !== undefined && chat.chat_status !== 'normal' ||
      chat.chat_mode !== 'p2p' && chat.chat_mode !== 'group' && chat.chat_mode !== 'topic')
    return { ...result, automationIssue: 'Feishu chat mode unconfirmed. Check chat access and retry the original page.' }
  candidates.forEach((candidate, i) => {
    if (!candidate) return
    const event = events[i]!
    if ('key' in candidate) {
      event.automationEvent = 'command'
      event.automationKey = candidate.key
    } else event.automationEvent = chat.chat_mode === 'p2p' ? 'direct' :
      candidate.personal ? 'mention' : candidate.broadcast ? 'broadcast' : 'group'
  })
  return result
}
