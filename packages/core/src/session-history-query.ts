import { completeJsonStringEnd } from './native-history-source.js'
import { mintObjectId } from './object-id.js'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import parser from 'stream-json/parser.js'
import type { Token } from 'stream-json/parser.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { projectSessionUserMessages, sessionHistoryTextForReading, sessionUserMessageMoteInputKey } from './session-user-messages.js'
import { conversationRevision } from './conversation-stream.js'
import type { AgentSessionHistoryReadInput, AgentSessionHistoryReadPage, AgentSessionHistoryReader, AgentSessionHistoryReadContext } from './session-history-reader.js'
import type { AgentSessionHistoryDescriptor, AgentSessionHistoryPage, AgentSessionHistoryItem, AgentTimelineItem, AgentSessionHistoryContentPart, AgentSessionHistoryQuestionAnswer, AgentSessionHistorySource } from './types.js'
import type { CapturedUserPage } from './captured-history-contract.js'

type Reader = Pick<AgentSessionHistoryReader, 'sessionHistorySources' | 'sessionTimeline' | 'sessionHistoryPage'> & Partial<Pick<AgentSessionHistoryReader, 'sessionHistoryResource'>>
type Position = { page: string | null; index: number }
type Cursor = Position & { version: 1; readId: string; scope: string }
type View = { id: string; scope: string; binding: string; revision: string; touchedAt: number;
  capturedCut?: {epoch:string;throughSequence:number}; firstCaptured?: CapturedUserPage; firstNative?: AgentSessionHistoryPage; nativeSource?: AgentSessionHistorySource; bytes: number }
