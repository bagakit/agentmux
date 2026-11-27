// @vitest-environment happy-dom
import { readCommittedCapturedRecord } from '../../../packages/core/src/captured-history'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { act, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectAgentMuxRpc } from '@agentmux/core'
import { consumeConversationWindowPage, savedConversationNotificationOrigin, conversationA2ANotificationId, conversationItemRef, type ConversationWindowAssembly } from '@agentmux/core/conversation'
import { ConversationView } from '../../../packages/client-ui/src/components/ConversationView'
import { projectConversationWindow, projectConversationReading } from '@agentmux/client-ui/conversation-records'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import { createFocusTimeFormatters } from '../src/renderer/src/lib/focus-timeline-ruler'
import { FocusMessagePreview } from '../src/renderer/src/components/FocusMessagePreview'
import * as direct from '../../../packages/client-ui/test/helpers/direct-message-reading'
import { MobileConversationSurface } from '../../mobile/src/conversation/MobileConversationSurface'
import { createBrowserPlatform } from '../../mobile/src/platform/browser'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { createClientUiRoot } from './helpers/client-ui-render'
import { activityReadingProps } from './helpers/activity-reading-props'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { holdSourceOpening, settledConversationOpening } from '../../../packages/core/test/helpers/settled-conversation-opening'
import { hostedTestClient } from '../../../packages/core/test/helpers/hosted-runtime-port'
import { a2aPrimaryReadingFixture, body, messageId, senderSessionId, wire, metadataResultAt, metadataSentAt, type MetadataScene } from './helpers/a2a-primary-reading-fixture'

const initial = useAppStore.getState()
const closes: Array<() => unknown | Promise<unknown>> = []
let host: HTMLDivElement, root: Root, anchorHost: HTMLElement, anchor: HTMLButtonElement
let f: Awaited<ReturnType<typeof a2aPrimaryReadingFixture>>
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  host = document.createElement('div'); document.body.append(host); root = createClientUiRoot(host)
  anchorHost = document.createElement('section'); anchorHost.className = 'recent-focus'
  anchorHost.innerHTML = '<header class="recent-focus__header"></header><button class="recent-focus__message">Original marker</button>'
  anchor = anchorHost.querySelector('button')!; document.body.append(anchorHost)
  f = await a2aPrimaryReadingFixture(); closes.push(f.close)
})
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); anchorHost.remove()
  for (const close of closes.splice(0).reverse()) await close()
  document.getElementById('agentmux-window-overlay-host')?.remove()
  useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); localStorage.clear()
})
async function render(value: ReactNode) { await act(async () => root.render(value)) }
async function desktopReader() {
  await desktopConversationReadBridge(f, closes)
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(f.root, 'conversation.sock') } })
  closes.push(() => rpc.dispose())
  // Electron delivery is the transport seam; the public service and original journal own the result.
  return vi.spyOn(api.sessions, 'readMessage').mockImplementation((reference, messageId, notificationId) => rpc.call('message.read', { hostId: reference.hostId, messageId, ...(notificationId ? { notificationId } : {}) }))
}
function originalCard() { return document.querySelector<HTMLElement>('[data-a2a-original-message-id]') }
async function waitForUnifiedNotice() {
  await vi.waitFor(() => {
    const notice = document.querySelector('[data-a2a-notification-id]')
    expect(JSON.parse(notice?.getAttribute('data-conversation-item-ref') ?? 'null')).toEqual(conversationItemRef(f.projection.records[0]!))
    expect(originalCard()?.textContent).toContain('原始协作消息')
  }, { timeout: 6_000 })
}
async function assertPrimary() {
  await vi.waitFor(() => expect(originalCard()?.textContent).toContain('原始协作消息'))
  await waitForUnifiedNotice()
  const notice = document.querySelector('[data-a2a-notification-id]')!
  expect(notice.classList.contains('conversation-a2a-notice')).toBe(true)
  expect(notice.querySelector(':scope > .log-turn__head')).toBeNull()
  expect(notice.querySelector('.log-turn__system-toggle')).toBeNull()
  expect(originalCard()!.querySelector('[data-message-bubble="true"]')).not.toBeNull()
  expect(originalCard()!.querySelector('[data-compact="true"]')).toBeNull()
  expect(originalCard()!.querySelector('[data-speaker-role="agent"]')?.querySelector('.log-turn__sender-id')?.textContent).toBe(senderSessionId)
  expect(document.querySelectorAll('[data-a2a-original-message-id]')).toHaveLength(1)
  const source = notice.querySelector<HTMLDetailsElement>('details.conversation-a2a-notice__details')!
  expect(source).not.toBeNull(); expect(source.open).toBe(false)
  await act(async () => { source.open = true; source.dispatchEvent(new Event('toggle')) })
  const protocol = source.querySelector<HTMLDetailsElement>('.conversation-a2a-notice__protocol')!
  expect(protocol.open).toBe(false)
  await act(async () => protocol.querySelector('summary')!.click())
  expect(protocol.open).toBe(true)
  expect(protocol.querySelector('[aria-label="Copy notification protocol"]')).not.toBeNull()
  expect(source.textContent).toContain(wire)
  const originals = [...source.querySelectorAll<HTMLDetailsElement>('[data-original-contribution]')]
  expect(originals, 'Both original contributors remain inspectable').toHaveLength(2)
  await act(async () => { for (const detail of originals) { detail.open = true; detail.dispatchEvent(new Event('toggle')) } })
  expect(source.querySelectorAll('pre')).toHaveLength(3)
  expect(source.querySelectorAll('[data-a2a-original-message-id], .log-turn, .conversation-a2a-notice')).toHaveLength(0)
  expect(document.querySelectorAll('[data-a2a-original-message-id]')).toHaveLength(1)
}

