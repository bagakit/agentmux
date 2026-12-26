import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { AgentMuxError } from './errors.js'
import type { AgentMuxClient } from './client.js'
import type { AgentSessionHistoryItem, AgentTimelineItem, AgentSessionHistorySource, AgentSessionHistoryDescriptor, AgentCapturedTimelineRead, AgentCapturedTimelinePage, AgentSessionHistoryPage, AgentSessionHistoryPageOptions } from './types.js'
import { readAgentSessionHistoryQuery } from './session-history-query.js'
import { selectResponseTiming } from './turn-timing.js'
import { observeModelUsage, type AgentModelUsage } from './model-usage.js'
import { latestFollowUpReply } from './agent-follow-up-prompts.js'
import type { AgentPromptInputKey } from './agent-prompt-condition.js'
import type { AgentInputMoteSource } from './mote/input-source.js'
import type { CapturedUserPage } from './captured-history-contract.js'

export * from './session-history-read-codec.js'
export type { AgentTurnTiming, AgentResponseTiming } from './turn-timing.js'
import { validateSessionHistoryReadInput, isSessionHistoryQuery, type AgentSessionContextReference, type AgentSessionHistoryReadInput, type AgentSessionHistoryReadPage, type AgentSessionHistoryReadEntry } from './session-history-read-codec.js'

export type AgentSessionHistoryReader = Pick<AgentMuxClient, 'sessionHistorySources' | 'sessionTimeline' | 'sessionHistoryPage' | 'sessionHistoryResource'>
export type NativeUsagePage = AgentSessionHistoryPage & { earlierResponses?: AgentModelUsage['responses']; turnTiming?: import('./turn-timing.js').AgentTurnTiming }
type Reader = Pick<AgentSessionHistoryReader, 'sessionHistorySources' | 'sessionTimeline' | 'sessionHistoryPage'> & Partial<Pick<AgentSessionHistoryReader, 'sessionHistoryResource'>> & Partial<Pick<AgentMuxClient, 'readAgentSessionHistory'>>
/** Host-local owner port, never a wire parameter or caller-supplied source fact. */
export type AgentSessionHistoryReadContext = { signal?: AbortSignal; resolveSource?: (agentSessionId: string) => Promise<AgentSessionHistoryDescriptor>; readCapturedHistory?: (agentSessionId: string, input?: AgentCapturedTimelineRead) => Promise<AgentCapturedTimelinePage>
  readCapturedUserMessages?: (agentSessionId: string, input: AgentCapturedTimelineRead) => Promise<CapturedUserPage>
  readPinnedNativeHistory?: (agentSessionId: string, options: AgentSessionHistoryPageOptions, source: AgentSessionHistorySource) => Promise<NativeUsagePage>
  readMoteInputSource?: (key: AgentPromptInputKey) => Promise<AgentInputMoteSource | undefined>
  qualifyFollowUp?: (item: AgentSessionHistoryItem, source: AgentSessionHistorySource, atHead: boolean, backgroundInputAt?: number) => Promise<boolean>
}
type Cursor = AgentSessionContextReference & { version: 1; source: 'captured' | 'native';
  revision?: string; index: number; offset: number; nativeCursor?: string; nativeLimit?: number; captured?: { epoch: string; throughSequence: number; beforeFirstSequence?: number } }
// A cursor is a scoped read continuation, not a second history ledger. Host restart invalidates it.
const cursorKey = randomBytes(32)
const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const fail = (message: string, code = 'INVALID_AGENT_SESSION_HISTORY_OPTIONS'): never => {
  throw new AgentMuxError(message, code)
}
function encode(cursor: Cursor): string {
  const body = Buffer.from(JSON.stringify(cursor)).toString('base64url')
  return body + '.' + createHmac('sha256', cursorKey).update(body).digest('base64url')
}
function decode(input: AgentSessionHistoryReadInput): Cursor {
  if (!input.cursor) return { version: 1, hostId: input.hostId, agentSessionId: input.agentSessionId, source: input.source, index: 0, offset: 0 }
  try {
    const parts = input.cursor.split('.')
    if (parts.length !== 2) throw new Error('cursor')
    const signed = createHmac('sha256', cursorKey).update(parts[0]!).digest()
    const signature = Buffer.from(parts[1]!, 'base64url')
    if (signed.length !== signature.length || !timingSafeEqual(signed, signature)) throw new Error('signature')
    const cursor = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8')) as Cursor
    if (cursor.version !== 1 || cursor.hostId !== input.hostId || cursor.agentSessionId !== input.agentSessionId || cursor.source !== input.source ||
      !Number.isSafeInteger(cursor.index) || cursor.index < 0 || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0) throw new Error('scope')
    return cursor
  } catch { return fail('History cursor belongs to another source, was changed, or expired. Read the first page again.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED') }
}

