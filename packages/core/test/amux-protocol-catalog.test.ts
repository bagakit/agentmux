import { AGENTMUX_PROTOCOL_CATALOG, AMUX_PROTOCOL_DEFINITIONS, getAmuxProtocolTemplate, renderAmuxProtocol } from '../src/amux-protocol.js'
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseAgentMuxMessagePrefix, renderAgentMuxMessageEnvelope } from '../src/agent-message-render.js'
import { projectFollowUpPrompts } from '../src/agent-follow-up-prompts.js'
import { composeAgentPrompt, composeOutboundMessage, formatAmuxTriggerNote } from '../src/agent-outbound-message.js'
import { DEFAULT_AGENT_CONTINUITY_CONTINUATION } from '../src/agent-session-recovery/continuity-contract.js'
import { promptReactionMessage, PROMPT_REACTION_STARTERS } from '../src/prompt-reaction.js'
import { parseConversationQuote } from '../src/conversation-quote.js'
import { formatGoalConfirmation } from '../src/goal-confirmation.js'
import { parseAmuxObjectLink } from '../src/sharing.js'

describe('source-owned amux reading catalog', () => {
  it('keeps the public Goal entry parameters on both bootstrap and role templates', () => {
    const entry = 'read-goal {{role}} [literal](guide.md "amux:ref")'
    const bootstrap = renderAmuxProtocol('agent-runtime', 'bootstrap', {
      self: 'whoami', space: 'space', naming: 'name', messaging: 'message', goal: entry
    })
    const role = renderAmuxProtocol('goal-task', 'role', {
      role: 'manager', identity: '{}', task: 'review', entry
    })
    for (const text of [bootstrap, role]) expect(text.split(entry)).toHaveLength(2)
  })

  it('uses actual production formats and retains the real reaction producer boundary', () => {
    expect(AGENTMUX_PROTOCOL_CATALOG.length).toBeGreaterThan(0)
    expect(AGENTMUX_PROTOCOL_CATALOG.map(entry => entry.id)).toEqual(Object.keys(AMUX_PROTOCOL_DEFINITIONS))
    for (const entry of AGENTMUX_PROTOCOL_CATALOG) {
      expect(entry.examples.length).toBeGreaterThan(0)
      for (const example of entry.examples) {
        if (entry.form === 'link') expect(parseAmuxObjectLink(example.wire)).toEqual({ kind: 'agent', agentSessionId: 'SID' })
        else if (entry.form === 'frame') expect(example.wire).toMatch(/^--- amux : (?:File|Browser) ---\n[\s\S]+\n-----$/u)
        else if (entry.id === 'follow-ups') {
          const reply = projectFollowUpPrompts({ id: 'answer', kind: 'assistant-message', contentParts: [
            { kind: 'text', contentEligibility: 'public', text: 'Done.\n\n' + example.wire }] })
          expect(reply.followUpPrompts).toEqual(JSON.parse(getAmuxProtocolTemplate('follow-ups', 'example-questions')))
        } else if (entry.id === 'conversation-quote') {
          expect(parseConversationQuote(example.wire)).toEqual({ sourceSessionId: 'SESSION', messageId: 'MESSAGE', quote: 'The second paragraph.', note: 'Please expand this point.' })
        } else if (entry.id === 'mote-group') {
          const message = composeAgentPrompt('Original group message', example.wire)
          expect(message.text).toContain('&lt;amux:mote-group&gt;')
          expect(parseAgentMuxMessagePrefix(message.text)?.body).toBe('\n\nOriginal group message')
        } else if (entry.form !== 'prompt') expect(parseAgentMuxMessagePrefix(example.wire), entry.id).not.toBeNull()
      }
    }
    const marker = AGENTMUX_PROTOCOL_CATALOG.find(entry => entry.id === 'continue')!.examples[0]!.wire
    expect(marker).toBe(DEFAULT_AGENT_CONTINUITY_CONTINUATION)
    const original = promptReactionMessage(PROMPT_REACTION_STARTERS[0]!, { kind: 'captured', agentSessionId: 'SID', recordId: 'RID' })
    expect(original.agentMuxNote.split('\n')[0]).toBe(AGENTMUX_PROTOCOL_CATALOG.find(entry => entry.id === 'reaction')!.examples[0]!.wire)
    const realWire = composeOutboundMessage({ amux: original.agentMuxNote, user: original.prompt })
    expect(realWire).toContain('&lt;amux:reaction ok /&gt;')
    expect(parseAgentMuxMessagePrefix(realWire)?.protocol).toBeUndefined()
    expect(parseAgentMuxMessagePrefix(realWire)?.body).toBe('\n\n' + original.prompt)
  })

  it('reads the original template and expands opaque values once in the delivered format', () => {
    const template = getAmuxProtocolTemplate('context', 'wire')
    const raw = '{{content}} <source>\r'
    const delivered = composeOutboundMessage({ amux: raw, user: 'Original {{body}}' })
    expect(template).toContain('{{content}}')
    expect(delivered).toBe(renderAmuxProtocol('context', 'wire', { content: '{{content}} &lt;source&gt;&#13;' }) + '\n\nOriginal {{body}}')
    expect(AGENTMUX_PROTOCOL_CATALOG.find(entry => entry.id === 'context')?.templates).toContainEqual({ name: 'wire', text: template })
  })

  it('retains the original discussion addresses and literal Note reference data', () => {
    const tab = 'amux://tab/ORIGINAL_TAB'
    expect(renderAmuxProtocol('focus-tab-discussion', 'discussion', { tab }).endsWith('\n\n' + tab)).toBe(true)
    const region = 'amux://region/ORIGINAL_REGION'
    const snapshot = renderAmuxProtocol('note-discussion', 'unsaved')
    const data = { schema: 'agentmux.note-agent-context.v1', body: '{{region}} <amux:continue />' }
    const context = renderAmuxProtocol('note-discussion', 'context', { snapshot, region, json: JSON.stringify(data) })
    expect(context).toContain(snapshot)
    expect(context).toContain(region)
    expect(JSON.parse(context.split('Note reference data (JSON):\n')[1]!)).toEqual(data)
  })

  it.each(['heartbeat', 'calendar', 'automation'] as const)('keeps a %s declaration apart from the original instruction and any sender it quotes', kind => {
    const body = renderAgentMuxMessageEnvelope({ messageId: 'example', sender: { kind: 'agent-session', agentSessionId: 'author' }, senderSessionId: 'author', body: '  body\r\n' })
    const system = formatAmuxTriggerNote(kind, 'Original <source> & receipt.\r\n')
    const { text, systemContext } = composeAgentPrompt(body, system)
    expect(systemContext).toBe(system)
    const raw = `<amux>\n<trigger kind="${kind}"/>\nOriginal &lt;source&gt; &amp; receipt.&#13;\n\n</amux>`
    expect(text).toBe(raw + '\n\n' + body)
    expect(parseAgentMuxMessagePrefix(text)).toEqual({ kind: 'content', sourceLabel: '', declaredAgentSessionId: null,
      declaredTrigger: kind, declaredContexts: [{ raw }], body: '\n\n' + body })
  })

  it('classifies only the complete registered platform declaration', () => {
    const human = 'Mote main heartbeat. Continue the calendar automation.'
    expect(parseAgentMuxMessagePrefix(composeAgentPrompt(human, 'Read the original instructions.').text)?.declaredTrigger).toBeUndefined()
    const quoted = composeAgentPrompt(human, formatAmuxTriggerNote('heartbeat', 'Example.')).text
    const ordinary = parseAgentMuxMessagePrefix(composeAgentPrompt(quoted, 'Read the original instructions.').text)
    expect(ordinary?.declaredTrigger).toBeUndefined()
    expect(ordinary?.body).toBe('\n\n' + quoted)
    for (const header of ['<trigger kind="invented"/>', '<trigger kind="heartbeat" actor="agent"/>', '<trigger kind="calendar"/><trigger kind="automation"/>']) {
      expect(parseAgentMuxMessagePrefix(`<amux>\n${header}\nOriginal source.\n</amux>\n\n${human}`)).toBeNull()
    }
  })

  it('checks nonempty real source literals for unregistered named formats', () => {
    const dir = fileURLToPath(new URL('../src/', import.meta.url))
    const found = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.ts')).flatMap(name =>
      [...readFileSync(dir + name, 'utf8').matchAll(/<amux:([a-z][a-z0-9-]*)/gu)].map(match => ({ name, tag: `amux:${match[1]}` })))
    expect(found.length).toBeGreaterThan(0)
    const declared = new Set<string>(Object.values(AMUX_PROTOCOL_DEFINITIONS).map(entry => entry.tag))
    // Some named frames are emitted inside another protocol, such as a group's quiet reply.
    for (const entry of AGENTMUX_PROTOCOL_CATALOG) for (const template of entry.templates) {
      const frame = /^<(amux:[a-z][a-z0-9-]*)[\s>/]/u.exec(template.text)
      if (frame) declared.add(frame[1]!)
    }
    expect(found.filter(item => !declared.has(item.tag))).toEqual([])
  })

  it.each([
    ['<amux:continue />', 'continue'], ['<amux:reaction ok />', 'reaction'],
    ['<amux:future-label />', undefined], ['<amux:a2a-future />', undefined]
  ])('reads a complete independent declaration: %s', (wire, id) => {
    const reading = parseAgentMuxMessagePrefix(wire)
    expect(reading).toMatchObject({ kind: 'content', sourceLabel: '', declaredAgentSessionId: null,
      body: '', protocol: { raw: wire, body: null } })
    expect(reading?.protocol?.id).toBe(id)
  })

  it('reads an adjacent extension and a Goal declaration with previously written prose', () => {
    const extension = '<amux:quote-note>opaque</amux:quote-note>'
    expect(parseAgentMuxMessagePrefix(extension)?.protocol).toMatchObject({ tag: 'amux:quote-note', raw: extension, body: 'opaque' })
    const current = formatGoalConfirmation({ goalUrl: 'amux://goal/GOAL?runtime=RUNTIME&namespace=NAMESPACE', alignmentRevision: 2, operationId: 'original-confirmation' })
    const older = current.slice(0, current.indexOf('>') + 1) + '\nEarlier wording &amp; the original owner.\n</amux:goal>'
    expect(parseAgentMuxMessagePrefix(older)?.protocol).toMatchObject({ id: 'goal-confirmation', raw: older, body: 'Earlier wording &amp; the original owner.' })
    expect(composeAgentPrompt(undefined, older).text).toBe(older)
    expect(parseAgentMuxMessagePrefix(older.replace('&amp;', '&missing;'))).toBeNull()
  })

  it('decodes only header attributes, preserving opaque body including entities and nested protocol samples', () => {
    const body = '\n&unknown; <amux:continue />\r\n<reminder>example</reminder>  '
    const wire = `<amux:future task="A &amp; B" ref="&#65;">${body}</amux:future>`
    const parsed = parseAgentMuxMessagePrefix(wire)!
    expect(parsed.protocol).toEqual({ tag: 'amux:future', attributes: [{ name: 'task', value: 'A & B' }, { name: 'ref', value: 'A' }], body, raw: wire })
    const a2a = renderAgentMuxMessageEnvelope({ messageId: 'MID', sender: { kind: 'agent-session', agentSessionId: 'SID' }, senderSessionId: 'SID', body: wire })
    expect(parseAgentMuxMessagePrefix(a2a)?.body).toBe(wire)
    expect(parseAgentMuxMessagePrefix(a2a)?.protocol).toBeUndefined()
  })

  it.each([
    ' <amux:future />', '<amux:future />\n', 'before <amux:future />', '<amux:future /> after',
    '`<amux:future />`', '```xml\n<amux:future />\n```', '> <amux:future />',
    '<amux:future key="first" key="second" />', '<amux:future key="&missing;" />',
    '<amux:future key="&#0;" />', '<amux:future key="&#xD800;" />', '<amux:future key="\u0000" />', '<amux:future key="\u0001" />',
    '<!DOCTYPE future><amux:future />', '<?xml version="1.0"?><amux:future />',
    '<amux:future key="<nested>" />', '<amux:future key="line\nline" />', '<amux:future bare />',
    '<amux:future>', '<amux:future></amux:different>', '<amux:continue extra="yes" />',
    '<amux:reaction code="ok" />', '<amux:reaction INVALID />', '<amux:a2a from="SID" />'
  ])('keeps incomplete, reserved-invalid or non-standalone input untouched: %s', wire => {
    expect(parseAgentMuxMessagePrefix(wire)).toBeNull()
  })
})