it('Core identifies the typed notification from its unified native and captured originals', () => {
  const record = f.projection.records[0]!
  expect(conversationA2ANotificationId(record)).toBe(f.key.submissionId)
  expect(record.author).toEqual({ kind: 'system' }); expect(record.speaker?.role).toBe('system')
  expect(f.projection.originalRecords).toHaveLength(2)
  for (const original of f.projection.originalRecords) expect(conversationA2ANotificationId(original)).toBe(f.key.submissionId)
  const authored = { ...f.captured, kind: 'user_message' as const, source: 'user' as const, authorHuman: true }
  const ordinary = projectConversationReading({ agentSessionId: f.reference.agentSessionId, executionHostId: 'local',
    timeline: { agentSessionId: f.reference.agentSessionId, sourceHostId: 'local', revision: 1, items: [authored] } }).records[0]!
  expect(conversationA2ANotificationId(ordinary)).toBeUndefined()
})

it('the actual Desktop Activity Reader presents one right Agent original with both source JSON records', async () => {
  const read = await desktopReader()
  const props = activityReadingProps({ control: f.reference })
  await render(<ActivityView {...props} />); await assertPrimary()
  expect(read).toHaveBeenCalledExactlyOnceWith(f.reference, messageId, f.key.submissionId)
})

it('the hosted Activity reader shows two original letters once and retains the unattributed native wire at its own location', async () => {
  f = await a2aPrimaryReadingFixture(true, 'idle', true); closes.push(f.close)
  const read = await desktopReader()
  const copied = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const props = activityReadingProps({ control: f.reference })
  await render(<ActivityView {...props} />)
  await vi.waitFor(() => expect(host.querySelectorAll('[data-a2a-original-message-id]')).toHaveLength(2))
  await vi.waitFor(() => expect(host.querySelector('[data-reference-evidence]'), JSON.stringify({
    accepted: f.projection.records.map(record => [record.rawId, record.author, record.referenceEvidence?.kind]),
    rendered: [...host.querySelectorAll('[data-native-record-id]')].map(node => node.getAttribute('data-native-record-id'))
  })).not.toBeNull())
  const row = host.querySelector<HTMLElement>('[data-reference-evidence]')!
  expect(row.closest('[hidden]')).not.toBeNull()
  expect(row.getAttribute('data-conversation-author')).toBe(JSON.stringify({ kind: 'unknown' }))
  expect(row.hasAttribute('data-message-bubble')).toBe(false)
  const calls = read.mock.calls.length
  const reveal = host.querySelector<HTMLButtonElement>('.conversation-detail-summary button')!
  await act(async () => reveal.click())
  expect(row.closest('[hidden]')).toBeNull()
  await act(async () => row.querySelector<HTMLButtonElement>('[aria-label="原信引用"]')!.click())
  expect(row.querySelector('[role="dialog"] pre')?.textContent).toBe(f.wire)
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  await act(async () => row.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click())
  expect(copied).toHaveBeenLastCalledWith(f.wire)
  expect(read.mock.calls).toHaveLength(calls)
  expect(host.querySelectorAll('[data-a2a-original-message-id]')).toHaveLength(2)
})

