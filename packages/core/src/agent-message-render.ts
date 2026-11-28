import { encodeAmuxAttribute, encodeAmuxText, renderAmuxProtocol } from './amux-protocol.js'
import { sameConnectionApplication } from './connections-contract.js'
import { DOMParser, onWarningStopParsing, type Element } from '@xmldom/xmldom'
import type { AgentMuxMessageEnvelope } from './agent-message-envelope.js'
import type { AgentSessionHistoryQuestionAnswer, AgentTimelineItem } from './types.js'
import { channelTranscriptQuoteJson, parseChannelTranscriptQuote, type ChannelTranscriptQuote } from './channel-quote.js'
import { parseChannelActorProfileObservation, type ChannelActorProfile } from './channel-profile.js'
import { parseConnectionActor } from './room-binding-codec.js'
import type { ConnectionActor } from './connections-contract.js'
import { composeOutboundMessage } from './agent-outbound-message.js'
import { AGENTMUX_A2A_REMINDER } from './agent-messaging-guidance.js'
import { browserInputContextJson, parseBrowserInputContext, type BrowserInputContext } from './browser-input-context.js'
import { AMUX_PROTOCOL_DEFINITIONS, AMUX_CONTINUE_MARKER, formatAmuxTriggerNote, readAmuxSourceReference, readAmuxTriggerNote, type AmuxTriggerKind, formatAmuxReactionMarker, isAmuxReactionCode, type AmuxProtocolDeclaration } from './amux-protocol-definition.js'
import { parseCapsuleAnswer } from './capsule-answer.js'
import { parseGoalConfirmation } from './goal-confirmation.js'

export { formatGoalConfirmation, parseGoalConfirmation } from './goal-confirmation.js'

export { AGENTMUX_PROTOCOL_CATALOG, type AgentMuxProtocolCatalogEntry } from './amux-protocol.js'

export { AMUX_PROTOCOL_DEFINITIONS, type AmuxTriggerKind, type AmuxProtocolDeclaration, type AmuxProtocolId } from './amux-protocol-definition.js'

/**
 * Source plus unchanged authored body. Core authorizes identity before delivery;
 * this human reading surface does not authenticate itself and carries no machine receipt.
 *
 * **Separated from `agent-global-message-queue.ts` on purpose.** The queue module imports
 * `node:crypto` / `node:fs` / `node:path` and is not renderer-safe; barrel re-exporting it into
 * the renderer bundle graph makes Vite/rollup fail on "isAbsolute is not exported by
 * __vite-browser-external" (memory: renderer-value-import-of-core-barrel-breaks-packaging).
 *
 * Keeping this pure-string render in its own module lets renderer code depend on the wrapper
 * shape via a specific import path without dragging node:* into its bundle.
 */
function reminderText(text: string): string {
  return renderAmuxProtocol('a2a', 'reminder', { text: encodeAmuxText(text) })
}

export function renderAgentMuxMessageEnvelope(envelope: Pick<AgentMuxMessageEnvelope, 'messageId' | 'sender' | 'senderSessionId' | 'body' | 'channelProfile' | 'channelQuote'>): string {
  if (envelope.sender.kind === 'agent-session' && envelope.senderSessionId !== null) {
    return renderMessageFrame([agentMessageNode(envelope.senderSessionId, envelope.messageId)], AGENTMUX_A2A_REMINDER, envelope.body)
  }
  if (envelope.sender.kind === 'human') return renderHumanMessage(envelope.messageId, envelope.body)
  if (envelope.sender.kind === 'external') {
    const sender = envelope.sender
    const attributes = channelAttributes({ actor: sender.actor, externalConversationId: sender.externalConversationId,
      externalMessageId: sender.externalMessageId, ...(envelope.channelProfile?.profile ? { profile: envelope.channelProfile.profile } : {}) })
    const body = renderAmuxProtocol('channel', 'wire', { attributes, body: envelope.body })
    return envelope.channelQuote ? renderChannelTranscriptQuote(envelope.channelQuote) + '\n' + body : body
  }
  // Unverified text cannot acquire an author by formatting.
  return envelope.body
}

function agentMessageNode(sender: string, id: string): string {
  return renderAmuxProtocol('a2a', 'agent', { sender: encodeAmuxAttribute(sender), mid: encodeAmuxAttribute(id) })
}

