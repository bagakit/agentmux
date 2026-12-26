import { checkMediaRequest, checkMediaStatus, type MediaArchiveRequest, type MediaArchiveStatus } from './media-archive.js'
import { checkChunk, checkPull, type ResourcePull, type ResourceReceipt } from './resource-transfer.js'
import { CONTEXT_PRESENTATION_PAGE_BYTES, parseContextMessagePresentation, type ContextMessagePresentation } from './message-presentation.js'
import { checkReactionPage, type ContextMessageReactions } from './reactions.js'
import { contextCachedProfileIds, contextCapabilitiesForReader, hasContextAuthor } from './capabilities.js'
import { checkParts, checkResource, isDetailedHistory, isStyledHistory, type ContextHistoryFormat, type ContextMessagePart } from './message-content.js'
import { parseAround, parseAroundResult, parseQuery, parseQueryResult,
  type ContextQuery, type ContextQueryResult, type ContextAround, type ContextAroundResult } from './query.js'
import { parseSearch, parseSearchResult, searchVersion, type ContextSearch, type ContextSearchResult } from './search.js'
import { discoveryLimits, isConversationName, type ConversationPage } from './discovery.js'
import { parseAmuxObjectLink } from '../sharing.js'
import { rpcRecord } from '../rpc-data.js'
import { contextCapabilities, contextEvents, hookStatuses, checkContextPreviews, id, integer, invalid, parseContextSource, parsePublicContextSignal,
  parseContextRange, protocol, sameSource, type Code, type ContextCapability, type ContextRange, type ContextSenderProfile, type ContextSignal, type ContextSource } from './human.js'

type SentPosition = { at: number; sequence: number }
type Presentation = true | 'expanded' | 'identified'

/** Observation of the original Host's automatic checks. Dates are Unix milliseconds.
 * A pending manual date window is independent of this progress. */
export type HumanCheckStatus = {
  nextAt?: number
  startedAt?: number
  lastSuccessAt?: number
  issue?: string
  more?: boolean
  received?: number
  written?: number
}