it('keeps an opened saved notice and its exact original body mounted as the native adoption joins', async () => {
  const read = await desktopReader()
  const provider = f.client.providers.get('codex')
  const nativeRead = provider.readSessionHistoryPage!.bind(provider), opening = holdSourceOpening()
  vi.spyOn(provider, 'readSessionHistoryPage').mockImplementationOnce(async input => { await opening.promise; return nativeRead(input) })
  try {
    await render(<ActivityView {...activityReadingProps({ control: f.reference })} />)
    await vi.waitFor(() => expect(originalCard()?.textContent).toContain('原始协作消息'))
    const body = originalCard()!.querySelector('.log-turn__body')
    const details = host.querySelector<HTMLDetailsElement>('.conversation-a2a-notice__details')!
    expect(details.querySelector('[role="dialog"]')).toBeNull()
    await act(async () => details.querySelector('summary')!.click())
    expect(details.querySelectorAll('[data-original-contribution]')).toHaveLength(1)
    const protocol = details.querySelector<HTMLDetailsElement>('.conversation-a2a-notice__protocol')!
    await act(async () => protocol.querySelector('summary')!.click())
    await act(async () => opening.resolve())
    await waitForUnifiedNotice()
    expect(originalCard()!.querySelector('.log-turn__body')).toBe(body)
    expect(host.querySelector('.conversation-a2a-notice__details')).toBe(details)
    expect(details.open).toBe(true)
    expect(protocol.querySelectorAll('[data-original-contribution]')).toHaveLength(2)
    expect(protocol.open).toBe(true)
    expect(details.querySelector('.conversation-a2a-notice__protocol')).toBe(protocol)
    expect(protocol.querySelector('pre')?.textContent).toBe(wire)
    expect(read).toHaveBeenCalledExactlyOnceWith(f.reference, messageId, f.key.submissionId)
  } finally { opening.resolve() }
})

