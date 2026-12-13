import { rpcRecord } from '../rpc-data.js'
import { id, invalid, protocol, type ContextSignal } from './human.js'

/** A read-only rendering of one stored version. Binary references never carry a URL. */
export type ContextMessagePart =
  | { kind: 'text'; text: string }
  | { kind: 'link'; text: string; href: string }
  | { kind: 'image' | 'file' | 'audio' | 'video'; resourceId: string; name?: string }

export const CONTEXT_RESOURCE_LIMIT = 8 * 1024 * 1024

export function checkParts(parts: unknown, event: ContextSignal) {
  if (event.deleted || event.retained || event.kind === 'document' || !Array.isArray(parts) ||
      !parts.length || parts.length > 1024 || JSON.stringify(parts).length > 262144) invalid()
  for (const value of parts) {
    const { kind } = rpcRecord(value, undefined, protocol)
    if (kind === 'text' || kind === 'link') {
      const part = rpcRecord(value, kind === 'link' ? ['kind','text','href'] : ['kind','text'], protocol)
      if (typeof part.text !== 'string' || !part.text || part.text.length > 65536) invalid()
      if (kind === 'link') {
        const href = id(part.href)
        if (!/^https?:\/\//i.test(href) || !URL.canParse(href)) invalid()
        const url = new URL(href)
        if (url.username || url.password) invalid()
      }
    } else {
      const part = rpcRecord(value, ['kind','resourceId','name'], protocol)
      if (!['image','audio','video','file'].some(type => type === kind) ||
          !event.resources?.includes(id(part.resourceId))) invalid()
      if ('name' in part && id(part.name).length > 256) invalid()
    }
  }
}

export function checkResource(mime: unknown, data: unknown) {
  if (typeof mime !== 'string' || !/^(application\/octet-stream|image\/(png|jpeg|webp|gif)|audio\/(mpeg|ogg|wav)|video\/mp4)$/.test(mime) ||
      typeof data !== 'string' || !data.length || data.length % 4 !== 0 ||
      data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0) > CONTEXT_RESOURCE_LIMIT ||
      !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) invalid()
}