function renderMessageFrame(nodes: readonly string[], reminder?: string, body?: string): string {
  const items = [...nodes, ...(reminder === undefined ? [] : [reminderText(reminder)])].join('\n')
  const frame = renderAmuxProtocol('a2a', 'envelope', { items })
  return body === undefined ? frame : renderAmuxProtocol('a2a', 'direct', { header: frame, body })
}

export function renderHumanMessage(id: string, body: string): string {
  return renderAmuxProtocol('a2a', 'human', { mid: encodeAmuxAttribute(id), body })
}

export function renderHumanQuestionReply(id: string, answers: readonly AgentSessionHistoryQuestionAnswer[]): string {
  return renderAmuxProtocol('a2a', 'human-answer', { mid: encodeAmuxAttribute(id), answers: answers.map(({ questionId, prompt, answer }) =>
    renderAmuxProtocol('a2a', 'answer', { questionId: encodeAmuxAttribute(questionId), prompt: encodeAmuxText(prompt ?? ''), answer: encodeAmuxText(answer) })
  ).join('\n') })
}

/** A distinct whole frame. Ordinary H2A bodies stay opaque even when they contain a QA tag. */
export function readHumanQuestionReply(text: string): { messageId: string; answers: AgentSessionHistoryQuestionAnswer[] } | undefined {
  const head = /^<amux><msg h2a id="([^"\r\n]+)" answer>\n/u.exec(text)
  const end = '\n</msg></amux>'
  if (!head || !text.endsWith(end)) return
  const messageId = decodeMessageAttribute(head[1]!)
  if (!messageId) return
  try {
    const root = new DOMParser({ onError: onWarningStopParsing }).parseFromString(
      '<answers>' + text.slice(head[0].length, -end.length) + '</answers>', 'text/xml').documentElement
    if (!root) return
    const answers = Array.from(root.childNodes).filter((node): node is Element => node.nodeType === 1).flatMap(node => {
      const questionId = node.getAttribute('id'), prompt = node.firstChild?.textContent ?? '', answer = node.lastChild?.textContent ?? ''
      return questionId && answer.trim() ? [{ questionId, ...(prompt ? { prompt } : {}), answer }] : []
    })
    if (answers.length && new Set(answers.map(answer => answer.questionId)).size === answers.length &&
      renderHumanQuestionReply(messageId, answers) === text) return { messageId, answers }
  } catch { return }
}

export function readCapturedHumanQuestionReply(item: AgentTimelineItem) {
  return item.questionReply && item.content ? readHumanQuestionReply(item.content) : undefined
}

type AgentMuxMessageReading = {
  declaredHumanMessageId?: string
  declaredTrigger?: AmuxTriggerKind
  protocol?: AmuxProtocolDeclaration
  reminder?: { raw: string; text: string }
  /** Complete input-leading declarations, preserved as original source spans. */
  declaredContexts?: readonly { raw: string; inputContext?: BrowserInputContext }[]
  /** The opening line of a text-only declaration when there is no independent message. */
  declarationHeadline?: string
  /** Parsed text declaration only; never an authenticated author or input grant. */
  declaredChannel?: AgentMuxChannelDeclaration
  /** Declared history only. The original Host owns its range and input authority. */
  declaredChannelQuote?: { quote: ChannelTranscriptQuote; raw: string }
}

export type AgentMuxChannelDeclaration = {
  actor: ConnectionActor
  externalConversationId: string
  externalMessageId: string
  profile?: ChannelActorProfile
  raw: string
}

function channelAttributes(channel: Omit<AgentMuxChannelDeclaration, 'raw'>): string {
  const fields = [ ['domain', channel.actor.application.domain], ['app-id', channel.actor.application.appId], ...(channel.actor.application.issuer === undefined ? [] : [['issuer', channel.actor.application.issuer]]),
    ['id-type', channel.actor.idType], ['user-id', channel.actor.userId], ['conversation-id', channel.externalConversationId], ['message-id', channel.externalMessageId],
    ...(channel.profile?.name === undefined ? [] : [['name', channel.profile.name]]),
    ...(channel.profile?.avatarUrl === undefined ? [] : [['avatar-url', channel.profile.avatarUrl]]),
    ...(channel.profile === undefined ? [] : [['observed-at', String(channel.profile.observedAt)]]) ]
  return fields.map(([key, value]) => key + '="' + encodeAmuxAttribute(value!) + '"').join(' ')
}

