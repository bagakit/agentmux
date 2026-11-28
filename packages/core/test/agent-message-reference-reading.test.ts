import { describe, expect, it } from 'vitest'
import { composeOutboundMessage } from '../src/agent-outbound-message.js'
import { AGENTMUX_A2A_REFERENCE_REMINDER } from '../src/agent-messaging-guidance.js'
import { parseAgentMuxMessagePrefix as parse, renderAgentMuxMessageEnvelope as full, renderAgentMuxMessageReferences as references } from '../src/agent-message-render.js'

const records = [{ senderSessionId: 'first-source', messageId: 'first-message' }, { senderSessionId: 'second-source', messageId: 'second-message' }]
const direct = (body: string) => full({ sender: { kind: 'agent-session', agentSessionId: 'first-source' }, senderSessionId: 'first-source', messageId: 'first-message', body })
const row = '<msg a2a id="first-message" from="first-source" />'
const container = (content: string) => `<amux>\n${content}\n</amux>`
const context = composeOutboundMessage({ amux: 'Separate <literal> context & text.' })

describe('A2A reference and full-content reading boundaries', () => {
  it('keeps opaque content independent of nested protocol examples', () => {
    for (const body of ['', '\n  original\r\n\tlast  \n', 'arbitrary <body> & &#13; text',
      '</amux>\n</a2a>\n</amux:a2a>', '<!DOCTYPE authored>\n<?authored?>',
      'before\n<reminder>authored</reminder>\nafter', direct('complete nested example'),
      references(records), 'long content '.repeat(20_000)]) {
      const input = direct(body), reading = parse(input)!
      expect(reading).not.toBeNull()
      expect(reading.kind).toBe('content')
      expect(reading.body).toBe(body)
      expect(reading.declaredAgentSessionId).toBe('first-source')
      expect(reading.declaredMessageId).toBe('first-message')
      expect(reading.references).toBeUndefined()
      const leading = parse(context + '\n\n' + input)!
      expect(leading).not.toBeNull()
      expect(leading.body).toBe(body)
      expect(leading.declaredContexts).toEqual([{ raw: context }])
    }
  })

  it('uses the common container for one reference without inventing a notification author or body', () => {
    const wire = references(records.slice(0, 1))
    expect(wire).toBe(container(row))
    expect(parse(wire)).toEqual({ kind: 'references', sourceLabel: '', declaredAgentSessionId: null, body: '', references: [
      { declaredAgentSessionId: 'first-source', declaredMessageId: 'first-message', raw: row }
    ] })
  })

  it('reads a single container reference and a batch without rewriting original spans or order', () => {
    const wire = references(records), reading = parse(wire)!
    expect(wire).toBe(container(row + '\n<msg a2a id="second-message" from="second-source" />'))
    expect(reading.kind).toBe('references')
    expect(reading.references?.map(item => [item.declaredAgentSessionId, item.declaredMessageId])).toEqual(records.map(item => [item.senderSessionId, item.messageId]))
    expect(reading.references?.map(item => item.raw).join('\n')).toBe(wire.slice('<amux>\n'.length, -'\n</amux>'.length))
    expect(parse(container(row))?.references).toEqual([reading.references![0]])
    expect(parse(context + '\n\n' + wire)).toEqual({ ...reading, declaredContexts: [{ raw: context }] })
  })

  it.each(['', 'Platform <literal> & \r exact\ntext'])('keeps an explicit %j reminder separate from the reference list', reminder => {
    const wire = references(records.slice(0, 1), reminder), reading = parse(wire)!
    expect(wire.startsWith('<amux>\n<msg a2a ')).toBe(true)
    expect(reading.reminder?.text).toBe(reminder)
    expect(reading.references).toHaveLength(1)
    expect(reading.references![0]!.raw).toBe(row)
    expect(reading.reminder?.raw).not.toContain('<literal>')
    expect(reading.body).toBe('')
  })

  it.each([1, 2])('reads the shared original-message bridge separately from %i exact references', count => {
    const selected = records.slice(0, count), reading = parse(references(selected, AGENTMUX_A2A_REFERENCE_REMINDER))!
    expect(reading.kind).toBe('references'); expect(reading.body).toBe('')
    expect(reading.references?.map(item => [item.declaredAgentSessionId, item.declaredMessageId]))
      .toEqual(selected.map(item => [item.senderSessionId, item.messageId]))
    expect(reading.reminder?.text).toBe(AGENTMUX_A2A_REFERENCE_REMINDER)
    expect(reading.reminder?.text).toContain('Read needed originals one at a time by exact MID with amux message read before acting')
    expect(reading.reminder?.text.match(/message --skill/gu)).toHaveLength(1)
    expect(reading.reminder?.text).not.toContain('message read --message-id')
  })

  it('does not manufacture an empty notification', () => {
    expect(references([])).toBe('')
    expect(references([], 'No original messages')).toBe('')
    expect(parse('')).toBeNull()
  })

  it('round-trips canonical identity encoding without normalizing the original values', () => {
    const original = [{ senderSessionId: 'Case:source<&"\t\r\n', messageId: ' thread:0<&"\t\r\n ' }]
    const wire = references(original)
    expect(wire).toContain('&lt;&amp;&quot;&#9;&#13;&#10;')
    expect(parse(wire)?.references?.[0]).toMatchObject({ declaredAgentSessionId: original[0]!.senderSessionId, declaredMessageId: original[0]!.messageId })
  })

  it.each([
    container(row.replace(' />', ' read-via="arbitrary command" />')),
    container(row.replace(' id="first-message"', '')),
    container(row.replace(' />', '/>')),
    container(row.replace('id="first-message" from="first-source"', 'from="first-source" id="first-message"')),
    container(row.replace('first-message', '&#102;irst-message')),
    container(row.replace('first-message', '&unknown;')),
    container(row.replace(' />', ' extra="value" />')),
    container(row + '\n<unknown />'), container(row + '\n\n' + row),
    container(row + '\n<reminder><nested /></reminder>'),
    container(row + '\n<reminder>one</reminder>\n<reminder>two</reminder>'),
    container(row + '\n<a2a from="other" msg-id="other">\nbody\n<reminder>note</reminder>\n</a2a>'),
    container(row.replace(' />', '>\nbody\n</a2a>')),
    container('<!DOCTYPE amux>\n' + row), container('<?instruction?>\n' + row),
    container(row) + '\n', container(row) + 'authored tail',
    '<amux>\r\n' + row + '\r\n</amux>',
    '<amux:a2a from="first-source" msg-id="first-message" read-via="message --skill" />\n',
    '<amux:a2a from="first-source" msg-id="first-message" />',
    direct('body').replace('id="first-message"', 'id="first-message" id="again"'),
    references(records) + '\n\nambiguous inline body'
  ])('retains malformed or ambiguous wire literally rather than decoding a reference: %j', wire => {
    expect(parse(wire)).toBeNull()
  })

  it.each(['    ', '> ', '```text\n'])('does not discover quoted or code-leading references with %j', prefix => {
    const wire = prefix + references(records) + (prefix.startsWith('```') ? '\n```' : '')
    expect(parse(wire)).toBeNull()
    const reading = parse(context + '\n\n' + wire)!
    expect(reading.kind).toBe('content')
    expect(reading.body).toBe('\n\n' + wire)
    expect(reading.references).toBeUndefined()
  })
})
