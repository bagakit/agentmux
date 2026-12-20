import type { ContextMessagePresentation, ContextSignal } from '@agentmux/core'
import { nonblank, object, type FeishuNode } from './feishu-projection.js'

export const shareLabels = new Map([
  ['share_chat','Shared group'], ['share_user','Shared contact'], ['merge_forward','Forwarded messages']
])

export function shareBody(event: ContextSignal) {
  if (event.kind !== 'other' || event.retained || event.deleted || !event.text ||
    !shareLabels.has(event.nativeType ?? '')) return
  try {
    const body: unknown = JSON.parse(event.text)
    if (object(body)) return body
  } catch { /* An opaque original provides neither a preview nor an ID to read. */ }
}

// A native ID or another encoded object is not a visible name or description.
function visible(value: unknown): value is string {
  if (!nonblank(value) || /^o[ucm]_[\w-]+$/u.test(value.trim()) ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value)) return false
  if (/^[\[{]/u.test(value.trim())) {
    try { JSON.parse(value); return false } catch { /* A name may start with a bracketed label. */ }
  }
  return true
}
export function shareLabel(value: unknown): value is string {
  return visible(value) && value.length <= 256 && !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(value)
}

export function sharePresentation(type: string, body: FeishuNode): (Exclude<ContextMessagePresentation,{kind:'card'}> &
  {title:string}) | undefined {
  const fallback = shareLabels.get(type)
  if (!fallback) return
  if (type === 'merge_forward') {
    const title = [body.title, body.text, body.content].find(shareLabel)?.trim() ?? fallback
    return { kind:'forward', title, entries:[] }
  }
  const group = type === 'share_chat'
  const title = [group ? body.chat_name : body.user_name, body.name, body.title].find(shareLabel)?.trim()
  const description = [body.description, body.text, body.content].find(item =>
    visible(item) && item.trim() !== title && item.length <= 1024)
  return { kind:group ? 'chat' : 'contact', title:title ?? fallback,
    ...(typeof description === 'string' && { description:description.trim() }) }
}