/** Parse the producer header only. The complete body, including nested closing tags, stays opaque. */
function parseChannel(text: string): AgentMuxMessagePrefix | null {
  const header = /^<amux:channel ([^\r\n]+)>\n/u.exec(text), closing = `\n</${AMUX_PROTOCOL_DEFINITIONS.channel.tag}>`
  if (!header || !text.endsWith(closing)) return null
  try {
    const document = new DOMParser({ onError: onWarningStopParsing }).parseFromString(`<channel ${header[1]}/>`, 'text/xml'), root = document.documentElement
    if (!root || root.tagName !== 'channel' || root.childNodes.length || Array.from(document.childNodes).some(node => node !== root) ||
      !attributes(root, ['domain', 'app-id', 'id-type', 'user-id', 'conversation-id', 'message-id'], ['issuer', 'name', 'avatar-url', 'observed-at'])) return null
    const actor = parseConnectionActor({ application: { domain: root.getAttribute('domain'), appId: root.getAttribute('app-id'), ...(root.hasAttribute('issuer') ? { issuer: root.getAttribute('issuer') } : {}) }, idType: root.getAttribute('id-type'), userId: root.getAttribute('user-id') })
    const externalConversationId = root.getAttribute('conversation-id')!, externalMessageId = root.getAttribute('message-id')!
    if ([externalConversationId, externalMessageId].some(value => /[\u0000-\u001f\u007f]/u.test(value))) return null
    let profile: ChannelActorProfile | undefined
    const observedAt = root.getAttribute('observed-at'), name = root.getAttribute('name'), avatarUrl = root.getAttribute('avatar-url')
    if (observedAt !== null) {
      profile = parseChannelActorProfileObservation({ actor, state: 'observed', checkedAt: Number(observedAt), freshness: 'current',
        profile: { observedAt: Number(observedAt), ...(name === null ? {} : { name }), ...(avatarUrl === null ? {} : { avatarUrl }) } }).profile!
    } else if (name !== null || avatarUrl !== null) return null
    const declaration = { actor, externalConversationId, externalMessageId, ...(profile ? { profile } : {}) }
    if (renderAmuxProtocol('channel', 'header', { attributes: channelAttributes(declaration) }) + '\n' !== header[0]) return null
    return { kind: 'content', sourceLabel: profile?.name ?? `${actor.userId} · ${actor.application.domain}`, declaredAgentSessionId: null,
      body: text.slice(header[0].length, -closing.length), declaredChannel: { ...declaration, raw: text } }
  } catch { return null }
}

export type AgentMuxMessagePrefix = AgentMuxMessageReading & ({
  kind: 'content'
  /** A declaration in the text, never an authenticated sender. */
  sourceLabel: string
  declaredAgentSessionId: string | null
  body: string
  declaredMessageId?: string
  packet?: AgentMuxMessagePacket
  references?: never
} | {
  kind: 'references'
  /** The referenced authors are not the author of this notification. */
  sourceLabel: ''
  declaredAgentSessionId: null
  body: ''
  declaredMessageId?: never
  packet?: never
  references: readonly AgentMuxMessageReference[]
})

export type AgentMuxMessageReference = {
  /** These remain declarations; authorization belongs to the original journal reader. */
  declaredAgentSessionId: string
  declaredMessageId: string
  raw: string
}

export type AgentMuxMessagePacket = {
  /** All packet metadata is authored declaration, never verified identity or time. */
  profile: string
  name: string
  time: string
  parts: readonly (
    | { kind: 'text'; text: string }
    | { kind: 'citation'; from: string; reference?: string; text: string }
  )[]
}

/** Only a reading wire; the caller owns the original records and notice input identity. */
export function renderAgentMuxMessageReferences(references: readonly { senderSessionId: string; messageId: string }[], reminder?: string): string {
  if (references.length === 0) return ''
  return renderMessageFrame(references.map(reference => agentMessageNode(reference.senderSessionId, reference.messageId)), reminder)
}

function attributes(element: Element, required: readonly string[], optional: readonly string[] = []): boolean {
  const names = Array.from(element.attributes).map(attribute => attribute.name)
  return required.every(name => names.includes(name)) &&
    names.every(name => (required.includes(name) || optional.includes(name)) && Boolean(element.getAttribute(name)?.trim()))
}

