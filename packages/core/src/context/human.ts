import type { ContextCapability } from './capabilities.js'
export { contextCapabilities, type ContextCapability } from './capabilities.js'
import type { ConversationPage, DirectChatPage } from './discovery.js'
import { AgentMuxError } from '../errors.js'
import { rpcRecord } from '../rpc-data.js'

/** User-account channels have no bot binding, raw credentials or caller-selected API path. */
export type ContextSource = { adapterId: string; accountId: string; channelId: string }
/** UTC epoch milliseconds. Includes from and excludes to. */
export type ContextRange = { from: number; to: number }
const kinds = ['text', 'post', 'image', 'file', 'audio', 'video', 'card', 'document', 'other'] as const
export const contextEvents = ['group', 'mention', 'direct', 'document', 'command', 'broadcast', 'document-mention', 'reaction'] as const
export const hookStatuses = ['pending','accepted','unknown','cancelled','completed','failed'] as const
export type ContextSignal = {
  id: string; kind: typeof kinds[number]; senderId: string; senderName?: string; at: number; text: string
  /** Native edit evidence even when the reported timestamps coincide. */
  edited?: true; updatedAt?: number; updatedAtUs?: number; deleted?: true; retained?: 'metadata'
  /** Native inbound candidate on a live automation check. A mention is also a group message.
   * Not a delivery receipt or proof of freshness, authorization or subscription. */
  automationEvent?: typeof contextEvents[number]
  /** Verified routing token of a native command or reaction, never user-visible message data. */
  automationKey?: string
  parentId?: string; threadId?: string; mentions?: string[]; resources?: string[]
  /** Personal full-text display only. Native placeholders are never identities or automation evidence. */
  mentionLabels?: { key: string; name: string; senderId?: string }[]
  /** Adapter discriminator for personal display of an otherwise untyped original. */
  nativeType?: string
}
export type ContextSenderProfile = {
  senderId: string
  name?: string
  alternateName?: string
  jobTitle?: string
  avatarDataUrl?: string
}
export type UserContextChannel = {
  adapterId: string
  readonly capabilities?: readonly ContextCapability[]
  /** Only opted-in adapters receive the structured projection request. */
  structuredParts?: true
  /** Decode stored content without making a network request. */
  messageParts?(event: ContextSignal, rich?: boolean | 'styled' | 'structured'): import('./message-content.js').ContextMessagePart[] | undefined
  /** Read-only layout for the exact visible parts. This method does not access the network. */
  messagePresentation?(event: ContextSignal, parts: readonly import('./message-content.js').ContextMessagePart[]):
    import('./message-presentation.js').ContextMessagePresentation | undefined
  /** Only selected originals on a manually collected personal full-text page can be supplemented. */
  needsMessageDetails?(event: ContextSignal): boolean
  messageDetails?(source: ContextSource, events: readonly ContextSignal[], assertCurrent: () => Promise<void>, signal: AbortSignal):
    Promise<import('./message-presentation.js').ContextMessageDetail[]>
  resourceKeys?(original: Pick<ContextSignal, 'kind' | 'text' | 'mentionLabels'>): readonly string[] | undefined
  /** Pull original bytes in chunks up to CONTEXT_RESOURCE_CHUNK_LIMIT. Release on abort or return.
   * If the provider needs a temporary file, respect the supplied staging budget. */
  streamResource?(source: ContextSource, event: ContextSignal, resourceId: string, assertCurrent: () => Promise<void>, signal: AbortSignal, staging?: { maxBytes: number; purpose?: 'media-archive' }): AsyncIterable<Uint8Array>
  resource?(source: ContextSource, event: ContextSignal, resourceId: string, assertCurrent: () => Promise<void>, signal?: AbortSignal): Promise<Uint8Array>
  readonly automationEvents?: readonly NonNullable<ContextSignal['automationEvent']>[]
  /** Account-scoped discovery, separately authorized. Only verified native originals qualify. */
  discoverAutomation?(accountId: string, events: readonly ('command' | 'direct')[], since: number,
    cursor: string | null, assertCurrent: () => Promise<void>, signal?: AbortSignal):
    Promise<{ items: { source: ContextSource; event: ContextSignal }[]; cursor: string | null; more: boolean }>
  /** Only the signed-in person's native actions on the specified originals. No snapshot inference. */
  reactionEvents?(source: ContextSource, messageIds: readonly string[], cursor: string | null,
    assertCurrent: () => Promise<void>, signal?: AbortSignal):
    Promise<{events: ContextSignal[]; cursor: string | null; more: boolean; automationWarning?: string}>
  /** Optional local display hint for messages from this exact account. No lookup or cross-account identity. */
  selfSenderId?(accountId: string): string | undefined
  /** Pure identity for local archive comparison and matching a proposed, independently verified background source.
   * Never maps grants, cursors, credentials or actions between connectors. */
  nativeAccount?(accountId: string): { namespace: string; accountId: string } | undefined
  /** Pure native scope for an existing conversation's wake-up hint. No data or credentials
   * are transferred. A match can only advance an already authorized personal check. */
  activityScope?(accountId: string): string | undefined
  /** Pure suggestion for a separately verified background source on the same native account and conversation.
   * A suggestion never grants access or transfers data. */
  backgroundSource?(source: ContextSource): ContextSource | undefined
  /** Optional local thumbnail for the exact user conversation. Return static raster data only, never a URL to fetch. */
  conversationAvatar?(source: ContextSource, assertCurrent: () => Promise<void>, signal: AbortSignal): Promise<string | undefined>
  /** Read display hints from the same verified conversation. Manual and scheduled personal pages
   * may use this instead of conversationAvatar. Missing fields never invalidate prior observations.
   * Return static local raster data only and omit image requests when the cached image is fresh. */
  conversationProfile?(source: ContextSource, assertCurrent: () => Promise<void>, signal: AbortSignal, options?: { skipAvatar: true }):
    Promise<{ displayName?: string; avatarDataUrl?: string } | undefined>
  /** Optional batch observation of original message authors on this account. Scheduled
   * full-message collection may use this to cache avatars for current and saved authors.
   * For a manual profile refresh, omit image requests for senders with fresh cached avatars.
   * Names are display hints. Images must be static local raster data, never remote URLs.
   * avatarUnavailable marks an interrupted thumbnail read for the Host retry queue only. */
  senderProfiles?(source: ContextSource, senderIds: readonly string[], assertCurrent: () => Promise<void>, signal: AbortSignal,
    options?: { skipAvatarFor: readonly string[] }):
    Promise<(ContextSenderProfile & { avatarUnavailable?: true })[]>
  /** This channel can include reactions with a personal page without fetching each message. */
  inlineReactions?: true
  /** Optional, batched read of reactions on original personal messages. Recheck account and authority
   * before each native read. Return only confirmed observations, including any verified removals. */
  messageReactions?(source: ContextSource, messageIds: readonly string[], assertCurrent: () => Promise<void>, signal: AbortSignal, authors?: ReadonlyMap<string,string>):
    Promise<import('./reactions.js').ContextMessageReactions[]>
  /** Local account metadata only. No credentials or network requests. */
  accounts?(signal?: AbortSignal): Promise<{ adapterId: string; accountIds: string[]; unconfirmed?: number; custom: boolean; hasDefault: boolean }>
  /** Verify the original user without accessing a conversation. Return the exact connector account ID. */
  account(signal?: AbortSignal, accountId?: string): Promise<string>
  /** Verify this account and recheck authority before reading one native page of at most 50
   * conversations. Even an empty page may have a continuation. Discovery grants no access. */
  discover?(accountId: string, after: string | undefined, assertCurrent: () => Promise<void>, signal?: AbortSignal): Promise<ConversationPage>
  /** Submit an explicit keyword to this account's platform for joined groups only. Preserve native rank. */
  searchGroups?(accountId: string, query: string, after: string | undefined, assertCurrent: () => Promise<void>, signal?: AbortSignal): Promise<ConversationPage>
  /** Find existing direct conversations by peer. A truncated result must be narrowed by the user. */
  searchDirect?(accountId: string, query: string, assertCurrent: () => Promise<void>, signal?: AbortSignal):
    Promise<DirectChatPage>
  /** Build a durable first-page cursor, or reopen the same unfinished window without its page token. No I/O. */
  openWindow?(source: ContextSource, cursor: string | null, range?: ContextRange): string
  /** Freeze an initial live window from this inclusive UTC millisecond. Unlike a backfill,
   * its exhausted cursor advances into the next live window. No I/O. */
  openLiveWindow?(source: ContextSource, from: number): string
  /** Recheck the original authority immediately before each channel read. Only live checks may
   * request native classification. An unconfirmed lookup leaves history usable, with a safe issue.
   * preferLatest hints that an automatic personal check prefers recent changes. Respect any
   * frozen continuation and original time bounds. It grants no new access or background work. */
  collect(source: ContextSource, cursor: string | null, assertCurrent: () => Promise<void>, signal?: AbortSignal,
    options?: { automation: boolean; preferLatest?: true; reactions?: true; commentId?: string; automationEvents?: readonly NonNullable<ContextSignal['automationEvent']>[] }): Promise<{ events: ContextSignal[]; cursor: string; more: boolean;
      automationIssue?: string; automationWarning?: string; reactions?: import('./reactions.js').ContextMessageReactions[] }>
  /** Check at most 20 saved personal originals for newly established native topics.
   * Missing results convey no change. Never infer a topic from a reply or root reference. */
  recheckTopics?(source: ContextSource, originals: readonly Pick<ContextSignal,'id' | 'at' | 'senderId'>[],
    assertCurrent: () => Promise<void>, signal: AbortSignal): Promise<{ id: string; threadId: string }[]>
  /** Read one personal topic page from a current saved message on this exact source.
   * Manual and scheduled reads have independent cursors. Neither grants delivery to a Mote. */
  collectTopic?(source: ContextSource, anchor: { id: string; threadId: string }, cursor: string | null,
    assertCurrent: () => Promise<void>, signal?: AbortSignal, options?: { reactions?: true }):
    Promise<{ events: ContextSignal[]; cursor: string; more: boolean; reactions?: import('./reactions.js').ContextMessageReactions[] }>
  /** Authenticate the source account first. Await assertCurrent exactly once just before the external write.
   * Rejection prohibits the write. Never retry after admission. Verify the destination, sender and receipt. */
  send?(source: ContextSource, input: { operationId: string; text: string }, assertCurrent: () => Promise<void>, signal?: AbortSignal): Promise<{ messageId: string }>
}