/** Local personal archive. Its collection and retention do not confer a Mote grant. */
export type HumanSource = {
  source: ContextSource
  /** Private label for the local user. Only source identifies the conversation. */
  displayName?: string
  /** Match senderId only within this source when rendering locally. Never an authentication claim. */
  selfSenderId?: string
  /** Explicit personal import for a verified saved topic. No network access on read. */
  canCollectTopic?: true
  /** Only advertised to readers requesting rich source descriptions. */
  canReadRichHistory?: ContextHistoryFormat
  canPreviewImages?: true
  /** A separate connector to check for this conversation. No account, grant or collection is implied. */
  backgroundSource?: ContextSource
  /** Opaque equality token for this source's label, policy and page, never a credential or a platform cursor. */
  revision: string
  enabled: boolean
  continuous?: boolean
  retention: 'full' | 'metadata'
  /** Inclusive event times of current saved records. Null means empty, absent means unknown. */
  savedSpan?: { earliestAt: number; latestAt: number } | null
  collectedAt: number | null
  more: boolean
  issue: string | null
  coverage: 'unknown' | 'partial'
  /** With partial coverage this is the pending backfill, otherwise the last finished backfill. */
  range: ContextRange | null
}
type Preview = ContextSignal & { sequence: number; truncated: boolean }
/** Evidence for one current saved version. The time belongs to the batch, not to submission or completion. */
type RecordedHook = {
  receiptId: number; subscriptionId: string; at: number
  event: typeof contextEvents[number]; status: typeof hookStatuses[number]
}
type ContextAccount = Pick<ContextSource, 'adapterId' | 'accountId'>
type SourceMutation = { source: ContextSource; expectedRevision?: string }
type SourcePolicy = Pick<HumanSource, 'enabled' | 'retention'>
type PersonalAddress = { source: ContextSource; message?: { sequence: number; id: string } }
type PersonalLink = { url: string }
export type HumanSourceParamsMap = {
  'context.media-archive': MediaArchiveRequest
  'context.link': PersonalAddress
  'context.resolve-link': PersonalLink
  'context.search': ContextSearch
  'context.query': ContextQuery
  'context.around': ContextAround
  'context.discover': ContextAccount & (
    { after?: string; groupQuery?: string; directQuery?: never } |
    { directQuery: string; after?: never; groupQuery?: never }
  )
  'context.accounts': { adapterId: string }
  'context.account': { adapterId: string; accountId?: string }
  'context.connectors': { acceptCapabilities?: string[] }
  'context.sources': ({ after?: ContextSource; source?: never } | { source: ContextSource; after?: never }) & { acceptCapabilities?: string[]; includeCapabilities?: true; includeCheckStatus?: true; previews?: true; order?: 'sent'; rich?: ContextHistoryFormat }
  'context.source': SourceMutation & SourcePolicy & { displayName?: string; createOnly?: true; initialHistory?: 'all'; continuous?: boolean; expectedPolicy?: SourcePolicy; cancelRange?: ContextRange }
  'context.background-source': { source: ContextSource; expectedRevision: string }
  'context.collect': SourceMutation & { range?: ContextRange; restartWindow?: true; topic?: { anchor: number; restart?: true } }
  /** Use newer:true with a sent-order anchor to request both cursors. Keep
   * the anchor only when following newer. Older pages use after and beforeAt. */
  'context.history': { source: ContextSource; recent?: true; bodies?: true; reactions?: true; presentation?: Presentation; rich?: ContextHistoryFormat; order?: 'sent'; topicId?: string; anchor?: number; newer?: true | SentPosition; checkpoint?: true | string; expectedVersion?: string; referencesOf?: number; beforeAt?: number; after?: number; limit?: number; range?: ContextRange }
  'context.item': { source: ContextSource; sequence: number; presentation?: Presentation; rich?: ContextHistoryFormat; expectedVersion?: string }
  'context.versions': { source: ContextSource; sequence: number; before?: number; limit?: number }
  'context.resource': { source: ContextSource; sequence: number; resourceId: string; purpose?: 'preview'; transfer?: ResourcePull }
}
export type HumanSourceResultMap = {
  'context.media-archive': MediaArchiveStatus
  'context.link': PersonalLink
  'context.resolve-link': PersonalAddress
  'context.search': ContextSearchResult
  'context.query': ContextQueryResult
  'context.around': ContextAroundResult
  'context.discover': ContextAccount & ConversationPage & { refine?: true }
  'context.accounts': { adapterId: string; accountIds: string[]; unconfirmed?: number; custom: boolean; hasDefault: boolean }
  'context.account': Pick<ContextSource, 'adapterId' | 'accountId'>
  'context.connectors': { connectors: { adapterId: string; identity: 'agent' | 'human'; capabilities: ContextCapability[] }[] }
  'context.sources': { sources: (HumanSource & { checkStatus?: HumanCheckStatus; capabilities?: ContextCapability[]; latest?: Preview & { projected?: true }; avatarDataUrl?: string })[]; next: ContextSource | null }
  'context.source': HumanSource & { existing?: true }
  'context.background-source': HumanSourceResultMap['context.source']
  /** Counts belong only to this caller's committed page, never to the durable source. */
  'context.collect': HumanSource & { page?: { received: number; written: number }; topicPage?: { anchor:number; received:number; written:number; more:boolean } }
  'context.history': { source: ContextSource; reactions?: ContextMessageReactions[]; people?: (ContextSenderProfile & { observedAt:number })[]; events: (Preview & { presentation?: ContextMessagePresentation; parts?: ContextMessagePart[]; hooks?: RecordedHook[]; moreHooks?: true })[]; next: number | null; newer?: SentPosition | null; checkpoint?: string; changed?: { from: number; to: number } | null }
  'context.item': { source: ContextSource; sequence: number; event: ContextSignal; presentation?: ContextMessagePresentation; parts?: ContextMessagePart[] }
  'context.versions': {
    source: ContextSource; sequence: number; next: number | null
    versions: { sequence: number; at: number; updatedAt?: number; text: string; truncated?: true }[]
  }
  'context.resource': Omit<HumanSourceParamsMap['context.resource'], 'transfer'> & { mimeType: string; base64: string; transfer?: ResourceReceipt }
}
export type HumanSourceMethod = keyof HumanSourceParamsMap
export const HUMAN_SOURCE_METHODS = {
  'context.media-archive': 'short', 'context.link': 'short', 'context.resolve-link': 'short',
  'context.search':'short', 'context.query':'short', 'context.around':'short', 'context.discover':'long',
  'context.accounts': 'short', 'context.account': 'long', 'context.connectors': 'short', 'context.sources': 'short', 'context.source': 'short',
  'context.background-source': 'long', 'context.collect': 'long', 'context.history': 'short', 'context.item': 'short', 'context.versions': 'short', 'context.resource': 'long'
} as const satisfies Record<HumanSourceMethod, 'short' | 'long'>
export const isHumanSourceMethod = (value: unknown): value is HumanSourceMethod =>
  typeof value === 'string' && Object.hasOwn(HUMAN_SOURCE_METHODS, value)