/** Interpret the existing single packet shape. Invalid input stays authored text. */
function parsePacket(text: string): AgentMuxMessagePacket | null {
  if (!/^<bagakit-msg(?:\s|>)/u.test(text) || !text.trimEnd().endsWith('</bagakit-msg>') || /<!|<\?/u.test(text)) return null
  try {
    const document = new DOMParser({ onError: onWarningStopParsing }).parseFromString(text, 'text/xml')
    const root = document.documentElement
    if (!root || root.tagName !== 'bagakit-msg' || !attributes(root, ['type', 'name', 'time'])) return null
    if (Array.from(document.childNodes).some(node => node !== root && (node.nodeType !== 3 || node.textContent?.trim()))) return null
    const time = root.getAttribute('time')!
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(time) || !Number.isFinite(Date.parse(time)) ||
      new Date(`${time.slice(0, 19)}Z`).toISOString().slice(0, 19) !== time.slice(0, 19)) return null
    const parts: AgentMuxMessagePacket['parts'][number][] = []
    for (const node of Array.from(root.childNodes)) {
      if (node.nodeType === 3) {
        parts.push({ kind: 'text', text: node.textContent ?? '' })
      } else if (node.nodeType === 1) {
        const cite = node as Element
        if (cite.tagName !== 'cite' || !attributes(cite, ['from'], ['ref']) ||
          Array.from(cite.childNodes).some(child => child.nodeType !== 3) || !cite.textContent?.trim()) return null
        const reference = cite.getAttribute('ref')
        parts.push({ kind: 'citation', from: cite.getAttribute('from')!, text: cite.textContent,
          ...(reference === null ? {} : { reference }) })
      } else return null
    }
    if (!parts.some(part => part.text.trim())) return null
    return { profile: root.getAttribute('type')!, name: root.getAttribute('name')!, time, parts }
  } catch {
    return null
  }
}

/** A reading projection only; authored declarations never become System facts. */
function parseDeclaredContexts(text: string): AgentMuxMessagePrefix | null {
  const opening = '<amux>'
  if (!text.startsWith(opening)) return null
  const declaredContexts: { raw: string; inputContext?: BrowserInputContext }[] = []
  let headline: string | undefined
  let start = 0, previousEnd = 0
  while (text.startsWith(opening, start)) {
    const message = parseAgentMuxMessageFrame(text.slice(start))
    if (message) return declaredContexts.length ? { ...message, declaredContexts } : message
    const closing = text.indexOf('</amux>', start + opening.length)
    if (closing < 0) return null
    const end = closing + '</amux>'.length
    const raw = text.slice(start, end)
    if (/<!|<\?/u.test(raw)) return null
    // A Browser declaration bounds its reference and ends before the opaque original body.
    const browser = /^<amux>\n<context kind="browser" version="1">\n([^\r\n]+)\n<\/context>\n(?:([\s\S]+)\n)?<\/amux>$/u.exec(raw)
    if (browser) {
      const [, json, reference] = browser
      if (reference !== undefined && readAmuxSourceReference(reference)?.tail !== '') return null
      try {
        const inputContext = parseBrowserInputContext(JSON.parse(json!))
        if (browserInputContextJson(inputContext) !== json) return null
        declaredContexts.push({ raw, inputContext })
        return { kind: 'content', sourceLabel: '', declaredAgentSessionId: null, declaredContexts, body: text.slice(end) }
      } catch { return null }
    }
    let declaredTrigger: AmuxTriggerKind | undefined
    try {
      const document = new DOMParser({ onError: onWarningStopParsing }).parseFromString(raw, 'text/xml')
      const root = document.documentElement
      if (!root || root.tagName !== 'amux' || root.attributes.length !== 0 || Array.from(document.childNodes).some(node => node !== root)) return null
      const children = Array.from(root.childNodes)
      const trigger = readAmuxTriggerNote(raw.slice('<amux>\n'.length))
      // Only a leading trigger belongs to this producer. A complete wire example after
      // ordinary platform guidance may be the user's original body.
      if (start > 0 && trigger) return { kind: 'content', sourceLabel: '', declaredAgentSessionId: null, declaredContexts, body: text.slice(previousEnd) }
      if (trigger && children.length === 3 && children[1]?.nodeName === AMUX_PROTOCOL_DEFINITIONS.trigger.tag) {
        // Match the producer's complete encoding. Guidance remains escaped text and the body stays opaque.
        const note = (children[2]?.textContent ?? '').slice(1, -1)
        if (composeOutboundMessage({ amux: formatAmuxTriggerNote(trigger.kind, note) }) !== raw) return null
        declaredTrigger = trigger.kind
      } else {
        if (children.some(node => node.nodeType !== 3)) return null
        if (!headline) {
          const line = /^([^\r\n]{1,120})([^\r\n])?/u.exec(root.textContent?.trimStart() ?? '')
          if (line) headline = line[1]!.trimEnd() + (line[2] ? '…' : '')
        }
      }
    } catch {
      return null
    }
    declaredContexts.push({ raw })
    if (declaredTrigger) return { declaredTrigger, kind: 'content', sourceLabel: '', declaredAgentSessionId: null, declaredContexts, body: text.slice(end) }
    // Newline separators join declarations; the next line's indentation is authored tail.
    const next = end + (/^(?:\r?\n)*/u.exec(text.slice(end))?.[0].length ?? 0)
    // A partly authored or unknown second declaration keeps the entire input readable.
    if (/^<amux(?:\s|>|$)/u.test(text.slice(next))) {
      if (!text.startsWith(opening, next)) return null
      previousEnd = end
      start = next
    } else {
      const body = text.slice(end)
      return { kind: 'content', sourceLabel: '', declaredAgentSessionId: null, declaredContexts, body,
        ...(headline && !body.trim() ? { declarationHeadline: headline } : {}) }
    }
  }
  return null
}