it('reads a saved A2A notice once across separated source pages and keeps its adoption independently inspectable', async () => {
  const { agentSessionId } = f.reference
  const actualPointRead = f.store[readCommittedCapturedRecord].bind(f.store)
  const pointRead = vi.spyOn(f.store, readCommittedCapturedRecord)
  for (let i = 0; i < 3; i++) await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
    id: 'unrelated-' + i, agentSessionId, source: 'agentmux', kind: 'lifecycle', status: 'complete',
    title: 'Trace', createdAt: i + 2, updatedAt: i + 2
  } })
  const read = await desktopReader()
  const views = new Set<string>()
  closes.push(async () => { for (const view of views) await f.client.releaseConversationView({ ...f.reference, view }) })
  async function frame(cursor?: string) {
    const input = { ...f.reference, maxBytes: 2 ** 20, limit: 1, ...(!cursor ? { inputProjection: 'committed' as const } : {}) }
    let pending: ConversationWindowAssembly | undefined
    do {
      const page = cursor ? await f.client.readAgentConversation({ ...input, cursor })
        : await settledConversationOpening(request => f.client.readAgentConversation(request), input)
      const delivery = consumeConversationWindowPage(page, pending)
      if (delivery.kind === 'complete') {
        views.add(delivery.snapshot.window.view!)
        return delivery.snapshot
      }
      pending = delivery.pending
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    throw Error('Expected a complete original reading window')
  }
  const accepted = await frame()
  const nativeUnit = accepted.units.find(unit => unit.event.role === 'notice')!
  expect(nativeUnit.records.map(record => record.original.kind)).toEqual(['native'])
  const origin = savedConversationNotificationOrigin(nativeUnit.event, nativeUnit.event.reference!, f.key.submissionId)
  expect(origin?.source).toEqual({ kind: 'captured', recordId: f.captured.id })
  expect(pointRead).toHaveBeenCalledTimes(1)
  if (process.env.AGENTMUX_NOTICE_ORIGIN_SCENE) await writeFile(process.env.AGENTMUX_NOTICE_ORIGIN_SCENE,
    JSON.stringify({ snapshot: accepted, reference: f.reference, original: f.original, notificationId: f.key.submissionId }))
  const projected = projectConversationWindow(accepted)
  await render(<ConversationView sessionId={agentSessionId} records={projected.records} originalRecords={projected.originalRecords}
    page={projected.historyPage} timeline={projected.captured} executionHostId="local" />)
  const details = host.querySelector<HTMLDetailsElement>('.conversation-a2a-notice__details')!
  expect(details.querySelector('summary')?.textContent).toContain('通知已采用')
  expect(originalCard()).toBeNull()
  expect(read).not.toHaveBeenCalled()
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  expect(details.textContent).toContain(f.captured.id)
  expect(read).not.toHaveBeenCalled()
  const originals = [...details.querySelectorAll<HTMLDetailsElement>('details')].find(detail => detail.querySelector('summary')?.textContent === '查看原信')!
  await act(async () => { originals.open = true; originals.dispatchEvent(new Event('toggle')) })
  await vi.waitFor(() => expect(originals.querySelector('[data-a2a-original-message-id]')?.textContent).toContain('原始协作消息'))
  const receipt = originals.querySelector<HTMLDetailsElement>('.conversation-a2a-member-receipt')!
  await act(async () => receipt.querySelector('summary')!.click())
  expect(receipt.querySelector('.conversation-a2a-receipt-facts')).not.toBeNull()
  expect(details.querySelectorAll('[role="dialog"]')).toHaveLength(1)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  await act(async () => originals.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click())
  expect(copy).toHaveBeenCalledExactlyOnceWith(f.original.envelope.body)
  expect(read).toHaveBeenCalledTimes(1)
  const older = await frame(accepted.window.navigation.older!)
  expect(older.units.some(unit => unit.event.id === nativeUnit.event.id)).toBe(true)
  expect(pointRead).toHaveBeenCalledTimes(1)
  // A separate frozen reader must independently establish its captured proof.
  pointRead.mockResolvedValueOnce(undefined)
  const missing = await frame()
  const fallback = projectConversationWindow(missing)
  await render(<ConversationView sessionId={agentSessionId} records={fallback.records} originalRecords={fallback.originalRecords}
    page={fallback.historyPage} timeline={fallback.captured} executionHostId="local" />)
  await vi.waitFor(() => expect(host.querySelector('.conversation-a2a-notice__messages [data-a2a-original-message-id]')?.textContent).toContain('原始协作消息'))
  expect(read).toHaveBeenCalledTimes(2)
  for (const mismatch of ['run', 'epoch', 'cut'] as const) {
    pointRead.mockImplementationOnce(async (...args) => {
      const page = (await actualPointRead(...args))!
      if (mismatch === 'epoch') return { ...page, stream: { ...page.stream, epoch: 'other-epoch' } }
      if (mismatch === 'cut') return { ...page, stream: { ...page.stream, sequence: page.stream.sequence + 1 } }
      return { ...page, records: page.records.map(row => row.item === null ? row : { ...row, item: { ...row.item,
        inputRef: { ...f.key, expectedRun: { runId: 'another-run' } } } }) }
    })
    const independent = await frame(), candidate = independent.units.find(unit => unit.event.role === 'notice')!
    expect(savedConversationNotificationOrigin(candidate.event, candidate.event.reference!, f.key.submissionId), mismatch).toBeUndefined()
    expect(candidate.records[0]!.revision).toBe(nativeUnit.records[0]!.revision)
  }
})