/** Read at the semantic Host, before any RPC serialization; never connect or operate a Run. */
export async function readAgentSessionHistory(client: Reader, input: AgentSessionHistoryReadInput, options: AgentSessionHistoryReadContext = {}): Promise<AgentSessionHistoryReadPage> {
  validateSessionHistoryReadInput(input)
  options.signal?.throwIfAborted()
  // A directly supplied SDK owner can observe usage without processing delivery receipts.
  if ((input.kind === 'model-usage' || input.kind === 'turn-timing') && !options.resolveSource && !options.readPinnedNativeHistory && client.readAgentSessionHistory) {
    return await client.readAgentSessionHistory(input, options.signal ? { signal: options.signal } : {})
  }
  if (input.kind === 'turn-timing' && !options.readPinnedNativeHistory) {
    return fail('A pinned native timing reader is required.', 'AGENT_SESSION_HISTORY_UNSUPPORTED')
  }
  if (input.source === 'captured' && !options.readCapturedHistory) {
    if (client.readAgentSessionHistory) return await client.readAgentSessionHistory(input, options.signal ? { signal: options.signal } : {})
    return fail('The original captured history reader is unavailable; its recent display window cannot certify full history.', 'AGENT_SESSION_HISTORY_CAPTURE_UNCONFIRMED')
  }
  if (isSessionHistoryQuery(input)) return await readAgentSessionHistoryQuery(client, input, options)
  const cursor = decode(input)
  const descriptor = options.resolveSource ? await options.resolveSource(input.agentSessionId)
    : (await client.sessionHistorySources({ agentSessionId: input.agentSessionId, ...(options.signal ? { signal: options.signal } : {}) }))
      .find(entry => entry.hostId === input.hostId && entry.agentSessionId === input.agentSessionId)
  if (!descriptor || descriptor.hostId !== input.hostId || descriptor.agentSessionId !== input.agentSessionId) return fail('No exact retained Session exists at the requested Host.', 'UNKNOWN_AGENT_SESSION')
  const limit = input.limit ?? (input.kind === 'follow-ups' ? 12 : 30)
  let items: Array<AgentSessionHistoryItem | AgentTimelineItem | null>, revision: string, afterNative: string | null = null
  let nativeSource: AgentSessionHistorySource | undefined, capturedPage: AgentCapturedTimelinePage | undefined
  if (input.source === 'captured') {
    capturedPage = await options.readCapturedHistory!(input.agentSessionId, { ...cursor.captured, limit: cursor.nativeLimit ?? limit })
    if(capturedPage.agentSessionId!==input.agentSessionId) return fail('Captured history belongs to another Session.','CONTROL_PROTOCOL_ERROR')
    items=capturedPage.records.map(record=>record.item)
    revision=digest(JSON.stringify([capturedPage.stream.epoch,capturedPage.stream.sequence]))
  } else {
    const query = {
      limit: cursor.nativeLimit ?? limit, ...(cursor.nativeCursor === undefined ? {} : { cursor: cursor.nativeCursor }), ...(options.signal ? { signal: options.signal } : {})
    }
    const handle = descriptor.history?.nativeHandle
    let page: NativeUsagePage
    if ((input.kind === 'model-usage' || input.kind === 'turn-timing') && options.readPinnedNativeHistory) {
      if (handle?.kind !== 'provider') return fail('The original native usage source is unconfirmed.', 'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE')
      page = await options.readPinnedNativeHistory(input.agentSessionId, query, { providerId: handle.providerId, nativeSessionId: handle.sessionId })
    } else page = await client.sessionHistoryPage(input.agentSessionId, query)
    if (page.agentSessionId !== input.agentSessionId || !handle ||
      page.source.providerId !== descriptor.history?.providerId || page.source.nativeSessionId !== handle.sessionId) {
      return fail('Native history belongs to another Session source.', 'CONTROL_PROTOCOL_ERROR')
    }
    if (input.kind === 'turn-timing') {
      options.signal?.throwIfAborted()
      if (!page.turnTiming) return fail('No response timing observations from the original Provider.', 'AGENT_SESSION_HISTORY_UNSUPPORTED')
      const budgetBytes = input.maxBytes ?? 64 * 1024
      const responses = input.timingDetails === 'retries' ? page.turnTiming.responses :
        page.turnTiming.responses.map(row => selectResponseTiming(row, input.timingDetails === true))
      // Reserve the same envelope allowance as usage; keep a contiguous recent tail.
      let remaining = budgetBytes - 2048, start = responses.length
      while (start && (remaining -= Buffer.byteLength(JSON.stringify(responses[start - 1])) + 1) >= 0) start--
      const turnTiming = { truncated: start > 0 || page.turnTiming.truncated, responses: responses.slice(start) }
      const result: AgentSessionHistoryReadPage = {
        hostId: input.hostId, sourceHostId: descriptor.hostId, agentSessionId: input.agentSessionId, source: 'native',
        nativeSource: page.source, kind: input.kind, availability: 'available', revision: digest(JSON.stringify(turnTiming)),
        order: 'chronological-page', items: [], nextCursor: null, budgetBytes, turnTiming
      }
      if (Buffer.byteLength(JSON.stringify(result)) > budgetBytes - 1024) return fail('Response timing exceeds the requested budget.', 'AGENT_SESSION_HISTORY_BUDGET')
      return result
    }
    if (input.kind === 'model-usage') {
      options.signal?.throwIfAborted()
      const modelUsage = observeModelUsage(page.items, page.nextCursor !== null, Date.now())
      if (options.readPinnedNativeHistory && page.earlierResponses?.length) {
        // Keep the newest receipts within the original wire budget.
        let available = (input.maxBytes ?? 64 * 1024) - 2048 - Buffer.byteLength(JSON.stringify(modelUsage))
        let included = 0
        for (const receipt of page.earlierResponses) {
          available -= Buffer.byteLength(JSON.stringify(receipt)) + 1
          if (available < 0) break
          included++
        }
        modelUsage.responses.unshift(...page.earlierResponses.slice(0, included).reverse())
      }
      const result: AgentSessionHistoryReadPage = {
        hostId: input.hostId, sourceHostId: descriptor.hostId, agentSessionId: input.agentSessionId,
        source: 'native', nativeSource: page.source, kind: input.kind, availability: 'available',
        revision: digest(JSON.stringify({ ...modelUsage, observedAt: undefined })), order: 'chronological-page',
        items: [], nextCursor: null, budgetBytes: input.maxBytes ?? 64 * 1024, modelUsage
      }
      if (Buffer.byteLength(JSON.stringify(result)) > result.budgetBytes - 1024) return fail('Model usage exceeds the requested budget.', 'AGENT_SESSION_HISTORY_BUDGET')
      return result
    }
    if (input.kind === 'follow-ups') {
      let reply = latestFollowUpReply(page.items)
      if (input.expectedRun && reply && !await options.qualifyFollowUp?.(reply.item, page.source, reply.atHead, reply.backgroundInputAt)) reply = undefined
      const item = reply?.item
      const result: AgentSessionHistoryReadPage = { hostId: input.hostId, sourceHostId: descriptor.hostId, agentSessionId: input.agentSessionId,
        source: 'native', nativeSource: page.source, kind: 'follow-ups', availability: item ? 'available' : 'empty',
        revision: digest(JSON.stringify(item ?? null)), order: 'chronological-page', items: [], nextCursor: null, budgetBytes: input.maxBytes ?? 64 * 1024,
        ...(item && reply ? { followUpReply: { recordId: item.id, atHead: reply.atHead, prompts: reply.prompts,
          ...(reply.throughTurnId ? { throughTurnId: reply.throughTurnId } : {}),
          ...(item.turnId === undefined ? {} : { turnId: item.turnId }) } } : {}) }
      if (Buffer.byteLength(JSON.stringify(result)) > result.budgetBytes - 1024) return fail('Follow-up drafts exceed the requested budget.', 'AGENT_SESSION_HISTORY_BUDGET')
      return result
    }
    items = page.items
    nativeSource = page.source
    afterNative = page.nextCursor
    revision = digest(JSON.stringify(page))
  }
  if (cursor.revision !== undefined && cursor.revision !== revision) {
    return fail('History changed during this read. Restart from the first page; no content was skipped.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
  }
  if (cursor.index > items.length || cursor.offset && cursor.index === items.length) return fail('History cursor exceeds its source.')
  const budgetBytes = input.maxBytes ?? 64 * 1024
  const result: AgentSessionHistoryReadPage = { hostId: input.hostId, sourceHostId: descriptor.hostId, agentSessionId: input.agentSessionId,
    source: input.source, revision, availability: items.length ? 'available' : 'empty',
    order: input.source === 'captured' ? 'newest-first' : 'chronological-page', items: [], nextCursor: null, budgetBytes,
    ...(nativeSource ? { nativeSource } : {}), ...(capturedPage ? { capturedStream: capturedPage.stream } : {}) }
  let index = cursor.index, offset = cursor.offset
  const continuation = (nextIndex: number, nextOffset: number): string | null => {
    const captured = capturedPage ? {epoch:capturedPage.stream.epoch,throughSequence:capturedPage.stream.sequence,...(cursor.captured?.beforeFirstSequence===undefined?{}:{beforeFirstSequence:cursor.captured.beforeFirstSequence})} : undefined
    if (nextIndex < items.length) return encode({ ...cursor, revision, index: nextIndex, offset: nextOffset,
      nativeLimit: cursor.nativeLimit ?? limit,...(captured?{captured}:{}) })
    if(capturedPage?.nextBeforeFirstSequence!==null && capturedPage?.nextBeforeFirstSequence!==undefined) return encode({version:1,hostId:input.hostId,agentSessionId:input.agentSessionId,source:input.source,
      index:0,offset:0,nativeLimit:cursor.nativeLimit??limit,captured:{epoch:capturedPage.stream.epoch,throughSequence:capturedPage.stream.sequence,beforeFirstSequence:capturedPage.nextBeforeFirstSequence}})
    return input.source === 'native' && afterNative !== null
      ? encode({ version: 1, hostId: input.hostId, agentSessionId: input.agentSessionId, source: input.source,
          index: 0, offset: 0, nativeCursor: afterNative, nativeLimit: cursor.nativeLimit ?? limit }) : null
  }
  const fits = (entry: AgentSessionHistoryReadEntry, next: string | null): boolean =>
    Buffer.byteLength(JSON.stringify({ ...result, items: [...result.items, entry], nextCursor: next })) <= budgetBytes - 1024
  while (index < items.length && result.items.length < limit) {
    const item = items[index]!
    if (item === null) {
      if (offset) return fail('The original captured version body is unavailable. Retain its partial read and exact cursor.', 'AGENT_CONVERSATION_VERSION_UNAVAILABLE')
      index++; continue
    }
    const bytes = Buffer.from(JSON.stringify(item))
    if (offset > bytes.length) return fail('History cursor exceeds its item.')
    const next = continuation(index + 1, 0)
    const whole: AgentSessionHistoryReadEntry = { kind: 'item', item }
    if (offset === 0 && fits(whole, next)) {
      result.items.push(whole); index++; offset = 0; continue
    }
    // Return exact JSON bytes, including resource parts/provenance; reconstruct before interpreting.
    const fragment = (length: number): AgentSessionHistoryReadEntry => ({ kind: 'fragment', itemId: item.id,
      encoding: 'json-utf8-base64', sha256: digest(bytes), offsetBytes: offset, totalBytes: bytes.length,
      dataBase64: bytes.subarray(offset, offset + length).toString('base64') })
    let low = 0, high = bytes.length - offset
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (fits(fragment(middle), continuation(offset + middle === bytes.length ? index + 1 : index,
        offset + middle === bytes.length ? 0 : offset + middle))) low = middle
      else high = middle - 1
    }
    if (!low) break
    result.items.push(fragment(low)); offset += low
    if (offset === bytes.length) { index++; offset = 0 }
    break
  }
  result.nextCursor = continuation(index, offset)
  result.availability = result.items.length ? 'available' : 'empty'
  if (Buffer.byteLength(JSON.stringify(result)) > budgetBytes - 1024) return fail('History continuation cannot fit the requested budget. Increase --max-bytes.', 'AGENT_SESSION_HISTORY_BUDGET')
  if (index < items.length && result.items.length === 0) return fail('History continuation cannot fit the requested budget. Increase --max-bytes.', 'AGENT_SESSION_HISTORY_BUDGET')
  return result
}