/** Native inputs and captured deliveries share this reading grammar; copying keeps original bytes. */
export function parseAgentMuxMessagePrefix(text: string): AgentMuxMessagePrefix | null {
  const hasPlatformContext = text.startsWith('<amux>')
  const contexts = hasPlatformContext ? parseDeclaredContexts(text) : null
  if (hasPlatformContext && !contexts) return null
  if (contexts?.kind === 'references' || contexts?.declaredMessageId !== undefined || contexts?.declaredHumanMessageId !== undefined) return contexts
  if (contexts?.declaredTrigger || contexts?.declaredContexts?.some(context => context.inputContext)) return contexts
  // Only newline separators join a following declaration; indentation remains authored text.
  const remainder = contexts ? contexts.body.replace(/^(?:\r?\n)*/u, '') : text
  const reference = readAmuxSourceReference(remainder)
  if (reference) return { kind: 'content', sourceLabel: '', declaredAgentSessionId: null,
    declaredContexts: [...contexts?.declaredContexts ?? [], { raw: reference.raw }], body: reference.tail }
  const sender = parseSenderPrefix(remainder)
  return sender && contexts?.declaredContexts ? { ...sender, declaredContexts: contexts.declaredContexts } : sender ?? contexts
}

function decodeMessageAttribute(encoded: string): string | null {
  try {
    const root = new DOMParser({ onError: onWarningStopParsing }).parseFromString(`<attribute value="${encoded}" />`, 'text/xml').documentElement
    const value = root?.getAttribute('value')
    return value?.trim() && encodeAmuxAttribute(value) === encoded ? value : null
  } catch { return null }
}

function parseReminder(raw: string): AgentMuxMessageReading['reminder'] | null {
  if (!raw.startsWith('<reminder>') || !raw.endsWith('</reminder>') || raw.slice('<reminder>'.length, -'</reminder>'.length).includes('<')) return null
  try {
    const document = new DOMParser({ onError: onWarningStopParsing }).parseFromString(raw, 'text/xml')
    const root = document.documentElement
    if (!root || root.tagName !== 'reminder' || root.attributes.length !== 0 ||
      Array.from(document.childNodes).some(node => node !== root) ||
      Array.from(root.childNodes).some(node => node.nodeType !== 3)) return null
    return { raw, text: root.textContent ?? '' }
  } catch { return null }
}

