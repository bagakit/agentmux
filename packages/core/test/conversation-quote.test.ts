import { describe, expect, it, vi } from 'vitest'
import { conversationRecordId } from '@agentmux/conversation/semantics'
import { conversationQuotePreview, formatConversationQuote, parseConversationQuote, readConversationRecordLocation } from '../src/conversation-quote.js'

const reference = { sourceSessionId: 'source', messageId: 'message', quote: 'A & B', note: 'Which one?' }
const historical = 'Source Agent Session: "source"\nRegarding message "message":\n> A & B\n\n批注： Which one?'

describe('conversation annotation as authored text', () => {
  it.each(['local', 'remote'])('round-trips an opaque %s record, selected bytes and user note', host => {
    const value = { sourceSessionId: '会话>"<&\r\n\t', messageId: JSON.stringify([host, 'source', 'a"\\b']),
      quote: '\n\r\n\\ &amp; &#13; <sample/>\n</amux:quote>\n</amux:conversation-quote>\n\n{{note}}\r',
      note: '  留言\r\n</amux:conversation-quote>\n\n{{source}}\n' + historical + '\n' + formatConversationQuote(reference) + '\t ' }
    const wire = formatConversationQuote(value)
    expect(wire).toContain('&lt;/amux:conversation-quote&gt;')
    expect(wire.startsWith(value.note + '\n\n<amux:conversation-quote ')).toBe(true)
    expect(parseConversationQuote(wire)).toEqual(value)
  })

  it.each(['local', 'remote', undefined])('reveals the original native record fields and retains route %s', route => {
    const original = conversationRecordId({ hostId: 'record-host', agentSessionId: reference.sourceSessionId,
      source: { kind: 'native', providerId: 'provider', nativeSessionId: 'native&session', recordId: 'record"key' } })
    const messageId = route ? JSON.stringify([route, original]) : original
    expect(readConversationRecordLocation(messageId)).toEqual({ ...(route ? { routeHostId: route } : {}), hostId: 'record-host',
      agentSessionId: reference.sourceSessionId, source: { kind: 'native', providerId: 'provider', nativeSessionId: 'native&session', recordId: 'record"key' } })
    const wire = formatConversationQuote({ ...reference, messageId })
    expect(wire.startsWith(reference.note + '\n\n<')).toBe(true)
    expect(wire).toContain('record-host="record-host" kind="native" provider="provider" native-session="native&amp;session" record="record&quot;key"')
    expect(wire).not.toContain('message-id=')
    expect(wire.includes('route-host=')).toBe(route !== undefined)
    expect(parseConversationQuote(wire)).toEqual({ ...reference, messageId })
  })

  it('preserves an unqualified captured host and a different record session', () => {
    const messageId = conversationRecordId({ agentSessionId: 'original', source: { kind: 'captured', recordId: 'first' } })
    const wire = formatConversationQuote({ ...reference, messageId })
    expect(wire).toContain('source-session="source" record-session="original" kind="captured" record="first"')
    expect(parseConversationQuote(wire)).toEqual({ ...reference, messageId })
  })

  it.each(['[ "host","session","captured","record"]', '["route","raw-key"]', '["host","session","unknown","record"]'])(
    'preserves a noncanonical or unrecognized location byte-for-byte', messageId => {
      const wire = formatConversationQuote({ ...reference, messageId })
      expect(readConversationRecordLocation(messageId)).toBeNull()
      expect(wire).toContain('message-id="')
      expect(parseConversationQuote(wire)).toEqual({ ...reference, messageId })
    })

  it('keeps the quote readable after an author inserts, edits or deletes all preceding prose', () => {
    const wire = formatConversationQuote(reference)
    for (const note of ['', '既有草稿\n\n新增留言', '💬 ' + formatConversationQuote(reference)]) {
      const edited = note + wire.slice(reference.note.length)
      expect(parseConversationQuote(edited)).toEqual({ ...reference, note })
    }
    expect(parseConversationQuote(wire.replace('A &amp; B', 'different quote'))).toBeNull()
  })

  it('previews bounded notes in complete current and historical messages', () => {
    for (const text of [formatConversationQuote(reference), historical]) {
      expect(conversationQuotePreview(text, 5)).toBe('Which')
      expect(conversationQuotePreview(text, 0)).toBe('')
    }
    expect(conversationQuotePreview('ordinary text', 5)).toBeNull()
  })

  it('reads a long quote from its footer without scanning the body, even when the note includes a complete envelope', () => {
    const note = '💬 ' + formatConversationQuote(reference) + '\n 嵌套示例后仍是留言。'
    const quote = 'X'.repeat(100_000)
    const text = formatConversationQuote({ ...reference, note, quote })
    const slices = vi.spyOn(String.prototype, 'slice')
    let read: string | null, inspected: number[]
    try {
      read = conversationQuotePreview(text, note.length + 8)
      inspected = slices.mock.results.map(result => (result.value as string).length)
    } finally { slices.mockRestore() }
    expect(read).toBe(note)
    expect(Math.max(...inspected)).toBeLessThanOrEqual(4096)
    expect(conversationQuotePreview(text.replace('version="1" source-session="source" message-id="message">\n' + quote,
      'version="2" source-session="source" message-id="message">\n' + quote), 7)).toBeNull()
    expect(conversationQuotePreview(historical + quote, 5)).toBeNull()
    expect(conversationQuotePreview(text.replace(/span=\d+(?= -->\n<\/amux:conversation-quote>$)/u, 'span=2'), 7)).toBeNull()
  })

  it('reads the full historical header, every quote line, and the unchanged note', () => {
    const messageId = JSON.stringify(['remote', '"record"\\tail'])
    const note = '留言\n\n批注： 这也是留言。'
    const sourceSessionId = 'one"\ntwo'
    const text = 'Source Agent Session: ' + JSON.stringify(sourceSessionId) + '\nRegarding message ' + JSON.stringify(messageId) +
      ':\n> First\r\n> \n> > last\\\n> \n\n批注： ' + note
    expect(parseConversationQuote(text)).toEqual({ sourceSessionId, messageId, quote: 'First\r\n\n> last\\\n', note })
    expect(parseConversationQuote(historical)).toEqual(reference)
  })

  it.each([
    'ordinary prose\n' + historical, historical.slice(historical.indexOf('Regarding message')),
    historical.replace('> A & B', '> A\nB'), historical.replace('"message"', 'null'),
    historical.replace('批注： ', 'Comment: '), historical.slice(0, historical.indexOf('Which')),
    historical + '\n\n' + historical, historical.replace('"source"', '""'),
    formatConversationQuote(reference).replace('version="1"', 'version="2"'),
    formatConversationQuote(reference).replace('source-session="source"', 'source-session=""'),
    formatConversationQuote(reference).replace('&amp;', '&unknown;'),
    formatConversationQuote(reference).replace('&amp;', '<nested/>'),
    formatConversationQuote(reference).replace('Which one?\n\n<', 'Which one?\n<'),
    formatConversationQuote(reference) + '\ntrailing prose',
    formatConversationQuote(reference).replace('message-id="message"', 'record="message"'),
    formatConversationQuote(reference).replace('message-id="message"', 'unknown="x" message-id="message"')
  ])('leaves incomplete, mixed or malformed text untouched (%#)', text => {
    expect(parseConversationQuote(text)).toBeNull()
  })
})
