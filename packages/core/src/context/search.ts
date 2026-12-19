import type { ContextRange, ContextSignal, ContextSource } from './human.js'
import type { ContextReference } from './query.js'

export type ContextSearch = {
  sources: 'all' | ContextSource[]
  text: string
  sender?: string
  senderId?: string
  range?: ContextRange
  media?: 'image' | 'file' | 'video' | 'audio' | 'link'
  limit?: number
  cursor?: { at: number; sequence: number; revision: string }
}

export type ContextSearchResult = {
  items: {
    ref: ContextReference
    at: number
    kind: ContextSignal['kind']
    senderId: string
    senderName?: string
    displayName?: string
    field: 'body' | 'link' | 'sender'
    snippet: string
    start: number
    length: number
    mediaCount: number
  }[]
  checked: number
  sourceCount: number
  next: NonNullable<ContextSearch['cursor']> | null
}