it('Desktop selection of an original body retains the canonical notification record and source locator', async () => {
  await desktopReader()
  const select = vi.fn()
  await render(<ActivityView {...activityReadingProps({ control: f.reference, onSelectAnnotation: select })} />)
  await vi.waitFor(() => expect(originalCard()?.textContent).toContain('原始协作消息'))
  await waitForUnifiedNotice()
  const text = originalCard()!.querySelector<HTMLElement>('.log-turn__text')!
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT)
  let heading: Node | null = null
  while (heading = walker.nextNode()) if (heading.textContent?.includes('原始协作消息')) break
  expect(heading).not.toBeNull()
  const index = heading!.textContent!.indexOf('原始协作消息')
  const range = document.createRange(); range.setStart(heading!, index); range.setEnd(heading!, index + '原始协作消息'.length)
  const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
  await act(async () => text.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })))
  expect(select).toHaveBeenCalledTimes(1)
  expect(select.mock.calls[0]![0]).toMatchObject({ messageId: f.projection.records[0]!.id, quote: '原始协作消息' })
  expect(select.mock.calls[0]![0].contextElement).toBe(text)
  expect(select.mock.calls[0]![0].messageId).not.toBe(messageId)
  expect(document.querySelector('[data-a2a-notification-id]')?.getAttribute('data-conversation-item-ref')).toContain(f.projection.records[0]!.rawId)
  selection.removeAllRanges()
})

it('Desktop locates the canonical notice group and the exact captured source through its real reading actions', async () => {
  const read = await desktopReader()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 320, 120))
  // Floating UI reads the viewport from documentElement, which has zero area in happy-dom.
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(850)
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(650)
  const canonical = conversationItemRef(f.projection.records[0]!)!, captured = conversationItemRef(f.projection.originalRecords.find(record => record.original.kind === 'captured')!)!
  const complete = vi.fn()
  await render(<ActivityView {...activityReadingProps({ control: f.reference })} renderReadingTools={(_active, reveal) => <>
    <button data-locate="canonical" onClick={() => { void reveal(canonical).then(complete) }}>Locate canonical</button>
    <button data-locate="captured" onClick={() => { void reveal(captured).then(complete) }}>Locate captured</button>
  </>} />)
  await vi.waitFor(() => expect(originalCard()?.textContent).toContain('原始协作消息'))
  await waitForUnifiedNotice()
  await act(async () => host.querySelector<HTMLButtonElement>('[data-locate="canonical"]')!.click())
  await vi.waitFor(() => expect(complete).toHaveBeenLastCalledWith({ kind: 'located' }))
  expect(document.activeElement).toBe(host.querySelector('.conversation-a2a-notice'))
  complete.mockClear()
  await act(async () => host.querySelector<HTMLButtonElement>('[data-locate="captured"]')!.click())
  await vi.waitFor(() => expect(complete).toHaveBeenLastCalledWith({ kind: 'located' }))
  const evidence = host.querySelector<HTMLDetailsElement>('.conversation-a2a-notice__details')!
  const source = [...evidence.querySelectorAll<HTMLDetailsElement>('[data-original-contribution]')].find(node => node.querySelector('summary')?.textContent?.includes(f.captured.id))!
  expect(evidence.open).toBe(true); expect(source.closest<HTMLDetailsElement>('.conversation-a2a-notice__protocol')?.open).toBe(true)
  expect(source.open).toBe(true); expect(document.activeElement).toBe(source.querySelector('summary'))
  expect(source.querySelector('pre')?.textContent).toContain(f.captured.id)
  const protocol = source.closest<HTMLDetailsElement>('.conversation-a2a-notice__protocol')!
  await act(async () => source.querySelector('summary')!.click())
  await act(async () => protocol.querySelector('summary')!.click())
  await act(async () => evidence.querySelector<HTMLButtonElement>('.conversation-detail-popover__head button')!.click())
  expect([evidence.open, protocol.open, source.open]).toEqual([false, false, false])
  complete.mockClear()
  await act(async () => host.querySelector<HTMLButtonElement>('[data-locate="captured"]')!.click())
  await vi.waitFor(() => expect(complete).toHaveBeenCalledWith({ kind: 'located' }))
  expect([evidence.open, protocol.open, source.open]).toEqual([true, true, true])
  expect(document.activeElement).toBe(source.querySelector('summary'))
  expect(read).toHaveBeenCalledTimes(1)
})

it('the actual Mobile Reader uses the receiving Hosted client for the same original and unified sources', async () => {
  const hosted = await hostedTestClient(f.client); closes.push(hosted.dispose)
  const read = vi.spyOn(hosted.sdk, 'readMessage')
  await render(<MobileConversationSurface client={hosted.sdk} agentSessionId={f.reference.agentSessionId}
    connection={{ state: 'connected', message: 'Original Hosted owner' }} platform={createBrowserPlatform()} />)
  await assertPrimary(); expect(read).toHaveBeenCalledExactlyOnceWith({ messageId, notificationId: f.key.submissionId })
})