export type Code = 'CONTROL_PROTOCOL_ERROR' | 'INVALID_CONTROL_REQUEST'
export const protocol = 'CONTROL_PROTOCOL_ERROR'
export function invalid(code: Code = protocol): never { throw new AgentMuxError('Expected exact User Context identities, bounds and receipt.', code) }
export function id(v: unknown, code: Code = protocol): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 4096 || /[\0-\x1f\x7f]/u.test(v)) invalid(code)
  return v
}
export function checkMessageKind(value: unknown) {
  if (!kinds.includes(value as ContextSignal['kind'])) invalid()
}
export function integer(v: unknown, code: Code = protocol, min = 0): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) invalid(code)
  return v
}
export function parseContextSource(value: unknown, code: Code = protocol): ContextSource {
  const p = rpcRecord(value, ['adapterId','accountId','channelId'], code)
  return { adapterId: id(p.adapterId, code), accountId: id(p.accountId, code), channelId: id(p.channelId, code) }
}
export function parseContextRange(value: unknown, code: Code = protocol): ContextRange {
  const p = rpcRecord(value, ['from', 'to'], code)
  const from = integer(p.from, code), to = integer(p.to, code)
  if (to <= from) invalid(code)
  return { from, to }
}
export const sameSource = (a: ContextSource, b: ContextSource) => a.adapterId === b.adapterId && a.channelId === b.channelId && a.accountId === b.accountId
export function validAutomationKey(event: 'command' | 'reaction', key: string) {
  return event === 'command' ? /^!(?:[A-Za-z][A-Za-z0-9_-]{0,31})?$/u.test(key) :
    key.length <= 64 && !/\s/u.test(key)
}

