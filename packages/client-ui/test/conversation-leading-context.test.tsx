// @vitest-environment happy-dom
import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
import { fixtureIso } from '../../../test/fixture-values.mjs'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { composeOutboundMessage } from '@agentmux/core/agent-outbound-message'
import { focusTaskHandoffNote } from '@agentmux/core/focus-task-guidance'
import { projectSessionUserMessages } from '@agentmux/core/session-user-messages'
import { ConversationMessage, type ConversationMessageProps } from '../src/components/ConversationMessage.js'
import { speakerOfUserMessage, type ConversationSpeaker } from '../src/lib/conversation-speaker.js'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'

const { markdownInputs } = vi.hoisted(() => ({ markdownInputs: [] as string[] }))
vi.mock('../src/components/AgentMarkdown.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/components/AgentMarkdown.js')>()
  return { ...actual, AgentMarkdown: (props: Parameters<typeof actual.AgentMarkdown>[0]) => {
    markdownInputs.push(props.content)
    return <actual.AgentMarkdown {...props} />
  } }
})

const context = composeOutboundMessage({ amux: 'Original <application> context & escaped [Message from Agent example].' })
const header = '<amux>\n<msg a2a id="original-message" from="declared-agent" />\n<reminder>Original declared guidance.</reminder>\n</amux>'
const body = '\n\n# Original **body**\n\n    indented code  \n'
const raw = context + '\n\n' + header + '\n\n' + body
let element: HTMLDivElement, root: Root
const copy = vi.fn<ClientUiPlatform['copyText']>(async () => true)
const readDetails = vi.fn(() => ({ sessionId: 'declared-agent', label: 'Current declared Agent', providerId: 'codex', createdAt: _tailFixtureEpoch(0, 0, 1), goals: [] }))
const describe = vi.fn((speaker: ConversationSpeaker) => ({ name: speaker.id === 'declared-agent' ? 'Current declared Agent' : 'Recorded Agent', readDetails }))
const platform: ClientUiPlatform = {
  copyText: copy, overlayContainer: () => document.body, bindComposerFocus: () => () => {},
  renderMessageAvatar: ({ speaker }) => <span data-avatar-role={speaker.role} data-avatar-id={speaker.id} />,
  renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  copy.mockClear(); describe.mockClear(); readDetails.mockClear(); markdownInputs.length = 0
  element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => {
  await act(async () => root.unmount()); element.remove(); window.getSelection()?.removeAllRanges(); vi.unstubAllGlobals()
})
async function render(content: ReactNode) { await act(async () => root.render(<ClientUiProvider platform={platform}>{content}</ClientUiProvider>)) }
function find(selector: string, parent: ParentNode = element): HTMLElement {
  const found = parent.querySelector<HTMLElement>(selector); expect(found, `Actual mounted ${selector}`).not.toBeNull(); return found!
}
async function click(selector: string) { await act(async () => find(selector).click()) }
function card(props: Partial<ConversationMessageProps> = {}) {
  return <ConversationMessage messageId="original-record" content={raw} speaker={{ role: 'unknown', id: 'unknown' }}
    conversationSessionId="recipient" inputSource={{ kind: 'native', providerId: 'codex', nativeSessionId: 'native-session', recordId: 'original-record' }}
    describeSpeaker={describe} status="complete" {...props} />
}

it.each(['claude', 'codex'] as const)('keeps a projected %s native sender unverified and reads the declared Agent on demand', async providerId => {
  const message = projectSessionUserMessages({ agentSessionId: 'recipient', historyPage: {
    agentSessionId: 'recipient', source: { providerId, nativeSessionId: 'native-session' }, nextCursor: null,
    items: [{ id: 'original-record', kind: 'user-message', contentParts: [{ kind: 'text', text: raw }] }]
  } })[0]!
  await render(card({ speaker: speakerOfUserMessage(message), inputSource: message.source, content: message.contentParts }))
  expect(find('.log-turn__who').textContent).toBe('来源待核对')
  expect(element.textContent).not.toContain('declared-agent')
  expect(find('.log-turn').dataset.speakerRole).toBe('unknown')
  expect(find('.conversation-attribution-mark [data-semantic-icon]').dataset.semanticIcon).toBe('conversation.incoming')
  expect(find('.conversation-attribution-label').textContent).toBe('直发声明')
  expect(find('.log-turn__declared-context pre').textContent).toBe(context)
  expect(element.querySelectorAll('.log-turn__declared-context')).toHaveLength(1)
  expect(find('.md-heading').textContent).toBe('# Original body')
  expect(find('pre code').textContent).toBe('indented code  ')
  expect(element.querySelector('.conversation-protocol__original')).toBeNull()
  expect(readDetails).not.toHaveBeenCalled()
  await click('[aria-label="Message details"]')
  expect(find('.conversation-input-details__body .conversation-protocol__original pre').textContent).toBe(raw)
  expect((find('.conversation-protocol__original') as HTMLDetailsElement).open).toBe(false)
  expect(find('.conversation-input-details__body').textContent).toContain('Not recorded · source declared in message')
  expect(find('.conversation-input-details__body').textContent).toContain('This lookup does not authenticate its author')
  expect(find('.conversation-input-details__body').textContent).toContain('Current declared Agent')
  expect(find('.conversation-input-details__body').textContent).toContain('original-record')
  expect(message.author).toEqual({ kind: 'unknown' })
  await click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledExactlyOnceWith(raw, expect.any(Function))
})

