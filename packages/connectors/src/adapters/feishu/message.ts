import { isDeepStrictEqual } from 'node:util'
import type { ConnectionApplication } from '@agentmux/core/connections'
import type { VerifiedIngressEvent } from '../../durable-ingress.js'
import { feishuCodeFence, feishuFailure, feishuIdentity, feishuObject as object, feishuTextBody } from './protocol.js'
export { FEISHU_MESSAGE_BODY_BYTES, feishuFailure, feishuIdentity, feishuTextBody } from './protocol.js'

export const FEISHU_MESSAGE_EVENT = 'im.message.receive_v1'

export type FeishuMessageEvent = {
  schema: string
  header: { app_id: string; event_id: string; event_type: string }
  event: {
    sender: { sender_type: string; sender_id?: { open_id?: string } }
    message: {
      message_id: string; chat_id: string; chat_type: string; message_type?: unknown; content?: unknown
      parent_id?: string
      mentions?: { key?: string; name?: string; id: { open_id?: string } }[]
    }
  }
}

/** Read only the original typed platform envelope. Unknown extension fields stay in the durable raw payload. */
export function readFeishuMessage(raw: string, application: ConnectionApplication): FeishuMessageEvent {
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return feishuFailure('FEISHU_EVENT_INVALID') }
  const payload = object(parsed), header = object(payload.header), event = object(payload.event)
  const sender = object(event.sender), message = object(event.message)
  if (payload.schema !== '2.0' || header.event_type !== FEISHU_MESSAGE_EVENT || header.app_id !== application.appId) feishuFailure('FEISHU_EVENT_IDENTITY_MISMATCH')
  feishuIdentity(header.event_id); feishuIdentity(message.message_id); feishuIdentity(message.chat_id)
  feishuIdentity(sender.sender_type); feishuIdentity(message.chat_type)
  if (message.parent_id !== undefined) feishuIdentity(message.parent_id)
  if (message.mentions !== undefined) {
    if (!Array.isArray(message.mentions)) feishuFailure('FEISHU_EVENT_INVALID')
    for (const mention of message.mentions) {
      const id = object(object(mention).id)
      if (id.open_id !== undefined) feishuIdentity(id.open_id)
    }
  }
  if (sender.sender_type === 'user') feishuIdentity(object(sender.sender_id).open_id)
  return parsed as FeishuMessageEvent
}

/** A shared group is a reference in the original conversation, not a new binding. */
function sharedChatBody(content: string, domain: string): string {
  const { chat_id: chatId } = object(JSON.parse(content))
  if (typeof chatId !== 'string' || !/^oc_[A-Za-z0-9_-]{1,256}$/u.test(chatId)) feishuFailure('FEISHU_CONTENT_INVALID')
  const host = domain === 'open.larksuite.com' ? 'applink.larksuite.com' : 'applink.feishu.cn'
  return `[转发的飞书群名片：${chatId}](https://${host}/client/chat/open?openChatId=${chatId})`
}

const postFields = new Map<string, readonly string[]>([
  ['text', ['tag', 'text', 'style', 'un_escape']],
  ['a', ['tag', 'text', 'href', 'style']],
  ['at', ['tag', 'user_id', 'user_name', 'style']],
  ['img', ['tag', 'image_key', 'width', 'height', 'style']],
  ['code_block', ['tag', 'text', 'language']]
])

function unreadImage(key: unknown, ordinal: number): string {
  return `[Image ${ordinal} not read; original Feishu resource ${JSON.stringify(feishuIdentity(key))}]`
}