const fields = {
  'context.media-archive': ['source','update','rescan'],
  'context.link': ['source', 'message'],
  'context.resolve-link': ['url'],
  'context.discover':['adapterId','accountId','after','groupQuery','directQuery'],
  'context.accounts': ['adapterId'],
  'context.account': ['adapterId', 'accountId'],
  'context.connectors': ['acceptCapabilities'],
  'context.sources': ['after', 'source', 'includeCapabilities', 'acceptCapabilities', 'includeCheckStatus', 'previews', 'order', 'rich'],
  'context.source': ['source', 'displayName', 'createOnly', 'initialHistory', 'enabled', 'retention', 'continuous', 'expectedPolicy', 'expectedRevision', 'cancelRange'],
  'context.background-source': ['source', 'expectedRevision'],
  'context.collect': ['source', 'range', 'restartWindow', 'expectedRevision', 'topic'],
  'context.history': ['source', 'range', 'after', 'limit', 'recent', 'bodies', 'reactions', 'presentation', 'order', 'beforeAt', 'topicId', 'anchor', 'newer', 'checkpoint', 'referencesOf', 'rich', 'expectedVersion'],
  'context.item': ['source', 'sequence', 'rich', 'presentation', 'expectedVersion'],
  'context.versions': ['source', 'sequence', 'before', 'limit'],
  'context.resource': ['source', 'sequence', 'resourceId', 'purpose', 'transfer']
} as const satisfies Record<Exclude<HumanSourceMethod,'context.search'|'context.query'|'context.around'>, readonly string[]>

function checkAddress(row: Record<string, unknown>, code: Code) {
  parseContextSource(row.source, code)
  if ('message' in row) {
    const message = rpcRecord(row.message, ['sequence', 'id'], code)
    integer(message.sequence, code, 1)
    id(message.id, code)
  }
}

export function checkLink(value: unknown, code: Code) {
  const url = id(value, code)
  let target
  try { target = parseAmuxObjectLink(url) } catch { invalid(code) }
  if (target.kind !== 'human-chat') invalid(code)
  return target
}

function checkPolicy(p: Record<string, unknown>, code: Code) {
  if ('continuous' in p && (typeof p.continuous !== 'boolean' || p.continuous && !p.enabled)) invalid(code)
  if (typeof p.enabled !== 'boolean' || p.retention !== 'full' && p.retention !== 'metadata') invalid(code)
}