it('uses the neutral author cue for a native record without a declaration', async () => {
  await render(card({ content: 'Original native text.', recordedIdentity: true }))
  expect(find('.log-turn__who').textContent).toBe('Author unknown')
  expect(find('.conversation-attribution-mark [data-semantic-icon]').dataset.semanticIcon).toBe('object.user')
  expect(element.textContent).not.toContain('直发声明')
  expect(describe).not.toHaveBeenCalled()
})

it('retains authored leading body newlines in the actual Markdown input and preserves reading DOM across status updates', async () => {
  await render(card())
  // Observe the real Markdown consumer's input, then delegate to its actual rendering.
  const plainBody = '\n\nOriginal plain body  \n'
  const plainRaw = context + '\n\n' + header + '\n\n' + plainBody
  await render(card({ content: plainRaw }))
  const paragraph = find('.log-turn__body .md-input p')
  expect(markdownInputs).toContain(plainBody)
  expect(paragraph.textContent).toContain('Original plain body')
  const selection = window.getSelection()!, range = document.createRange()
  range.selectNodeContents(paragraph); selection.removeAllRanges(); selection.addRange(range)
  const selectedText = selection.toString(), node = selection.anchorNode
  const disclosure = find('.log-turn__declared-context') as HTMLDetailsElement
  disclosure.open = true
  await render(card({ content: plainRaw, status: 'streaming' }))
  expect(find('.log-turn__body .md-input p')).toBe(paragraph)
  expect(find('.log-turn__declared-context')).toBe(disclosure)
  expect(disclosure.open).toBe(true)
  expect(selection.anchorNode).toBe(node)
  expect(selection.toString()).toBe(selectedText)
  await click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledExactlyOnceWith(plainRaw, expect.any(Function))
})

it('reads combined Focus and Browser as one observation and copies the exact native input', async () => {
  const focus = focusTaskHandoffNote({
    scope: { kind: 'project', hostId: 'local', projectSpaceId: 'project' },
    selection: { kind: 'all' }
  })
  const browser = {
    kind: 'browser' as const, version: 1 as const, capturedAt: _tailFixtureEpoch(0, 0, 1),
    browser: { hostId: 'local', browserId: 'original-page', navigationId: null },
    page: { url: 'https://example.org/original' }
  }
  const user = composeOutboundMessage({ inputContext: { ...browser, page: { url: 'https://example.org/example' } } }) + '\n\nOriginal task.'
  const input = composeOutboundMessage({ amux: focus, inputContext: browser, user })
  await render(card({ content: input, contentBoundary: 'wire' }))
  expect(element.querySelectorAll('.conversation-browser-context')).toHaveLength(1)
  expect(find('.conversation-browser-context__data pre').textContent).toContain(focus)
  expect(markdownInputs).toContain(user)
  await click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledExactlyOnceWith(input, expect.any(Function))
})