// Read snapshots only: no author/input/delivery state. An original continuation remains
// append-safe without repeatedly loading/cloning/hashing the entire captured Timeline.
// The weak owner and short idle lifetime release these with their actual reader.
const views = new WeakMap<Reader, Map<string, View>>()
const idleMs = 5 * 60_000, maxViews = 16, retainedBytes = 64 * 1024 * 1024
const key = randomBytes(32)
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const fail = (message: string, code = 'AGENT_SESSION_HISTORY_SOURCE_CHANGED'): never => { throw new AgentMuxError(message, code) }
const scopeOf = (input: AgentSessionHistoryReadInput) => digest(JSON.stringify([input.hostId, input.agentSessionId, input.source, input.kind === 'text' ? 'text' : 'user-message', input.query ?? '', Boolean(input.caseSensitive), input.nativeSource?.providerId, input.nativeSource?.nativeSessionId]))
function nativeLocator(descriptor: AgentSessionHistoryDescriptor, source?: AgentSessionHistorySource) {
  const history = descriptor.history
  const current = history?.nativeHandle
  if (!source) return { handle: current, previous: false }
  if (history?.providerId === source.providerId) {
    if (current?.kind === 'provider' && current.providerId === source.providerId && current.sessionId === source.nativeSessionId) {
      return { handle: current, previous: false }
    }
    const previous = history.previousNativeHandle
    if (previous?.providerId === source.providerId && previous.sessionId === source.nativeSessionId) return { handle: previous, previous: true }
  }
  return fail('The exact original native source is no longer retained. Inspect the original Session and refresh its readable sources.')
}
const bindingOf = (descriptor: AgentSessionHistoryDescriptor, input: AgentSessionHistoryReadInput) => {
  const history = descriptor.history, { handle } = nativeLocator(descriptor, input.nativeSource)
  return digest(JSON.stringify([descriptor.hostId, descriptor.agentSessionId, input.source === 'native' ? [history?.providerId, history?.executorId, history?.workspacePath,
    handle?.kind, handle?.sessionId, handle?.kind === 'provider' ? handle.transcriptPath : undefined] : null]))
}
const sameSource = (a: AgentSessionHistorySource, b: AgentSessionHistorySource) => a.providerId === b.providerId && a.nativeSessionId === b.nativeSessionId
function encode(cursor: Cursor): string {
  const body = Buffer.from(JSON.stringify(cursor)).toString('base64url')
  return body + '.' + createHmac('sha256', key).update(body).digest('base64url')
}
function decode(value: string, scope: string): Cursor {
  try {
    const [body, mac, extra] = value.split('.')
    if (!body || !mac || extra) throw new Error('cursor')
    const supplied = Buffer.from(mac, 'base64url'), expected = createHmac('sha256', key).update(body).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new Error('signature')
    const cursor = rpcRecord(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')), ['version', 'readId', 'scope', 'page', 'index']) as Cursor
    if (cursor.version !== 1 || cursor.scope !== scope || typeof cursor.readId !== 'string' ||
      !(cursor.page === null || typeof cursor.page === 'string' && cursor.page.length > 0) || !Number.isSafeInteger(cursor.index) || cursor.index < 0) throw new Error('scope')
    return cursor
  } catch { return fail('This query continuation changed, expired or belongs to another Host, Agent or query. Read its first page again.') }
}
function ownerViews(owner: Reader): Map<string, View> {
  let entries = views.get(owner)
  if (!entries) { entries = new Map(); views.set(owner, entries) }
  const now = Date.now()
  for (const [id, view] of entries) if (now - view.touchedAt > idleMs) entries.delete(id)
  return entries
}
function retain(entries: Map<string, View>, view: View): void {
  entries.delete(view.id); entries.set(view.id, view)
  let total = [...entries.values()].reduce((sum, item) => sum + item.bytes, 0)
  // Eviction ends only a read lease, never a Session capability. Retain the newest
  // snapshot even if the original owner's one bounded Timeline exceeds the cache budget.
  for (const [id, old] of entries) {
    if (entries.size <= maxViews && total <= retainedBytes || id === view.id) break
    entries.delete(id); total -= old.bytes
  }
}
async function descriptorFor(owner: Reader, input: AgentSessionHistoryReadInput, options: AgentSessionHistoryReadContext): Promise<AgentSessionHistoryDescriptor> {
  const descriptor = options.resolveSource ? await options.resolveSource(input.agentSessionId)
    : (await owner.sessionHistorySources()).find(item => item.hostId === input.hostId && item.agentSessionId === input.agentSessionId)
  return descriptor && descriptor.hostId === input.hostId && descriptor.agentSessionId === input.agentSessionId ? descriptor
    : fail('No exact retained Session exists at the requested Host.', 'UNKNOWN_AGENT_SESSION')
}
async function nativePage(owner: Reader, input: AgentSessionHistoryReadInput, cursor: string | null, previous: boolean, context: AgentSessionHistoryReadContext): Promise<AgentSessionHistoryPage> {
  const options = { limit: 100, ...(cursor ? { cursor } : {}), ...(context.signal ? { signal: context.signal } : {}) }
  const source = input.nativeSource
  let page: AgentSessionHistoryPage
  if (source) {
    if (!context.readPinnedNativeHistory) return fail('The original Provider reader cannot read an exact native source.', 'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE')
    page = await context.readPinnedNativeHistory(input.agentSessionId, previous ? { ...options, nativeSource: 'previous' } : options, source)
  } else page = await owner.sessionHistoryPage(input.agentSessionId, options)
  context.signal?.throwIfAborted()
  if (page.agentSessionId !== input.agentSessionId) return fail('Native history belongs to another Agent.', 'CONTROL_PROTOCOL_ERROR')
  return page
}

/** Stream one original serialized text part. Never materialize a large resource
 * as a second string or search its title/preview. The original receipt/hash
 * owner qualifies every byte; matching state is bounded by the literal query. */
type LiteralMatcher = { query: string; caseSensitive: boolean; tail: string; matched: boolean }
type TextRecord = {
  contentParts: readonly AgentSessionHistoryContentPart[]
  questionAnswers?: readonly AgentSessionHistoryQuestionAnswer[] | undefined
  native?: { source: AgentSessionHistorySource; recordId: string; turnId?: string | undefined } | undefined
}
function feed(matcher: LiteralMatcher, chunk: string): void {
  const normalized = matcher.caseSensitive ? chunk : chunk.toLowerCase()
  const text = matcher.tail + normalized
  matcher.matched ||= text.includes(matcher.query)
  matcher.tail = matcher.query.length > 1 ? text.slice(-(matcher.query.length - 1)) : ''
}

type ReadingSpan = NonNullable<Extract<AgentSessionHistoryContentPart, { kind: 'text' }>['readingRange']>
async function streamResourceText(owner: Reader, input: AgentSessionHistoryReadInput, message: TextRecord,
  partIndex: number, matcher: LiteralMatcher, signal?: AbortSignal, span?: ReadingSpan): Promise<{ span?: ReadingSpan; length: number; invalidLiteral?: boolean }> {
  const part = message.contentParts[partIndex]!
  if (part.kind !== 'resource' || part.resourceType !== 'text' || !part.content || !owner.sessionHistoryResource || !message.native || part.content.kind === 'resource')
    return fail('The original text resource reader is unavailable; this query has not skipped its record.', 'AGENT_SESSION_HISTORY_RESOURCE_UNAVAILABLE')
  const { source, recordId, turnId } = message.native
  const textField = part.content.kind === 'tool-call' ? 'input' : part.content.kind === 'tool-result' ? 'output' : 'text'
  const stream = parser.asStream({ packKeys: true, streamKeys: false, packStrings: false, packNumbers: true, streamStrings: true, streamNumbers: false })
  let textValue = false, kindValue = false, semanticKind = '', redacted = false, textSeen = false, textLength = 0, depth = 0, topKey = '', rangeKey = '', inRange = false, rangePresent = false, streamError: unknown
  let jsonString = false, pending = '', invalidLiteral = false
  let rangeStart: number | undefined, rangeEnd: number | undefined
  const hash = createHash('sha256'), decoder = new TextDecoder('utf-8', { fatal: true })
  stream.on('data', (token: Token) => {
    if (token.name === 'startObject' || token.name === 'startArray') {
      if (depth === 1 && topKey === 'readingRange') { inRange = true; rangePresent = true }
      depth++
    }
    if (token.name === 'keyValue') {
      if (depth === 1) topKey = token.value
      else if (depth === 2 && inRange) rangeKey = token.value
    }
    if (token.name === 'startString') { textValue = depth === 1 && topKey === textField; kindValue = depth === 1 && topKey === 'kind'; textSeen ||= textValue }
    if (token.name === 'stringChunk' && kindValue) {
      if (semanticKind.length + token.value.length > part.content!.kind.length) streamError = new Error('Original text resource kind is invalid.')
      else semanticKind += token.value
    }
    if (token.name === 'stringChunk' && textValue) {
      const chunk = token.value, start = textLength
      textLength += chunk.length
      if (!span) feed(matcher, chunk)
      else if (textLength > span.start && start < span.end) {
        const raw = chunk.slice(Math.max(0, span.start - start), span.end - start)
        if (!span.jsonString) feed(matcher, raw)
        else if (!invalidLiteral) {
          // JSON escapes can straddle both resource fragments and parser tokens.
          const last = textLength >= span.end
          const value = pending + raw.slice(start <= span.start ? 1 : 0, last ? -1 : undefined)
          const end = last ? value.length : completeJsonStringEnd(value)
          pending = value.slice(end)
          try { feed(matcher, JSON.parse('"' + value.slice(0, end) + '"')) }
          catch { invalidLiteral = true }
        }
      }
    }
    if (token.name === 'endString') { textValue = false; kindValue = false }
    if (depth === 1 && topKey === 'redacted' && token.name === 'trueValue') redacted = true
    if (token.name === 'trueValue' && depth === 2 && inRange && rangeKey === 'jsonString') jsonString = true
    if (token.name === 'numberValue' && depth === 2 && inRange) {
      if (rangeKey === 'start') rangeStart = Number(token.value)
      if (rangeKey === 'end') rangeEnd = Number(token.value)
    }
    if (token.name === 'endObject' || token.name === 'endArray') { if (depth === 2) inRange = false; depth-- }
  })
  stream.on('error', error => { streamError = error })
  let offsetBytes = 0, expectedReference = part.reference
  try {
    do {
      signal?.throwIfAborted()
      const receipt = await owner.sessionHistoryResource(input.agentSessionId, { source, recordId,
        ...(turnId ? { turnId } : {}), partIndex, expectedReference, offsetBytes, maxBytes: 128 * 1024, ...(signal ? { signal } : {}) })
      signal?.throwIfAborted()
      const bytes = receipt.result
      if (receipt.agentSessionId !== input.agentSessionId || !sameSource(receipt.source, source) || receipt.recordId !== recordId ||
        receipt.turnId !== turnId || receipt.partIndex !== partIndex || receipt.reference !== expectedReference || bytes.status !== 'fragment' ||
        bytes.encoding !== 'json-utf8' || bytes.offsetBytes !== offsetBytes || bytes.totalBytes !== part.content.byteLength || bytes.sha256 !== part.content.sha256 ||
        bytes.byteLength < 1 || bytes.byteLength > 128 * 1024) return fail('Original text query bytes changed.', 'CONTROL_PROTOCOL_ERROR')
      const data = Buffer.from(bytes.dataBase64, 'base64')
      if (data.length !== bytes.byteLength || data.toString('base64') !== bytes.dataBase64 || offsetBytes + data.length > part.content.byteLength ||
        bytes.nextOffsetBytes !== (offsetBytes + data.length === part.content.byteLength ? null : offsetBytes + data.length)) return fail('Original text query fragment is incomplete.', 'CONTROL_PROTOCOL_ERROR')
      hash.update(data)
      await new Promise<void>((resolve, reject) => stream.write(decoder.decode(data, { stream: true }), error => error ? reject(error) : resolve()))
      if (streamError) throw streamError
      offsetBytes += data.length
      if (bytes.continuationReference !== undefined) {
        if (typeof bytes.continuationReference !== 'string' || !bytes.continuationReference || /[\0\r\n]/u.test(bytes.continuationReference)) return fail('Original text continuation is invalid.', 'CONTROL_PROTOCOL_ERROR')
        expectedReference = bytes.continuationReference
      }
    } while (offsetBytes < part.content.byteLength)
    await new Promise<void>((resolve, reject) => { stream.once('finish', resolve); stream.once('error', reject); stream.end(decoder.decode()) })
    if (streamError) throw streamError
    if (hash.digest('hex') !== part.content.sha256) return fail('Original queried text changed.')
    if (redacted) return fail('Original reasoning is redacted; this query has not skipped its record.', 'AGENT_SESSION_HISTORY_RESOURCE_UNAVAILABLE')
    if (semanticKind !== part.content.kind || !textSeen || rangePresent && (part.content.kind !== 'text' || !Number.isSafeInteger(rangeStart) || !Number.isSafeInteger(rangeEnd) || rangeStart! < 0 || rangeEnd! < rangeStart! || rangeEnd! > textLength))
      return fail('Original queried text has an invalid semantic reading span.', 'CONTROL_PROTOCOL_ERROR')
    return { length: textLength, invalidLiteral, ...(rangePresent ? { span: { start: rangeStart!, end: rangeEnd!, ...(jsonString ? { jsonString: true as const } : {}) } } : {}) }
  } finally { stream.destroy() }
}
async function matches(owner: Reader, input: AgentSessionHistoryReadInput, message: TextRecord, signal?: AbortSignal): Promise<boolean> {
  const query = input.query ?? ''
  if (!query) return true
  const caseSensitive = Boolean(input.caseSensitive)
  const matcher: LiteralMatcher = { query: caseSensitive ? query : query.toLowerCase(), caseSensitive, tail: '', matched: false }
  const answerText = message.questionAnswers?.length ? message.questionAnswers.map(answer => answer.answer).join('\n\n') : undefined
  let parts = 0, answerPlaced = false
  // Preserve input reading spans and first-text answer replacement. Text queries
  // also include original reasoning/tool bodies, never display titles or labels.
  for (let index = 0; index < message.contentParts.length; index++) {
    const part = message.contentParts[index]!
    const kind = part.kind === 'resource' && part.resourceType === 'text' ? part.content?.kind : part.kind
    if (kind !== 'text' && (input.kind !== 'text' || !['reasoning', 'tool-call', 'tool-result', 'resource'].includes(kind ?? ''))) continue
    if (part.kind === 'resource' && part.resourceType !== 'text') continue
    if (parts++) feed(matcher, '\n')
    if (kind === 'text' && answerText !== undefined && !answerPlaced) { feed(matcher, answerText); answerPlaced = true }
    else if (part.kind === 'text') feed(matcher, sessionHistoryTextForReading(part))
    else if (part.kind === 'reasoning') {
      if (part.redacted) return fail('Original reasoning is redacted; this query has not skipped its record.', 'AGENT_SESSION_HISTORY_RESOURCE_UNAVAILABLE')
      feed(matcher, part.text)
    }
    else if (part.kind === 'tool-call') feed(matcher, part.input)
    else if (part.kind === 'tool-result') feed(matcher, part.output)
    else {
      const before = { ...matcher }
      const original = await streamResourceText(owner, input, message, index, matcher, signal)
      // readingRange can follow text in the original serialized part. A second
      // bounded pass applies that exact span; the usual unwrapped part needs one.
      if (original.span && (original.span.jsonString || original.span.start !== 0 || original.span.end !== original.length)) {
        const reading = await streamResourceText(owner, input, message, index, before, signal, original.span)
        if (!reading.invalidLiteral) Object.assign(matcher, before)
      }
    }
    if (matcher.matched) return true
  }
  if (answerText !== undefined && !answerPlaced) feed(matcher, answerText)
  return matcher.matched
}

export async function readAgentSessionHistoryQuery(owner: Reader, input: AgentSessionHistoryReadInput, options: AgentSessionHistoryReadContext): Promise<AgentSessionHistoryReadPage> {
  const { signal } = options
  const textMode = input.kind === 'text'
  const readCaptured = textMode ? options.readCapturedHistory : options.readCapturedUserMessages ?? options.readCapturedHistory
  const entries = ownerViews(owner), scope = scopeOf(input), original = input.cursor ? decode(input.cursor, scope) : null
  let descriptor = await descriptorFor(owner, input, options)
  signal?.throwIfAborted()
  const readNative = (cursor: string | null) => nativePage(owner, input, cursor, nativeLocator(descriptor, input.nativeSource).previous, options)
  let view = original ? entries.get(original.readId) : undefined
  if (original && (!view || view.scope !== scope || view.binding !== bindingOf(descriptor, input))) return fail('The original query window expired or its retained source changed. Read the first page again.')
  if (!view) {
    const id = mintObjectId()
    if (input.source === 'captured') {
      if(!readCaptured)return fail('Original captured history reader is unavailable.','AGENT_SESSION_HISTORY_CAPTURE_UNCONFIRMED')
      const firstCaptured=await readCaptured(input.agentSessionId,{limit:100})
      signal?.throwIfAborted()
      if(firstCaptured.agentSessionId!==input.agentSessionId)return fail('Captured history belongs to another Agent.','CONTROL_PROTOCOL_ERROR')
      const capturedCut={epoch:firstCaptured.stream.epoch,throughSequence:firstCaptured.stream.sequence}
      view={id,scope,binding:bindingOf(descriptor,input),revision:digest(JSON.stringify(capturedCut)),touchedAt:Date.now(),capturedCut,firstCaptured,bytes:Buffer.byteLength(JSON.stringify(firstCaptured))}
    } else {
      const firstNative = await readNative(null)
      descriptor = await descriptorFor(owner, input, options)
      const { handle } = nativeLocator(descriptor, input.nativeSource)
      if (descriptor.history?.providerId !== firstNative.source.providerId || handle && handle.sessionId !== firstNative.source.nativeSessionId) {
        return fail('Native query source belongs to another conversation.', 'CONTROL_PROTOCOL_ERROR')
      }
      const serialized = JSON.stringify(firstNative)
      view = { id, scope, binding: bindingOf(descriptor, input), revision: digest(serialized), touchedAt: Date.now(),
        firstNative, nativeSource: firstNative.source, bytes: Buffer.byteLength(serialized) }
    }
    retain(entries, view)
  }
  view.touchedAt = Date.now(); retain(entries, view)
  const position: Position = { page: original?.page ?? null, index: original?.index ?? 0 }
  const limit = input.limit ?? 30, scanLimit = input.scanLimit ?? 200, budgetBytes = input.maxBytes ?? 1024 * 1024
  const result: AgentSessionHistoryReadPage = { hostId: input.hostId, sourceHostId: descriptor.hostId, agentSessionId: input.agentSessionId, source: input.source,
    kind: textMode ? 'text' : 'user-message', revision: view.revision, availability: 'empty', order: 'newest-first', items: [], ...(textMode ? {} : { userMessages: [] }),
    scan: { examined: 0, complete: false }, nextCursor: null, budgetBytes, ...(view.nativeSource ? { nativeSource: view.nativeSource } : {}),...(view.firstCaptured?{capturedStream:view.firstCaptured.stream}:{}) }
  const cursor = () => encode({ version: 1, readId: view!.id, scope, ...position })
  const matchCount = () => textMode ? result.items.length : result.userMessages!.length
  let page = view.firstNative && (position.page === null ? view.firstNative : await readNative(position.page))
  if (page && view.nativeSource && !sameSource(page.source, view.nativeSource)) return fail('Native query source changed.')
  let bodyUnavailable = view.firstCaptured?.records.some(record=>record.item===null) ?? false
  const capturedAt=async(before?:string)=>{
    const page=await readCaptured!(input.agentSessionId,{...view!.capturedCut,limit:100,...(before===undefined?{}:{beforeFirstSequence:Number(before)})})
    if(!bodyUnavailable&&page.records.some(record=>record.item===null)&&result.capturedStream){
      result.capturedStream={...result.capturedStream,gaps:[...result.capturedStream.gaps,page.stream.gaps.at(-1)!]}
      bodyUnavailable=true
    }
    return page
  }
  let captured=view.firstCaptured&&(position.page===null?view.firstCaptured:await capturedAt(position.page))
  let items: readonly (AgentTimelineItem | AgentSessionHistoryItem | null | undefined)[]=captured?captured.records.map(r=>r.item):[...page!.items].reverse()
  while (true) {
    signal?.throwIfAborted()
    if (position.index > items.length) return fail('Query cursor exceeds its original page.')
    if (position.index === items.length) {
      if(captured) {
        if(captured.nextBeforeFirstSequence===null){result.scan!.complete=true;break}
        position.page=String(captured.nextBeforeFirstSequence);position.index=0
        if(result.scan!.examined>=scanLimit||matchCount()>=limit)break
        captured=await capturedAt(position.page);items=captured.records.map(r=>r.item);continue
      }
      if (!page || page.nextCursor === null) { result.scan!.complete = true; break }
      if (page.nextCursor === position.page) return fail('The original native query cursor did not advance.', 'CONTROL_PROTOCOL_ERROR')
      position.page = page.nextCursor; position.index = 0
      if (result.scan!.examined >= scanLimit || matchCount() >= limit) break
      page = await readNative(position.page)
      if (!sameSource(page.source, view.nativeSource!)) return fail('Native query source changed.')
      items = [...page.items].reverse()
      continue
    }
    if (result.scan!.examined >= scanLimit || matchCount() >= limit) break
    const item = items[position.index]
    if (item === null || item === undefined) { position.index++; result.scan!.examined++; continue }
    const messages = textMode ? [] : input.source === 'captured'
      ? projectSessionUserMessages({ agentSessionId: input.agentSessionId, timeline: { agentSessionId: input.agentSessionId, revision: 0, items: [item as AgentTimelineItem] } })
      : projectSessionUserMessages({ agentSessionId: input.agentSessionId, historyPage: { agentSessionId: input.agentSessionId, source: view.nativeSource!, items: [item as AgentSessionHistoryItem], nextCursor: null } })
    const message = messages[0]
    const native = input.source === 'native' ? { source: view.nativeSource!, recordId: item.id, ...((item as AgentSessionHistoryItem).turnId ? { turnId: (item as AgentSessionHistoryItem).turnId } : {}) } : undefined
    const record: TextRecord | undefined = textMode ? input.source === 'native'
      ? { contentParts: (item as AgentSessionHistoryItem).contentParts, questionAnswers: (item as AgentSessionHistoryItem).questionAnswers, native }
      : { contentParts: [(item as AgentTimelineItem).content, (item as AgentTimelineItem).toolInput, (item as AgentTimelineItem).toolOutput]
          .filter((text): text is string => text !== undefined).map(text => ({ kind: 'text', text })) }
      : message ? { contentParts: message.contentParts, questionAnswers: message.questionAnswers, native } : undefined
    if (record && await matches(owner, input, record, signal)) {
      const revision = textMode ? undefined : captured ? captured.records[position.index]?.revision : conversationRevision(item)
      const sourceRecord = revision ? { record: { hostId: descriptor.hostId, agentSessionId: input.agentSessionId,
        source: input.source === 'native' ? { kind: 'native' as const, ...view.nativeSource!, recordId: item.id } : { kind: 'captured' as const, recordId: item.id } }, revision } : undefined
      const matched = textMode ? { items: [...result.items, { kind: 'item' as const, item }] }
        : { userMessages: [...result.userMessages!, { ...message!, ...(sourceRecord ? { sourceRecord } : {}) }] }
      const serializedBytes = Buffer.byteLength(JSON.stringify({ ...result, ...matched, availability: 'available', nextCursor: cursor() }))
      if (serializedBytes > budgetBytes - 1024) {
        if (!matchCount()) {
          let requiredBytes = serializedBytes + 1024
          for (;;) {
            const exact = Buffer.byteLength(JSON.stringify({ ...result, ...matched, budgetBytes: requiredBytes, availability: 'available', nextCursor: cursor() })) + 1024
            if (exact === requiredBytes) break
            requiredBytes = exact
          }
          throw new AgentMuxError('This original record exceeds the requested result budget. The source and query were not skipped.',
            'AGENT_SESSION_HISTORY_BUDGET', JSON.stringify({ phase: 'query-result', requiredBytes, maxBytes: 16 * 1024 * 1024, cursor: cursor() }))
        }
        break
      }
      Object.assign(result, matched)
      result.availability = 'available'
    }
    position.index++; result.scan!.examined++
  }
  if (!result.scan!.complete) result.nextCursor = cursor()
  if (result.userMessages?.length && options.readMoteInputSource) {
    // Reading the optional location never expands the original scan or displaces a body.
    let available: number | undefined
    for (const message of result.userMessages) {
      const key = sessionUserMessageMoteInputKey(message)
      if (!key) continue
      const moteSource = await options.readMoteInputSource(key)
      if (!moteSource) continue
      available ??= budgetBytes - 1024 - Buffer.byteLength(JSON.stringify(result))
      const added = Buffer.byteLength(JSON.stringify({ moteSource })) - 1
      if (added <= available) {
        message.moteSource = moteSource
        available -= added
      }
    }
  }
  return result
}