export function parseHumanSourceParams<M extends HumanSourceMethod>(method: M, value: unknown): HumanSourceParamsMap[M] {
  const code = 'INVALID_CONTROL_REQUEST'
  if (method==='context.search') return parseSearch(value) as HumanSourceParamsMap[M]
  if (method==='context.query') return parseQuery(value) as HumanSourceParamsMap[M]
  if (method==='context.around') return parseAround(value) as HumanSourceParamsMap[M]
  const p = rpcRecord(value, fields[method as keyof typeof fields], code)
  if ('acceptCapabilities' in p) {
    const accept = p.acceptCapabilities
    if (method === 'context.sources' && p.includeCapabilities !== true ||
        !Array.isArray(accept) || !accept.length || accept.length > 64 || new Set(accept).size !== accept.length) invalid(code)
    for (const name of accept) if (typeof name !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/u.test(name)) invalid(code)
  }
  if ('rich' in p && p.rich !== true && !isStyledHistory(p.rich)) invalid(code)
  if ('expectedVersion' in p) {
    if (method === 'context.history' && !('anchor' in p)) invalid(code)
    searchVersion(p.expectedVersion,code)
  }
  switch (method) {
    case 'context.media-archive':
      checkMediaRequest(p)
      break
    case 'context.link':
      checkAddress(p, code)
      break
    case 'context.resolve-link':
      checkLink(p.url, code)
      break
    case 'context.discover':
      id(p.adapterId,code)
      id(p.accountId,code)
      if ('after' in p) discoveryPosition(p.after,code)
      if ('directQuery' in p && ('after' in p || 'groupQuery' in p)) invalid(code)
      for (const key of ['groupQuery', 'directQuery'] as const) {
        if (!(key in p)) continue
        const term = p[key]
        if (typeof term !== 'string' || !term.trim() || Array.from(term.trim()).length > discoveryLimits[key] ||
          /[\0-\x1f\x7f]/u.test(term)) invalid(code)
        p[key] = term.trim()
      }
      break
    case 'context.accounts':
    case 'context.account':
      id(p.adapterId, code)
      if ('accountId' in p) id(p.accountId, code)
      break
    case 'context.sources':
      if ('includeCapabilities' in p && p.includeCapabilities !== true) invalid(code)
      if ('includeCheckStatus' in p && p.includeCheckStatus !== true) invalid(code)
      if ('previews' in p && p.previews !== true) invalid(code)
      if ('order' in p && (p.order !== 'sent' || !p.previews)) invalid(code)
      if ('source' in p) {
        if ('after' in p) invalid(code)
        parseContextSource(p.source, code)
      }
      if ('after' in p) parseContextSource(p.after, code)
      break
    case 'context.connectors':
      break
    default:
      parseContextSource(p.source, code)
      if ('expectedRevision' in p || method === 'context.background-source') id(p.expectedRevision, code)
      if (method === 'context.source') {
        if ('displayName' in p && !isConversationName(p.displayName)) invalid(code)
        if ('createOnly' in p && (p.createOnly !== true || 'expectedRevision' in p || 'expectedPolicy' in p || 'cancelRange' in p)) invalid(code)
        if ('initialHistory' in p && (p.initialHistory !== 'all' || p.createOnly !== true || p.enabled !== true)) invalid(code)
        checkPolicy(p, code)
        if ('expectedPolicy' in p) checkPolicy(rpcRecord(p.expectedPolicy, ['enabled', 'retention'], code), code)
      }
      if ('transfer' in p) {
        if ('purpose' in p) invalid(code)
        checkPull(p.transfer, code)
      }
      if ('purpose' in p && p.purpose !== 'preview') invalid(code)
      if ('rich' in p && method === 'context.history' && !p.bodies) invalid(code)
      if ('presentation' in p && (p.presentation !== true && p.presentation !== 'expanded' && p.presentation !== 'identified' || p.rich !== 'structured' ||
          method === 'context.history' && (!p.bodies || !p.recent))) invalid(code)
      if ('reactions' in p && (p.reactions !== true || p.rich !== 'structured' || !p.bodies || !p.recent)) invalid(code)
      if ('bodies' in p && (p.bodies !== true || !p.recent)) invalid(code)
      if (method === 'context.resource') id(p.resourceId, code)
      if (method === 'context.item' || method === 'context.resource' || method === 'context.versions') {
        const sequence = integer(p.sequence, code, 1)
        if ('before' in p && integer(p.before, code, 1) > sequence) invalid(code)
      }
      if ('restartWindow' in p && (p.restartWindow !== true || 'range' in p)) invalid(code)
      if ('topic' in p) {
        if (!('expectedRevision' in p) || 'range' in p || 'restartWindow' in p) invalid(code)
        const topic = rpcRecord(p.topic, ['anchor','restart'], code)
        integer(topic.anchor,code,1)
        if ('restart' in topic && topic.restart !== true) invalid(code)
      }
      if ('cancelRange' in p) parseContextRange(p.cancelRange, code)
      if ('range' in p) parseContextRange(p.range, code)
      if ('recent' in p && p.recent !== true) invalid(code)
      if ('checkpoint' in p && (p.order !== 'sent' || !p.bodies || 'range' in p || 'topicId' in p ||
          'referencesOf' in p || p.checkpoint !== true && !historyCheckpoint(p.checkpoint))) invalid(code)
      if ('newer' in p) {
        if (!('anchor' in p)) invalid(code)
        if (p.newer !== true) {
          const cursor = rpcRecord(p.newer, ['at','sequence'], code)
          integer(cursor.at,code)
          integer(cursor.sequence,code,1)
        }
      }
      if ('referencesOf' in p) {
        integer(p.referencesOf, code, 1)
        if (p.order !== 'sent' || !isStyledHistory(p.rich) || 'topicId' in p || 'anchor' in p ||
            'after' in p || 'limit' in p || 'range' in p) invalid(code)
      }
      if ('topicId' in p || 'anchor' in p) {
        if (p.order !== 'sent') invalid(code)
        if ('topicId' in p) id(p.topicId, code)
        if ('anchor' in p) {
          if ('after' in p || 'range' in p || 'topicId' in p) invalid(code)
          integer(p.anchor, code, 1)
        }
      }
      if ('order' in p) {
        if (p.order !== 'sent' || !p.recent || ('beforeAt' in p) !== ('after' in p)) invalid(code)
        if ('beforeAt' in p) integer(p.beforeAt, code)
      } else if ('beforeAt' in p) invalid(code)
      if ('after' in p) integer(p.after, code, p.recent ? 1 : 0)
      if ('limit' in p && integer(p.limit, code, 1) > 20) invalid(code)
  }
  return structuredClone(p) as HumanSourceParamsMap[M]
}

function checkBackgroundSource(source: ContextSource, target: ContextSource) {
  if (target.adapterId === source.adapterId || target.channelId !== source.channelId) invalid()
}

export function parseHumanSource(value: unknown, rich?: ContextHistoryFormat): HumanSource {
  const p = rpcRecord(value, ['source', 'displayName', 'selfSenderId', 'canCollectTopic', 'canReadRichHistory', 'canPreviewImages', 'backgroundSource', 'revision', 'enabled', 'retention', 'continuous', 'savedSpan', 'collectedAt', 'more', 'issue', 'coverage', 'range'], protocol)
  const source = parseContextSource(p.source)
  if ('displayName' in p && !isConversationName(p.displayName)) invalid()
  if ('selfSenderId' in p) id(p.selfSenderId)
  if ('canReadRichHistory' in p && p.canReadRichHistory !== true && !isStyledHistory(p.canReadRichHistory)) invalid()
  if (p.canReadRichHistory === 'structured' && rich !== 'structured') invalid()
  if (p.canReadRichHistory === 'detailed' && !isDetailedHistory(rich)) invalid()
  for (const field of ['canCollectTopic', 'canPreviewImages']) if (field in p && p[field] !== true) invalid()
  if ('backgroundSource' in p) checkBackgroundSource(source, parseContextSource(p.backgroundSource))
  id(p.revision)
  checkPolicy(p, protocol)
  if (typeof p.more !== 'boolean' || p.coverage !== 'unknown' && p.coverage !== 'partial') invalid()
  if ('savedSpan' in p && p.savedSpan !== null) {
    const span = rpcRecord(p.savedSpan, ['earliestAt', 'latestAt'], protocol)
    if (integer(span.earliestAt) > integer(span.latestAt)) invalid()
  }
  if (p.collectedAt !== null) integer(p.collectedAt)
  if (p.issue !== null) id(p.issue)
  if (p.range !== null) parseContextRange(p.range)
  return { ...p, source } as HumanSource
}

