import { act, type ComponentProps, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryPage, AgentTimelineItem } from '@agentmux/core'
import { composeOutboundMessage } from '@agentmux/core/agent-outbound-message'
import { renderAgentMuxMessageEnvelope } from '@agentmux/core/agent-message-render'
import { createSpeakerResolver } from '../src/lib/conversation-speaker.js'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'
import { conversationMessageSourceKey } from '../src/lib/conversation-message-location.js'
import { StaticActivityView, StaticConversationView } from '../../../apps/desktop/test/helpers/conversation-static-fixture'

const sid = 'mote-presentation-session', source = { providerId: 'codex', nativeSessionId: 'original-native' }
const original = '保留这条完整消息。\n\n下一段也能继续阅读。'
const device = { deviceId: 'original-device', hostId: 'sender-host', name: 'Original device' }
const copy = vi.fn(async () => true)
const platform: ClientUiPlatform = { copyText: copy, overlayContainer: () => document.body, bindComposerFocus: () => () => {},
  renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
let host: HTMLDivElement, root: Root
let revealLoaded: Parameters<NonNullable<ComponentProps<typeof StaticActivityView>['renderReadingTools']>>[1]
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  copy.mockClear(); host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); getSelection()?.removeAllRanges(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const captured = (status: NonNullable<AgentTimelineItem['inputSubmission']>['status'] = 'admitted', joined = false): AgentTimelineItem => ({
  id: 'original-submission', agentSessionId: sid, kind: 'user_message', source: 'user', title: 'Original submission',
  status: 'complete', createdAt: 1000, updatedAt: 2000, content: original, authorHuman: true,
  inputRef: { kind: 'prompt', agentSessionId: sid, expectedRun: { runId: 'original-run' }, submissionId: 'original-submission' },
  inputSubmission: { status, observation: 'closed' }, sourceChannel: 'message-tool', sourceDevice: device,
  ...(joined ? { conversation: { sameEvent: { hostId: 'source-host', agentSessionId: sid, source: { kind: 'native', ...source, recordId: 'native-input' } } } } : {})
})
const native = (joined = false): AgentSessionHistoryPage => ({ agentSessionId: sid, sourceHostId: 'source-host', source, nextCursor: null,
  items: joined ? [{ id: 'native-input', kind: 'user-message', contentParts: [{ kind: 'text', text: original }] }] : [] })
async function render(surface: 'shared' | 'desktop', item: AgentTimelineItem, joined = false, mote = true, locatedMessageKey?: string | null) {
  const timeline = { agentSessionId: sid, sourceHostId: 'source-host', revision: 1, items: [item] }
  const view: ReactNode = surface === 'shared'
    ? <StaticConversationView sessionId={sid} page={native(joined)} timeline={timeline} detailsOnlyMetadata={mote} sourceLabelsInDetails={mote} showInputSource={!mote}
      {...(locatedMessageKey === undefined ? {} : { locatedMessageKey })} />
    : <StaticActivityView sessionId={sid} nativeHistoryPage={native(joined)} timelineSnapshot={timeline} items={timeline.items} capability="complete-events" moteConversation={mote}
      renderReadingTools={(_active, reveal) => { revealLoaded = reveal; return null }} />
  await act(async () => root.render(<ClientUiProvider platform={platform}>{view}</ClientUiProvider>))
}
const card = () => host.querySelector<HTMLElement>('.log-turn[data-speaker-role="human"]')!
const outerMetadata = () => [...card().children].filter(node => node.classList.contains('log-turn__meta')).map(node => node.textContent).join('')
const click = (node: Element, selector: string) => act(async () => node.querySelector<HTMLButtonElement>(selector)!.click())

const channelAuthor: NonNullable<AgentTimelineItem['authorExternal']> = {
  kind: 'external', connectionId: 'original-channel', externalConversationId: 'room', externalMessageId: 'entry',
  actor: { application: { domain: 'chat.example', appId: 'app' }, idType: 'user-id', userId: 'reader' },
  bindingId: 'binding', bindingRevision: 1, grantId: 'grant', grantRevision: 1
}
const profile = { actor: channelAuthor.actor, state: 'observed' as const, freshness: 'current' as const, checkedAt: 1,
  profile: { name: '林夏', avatarUrl: 'https://cdn.example/reader.png', observedAt: 1 } }
const key = { kind: 'message' as const, agentSessionId: sid, expectedRun: { runId: 'original-run' }, messageId: 'channel-entry' }
const incoming: AgentTimelineItem = { id: 'channel-input', agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete',
  title: 'Original input', content: original, createdAt: 1, updatedAt: 2, sourceChannel: 'agent-message', authorExternal: channelAuthor,
  inputRef: key, publicContent: 'confirmed', inputSubmission: { status: 'admitted', observation: 'closed' } }
const wire = composeOutboundMessage({ amux: 'Read the original request before replying.', user: renderAgentMuxMessageEnvelope({
  sender: channelAuthor, senderSessionId: null, messageId: key.messageId, body: original, channelProfile: profile
}) })
const channelPage = (adopted: boolean): AgentSessionHistoryPage => ({ ...native(), items: [
  { id: 'channel-native', kind: 'user-message', contentParts: [{ kind: 'text', text: wire }], ...(adopted ? { conversation: {
    nativeInput: { source, semanticItemId: 'channel-native', textMessage: true, messageId: key.messageId }, adoptedInput: { key }
  } } : {}) }
] })

it.each(['shared', 'desktop'] as const)('shows the channel input once through %s before and after native adoption, with originals on demand', async surface => {
  const timeline = { agentSessionId: sid, sourceHostId: 'source-host', revision: 1, items: [incoming] }
  const draw = async (page: AgentSessionHistoryPage, actor = profile.actor) => {
    const describeSpeaker = createSpeakerResolver({ lookupExternal: () => ({ observation: { ...profile, actor } }) })
    const view = surface === 'shared'
      ? <StaticConversationView sessionId={sid} page={page} timeline={timeline} detailsOnlyMetadata describeSpeaker={describeSpeaker} />
      : <StaticActivityView sessionId={sid} nativeHistoryPage={page} timelineSnapshot={timeline} items={timeline.items} capability="complete-events" moteConversation />
    await act(async () => root.render(<ClientUiProvider platform={platform}>{view}</ClientUiProvider>))
    expect(host.querySelectorAll('[data-conversation-event-id]')).toHaveLength(1)
    const bubble = host.querySelector<HTMLElement>('[data-message-bubble="true"][data-speaker-role="external"]')
    expect(bubble).not.toBeNull()
    expect(bubble!.closest('details')).toBeNull()
    expect(host.querySelectorAll('.log-turn__body')).toHaveLength(1)
    expect(bubble!.querySelector('.log-turn__body')?.textContent).toContain('完整消息')
    expect(host.querySelector('.conversation-original-record')).toBeNull()
    expect(host.textContent).not.toContain('来源未核对')
    expect(host.textContent).not.toContain('Agent 已接收')
    return bubble!
  }
  if (surface === 'shared') {
    const mismatched = await draw(native(), { ...profile.actor, userId: 'another-reader' })
    expect(mismatched.querySelector('img')).toBeNull()
    expect(mismatched.textContent).not.toContain(profile.profile.name)
  }
  const first = await draw(native())
  const body = first.querySelector('.log-turn__body')!
  const selection = document.createRange()
  selection.selectNodeContents(body.querySelector('p')!)
  await act(async () => getSelection()!.addRange(selection))
  const bubble = await draw(channelPage(true))
  expect(bubble.querySelector('.log-turn__body')).toBe(body)
  expect(getSelection()!.toString()).toContain('完整消息')
  // A live selection may hold a previous frame until released.
  await act(async () => getSelection()!.removeAllRanges())
  expect(host.querySelector('.log-turn__body')).toBe(body)
  expect(host.querySelector('.conversation-original-record')).toBeNull()
  if (surface === 'shared') {
    const image = bubble.querySelector('img')!
    expect(image.getAttribute('src')).toBe(profile.profile.avatarUrl)
    await act(async () => image.dispatchEvent(new Event('error')))
    expect(bubble.querySelector('.conversation-channel-avatar')?.textContent).toBe('林')
  }
  await click(bubble, '[aria-label="Copy message"]')
  expect(copy).toHaveBeenLastCalledWith(original, expect.any(Function))
  await click(bubble, '.conversation-receipt-mark')
  expect(bubble.querySelector('[aria-label="投递状态"]')?.textContent).toContain('Agent 已接收')
  await click(document.body, '.conversation-receipt-panel__original')
  const details = document.body.querySelector<HTMLDetailsElement>('.conversation-original-record')!
  expect(details.textContent).toContain('channel-native')
  expect(details.open).toBe(false)
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  const json = details.querySelector<HTMLDetailsElement>('.conversation-original-json')!
  await act(async () => { json.open = true; json.dispatchEvent(new Event('toggle')) })
  expect(json.textContent).toContain(key.messageId)
  expect(bubble.querySelector('.log-turn__body')).toBe(body)
})

it('keeps a channel declaration without verified authorship readable but does not fetch its declared avatar', async () => {
  const lookupExternal = vi.fn()
  await act(async () => root.render(<ClientUiProvider platform={platform}><StaticConversationView sessionId={sid}
    page={channelPage(false)} describeSpeaker={createSpeakerResolver({ lookupExternal })} detailsOnlyMetadata /></ClientUiProvider>))
  expect(host.querySelector('.log-turn__body')?.textContent).toContain('完整消息')
  expect(host.textContent).toContain('来源未核对')
  expect(host.querySelector('img')).toBeNull()
  expect(lookupExternal).not.toHaveBeenCalled()
})

it.each(['shared', 'desktop'] as const)('keeps normal captured provenance in Info through the actual %s consumer', async surface => {
  await render(surface, captured())
  expect(card()).not.toBeNull(); expect(card().querySelector('.log-turn__body')?.textContent).toContain('完整消息')
  expect(outerMetadata()).toBe(''); expect(card().textContent).not.toContain('Original device')
  expect(card().textContent).not.toContain('消息输入'); expect(card().textContent).not.toContain('Agent 已接收')
  const body = card().querySelector('.log-turn__body'), range = document.createRange(); range.selectNodeContents(body!.querySelector('p')!); getSelection()!.addRange(range)
  await click(card(), '[aria-label="Message details"]')
  expect(card().textContent).toContain('Original device'); expect(card().textContent).toContain('original-submission')
  expect(card().textContent).toContain('admitted'); expect(card().textContent).toContain('Agent 已接收')
  expect(card().querySelector('.log-turn__body')).toBe(body); expect(getSelection()!.toString()).toContain('完整消息')
  await click(card(), '[aria-label="Copy message"]'); expect(copy).toHaveBeenLastCalledWith(original, expect.any(Function))
})

it.each(['shared', 'desktop'] as const)('moves the joined native submission into its existing Info in %s', async surface => {
  await render(surface, captured('admitted', true), true)
  expect(host.querySelectorAll('[data-conversation-event-id]')).toHaveLength(1)
  expect(card().querySelector('.conversation-submissions')).toBeNull(); expect(outerMetadata()).toBe('')
  await click(card(), '[aria-label="Message details"]')
  const metadata = card().querySelector('.conversation-input-details__body .conversation-submissions')!
  expect(metadata).not.toBeNull(); expect(metadata.textContent).toContain('Agent 已接收')
  const details = metadata.querySelector<HTMLDetailsElement>('details')!
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  expect(metadata.textContent).toContain('Original device'); expect(metadata.textContent).toContain('original-submission')
  expect(metadata.querySelector('.log-turn__body')?.textContent).toContain('完整消息')
})

it.each(['waiting', 'stopped', 'terminal-confirmed', 'launch-carried', 'not-applied', 'unknown'] as const)('keeps %s visible as a short typed input fact, preserving the original body', async status => {
  await render('desktop', captured())
  const body = card().querySelector('.log-turn__body')
  await render('desktop', captured(status))
  expect(card().querySelector('.log-turn__body')).toBe(body)
  expect(card().querySelector('[role="status"][data-input-status]')?.getAttribute('data-input-status')).toBe(status)
  expect(outerMetadata()).not.toContain('消息输入'); expect(outerMetadata().length).toBeGreaterThan(0)
  expect(card().querySelector('.conversation-input-details__body')).toBeNull()
  await click(card(), '[aria-label="Message details"]'); expect(card().textContent).toContain(status)
})

it('reveals an exactly located native contribution without losing its original owner or reopening an explicit close', async () => {
  const surface = 'shared'
  const item = captured('admitted', true), key = conversationMessageSourceKey(sid, { kind: 'captured', recordId: item.id })!
  await render(surface, item, true, true, key)
  const entry = host.querySelector<HTMLElement>('[data-submission-record]')!, details = entry.querySelector<HTMLDetailsElement>('details')!
  expect(entry).not.toBeNull(); expect(details.open).toBe(true)
  const body = entry.querySelector('.log-turn__body')!, range = document.createRange(); range.selectNodeContents(body.querySelector('p')!)
  getSelection()!.addRange(range)
  await render(surface, item, true, true, null)
  expect(host.querySelector('[data-submission-record]')).toBe(entry); expect(entry.querySelector('.log-turn__body')).toBe(body)
  expect(details.open).toBe(true); expect(getSelection()!.toString()).toContain('完整消息')
  await click(card(), '[aria-label="Message details"]')
  expect(card().querySelector('.conversation-input-details__body')).toBeNull()
  await render(surface, item, true, true, null)
  expect(card().querySelector('.conversation-input-details__body')).toBeNull()
  await render(surface, item, true, true, key)
  expect(card().querySelector('.conversation-input-details__body')).not.toBeNull()
  await click(card(), '[aria-label="Message details"]')
  await render(surface, item, true, true, key)
  expect(card().querySelector('.conversation-input-details__body')).toBeNull()
})

it('locates a joined captured original through the actual Desktop loaded-record action', async () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const height = this.closest('[hidden], [inert]') ? 0 : 40
    return { x: 0, y: 0, top: 0, left: 0, right: 360, bottom: height, width: 360, height, toJSON() {} } as DOMRect
  })
  const item = captured('admitted', true)
  await render('desktop', item, true)
  expect(host.querySelector('[data-submission-record]')).toBeNull()
  let result: Awaited<ReturnType<typeof revealLoaded>> | undefined
  let pending: ReturnType<typeof revealLoaded> | undefined
  // A click returns to the renderer before the locator's animation frames read
  // geometry. Flush that presentation commit before awaiting its receipt.
  await act(async () => { pending = revealLoaded({ hostId: 'source-host', agentSessionId: sid, source: { kind: 'captured', recordId: item.id } }) })
  await act(async () => { result = await pending })
  expect(result?.kind, JSON.stringify(result)).toBe('located')
  const entry = host.querySelector('[data-submission-record]')!
  expect(entry.querySelector<HTMLDetailsElement>('details')!.open).toBe(true)
  expect(entry.querySelector('.log-turn__body')?.textContent).toContain('完整消息')
  await click(card(), '[aria-label="Message details"]')
  await render('desktop', item, true)
  expect(card().querySelector('.conversation-input-details__body')).toBeNull()
})

