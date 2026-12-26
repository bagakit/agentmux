import { nonblank, styled, type FeishuNode, type FeishuProjection, type FeishuStyle } from './feishu-projection.js'

export const validName = (value: unknown): value is string =>
  nonblank(value) && value.length <= 256 && !/[\x00-\x1f\x7f]/u.test(value)

export function mention(name: string) {
  return name.startsWith('@') ? name : '@' + name
}

// The same native mention can appear as @_user_N in text and as an open_id
// in a post or card <at> tag. Never derive their correspondence by position.
export function feishuMentionLabels(mentions: FeishuNode[], body?: string) {
  const keys = new Map<string, string>()
  const ids = new Map<string, string>()
  const identities = new Map<string, string>()
  const present = new Set(body?.match(/ou_[\w-]{1,61}(?![\w-])/gu))
  for (const { key, id, id_type, name } of mentions) {
    const label = validName(name) ? name.trim() : ''
    if (typeof key === 'string' && key.length <= 64 && /^@_(?:user_\d+|all)$/u.test(key))
      keys.set(key, keys.has(key) ? '' : label || (key === '@_all' ? 'all' : ''))
    if (typeof id === 'string' && /^ou_[\w-]{1,61}$/u.test(id) && (id_type === undefined || id_type === 'open_id')) {
      if (present.has(id)) ids.set(id, ids.has(id) && ids.get(id) !== label ? '' : label)
      if (key === '@_all') continue
      if (typeof key === 'string' && keys.has(key)) identities.set(key,id)
      if (present.has(id)) identities.set(id,id)
    }
  }
  return [...keys, ...ids].filter(([, name]) => name).map(([key, name]) => {
    const senderId = identities.get(key)
    return { key, name, ...(senderId && {senderId}) }
  })
}

// Both the native key and the visible label must agree. A caption may
// itself be a placeholder, but an unrelated ID must never inherit it.
export function mentionStyle(out: Pick<FeishuProjection,'identities'|'labels'>, key: string, display: string,
  style?: FeishuStyle, caption?: string): FeishuStyle {
  const id = out.identities?.get(key)
  const verified = id && !style?.marks?.includes('code') && out.labels.get(key) === display &&
    (!caption?.startsWith('@_') || out.identities?.get(caption) === id)
  return { ...style, role:'mention', ...(verified && {mentionId:id}) }
}

// Preserve literal code, URLs and ordinary @names. A placeholder is a
// mention only when this very message supplied an unambiguous name.
export function mentionRuns(value: string, labels: FeishuProjection['labels'], emit: (text: string, key?: string) => void) {
  let cursor = 0, fence = 0
  if (labels.size && value.includes('@_')) {
    for (const match of value.matchAll(/\x60+|https?:\/\/[^\s\x60]+|(?<![\w@\\])@_(?:user_\d+|all)\b/giu)) {
      const token = match[0]
      if (token.startsWith('\x60')) {
        if (!fence || fence === token.length) fence = fence ? 0 : token.length
        continue
      }
      if (fence || !token.startsWith('@_')) continue
      const label = labels.get(token)
      if (!label) continue
      if (match.index > cursor) emit(value.slice(cursor, match.index))
      emit(label, token)
      cursor = match.index + token.length
    }
  }
  if (cursor < value.length) emit(value.slice(cursor))
}

export function projectMentionText(value: string, out: FeishuProjection, style?: FeishuStyle) {
  if (out.collecting || out.probe || out.rawMentions || style?.marks?.includes('code')) return out.text(value, style)
  mentionRuns(value, out.labels, (text, key) =>
    out.text(text, key && styled(out) ? mentionStyle(out,key,text,style) : style))
}