it('keeps the original dates, clocks and receipt details in the selected Focus time zone', async () => {
  const tokyoMidnight = 15 * 60 * 60 * 1_000
  const sent = tokyoMidnight - 110_000, confirmed = tokyoMidnight + 200_000
  vi.spyOn(api.sessions, 'readMessage').mockResolvedValue({ hostId: f.reference.hostId, message: { ...f.original,
    envelope: { ...f.original.envelope, createdAt: sent },
    notification: { notificationId: f.key.submissionId, state: 'submitted', mode: 'idle', resultRecordedAt: confirmed } } })
  for (const [zone, crossesMidnight] of [['Asia/Tokyo', true], ['UTC', false]] as const) {
    const time = createFocusTimeFormatters(zone, 'en-GB')
    const date = new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
    const prefix = (at: number) => crossesMidnight ? date.format(at) + ' ' : ''
    await render(<FocusMessagePreview message={f.projection.records[0]} sender={undefined} recipient={undefined} lane={undefined}
      hierarchy={undefined} interactive anchor={anchor} autoFocus={false} describeSpeaker={speaker => ({ name: speaker.id })}
      timeFormatters={time} onSelect={() => {}} onClose={() => {}} />)
    await vi.waitFor(() => expect(originalCard()?.querySelector('.conversation-a2a-sent time')?.textContent).toBe(prefix(sent) + time.minuteClock(sent)))
    const card = originalCard()!
    expect(card.querySelector('time')?.title).toBe(time.detailed(sent))
    const toggle = card.querySelector<HTMLElement>('.conversation-a2a-notice__details > summary')!
    await act(async () => toggle.click())
    const clocks = [...card.querySelectorAll<HTMLTimeElement>('.conversation-a2a-receipt-facts time')]
    expect(clocks.map(stamp => [stamp.textContent, stamp.dateTime, stamp.title])).toEqual([sent, confirmed].map(at =>
      [prefix(at) + time.clock(at), new Date(at).toISOString(), time.detailed(at)]))
    await act(async () => toggle.click())
    const info = card.querySelector<HTMLElement>('.conversation-input-details__toggle')!
    await act(async () => info.click())
    expect(document.querySelector('.conversation-a2a-metadata')?.textContent).toContain(time.detailed(confirmed))
    await act(async () => info.click())
  }
})

it('the actual Focus preview forwards the qualified notification and exact source scope', async () => {
  const read = await desktopReader()
  await render(<FocusMessagePreview message={f.projection.records[0]} sender={undefined} recipient={undefined} lane={undefined}
    hierarchy={undefined} interactive anchor={anchor} autoFocus={false} describeSpeaker={speaker => ({ name: speaker.id })}
    onSelect={() => {}} onClose={() => {}} />)
  await assertPrimary(); expect(read).toHaveBeenCalledExactlyOnceWith(f.reference, messageId, f.key.submissionId)
  const caption = document.querySelector('.recent-focus__message-caption')!
  expect(caption.textContent).toContain('System message')
  expect(caption.textContent).not.toContain('Sender not recorded')
})