/** Inbound post at-nodes reference mention keys, not the outbound user-id namespace. Images retain an explicit unread position. */
function postBody(content: string, mentions: FeishuMessageEvent['event']['message']['mentions'], botOpenId: string): { body: string; mentioned: boolean } {
  const parsed = object(JSON.parse(content))
  let post = parsed
  if (!Array.isArray(post.content)) {
    const locales = Object.keys(parsed)
    if (locales.length !== 1 || !['zh_cn', 'en_us', 'ja_jp'].includes(locales[0]!)) feishuFailure('FEISHU_CONTENT_INVALID')
    post = object(parsed[locales[0]!])
  }
  if (Object.keys(post).some(key => !['title', 'content', 'content_v2'].includes(key)) || post.title !== undefined && typeof post.title !== 'string' || !Array.isArray(post.content)) feishuFailure('FEISHU_CONTENT_INVALID')
  if (post.content_v2 !== undefined && !isDeepStrictEqual(post.content_v2, post.content)) feishuFailure('FEISHU_CONTENT_INVALID')
  const byKey = new Map<string, NonNullable<typeof mentions>[number]>()
  for (const mention of mentions ?? []) {
    if (typeof mention.key !== 'string') continue
    if (byKey.has(mention.key)) feishuFailure('FEISHU_CONTENT_INVALID')
    byKey.set(mention.key, mention)
  }
  let mentioned = false, imageOrdinal = 0
  const paragraphs = post.content.map(paragraph => {
    if (!Array.isArray(paragraph)) feishuFailure('FEISHU_CONTENT_INVALID')
    return paragraph.map((value, index) => {
      const node = object(value)
      const fields = typeof node.tag === 'string' && postFields.get(node.tag)
      if (!fields || Object.keys(node).some(key => !fields.includes(key)) || node.style !== undefined && (!Array.isArray(node.style) || node.style.some(style => !['bold', 'underline', 'lineThrough', 'italic'].includes(style)))) feishuFailure('FEISHU_CONTENT_INVALID')
      if (node.tag === 'code_block') {
        const { text, language = '' } = node
        if (typeof text !== 'string' || typeof language !== 'string' || /[`\u0000-\u001f\u007f\u2028\u2029]/u.test(language)) feishuFailure('FEISHU_CONTENT_INVALID')
        const fence = feishuCodeFence(text, 3)
        const block = fence + language + '\n' + text + (text.endsWith('\n') ? '' : '\n') + fence
        return (index ? '\n' : '') + block + (index + 1 < paragraph.length ? '\n' : '')
      }
      if (node.tag === 'text') {
        if (typeof node.text !== 'string' || node.un_escape !== undefined && node.un_escape !== false) feishuFailure('FEISHU_CONTENT_INVALID')
        return node.text
      }
      if (node.tag === 'a') {
        if (typeof node.text !== 'string' || typeof node.href !== 'string' || !node.href) feishuFailure('FEISHU_CONTENT_INVALID')
        return `[${node.text}](${node.href})`
      }
      if (node.tag === 'img') {
        return unreadImage(node.image_key, ++imageOrdinal)
      }
      const key = feishuIdentity(node.user_id), target = byKey.get(key)
      if (node.user_name !== undefined && typeof node.user_name !== 'string' || target?.name !== undefined && typeof target.name !== 'string') feishuFailure('FEISHU_CONTENT_INVALID')
      if (target?.id.open_id === botOpenId) mentioned = true
      return '@' + (node.user_name || target?.name || key)
    }).join('')
  })
  return { body: (post.title ? post.title + '\n' : '') + paragraphs.join('\n'), mentioned }
}

export function projectFeishuMessage(payload: FeishuMessageEvent, application: ConnectionApplication, botOpenId: string): VerifiedIngressEvent {
  const { message, sender } = payload.event
  if (sender.sender_type !== 'user' || !['group', 'p2p'].includes(message.chat_type)) feishuFailure('FEISHU_EVENT_OUTSIDE_SCOPE')
  let body = '', mentioned = false, unsupported = false
  try {
    const { message_type: type, content } = message
    if (typeof content !== 'string') unsupported = true
    else if (type === 'post') ({ body, mentioned } = postBody(content, message.mentions, botOpenId))
    else if (type === 'share_chat') body = sharedChatBody(content, application.domain)
    else if (type === 'image') {
      const image = object(JSON.parse(content))
      if (Object.keys(image).some(key => key !== 'image_key')) feishuFailure('FEISHU_CONTENT_INVALID')
      body = unreadImage(image.image_key, 1)
    } else if (type === 'merge_forward' && content.trim()) {
      // Only the outer message identifies the container. Its opaque placeholder cannot speak for the authors inside.
      body = `[Merged forward not read; original Feishu message ${JSON.stringify(message.message_id)}]`
    } else if (type === 'text') {
      body = feishuTextBody(content)
      mentioned = message.mentions?.some(mention => mention.id.open_id === botOpenId) ?? false
    } else unsupported = true
  } catch { unsupported = true }
  return {
    conversationKind: message.chat_type === 'p2p' ? 'direct' : 'group',
    eventId: payload.header.event_id, messageId: message.message_id, externalConversationId: message.chat_id,
    actor: { application: { ...application }, idType: 'open_id', userId: feishuIdentity(sender.sender_id?.open_id) },
    body, selection: mentioned ? 'mention' : 'message',
    ...(message.parent_id === undefined ? {} : { replyToMessageId: message.parent_id }),
    ...(unsupported ? { unsupportedContent: true as const } : {})
  }
}