it('keeps the captured Agent authoritative over a different declaration and copies every original byte', async () => {
  const message = projectSessionUserMessages({ agentSessionId: 'recipient', timeline: { agentSessionId: 'recipient', revision: 1,
    items: [{ id: 'captured', agentSessionId: 'recipient', kind: 'user_message', status: 'complete', source: 'user', title: 'Original submission', content: raw,
      authorAgentSessionId: 'recorded-agent', createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: _tailFixtureEpoch(0, 0, 1) }] } })[0]!
  await render(card({ speaker: speakerOfUserMessage(message), inputSource: message.source, content: message.contentParts }))
  expect(find('.log-turn__who').textContent).toContain('Recorded Agent')
  expect(find('[data-avatar-role]').dataset.avatarId).toBe('recorded-agent')
  expect(find('.log-turn__head').textContent).not.toContain('Declared source')
  expect(find('.log-turn__declared-source').textContent).toBe('Message header: Agent declared-agent')
  await click('[aria-label="Message details"]')
  const facts = find('.conversation-input-details__facts')
  expect([...facts.querySelectorAll('dt')].map(label => [label.textContent, label.nextElementSibling?.textContent])).toContainEqual(['Recorded author', 'agent'])
  expect(message.author).toEqual({ kind: 'agent', agentSessionId: 'recorded-agent' })
  await click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledExactlyOnceWith(raw, expect.any(Function))
})

it('uses the existing declared packet reading, explicit source marker, original contexts and raw Copy', async () => {
  const packet = ("<bagakit-msg type=\"note\" name=\"Packet writer\" time=\"" + fixtureIso() + "\">Original <cite from=\"document\" ref=\"entry:1\">quoted &amp; exact</cite> tail</bagakit-msg>")
  const input = context + '\n\n' + header + '\n\n' + packet
  await render(card({ content: input }))
  expect(find('.log-turn__who').textContent).toBe('来源待核对')
  expect(element.textContent).not.toContain('Packet writer')
  await click('[aria-label="Message details"]')
  expect(find('[role="dialog"] .conversation-protocol__attributes').textContent).toContain('Packet writer')
  expect(find('.log-turn__citation').textContent).toContain('quoted & exact')
  expect(find('.log-turn__citation-ref').textContent).toBe('entry:1')
  expect(find('.log-turn__declared-context pre').textContent).toBe(context)
  await click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledExactlyOnceWith(input, expect.any(Function))
})

it('retains the declared source when complete native text is explicitly expanded and keeps its exact resource identity and Copy', async () => {
  const bytes = Buffer.from(JSON.stringify({ kind: 'text', text: raw })), hash = createHash('sha256').update(bytes).digest('hex')
  const record = { source: { providerId: 'codex', nativeSessionId: 'native-session' }, recordId: 'original-record', turnId: 'original-turn' }
  const part = { kind: 'resource', resourceType: 'text', reference: 'original:content',
    content: { encoding: 'json-utf8', kind: 'text', byteLength: bytes.length, sha256: hash } } as const
  const read = vi.fn<NonNullable<ConversationMessageProps['readHistoryResource']>>(async input => ({
    agentSessionId: 'recipient', ...record, partIndex: input.partIndex, reference: part.reference,
    result: { status: 'fragment', encoding: 'json-utf8', dataBase64: bytes.toString('base64'), byteLength: bytes.length,
      offsetBytes: 0, totalBytes: bytes.length, sha256: hash, nextOffsetBytes: null }
  }))
  await render(card({ content: [part], nativeResourceRecord: record, readHistoryResource: read,
    inputSource: { kind: 'native', ...record.source, recordId: record.recordId } }))
  expect(read).not.toHaveBeenCalled()
  await click('.conversation-resource-text button')
  expect(read).toHaveBeenCalledExactlyOnceWith({ ...record, partIndex: 0, expectedReference: part.reference, offsetBytes: 0, maxBytes: 128 * 1024 })
  expect(find('.conversation-resource-text .log-turn__declared-source').textContent).toBe('Message header: Agent declared-agent')
  expect(find('.conversation-resource-text .log-turn__declared-context pre').textContent).toBe(context)
  expect(markdownInputs).toContain(body)
  expect(find('.log-turn__who').textContent).toBe('You')
  await click('[aria-label="Message details"]')
  expect(find('.conversation-input-details__facts').textContent).toContain('Not recorded · shown as You')
  await click('.conversation-resource-text__controls button')
  expect(copy).toHaveBeenCalledExactlyOnceWith(raw, expect.any(Function))
})

it.each(['    ', '> ', '```text\n'])('does not promote a %j quoted or code sender after valid contexts', async prefix => {
  const tail = prefix + header + '\nLiteral example' + (prefix.startsWith('```') ? '\n```' : '')
  await render(card({ content: context + '\n\n' + tail }))
  expect(find('.log-turn__who').textContent).toBe('You')
  expect(find('[data-avatar-role]').dataset.avatarRole).toBe('human')
  expect(element.textContent).not.toContain('Declared source')
  expect(find('.log-turn__body').textContent).toContain('<msg a2a id="original-message" from="declared-agent" />')
})