export function parseContextSignal(value: unknown): ContextSignal {
  const p = rpcRecord(value, ['id','kind','senderId','senderName','at','text','updatedAt','updatedAtUs','edited','deleted','retained','parentId','threadId','mentions','mentionLabels','nativeType','resources','automationEvent','automationKey'], protocol)
  checkMessageKind(p.kind)
  if (typeof p.text !== 'string' || p.text.length > 65536) invalid()
  if ('nativeType' in p && (p.kind !== 'other' || p.deleted || p.retained || typeof p.nativeType !== 'string' ||
      !/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u.test(p.nativeType))) invalid()
  id(p.id); id(p.senderId); integer(p.at)
  if ('senderName' in p && (id(p.senderName).length > 256 || p.deleted || p.retained || p.kind === 'document')) invalid()
  if ('edited' in p && p.edited !== true) invalid()
  if ('updatedAt' in p) integer(p.updatedAt)
  if ('updatedAtUs' in p && Math.floor(integer(p.updatedAtUs) / 1000) !== p.updatedAt) invalid()
  if ('deleted' in p && p.deleted !== true || 'retained' in p && p.retained !== 'metadata') invalid()
  if ('automationEvent' in p && (p.edited || p.deleted || p.retained || 'updatedAtUs' in p ||
    'updatedAt' in p && p.updatedAt !== p.at ||
    !contextEvents.some(event => event === p.automationEvent) ||
    (p.kind === 'document') !== (p.automationEvent === 'document' || p.automationEvent === 'document-mention'))) invalid()
  if (p.automationEvent === 'command' || p.automationEvent === 'reaction') {
    if (!validAutomationKey(p.automationEvent, id(p.automationKey))) invalid()
    if (p.automationEvent === 'reaction' && (!p.parentId || p.kind !== 'other' || p.text !== '')) invalid()
  } else if ('automationKey' in p) invalid()
  if ((p.deleted || p.retained || p.kind === 'document') && (p.text !== '' || 'resources' in p || 'mentions' in p)) invalid()
  for (const field of ['parentId','threadId']) if (field in p) id(p[field])
  for (const list of [p.mentions,p.resources]) if (list !== undefined) {
    if (!Array.isArray(list) || list.length > 256) invalid()
    for (const item of list) id(item)
  }
  if ('mentionLabels' in p) {
    const labels = p.mentionLabels
    if (!Array.isArray(p.mentions) || !Array.isArray(labels) || !labels.length ||
        labels.length > 256 || JSON.stringify(labels).length > 16384) invalid()
    const keys = new Set<string>()
    for (const item of labels) {
      const label = rpcRecord(item, ['key','name','senderId'], protocol)
      const { key, name } = label
      if ('senderId' in label && !p.mentions.includes(id(label.senderId))) invalid()
      const token = id(key)
      if (token.length > 64 || keys.has(token) || id(name).length > 256) invalid()
      keys.add(token)
    }
  }
  if (JSON.stringify(p).length > 131072) invalid()
  return p as ContextSignal
}