/** Read a whole message frame without interpreting declarations in its body. */
export function parseAgentMuxMessageFrame(text: string): AgentMuxMessagePrefix | null {
  const reply = readHumanQuestionReply(text)
  if (reply) return { kind: 'content', sourceLabel: '', declaredAgentSessionId: null,
    declaredHumanMessageId: reply.messageId, body: reply.answers.map(item => item.answer).join('\n\n') }
  const humanOpening = /^<amux><msg h2a id="([^"\r\n]+)">\n/u.exec(text)
  if (humanOpening) {
    const closing = '\n</msg></amux>'
    const bodyEnd = text.length - closing.length
    if (bodyEnd < humanOpening[0].length || !text.endsWith(closing)) return null
    const id = decodeMessageAttribute(humanOpening[1]!)
    return id ? { kind: 'content', sourceLabel: '', declaredAgentSessionId: null,
      declaredHumanMessageId: id, body: text.slice(humanOpening[0].length, bodyEnd) } : null
  }
  const opening = '<amux>\n', closing = '\n</amux>'
  if (!text.startsWith(opening + '<msg ')) return null
  const boundary = text.indexOf(closing, opening.length)
  if (boundary < 0) return null
  const tail = text.slice(boundary + closing.length)
  if (tail && !tail.startsWith('\n\n')) return null
  const content = text.slice(opening.length, boundary)
  const reminderOffset = content.indexOf('\n<reminder>')
  const reminder = reminderOffset < 0 ? undefined : parseReminder(content.slice(reminderOffset + 1))
  if (reminder === null) return null
  const rows = (reminderOffset < 0 ? content : content.slice(0, reminderOffset)).split('\n')
  const body = tail.slice(2)
  const human = rows.length === 1 && /^<msg h2a id="([^"\r\n]+)" \/>$/u.exec(rows[0]!)
  if (human) {
    const id = decodeMessageAttribute(human[1]!)
    return id && tail ? { kind: 'content', sourceLabel: '', declaredAgentSessionId: null,
      declaredHumanMessageId: id, body, ...(reminder ? { reminder } : {}) } : null
  }
  const references: AgentMuxMessageReference[] = []
  for (const row of rows) {
    const match = /^<msg a2a id="([^"\r\n]+)" from="([^"\r\n]+)" \/>$/u.exec(row)
    const id = match && decodeMessageAttribute(match[1]!)
    const sender = match && decodeMessageAttribute(match[2]!)
    if (!id || !sender) return null
    references.push({ declaredAgentSessionId: sender, declaredMessageId: id, raw: row })
  }
  if (!tail) return { kind: 'references', sourceLabel: '', declaredAgentSessionId: null, body: '', references, ...(reminder ? { reminder } : {}) }
  if (references.length !== 1) return null
  const { declaredAgentSessionId, declaredMessageId } = references[0]!
  const packet = parsePacket(body)
  return { kind: 'content', sourceLabel: `Agent ${declaredAgentSessionId}`, declaredAgentSessionId, declaredMessageId,
    body: packet ? packet.parts.map(part => part.text).join('') : body, ...(reminder ? { reminder } : {}), ...(packet ? { packet } : {}) }
}

export function renderChannelTranscriptQuote(quote: ChannelTranscriptQuote): string {
  return renderAmuxProtocol('channel-quote', 'wire', { json: channelTranscriptQuoteJson(quote) })
}

/** Validate retained wire with the original reader, never today's formatter. */
export function channelQuoteWireMatchesEnvelope(wire: string, envelope: Pick<AgentMuxMessageEnvelope, 'sender' | 'body' | 'channelQuote' | 'channelProfile'>): boolean {
  const reading = parseAgentMuxMessagePrefix(wire), channel = reading?.declaredChannel
  return envelope.sender.kind === 'external' && !!envelope.channelQuote && !!reading?.declaredChannelQuote && !!channel && reading.kind === 'content' &&
    reading.body === envelope.body && channelTranscriptQuoteJson(reading.declaredChannelQuote.quote) === channelTranscriptQuoteJson(envelope.channelQuote) &&
    sameConnectionApplication(channel.actor.application, envelope.sender.actor.application) &&
    channel.actor.idType === envelope.sender.actor.idType && channel.actor.userId === envelope.sender.actor.userId &&
    channel.externalConversationId === envelope.sender.externalConversationId && channel.externalMessageId === envelope.sender.externalMessageId &&
    JSON.stringify(channel.profile) === JSON.stringify(envelope.channelProfile?.profile ?? undefined)
}

function parseQuotedChannel(text: string): AgentMuxMessagePrefix | null {
  const match = /^<amux:quote version="1">\n([^\r\n]+)\n<\/amux:quote>\n/u.exec(text)
  if (!match) return null
  try {
    const quote = parseChannelTranscriptQuote(JSON.parse(match[1]!))
    if (renderChannelTranscriptQuote(quote) + '\n' !== match[0]) return null
    const current = parseChannel(text.slice(match[0].length)), channel = current?.declaredChannel
    if (!current || !channel || !sameConnectionApplication(quote.application, channel.actor.application) ||
      quote.externalConversationId !== channel.externalConversationId || quote.range.throughMessageId !== channel.externalMessageId) return null
    return { ...current, declaredChannelQuote: { quote, raw: match[0].slice(0, -1) } }
  } catch { return null }
}

