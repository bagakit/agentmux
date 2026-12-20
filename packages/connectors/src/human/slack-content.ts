import type { ContextMessagePart, ContextSignal } from '@agentmux/core'
import { readMessageResource, resourceUnavailable } from './message-resource.js'

const fileId = /^F[A-Z0-9]+$/u
const entities = (value: string) => value.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')

/** Keep file names readable to plain-text clients. Only the original resource list authorizes downloads. */
export function slackFileLabel(file: Record<string, unknown>, id: string) {
  const name = typeof file.name === 'string' ? file.name : file.title
  if (typeof name !== 'string') return ''
  const label = name.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()
  return label && label.length <= 256 ? '[' + id + '] ' + label : ''
}

function fileKind(name: string) {
  if (/\.(png|jpe?g|gif|webp)$/iu.test(name)) return 'image'
  if (/\.(ogg|mp3|wav)$/iu.test(name)) return 'audio'
  return /\.mp4$/iu.test(name) ? 'video' : 'file'
}

export function slackMessageParts(event: ContextSignal, rich: boolean | 'styled' | 'structured' = true): ContextMessagePart[] | undefined {
  if (event.deleted || event.retained) return
  const names = new Map<string,string>()
  let body = event.text
  const files = event.resources?.filter(id => fileId.test(id)) ?? []
  for (const id of files.slice().reverse()) {
    const start = body.lastIndexOf('\n') + 1
    const prefix = '[' + id + '] '
    if (!body.startsWith(prefix,start)) continue
    const name = body.slice(start + prefix.length)
    if (!name.trim() || name.length > 256 || /[\p{Cc}]/u.test(name)) continue
    names.set(id,name)
    body = body.slice(0,Math.max(0,start - 1))
  }
  // A file-only fallback can repeat the exact filename. Keep other captions
  // intact and collapse duplicate file IDs even in previously saved messages.
  const distinct = new Set(files)
  if (distinct.size === 1 && body === names.get(files[0]!)) body = ''
  const parts: ContextMessagePart[] = []
  let offset = 0, fence = 0
  const styled = rich === 'styled' || rich === 'structured'
  function append(text: string, mention = false) {
    const last = parts.at(-1)
    if (mention && styled) parts.push({kind:'text', text, style:{role:'mention'}})
    else if (last?.kind === 'text' && !last.style) last.text += text
    else parts.push({kind:'text', text})
  }
  // Tokenize before decoding escaped examples. Preserve code, file captions
  // and link labels. This is display only, never a source of inbound events.
  const token = /\x60+|<(https?:\/\/[^\s|<>]{1,4096})(?:\|([^<>\n]*))?>|<([@!][^<>\n]{1,512})>/giu
  for (const match of body.matchAll(token)) {
    if (match[0].startsWith('\x60')) {
      if (!fence || fence === match[0].length) fence = fence ? 0 : match[0].length
      continue
    }
    if (match[1]) {
      const href = entities(match[1])
      const url = URL.parse(href)
      if (!url || url.username || url.password || /[\p{Cc}]/u.test(href)) continue
      if (match.index > offset) append(entities(body.slice(offset,match.index)))
      parts.push({kind:'link',href,text:match[2] ? entities(match[2]) : href})
    } else {
      if (fence) continue
      const ref = /^(?:@([UW][A-Z0-9]+)(?:\|([^|\p{Cc}]{1,256}))?|!(here|channel|everyone))$/u.exec(match[3]!)
      if (!ref) continue
      const name = entities(ref[2]?.trim() || ref[1] || ref[3]!)
      if (match.index > offset) append(entities(body.slice(offset,match.index)))
      append(name.startsWith('@') ? name : '@' + name, true)
    }
    offset = match.index + match[0].length
  }
  if (!parts.length && !files.length && !/&(lt|gt|amp);/u.test(body)) return
  if (offset < body.length) append(entities(body.slice(offset)))
  for (const resourceId of distinct) {
    const name = names.get(resourceId)
    parts.push({kind:fileKind(name ?? ''), resourceId, ...(name && {name})})
  }
  if (parts.length && parts.length <= 1024 && JSON.stringify(parts).length <= 262144) return parts
  if (styled) return slackMessageParts(event, false)
}

export function checkSlackResource(event: ContextSignal, id: string) {
  if (event.deleted || event.retained || !fileId.test(id) || !event.resources?.includes(id)) resourceUnavailable()
}

/** Only a private file path confirmed by Slack for this exact team and file can receive the bearer token. */
export async function downloadSlackFile(file: Record<string, unknown>, team: string, id: string,
  token: string, current: () => Promise<void>, signal?: AbortSignal) {
  const address = file.url_private_download ?? file.url_private
  const url = typeof address === 'string' && URL.parse(address)
  const prefix = '/files-pri/' + team + '-' + id + '/'
  if (file.id !== id || file.is_external || file.team_id !== undefined && file.team_id !== team ||
      !url || url.origin !== 'https://files.slack.com' || url.username || url.password ||
      !url.pathname.startsWith(prefix) || !/^(?:download\/)?[^/]+$/u.test(url.pathname.slice(prefix.length)) ||
      /%(?:2f|5c)/iu.test(url.pathname)) return resourceUnavailable()
  await current()
  const timeout = AbortSignal.timeout(30_000)
  try {
    const response = await fetch('https://files.slack.com' + url.pathname, {
      redirect:'error', headers:{authorization:'Bearer ' + token}, signal:signal ? AbortSignal.any([signal,timeout]) : timeout
    })
    return await readMessageResource(response)
  } catch { return resourceUnavailable() }
}
