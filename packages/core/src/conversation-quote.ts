import { conversationLocationId, readConversationRecordLocation } from './conversation-record-location.js'
import { AMUX_PROTOCOL_DEFINITIONS, encodeAmuxAttribute, encodeAmuxText, renderAmuxProtocol } from './amux-protocol.js'

export { readConversationRecordLocation, type ConversationRecordLocation } from './conversation-record-location.js'

/** Authored reading data. The identifiers do not establish an action target. */
export interface ConversationQuote {
  sourceSessionId: string
  messageId: string
  quote: string
  note: string
}

function attribute(name: string, value: string): string {
  return name + '="' + encodeAmuxAttribute(value) + '"'
}

function locationAttributes(messageId: string, sourceSessionId: string): string {
  const location = readConversationRecordLocation(messageId)
  if (!location) return attribute('message-id', messageId)
  const { routeHostId, hostId, agentSessionId, source } = location
  return [
    ...(routeHostId ? [attribute('route-host', routeHostId)] : []),
    ...(hostId ? [attribute('record-host', hostId)] : []),
    ...(agentSessionId !== sourceSessionId ? [attribute('record-session', agentSessionId)] : []),
    attribute('kind', source.kind),
    ...(source.kind === 'native' ? [attribute('provider', source.providerId), attribute('native-session', source.nativeSessionId)] : []),
    attribute('record', source.recordId)
  ].join(' ')
}

function formatHeader(sourceSessionId: string, messageId: string): string {
  return renderAmuxProtocol('conversation-quote', 'header', {
    source: encodeAmuxAttribute(sourceSessionId), location: locationAttributes(messageId, sourceSessionId)
  })
}

export function formatConversationQuote({ sourceSessionId, messageId, quote, note }: ConversationQuote): string {
  const header = formatHeader(sourceSessionId, messageId)
  const encodedQuote = encodeAmuxText(quote)
  return renderAmuxProtocol('conversation-quote', 'wire', {
    header, quote: encodedQuote, note, span: String(header.length + 1 + encodedQuote.length)
  })
}

const tag = AMUX_PROTOCOL_DEFINITIONS['conversation-quote'].tag
const opening = '\n\n<' + tag + ' '
const closing = '\n</' + tag + '>'
const entities: Readonly<Record<string, string>> = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#9;': '\t', '&#10;': '\n', '&#13;': '\r'
}
function decode(value: string): string {
  return value.replace(/&(?:amp|lt|gt|quot|#9|#10|#13);/gu, entity => entities[entity]!)
}

const legacyOpening = /^Source Agent Session: ("[^\n]*")\nRegarding message ("[^\n]*"):\n/u
const legacySeparator = '\n\n批注： '

/** The historical producer prefixed each quoted line and trimmed the note. */
function parseHistoricalQuote(text: string): ConversationQuote | null {
  const header = legacyOpening.exec(text)
  if (!header) return null
  const end = text.indexOf(legacySeparator, header[0].length)
  if (end < 0) return null
  const lines = text.slice(header[0].length, end).split('\n')
  if (lines.some(line => !line.startsWith('> '))) return null
  const note = text.slice(end + legacySeparator.length)
  if (!note || note !== note.trim() || /(?:^|\n)Source Agent Session: "[^\n]*"\nRegarding message "[^\n]*":\n> /u.test(note)) return null
  try {
    const sourceSessionId: unknown = JSON.parse(header[1]!)
    const messageId: unknown = JSON.parse(header[2]!)
    if (typeof sourceSessionId !== 'string' || !sourceSessionId || JSON.stringify(sourceSessionId) !== header[1] ||
        typeof messageId !== 'string' || !messageId || JSON.stringify(messageId) !== header[2]) return null
    return { sourceSessionId, messageId, quote: lines.map(line => line.slice(2)).join('\n'), note }
  } catch { return null }
}

function messageFromAttributes(fields: ReadonlyMap<string, string>, sourceSessionId: string): string | undefined {
  const opaque = fields.get('message-id')
  if (opaque !== undefined) return opaque
  const kind = fields.get('kind'), recordId = fields.get('record')
  if (!recordId) return undefined
  const providerId = fields.get('provider'), nativeSessionId = fields.get('native-session')
  const source = kind === 'captured' ? { kind, recordId } as const
    : kind === 'native' && providerId && nativeSessionId ? { kind, recordId, providerId, nativeSessionId } as const : null
  if (!source) return undefined
  const hostId = fields.get('record-host'), routeHostId = fields.get('route-host')
  return conversationLocationId({ agentSessionId: fields.get('record-session') ?? sourceSessionId, source,
    ...(hostId ? { hostId } : {}), ...(routeHostId ? { routeHostId } : {}) })
}

// The span counts UTF-16 units from the opening tag through the escaped quote. Editing the note never moves those boundaries relative to the footer.
function quoteBounds(text: string) {
  if (!text.endsWith(closing)) return null
  const end = text.length - closing.length
  const footer = /\n<!-- span=(0|[1-9]\d{0,15}) -->$/u.exec(text.slice(Math.max(0, end - 40), end))
  if (!footer) return null
  const quoteEnd = end - footer[0].length
  const start = quoteEnd - Number(footer[1]) - 2
  return start >= 0 && text.startsWith(opening, start) ? { start, quoteEnd } : null
}

function readHeader(header: string) {
  const fields = new Map<string, string>()
  for (const match of header.matchAll(/ ([a-z-]+)="([^"<\r\n\t]*)"/gu)) fields.set(match[1]!, decode(match[2]!))
  const sourceSessionId = fields.get('source-session')
  if (!sourceSessionId) return null
  const messageId = messageFromAttributes(fields, sourceSessionId)
  if (!messageId) return null
  return { sourceSessionId, messageId }
}

export function parseConversationQuote(text: string): ConversationQuote | null {
  const bounds = quoteBounds(text)
  if (bounds) {
    const { start, quoteEnd } = bounds
    const headerEnd = text.indexOf('\n', start + opening.length)
    const ids = readHeader(text.slice(start + 2, headerEnd))
    if (ids && headerEnd < quoteEnd) {
      const value = { ...ids, quote: decode(text.slice(headerEnd + 1, quoteEnd)), note: text.slice(0, start) }
      if (formatConversationQuote(value) === text) return value
    }
  }
  return text.startsWith('Source Agent Session: ') ? parseHistoricalQuote(text) : null
}

const previewBudget = 4096

/** List readers take only the authored prefix. Large historical or unfamiliar frames keep their ordinary preview. */
export function conversationQuotePreview(text: string, limit: number): string | null {
  const count = Math.max(0, limit)
  if (text.length <= previewBudget) return parseConversationQuote(text)?.note.slice(0, count) ?? null
  const bounds = quoteBounds(text)
  if (!bounds) return null
  const header = text.slice(bounds.start + 2, Math.min(bounds.start + 2 + previewBudget, bounds.quoteEnd))
  const line = header.indexOf('\n')
  if (line < 0) return null
  const ids = readHeader(header.slice(0, line))
  if (!ids) return null
  if (header.slice(0, line) !== formatHeader(ids.sourceSessionId, ids.messageId)) return null
  return text.slice(0, Math.min(bounds.start, count))
}