function parseSenderPrefix(text: string): AgentMuxMessagePrefix | null {
  const quoteStart = `<${AMUX_PROTOCOL_DEFINITIONS['channel-quote'].tag}`
  if (text.startsWith(quoteStart) && /^[\s/>]|^$/u.test(text.slice(quoteStart.length, quoteStart.length + 1))) return parseQuotedChannel(text)
  const channelStart = `<${AMUX_PROTOCOL_DEFINITIONS.channel.tag}`
  if (text.startsWith(channelStart) && /^[\s/>]|^$/u.test(text.slice(channelStart.length, channelStart.length + 1))) return parseChannel(text)
  const packet = parsePacket(text)
  if (packet) return { kind: 'content', sourceLabel: packet.name, declaredAgentSessionId: null,
    body: packet.parts.map(part => part.text).join(''), packet }
  const protocol = parseStandaloneProtocol(text)
  return protocol ? { kind: 'content', sourceLabel: '', declaredAgentSessionId: null, body: '', protocol } : null
}

/** Only a complete standalone declaration is projected. Opaque bodies are never XML-parsed. */
function parseStandaloneProtocol(text: string): AmuxProtocolDeclaration | null {
  if (text === AMUX_CONTINUE_MARKER) return { id: 'continue', tag: AMUX_PROTOCOL_DEFINITIONS.continue.tag, attributes: [], body: null, raw: text }
  const reactionOpening = `<${AMUX_PROTOCOL_DEFINITIONS.reaction.tag} `
  if (text.startsWith(reactionOpening) && text.endsWith(' />')) {
    const code = text.slice(reactionOpening.length, -3)
    if (isAmuxReactionCode(code) && text === formatAmuxReactionMarker(code)) {
      return { id: 'reaction', tag: AMUX_PROTOCOL_DEFINITIONS.reaction.tag, attributes: [], body: null, raw: text, code }
    }
  }
  const capsuleAnswer = parseCapsuleAnswer(text)
  if (capsuleAnswer) return { id: 'capsule-answer', tag: AMUX_PROTOCOL_DEFINITIONS['capsule-answer'].tag,
    attributes: [{ name: 'version', value: '1' }], body: null, raw: text, capsuleAnswer }
  const goalConfirmation = parseGoalConfirmation(text)
  if (goalConfirmation) return { id: 'goal-confirmation', tag: AMUX_PROTOCOL_DEFINITIONS['goal-confirmation'].tag,
    attributes: [], body: text.slice(text.indexOf('\n') + 1, text.lastIndexOf('\n')), raw: text }
  const header = /^<amux:([a-z][a-z0-9-]*)((?: +[a-z][a-z0-9-]*="[^<>"\r\n]*")*) *(\/?)>/u.exec(text)
  if (!header) return null
  const tag = `amux:${header[1]}`
  // A malformed known format cannot borrow the generic card's validity.
  if (tag === 'amux:a2a' || Object.values(AMUX_PROTOCOL_DEFINITIONS).some(definition => definition.tag === tag)) return null
  const selfClosing = header[3] === '/'
  const closing = `</${tag}>`
  if (selfClosing ? text.length !== header[0].length : !text.endsWith(closing)) return null
  const body = selfClosing ? null : text.slice(header[0].length, -closing.length)
  try {
    const document = new DOMParser({ onError: onWarningStopParsing }).parseFromString(`<declaration${header[2]}/>`, 'text/xml')
    const element = document.documentElement
    if (!element || element.tagName !== 'declaration' || element.childNodes.length || Array.from(document.childNodes).some(node => node !== element)) return null
    const attrs = Array.from(element.attributes).map(attribute => ({ name: attribute.name, value: attribute.value }))
    if (new Set(attrs.map(attribute => attribute.name)).size !== attrs.length) return null
    // xmldom decodes numeric references without enforcing XML 1.0 character ranges.
    if (attrs.some(attribute => !/^[\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]*$/u.test(attribute.value))) return null
    return { tag, attributes: attrs, body, raw: text }
  } catch { return null }
}