it.each(['captured', 'adopted', 'unattributed'] as const)('Focus reads the same %s message evidence as the conversation', async kind => {
  const timeline = { agentSessionId: direct.recipient, sourceHostId: 'reader-host', revision: 1, items: kind === 'unattributed' ? [] : [direct.captured] }
  const historyPage = kind === 'adopted' ? direct.page : kind === 'unattributed'
    ? { ...direct.page, items: [{ ...direct.page.items[0]!, id: 'unattributed-native', conversation: {}, contentParts: [{ kind: 'text' as const, text: wire }] }] } : undefined
  const projected = projectConversationReading({ agentSessionId: direct.recipient, timeline, ...(historyPage ? { historyPage } : {}) })
  const record = projected.records[0]!
  const read = vi.spyOn(api.sessions, 'readMessage')
  await render(<ConversationView sessionId={direct.recipient} page={historyPage ?? null} timeline={timeline} records={projected.records} originalRecords={projected.originalRecords} />)
  function expectEvidence(surface: Element) {
    expect(surface.querySelector('[data-direct-message]')?.textContent).toBe(kind === 'unattributed' ? undefined : '直发')
    if (kind === 'unattributed') {
      expect(surface.querySelector('[data-reference-evidence] [aria-label="原信引用"]')).not.toBeNull()
      expect(surface.querySelector('[data-reference-evidence]')?.getAttribute('data-conversation-author')).toBe(JSON.stringify({ kind: 'unknown' }))
      expect(surface.querySelector('[data-a2a-original-message-id]')).toBeNull()
    } else expect(surface.querySelector('.log-turn__sender-id')?.textContent).toBe(direct.sender)
  }
  expectEvidence(host)
  await render(<FocusMessagePreview message={record} sender={undefined} recipient={undefined} lane={undefined} hierarchy={undefined}
    interactive anchor={anchor} autoFocus={false} describeSpeaker={speaker => ({ name: speaker.id })} onSelect={() => {}} onClose={() => {}} />)
  expectEvidence(document.querySelector('.recent-focus__message-body')!)
  expect(read).not.toHaveBeenCalled()
})

it('unknown original Host remains passive in Focus despite a known execution route', async () => {
  const read = vi.spyOn(api.sessions, 'readMessage')
  const record = { ...f.projection.records[0]!, sourceHostId: null }
  await render(<FocusMessagePreview message={record} sender={undefined} recipient={undefined} lane={undefined} hierarchy={undefined}
    interactive anchor={anchor} autoFocus={false} describeSpeaker={speaker => ({ name: speaker.id })} onSelect={() => {}} onClose={() => {}} />)
  expect(read).not.toHaveBeenCalled(); expect(originalCard()).toBeNull()
})

it('exports actual public Reader facts for the source-bound three-consumer Renderer scene', async () => {
  const batch = await a2aPrimaryReadingFixture(true); closes.push(batch.close)
  expect(batch.page.items.length).toBeGreaterThan(0)
  expect(batch.projection.records[0]!.records).toHaveLength(2)
  expect(batch.originals.map(message => message.envelope.senderSessionId)).toEqual([senderSessionId, 'second-collaborator'])
  if (process.env.AGENTMUX_PRIMARY_READING_SCENE) await writeFile(process.env.AGENTMUX_PRIMARY_READING_SCENE,
    JSON.stringify({ page: batch.page, snapshot: batch.snapshot, projection: batch.projection, original: batch.original, originals: batch.originals, session: batch.session,
      reference: batch.reference, notificationId: batch.key.submissionId, body, wire: batch.wire, messageId, senderSessionId,
      boundary: 'Actual Core public Reader, built-in Provider and durable FileStore with controlled native records; Renderer API/Hosted delivery is private fixture IO. No installed App or live Agent is used.' }, null, 2) + '\n')
})