it('keeps incomplete declarations literal and ordinary native input on its existing You display default', async () => {
  const incomplete = '<amux>Unclosed\n\n' + header + '\nOriginal body'
  await render(card({ content: incomplete }))
  expect(element.querySelector('.log-turn__declared-context')).toBeNull()
  expect(find('.log-turn__body').textContent).toContain('<amux>')
  expect(find('.log-turn__body').textContent).toContain('<msg a2a id="original-message" from="declared-agent" />')
  await render(card({ content: 'Ordinary original native input' }))
  expect(find('.log-turn__who').textContent).toBe('You')
  await click('[aria-label="Message details"]')
  expect(find('.conversation-input-details__facts').textContent).toContain('Not recorded · shown as You')
})


it('shows the authored tail immediately and reads ordinary declarations from the header in wire order', async () => {
  const long = composeOutboundMessage({ amux: Array.from({ length: 80 }, () => 'Supporting instructions.').join('\n') })
  const second = composeOutboundMessage({ amux: '第二段说明' })
  const wire = long + '\n\n' + second + '\n\n请核对这句话。'
  const message = () => card({ speaker: { role: 'human', id: 'sender' }, content: wire })
  await render(message())
  const paragraph = find('.log-turn__body p')
  expect(paragraph.textContent).toBe('请核对这句话。')
  expect(element.textContent).not.toContain('Declared context')
  expect(element.textContent).not.toContain('Supporting instructions.')
  expect(element.querySelectorAll('.log-turn__head [aria-label="查看 AMUX 协议"]')).toHaveLength(1)
  await click('[aria-label="查看 AMUX 协议"]')
  const inspector = find('[role="dialog"][aria-label="AMUX 协议"]')
  expect([...inspector.querySelectorAll('pre')].map(raw => raw.textContent)).toEqual([long, second])
  await render(message())
  expect(find('.log-turn__body p')).toBe(paragraph)
  expect(find('[role="dialog"]')).toBe(inspector)
  await click('[aria-label="关闭AMUX 协议"]')
  expect(element.querySelector('[role="dialog"]')).toBeNull()
  expect(document.activeElement).toBe(find('[aria-label="查看 AMUX 协议"]'))
  await click('[aria-label="Message details"]')
  expect(find('[role="dialog"][aria-label="消息信息"]').textContent).toContain('original-record')
  expect(element.textContent).not.toContain('Supporting instructions.')
  await click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledExactlyOnceWith(wire, expect.any(Function))
})

it('lets readers distinguish notes without opening them, and preserves the exact original on open and copy', async () => {
  const first = 'Review delivery · Keep title & body aligned'
  const second = 'Collect report · Verify the original terminal'
  const reminder = composeOutboundMessage({ amux: first + '\n\nInspect the exact original Ticket.' })
  await render(<>{card({ content: reminder })}{card({ messageId: 'other-record', content: composeOutboundMessage({ amux: second }) })}</>)
  expect(element.querySelector('[aria-label="查看 AMUX 协议"]')).toBeNull()
  expect(element.querySelector('.log-turn__body p')).toBeNull()
  expect([...element.querySelectorAll('.log-turn__body button')].map(row => row.textContent)).toEqual([first, second])
  await click(`[aria-label="${first}"]`)
  expect(find('[role="dialog"] pre').textContent).toBe(reminder)
  await click('[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledExactlyOnceWith(reminder, expect.any(Function))
})

it('dismisses an open protocol inspector when the original work surface is hidden or removed', async () => {
  const scope = document.createElement('section')
  element.before(scope); scope.append(element)
  try {
    await render(card({ content: context + '\n\nRead this.' }))
    const control = '[aria-label="查看 AMUX 协议"]'
    for (const attribute of ['hidden', 'inert', 'aria-hidden']) {
      await click(control)
      expect(find('[role="dialog"]').getAttribute('aria-label')).toBe('AMUX 协议')
      await act(async () => { scope.setAttribute(attribute, attribute === 'aria-hidden' ? 'true' : ''); await new Promise(resolve => setTimeout(resolve, 0)) })
      scope.removeAttribute(attribute)
      expect(find(control).getAttribute('aria-expanded')).toBe('false')
    }
    await click(control)
    await act(async () => { scope.remove(); await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(element.querySelector('[role="dialog"]')).toBeNull()
  } finally { document.body.append(element); scope.remove() }
})