it('keeps a refused ingress and a failed record explicit without treating them as successful input', async () => {
  const { inputSubmission: _submission, inputRef: _ref, ...refused } = captured()
  await render('desktop', { ...refused, status: 'failed',
    externalInput: { state: 'refused', ingressId: 'original-ingress', code: 'INGRESS_ACTOR_NOT_AUTHORIZED' } })
  expect(outerMetadata()).toContain('成员未获输入权限'); expect(card().querySelector('.log-row__chip--failed')).not.toBeNull()
  await click(card(), '[aria-label="Message details"]'); expect(card().textContent).toContain('original-ingress')
  expect(card().textContent).not.toContain('Agent 已接收')
})

it('retains the default non-Mote source and submission display', async () => {
  await render('desktop', captured('terminal-confirmed'), false, false)
  expect(outerMetadata()).toContain('消息输入'); expect(outerMetadata()).toContain('Agent 接收未确认')
  expect(outerMetadata()).toContain('Original device')
})

it('keeps only typed system records concise, with original content, disclosure identity and Copy intact', async () => {
  const context = '<environment_context>\nOriginal runtime context stays complete.\n</environment_context>'
  const page: AgentSessionHistoryPage = { agentSessionId: sid, source, nextCursor: null, items: [
    { id: 'system', kind: 'system-message', title: 'Runtime context', contentParts: [{ kind: 'text', text: context }] },
    { id: 'user', kind: 'user-message', contentParts: [{ kind: 'text', text: context }] }
  ] }
  const show = () => act(async () => root.render(<ClientUiProvider platform={platform}><StaticConversationView sessionId={sid} page={page} detailsOnlyMetadata /></ClientUiProvider>))
  await show()
  const system = host.querySelector<HTMLElement>('[data-speaker-role="system"]')!, human = host.querySelector<HTMLElement>('[data-speaker-role="human"]')!
  expect(system.querySelector('.log-turn__system-summary')?.textContent).toContain('Original runtime context'); expect(system.querySelector('.log-turn__event-title')?.textContent).toBe('系统通知')
  expect(human.querySelector('.log-turn__system-toggle')).toBeNull(); expect(human.querySelector('.log-turn__body')?.textContent).toContain('Original runtime context')
  await click(system, '[aria-label="Copy message"]'); expect(copy).toHaveBeenLastCalledWith(context, expect.any(Function))
  await click(system, '.log-turn__system-toggle')
  const body = system.querySelector('.log-turn__body'); expect(body?.textContent).toContain('Original runtime context')
  await show(); expect(system.querySelector('.log-turn__body')).toBe(body)
})