function checkAutomaticProgress(value: unknown) {
  const check = rpcRecord(value, ['nextAt', 'startedAt', 'lastSuccessAt', 'issue', 'more', 'received', 'written'], protocol)
  for (const name of ['nextAt', 'startedAt', 'lastSuccessAt']) {
    if (name in check && integer(check[name]) > 8_640_000_000_000_000) invalid()
  }
  if ('issue' in check) id(check.issue)
  if ('more' in check && typeof check.more !== 'boolean') invalid()
  if ('received' in check || 'written' in check) {
    const received = integer(check.received)
    if (!('lastSuccessAt' in check) || received > 50 || integer(check.written) > received) invalid()
  }
}

function historyCheckpoint(value: unknown) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

function checkCapabilities(capabilities: unknown, accept?: string[]) {
  if (!Array.isArray(capabilities) || new Set(capabilities).size !== capabilities.length) invalid()
  const supported = contextCapabilitiesForReader(contextCapabilities, accept)
  for (const capability of capabilities) if (!supported.includes(capability)) invalid()
}

function connectors(value: unknown, accept?: string[]) {
  const p = rpcRecord(value, ['connectors'], protocol)
  if (!Array.isArray(p.connectors)) invalid()
  const names = new Set<string>()
  for (const connector of p.connectors) {
    const { identity, adapterId, capabilities } = rpcRecord(connector, ['adapterId', 'identity', 'capabilities'], protocol)
    if (identity !== 'agent' && identity !== 'human') invalid()
    const name = identity + ':' + id(adapterId)
    if (names.has(name)) invalid()
    names.add(name)
    checkCapabilities(capabilities, accept)
  }
}

function recentPreview(value: unknown, bodies = false, rich?: ContextHistoryFormat, presentationBudget?: { remaining: number; expanded: boolean; identified: boolean }) {
  const row = rpcRecord(value, undefined, protocol)
  const { hooks, moreHooks, parts, presentation, ...preview } = row
  if ('parts' in row) {
    if (!bodies || preview.truncated) invalid()
    checkParts(parts, preview as ContextSignal, rich, !!presentationBudget?.expanded, !!presentationBudget?.identified)
  }
  if ('presentation' in row) {
    if (!presentationBudget || !bodies || rich !== 'structured' || preview.truncated || preview.deleted ||
        preview.retained || preview.kind === 'document') invalid()
    parseContextMessagePresentation(presentation, parts as ContextMessagePart[] | undefined, presentationBudget.expanded)
    presentationBudget.remaining -= new TextEncoder().encode(JSON.stringify(presentation)).length
    if (presentationBudget.remaining < 0) invalid()
  }
  if ('moreHooks' in row && (moreHooks !== true || !Array.isArray(hooks) || hooks.length !== 5)) invalid()
  if ('hooks' in row) {
    if (!Array.isArray(hooks) || !hooks.length || hooks.length > 5 || preview.deleted) invalid()
    const subscriptions = new Set<string>()
    let previous: number | undefined
    for (const hook of hooks) {
      const item = rpcRecord(hook, ['receiptId','subscriptionId','at','event','status'], protocol)
      const subscription = id(item.subscriptionId)
      const receipt = integer(item.receiptId, protocol, 1)
      if (subscriptions.has(subscription) || previous !== undefined && previous <= receipt) invalid()
      if (!contextEvents.some(key => key === item.event) || !hookStatuses.some(key => key === item.status)) invalid()
      integer(item.at)
      subscriptions.add(subscription)
      previous = receipt
    }
  }
  return preview
}