/** Validate a wire event after stripping personal adapter hints at the owner. */
export function parsePublicContextSignal(value: unknown) {
  const event = parseContextSignal(value)
  if ('nativeType' in event || 'mentionLabels' in event || 'automationKey' in event) invalid()
  return event
}

/** Both personal and subscribed previews use the same bounded, strictly advancing cursor. */
export function checkContextPreviews(events: unknown, next: unknown, after: number | undefined, limit = 10,
  range?: ContextRange, recent?: { bodies?: true; order?: 'sent'; beforeAt?: number }
): asserts events is (ContextSignal & { sequence: number; truncated: boolean })[] {
  if (!Array.isArray(events) || events.length > limit) invalid()
  let last = after
  let lastAt = recent?.beforeAt
  const sent = recent?.order === 'sent' ? new Set(after === undefined ? [] : [after]) : undefined
  for (const row of events) {
    const { sequence, truncated, ...event } = rpcRecord(row, undefined, protocol)
    const signal = parsePublicContextSignal(event)
    const position = integer(sequence, protocol, 1)
    if (typeof truncated !== 'boolean' || ((!recent?.bodies || truncated) && signal.text.length > 240)) invalid()
    if (sent) {
      if (sent.has(position) || lastAt !== undefined && (signal.at > lastAt || signal.at === lastAt && position >= last!)) invalid()
      sent.add(position)
      lastAt = signal.at
    } else if (last !== undefined && (recent ? position >= last : position <= last)) invalid()
    if (range && (signal.at < range.from || signal.at >= range.to)) invalid()
    if ((signal.deleted || signal.retained) && truncated) invalid()
    last = position
  }
  if (next !== null && (!events.length || next !== last)) invalid()
}