it.each(['desktop', 'mobile', 'focus'] as const)('the actual %s reader preserves the captured notification mode and recorded clocks after a newer manual notice', async surface => {
  f = await a2aPrimaryReadingFixture(false, 'idle'); closes.push(f.close)
  expect((await f.client.readMessage({ messageId }))?.notification).toMatchObject({ mode: 'steer', notificationId: 'later-manual-notification' })
  let read: ReturnType<typeof vi.spyOn>
  if (surface === 'mobile') {
    const hosted = await hostedTestClient(f.client); closes.push(hosted.dispose); read = vi.spyOn(hosted.sdk, 'readMessage')
    await render(<MobileConversationSurface client={hosted.sdk} agentSessionId={f.reference.agentSessionId}
      connection={{ state: 'connected', message: 'Original Hosted owner' }} platform={createBrowserPlatform()} />)
  } else {
    read = await desktopReader()
    await render(surface === 'desktop' ? <ActivityView {...activityReadingProps({ control: f.reference })} /> :
      <FocusMessagePreview message={f.projection.records[0]} sender={undefined} recipient={undefined} lane={undefined} hierarchy={undefined}
        interactive anchor={anchor} autoFocus={false} describeSpeaker={speaker => ({ name: speaker.id })} onSelect={() => {}} onClose={() => {}} />)
  }
  await vi.waitFor(() => expect(originalCard()?.querySelector('.conversation-a2a-notice__details > summary')?.getAttribute('aria-label')).toBe('通知确认'))
  const card = originalCard()!
  const sent = card.querySelector('.conversation-a2a-sent')?.textContent
  if (surface === 'focus') expect(sent).toBe(createFocusTimeFormatters('system').minuteClock(metadataSentAt))
  else expect(sent).toMatch(/^\d{2}:\d{2}$/)
  expect(card.textContent).not.toContain('空闲后通知')
  expect(card.querySelectorAll('time')).toHaveLength(1)
  await act(async () => card.querySelector<HTMLElement>('.conversation-a2a-notice__details > summary')!.click())
  expect(card.querySelector('.conversation-a2a-receipt-facts')?.textContent).toContain('空闲后通知')
  expect(card.textContent).toContain('发送'); expect(card.textContent).toContain('通知确认')
  expect(card.textContent).not.toContain('立即通知')
  expect([...card.querySelectorAll('time')].map(time => time.dateTime)).toEqual(expect.arrayContaining([
    new Date(metadataSentAt).toISOString(), new Date(metadataResultAt).toISOString()
  ]))
  if (surface === 'mobile') expect(read).toHaveBeenCalledExactlyOnceWith({ messageId, notificationId: f.key.submissionId })
  else expect(read).toHaveBeenCalledExactlyOnceWith(f.reference, messageId, f.key.submissionId)
})

it.each(['steer', 'legacy', 'unconfirmed'] as const)('the actual Desktop reader presents %s notification evidence without inventing receipt or read time', async variant => {
  f = await a2aPrimaryReadingFixture(false, variant); closes.push(f.close)
  await desktopReader(); await render(<ActivityView {...activityReadingProps({ control: f.reference })} />)
  await vi.waitFor(() => expect(originalCard()?.textContent).toContain('原始协作消息'))
  const card = originalCard()!
  const summary = card.querySelector<HTMLElement>('.conversation-a2a-notice__details > summary')!
  const notification = variant === 'legacy' ? '通知时间未记录' : variant === 'unconfirmed' ? '通知待核实' : '通知确认'
  expect(summary.getAttribute('aria-label')).toBe(variant === 'steer' ? notification : '已入队 · ' + notification)
  await act(async () => summary.click())
  if (variant === 'steer') expect(card.querySelector('.conversation-a2a-receipt-facts')?.textContent).toContain('立即通知')
  if (variant === 'legacy') {
    expect(card.textContent).toContain('通知时间未记录')
    expect([...card.querySelectorAll('time')].map(time => time.dateTime)).not.toContain(new Date(metadataResultAt).toISOString())
  }
  if (variant === 'unconfirmed') { expect(card.textContent).not.toContain('通知确认'); expect(card.textContent).not.toContain('通知时间未记录') }
  expect(card.textContent).not.toContain('已读')
})

it('exports actual journal and public Reader metadata variants for all product consumers', async () => {
  const scenes: Record<string, unknown> = {}
  for (const variant of ['idle', 'steer', 'legacy', 'unconfirmed'] satisfies MetadataScene[]) {
    const batch = await a2aPrimaryReadingFixture(true, variant); closes.push(batch.close)
    expect(batch.original.notification).toMatchObject({ notificationId: batch.key.submissionId,
      mode: variant === 'steer' ? 'steer' : 'idle', state: variant === 'unconfirmed' ? 'unconfirmed' : 'submitted' })
    scenes[variant] = { page: batch.page, snapshot: batch.snapshot, projection: batch.projection, original: batch.original, originals: batch.originals,
      session: batch.session, reference: batch.reference, notificationId: batch.key.submissionId, body, wire: batch.wire, messageId, senderSessionId }
  }
  if (process.env.AGENTMUX_MESSAGE_METADATA_SCENE) await writeFile(process.env.AGENTMUX_MESSAGE_METADATA_SCENE,
    JSON.stringify({ scenarios: scenes, boundary: 'Actual journal and public Core Reader facts. Private Renderer API/Hosted delivery, no installed App or live Session is operated.' }, null, 2) + '\n')
})