export function parseHumanSourceResult<M extends HumanSourceMethod>(
  method: M, value: unknown, input: HumanSourceParamsMap[M]
): HumanSourceResultMap[M] {
  if (method==='context.search') return parseSearchResult(value,input as ContextSearch) as HumanSourceResultMap[M]
  if (method==='context.query') return parseQueryResult(value,input as ContextQuery) as HumanSourceResultMap[M]
  if (method==='context.around') return parseAroundResult(value,input as ContextAround) as HumanSourceResultMap[M]
  if (method === 'context.media-archive') {
    checkMediaStatus(value, input as MediaArchiveRequest)
  } else if (method === 'context.link') {
    const p = rpcRecord(value, fields['context.resolve-link'], protocol)
    if (Boolean(checkLink(p.url, protocol).messageId) !== ('message' in input)) invalid()
  } else if (method === 'context.resolve-link') {
    const p = rpcRecord(value, fields['context.link'], protocol)
    checkAddress(p, protocol)
    if (Boolean(checkLink((input as PersonalLink).url, protocol).messageId) !== ('message' in p)) invalid()
  } else if (method==='context.discover') {
    const request = input as HumanSourceParamsMap['context.discover']
    const page = rpcRecord(value,['adapterId','accountId','conversations','next','refine','partial'],protocol)
    const direct = request.directQuery !== undefined
    if (direct && page.next !== null || 'refine' in page && (!direct || page.refine !== true)) invalid()
    if (page.adapterId!==request.adapterId || page.accountId!==request.accountId ||
      !Array.isArray(page.conversations) || page.conversations.length > (direct ? discoveryLimits.directPageSize : discoveryLimits.pageSize) || page.next!==null && discoveryPosition(page.next)===request.after) invalid()
    if ('partial' in page && (page.partial !== true || !page.conversations.length)) invalid()
    const seen = new Set<string>()
    for (const raw of page.conversations) {
      const item = rpcRecord(raw,['channelId','name'],protocol)
      const channel = id(item.channelId)
      if (seen.has(channel)) invalid()
      seen.add(channel)
      if ('name' in item && !isConversationName(item.name)) invalid()
    }
  } else if (method === 'context.accounts') {
    const p = rpcRecord(value, ['adapterId', 'accountIds', 'custom', 'hasDefault', 'unconfirmed'], protocol)
    if (!('adapterId' in input) || id(p.adapterId) !== input.adapterId ||
      typeof p.custom !== 'boolean' || typeof p.hasDefault !== 'boolean' || !Array.isArray(p.accountIds) ||
      p.unconfirmed !== undefined && (p.custom || !Number.isSafeInteger(p.unconfirmed) || Number(p.unconfirmed) < 1) ||
      p.custom && p.accountIds.length || new Set(p.accountIds).size !== p.accountIds.length) invalid()
    for (const accountId of p.accountIds) id(accountId)
  } else if (method === 'context.account') {
    const p = rpcRecord(value, ['adapterId', 'accountId'], protocol)
    if (!('adapterId' in input) || id(p.adapterId) !== input.adapterId) invalid()
    const accountId = id(p.accountId)
    if ('accountId' in input && input.accountId !== accountId) invalid()
  } else if (method === 'context.connectors') {
    connectors(value, (input as HumanSourceParamsMap['context.connectors']).acceptCapabilities)
  } else if (method === 'context.sources') {
    const p = rpcRecord(value, ['sources', 'next'], protocol)
    if (!Array.isArray(p.sources) || p.sources.length > 50) invalid()
    const { after, source, previews, order, rich, includeCapabilities, includeCheckStatus, acceptCapabilities } = input as HumanSourceParamsMap['context.sources']
    if (source && (p.sources.length > 1 || p.next !== null)) invalid()
    const seen = new Set<string>()
    let last: ContextSource | undefined
    let avatarBytes = 0
    for (const row of p.sources) {
      const entry = rpcRecord(row, undefined, protocol)
      const { latest, avatarDataUrl, capabilities, checkStatus, ...metadata } = entry
      if ('capabilities' in entry) {
        if (!includeCapabilities) invalid()
        checkCapabilities(capabilities, acceptCapabilities)
      }
      if ('avatarDataUrl' in entry && (!previews || typeof avatarDataUrl !== 'string' || avatarDataUrl.length > 16_384 ||
        !/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/u.test(avatarDataUrl))) invalid()
      if (typeof avatarDataUrl === 'string' && (avatarBytes += avatarDataUrl.length) > 256 * 1024) invalid()
      const saved = parseHumanSource(metadata, rich)
      if ('checkStatus' in entry) {
        if (!includeCheckStatus || !saved.enabled || !saved.continuous) invalid()
        checkAutomaticProgress(checkStatus)
      }
      if (!rich && (saved.canReadRichHistory || saved.canPreviewImages)) invalid()
      if (saved.canReadRichHistory === 'styled' && !isStyledHistory(rich)) invalid()
      if ('latest' in entry) {
        if (!previews) invalid()
        const record = rpcRecord(latest, undefined, protocol)
        const { projected, ...preview } = record
        checkContextPreviews([preview], null, 0)
        if ('projected' in record && (!isStyledHistory(rich) || projected !== true || !preview.text ||
            preview.retained || preview.deleted || preview.kind === 'document')) invalid()
        if (order === 'sent' && saved.savedSpan !== undefined && preview.at !== saved.savedSpan?.latestAt) invalid()
      }
      last = saved.source
      const key = JSON.stringify(last)
      if (seen.has(key) || after && sameSource(after, last) || source && !sameSource(source, last)) invalid()
      seen.add(key)
    }
    if (p.next !== null && (!last || !sameSource(parseContextSource(p.next), last))) invalid()
  } else if (method === 'context.background-source') {
    const receipt = rpcRecord(value, undefined, protocol)
    const { existing, ...record } = receipt
    const current = parseHumanSource(record)
    checkBackgroundSource((input as HumanSourceParamsMap['context.background-source']).source, current.source)
    if ('existing' in receipt ? existing !== true :
        !current.enabled || !current.continuous || current.retention !== 'metadata') invalid()
  } else if (method === 'context.history') {
    const p = rpcRecord(value, ['source', 'events', 'next', 'newer', 'checkpoint', 'changed', 'people', 'reactions'], protocol)
    const request = input as HumanSourceParamsMap['context.history']
    if (('newer' in p) !== !!request.newer) invalid()
    if ('checkpoint' in p && (!request.checkpoint || !historyCheckpoint(p.checkpoint))) invalid()
    if ('changed' in p) {
      if (!p.checkpoint || typeof request.checkpoint !== 'string') invalid()
      if (p.changed !== null) {
        const bounds = rpcRecord(p.changed,['from','to'],protocol)
        if (integer(bounds.from) > integer(bounds.to)) invalid()
      }
    }
    if (!sameSource(parseContextSource(p.source), request.source)) invalid()
    if ('reactions' in p && (!request.reactions || !request.recent || !request.bodies || request.rich !== 'structured')) invalid()
    if ('people' in p && (!request.rich || !request.recent || !request.bodies)) invalid()
    if (request.recent) {
      if (!Array.isArray(p.events) || p.events.length > (request.limit ?? 10)) invalid()
      const budget = request.presentation ? { remaining: CONTEXT_PRESENTATION_PAGE_BYTES,
        expanded: request.presentation !== true, identified: request.presentation === 'identified' } : undefined
      const events = p.events.map(row => recentPreview(row, request.bodies, request.rich, budget))
      checkContextPreviews(events, p.next, request.after, request.limit, request.range, request)
      if ('reactions' in p) checkReactionPage(p.reactions, events)
      if (request.referencesOf !== undefined) {
        const current = events.find(row => row.sequence === request.referencesOf)
        if (!current || p.next !== null || events.length > 3) invalid()
        const seen = new Set([current.id])
        for (const row of events) {
          if (row === current) continue
          if (current.deleted || current.retained || current.kind === 'document' || seen.has(row.id)) invalid()
          if (row.id !== current.parentId && (row.id !== current.threadId || row.threadId && row.threadId !== row.id)) invalid()
          seen.add(row.id)
        }
      }
      if ('people' in p) {
        const eligible = new Set(events.filter(hasContextAuthor).map(row => row.senderId))
        if (request.presentation === 'identified') for (const sender of contextCachedProfileIds(p.events as HumanSourceResultMap['context.history']['events']))
          eligible.add(sender)
        if (!Array.isArray(p.people) || p.people.length > eligible.size) invalid()
        let budget = 256 * 1024
        for (const value of p.people) {
          const person = rpcRecord(value, ['senderId','observedAt','name','avatarDataUrl','alternateName','jobTitle'], protocol)
          if (!eligible.delete(id(person.senderId))) invalid()
          integer(person.observedAt)
          if ('name' in person && id(person.name).length > 256) invalid()
          for (const field of ['alternateName','jobTitle']) {
            if (!(field in person)) continue
            const text = id(person[field])
            if (!isDetailedHistory(request.rich) || text.length > 256 || /\p{Cc}/u.test(text)) invalid()
          }
          if ('avatarDataUrl' in person) {
            const image = person.avatarDataUrl
            if (typeof image !== 'string' || image.length > 16_384 || !/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/u.test(image)) invalid()
            budget -= image.length
            if (budget < 0) invalid()
          }
        }
      }
      if (request.newer && p.newer !== null) {
        const edge = rpcRecord(p.newer, ['at','sequence'], protocol)
        if (!events.length || edge.at !== events[0]!.at || edge.sequence !== events[0]!.sequence) invalid()
      }
      const edge = request.newer
      if (edge && edge !== true) {
        if (p.next !== null || events.some(row => row.sequence === request.anchor || row.sequence === edge.sequence ||
            row.at < edge.at || row.at === edge.at && row.sequence < edge.sequence)) invalid()
      } else if (request.anchor !== undefined && !events.some(row => row.sequence === request.anchor)) invalid()
      if (request.topicId && events.some(row => (row.threadId ?? row.parentId ?? row.id) !== request.topicId)) invalid()
    } else checkContextPreviews(p.events, p.next, request.after ?? 0, request.limit, request.range)
  } else if (method === 'context.item') {
    const p = rpcRecord(value, ['source', 'sequence', 'event', 'parts', 'presentation'], protocol)
    const request = input as HumanSourceParamsMap['context.item']
    if (!sameSource(parseContextSource(p.source), request.source) || p.sequence !== request.sequence) invalid()
    const event = parsePublicContextSignal(p.event)
    const expanded = request.presentation === 'expanded' || request.presentation === 'identified'
    if ('parts' in p) checkParts(p.parts, event, request.rich, expanded, request.presentation === 'identified')
    if ('presentation' in p) {
      if (!request.presentation || request.rich !== 'structured' || event.retained || event.deleted || event.kind === 'document') invalid()
      parseContextMessagePresentation(p.presentation, p.parts as ContextMessagePart[] | undefined, expanded)
    }
  } else if (method === 'context.versions') {
    const p = rpcRecord(value, ['source', 'sequence', 'versions', 'next'], protocol)
    const request = input as HumanSourceParamsMap['context.versions']
    if (!sameSource(parseContextSource(p.source), request.source) || p.sequence !== request.sequence ||
        !Array.isArray(p.versions) || p.versions.length > (request.limit ?? 10)) invalid()
    let before = request.before, sentAt: number | undefined
    for (const row of p.versions) {
      const version = rpcRecord(row, ['sequence', 'at', 'updatedAt', 'text', 'truncated'], protocol)
      const sequence = integer(version.sequence, protocol, 1)
      if (before === undefined ? sequence !== request.sequence : sequence >= before) invalid()
      before = sequence
      const at = integer(version.at)
      if (sentAt !== undefined && sentAt !== at) invalid()
      sentAt = at
      if ('updatedAt' in version) integer(version.updatedAt)
      if (typeof version.text !== 'string' || version.text.length > 16_384 ||
          'truncated' in version && version.truncated !== true) invalid()
    }
    if (!p.versions.length && request.before === undefined ||
        p.next !== null && (!p.versions.length || p.next !== before || before === 1)) invalid()
  } else if (method === 'context.resource') {
    const p = rpcRecord(value, ['source', 'sequence', 'resourceId', 'mimeType', 'base64', 'purpose', 'transfer'], protocol)
    const request = input as HumanSourceParamsMap['context.resource']
    if (!sameSource(parseContextSource(p.source), request.source) || p.sequence !== request.sequence ||
        p.purpose !== request.purpose || p.resourceId !== request.resourceId) invalid()
    if (request.transfer) checkChunk(p, request.transfer)
    else {
      if ('transfer' in p) invalid()
      checkResource(p.mimeType, p.base64)
    }
    if (request.purpose === 'preview' && (p.mimeType !== 'image/png' && p.mimeType !== 'image/jpeg' ||
        (p.base64 as string).length > Math.ceil(256 * 1024 / 3) * 4)) invalid()
  } else {
    if (method === 'context.source' && 'createOnly' in input && input.createOnly) {
      const { existing, ...record } = rpcRecord(value, undefined, protocol)
      if (existing === true) {
        if (!sameSource(parseHumanSource(record).source, input.source)) invalid()
        return value as HumanSourceResultMap[M]
      }
    }
    let record = value
    if (method === 'context.collect') {
      const receipt = rpcRecord(value, undefined, protocol)
      const request = input as HumanSourceParamsMap['context.collect']
      if (request.topic) {
        const { topicPage, ...source } = receipt
        const page = rpcRecord(topicPage, ['anchor','received','written','more'],protocol)
        const received = integer(page.received)
        if (page.anchor !== request.topic.anchor || received > 50 || integer(page.written) > received ||
            typeof page.more !== 'boolean' || !source.enabled || source.retention !== 'full' || !source.canCollectTopic) invalid()
        record = source
      } else if ('page' in receipt) {
        const { page, ...source } = receipt
        const counts = rpcRecord(page, ['received', 'written'], protocol)
        const received = integer(counts.received)
        if (received > 50 || integer(counts.written) > received ||
            !source.enabled || source.issue !== null || source.collectedAt === null) invalid()
        record = source
      }
    }
    const current = parseHumanSource(record)
    if (!('source' in input) || !sameSource(current.source, input.source)) invalid()
    if ('range' in input && input.range && (current.range?.from !== input.range.from || current.range.to !== input.range.to)) invalid()
    if ('cancelRange' in input && (current.range || current.more || current.issue)) invalid()
    if ('displayName' in input && current.displayName !== input.displayName) invalid()
    if ('continuous' in input && !!current.continuous !== input.continuous) invalid()
    if ('enabled' in input && (current.enabled !== input.enabled || current.retention !== input.retention)) invalid()
  }
  return value as HumanSourceResultMap[M]
}

// An opaque position can include two escaped IDs and a platform cursor.
function discoveryPosition(value: unknown, code: Code = protocol) {
  if (typeof value !== 'string' || !value.trim() || value.length > 65536 || /[\0-\x1f\x7f]/u.test(value)) invalid(code)
  return value
}
