// @vitest-environment happy-dom
import { act } from 'react'
import { afterAll, afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentSessionHistoryPage } from '@agentmux/core'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { useAppStore } from '../src/renderer/src/store'
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { SessionActivityPresentation } from '../src/renderer/src/components/SessionActivityPresentation'
import type { ConversationReading } from '../src/renderer/src/lib/session-conversation-window'
import { WorkbenchPresentationContext } from '../src/renderer/src/lib/workbench-presentation'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'
import { conversationPagePortFixture } from './helpers/conversation-page-port-fixture'
import { waitForAgentCardReading } from './helpers/agent-card-conversation-fixture'


// The config counts entry into the original function bodies; neither ActivityView,
// its reading hook nor ConversationRecordSequence is replaced by a fixture.
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => <div data-native-terminal /> }))
vi.mock('../src/renderer/src/components/AgentSessionComposer', () => ({ AgentSessionComposer: () => <div data-original-composer /> }))
vi.mock('../src/renderer/src/components/AgentRegionHeader', () => ({ AgentRegionHeader: ({ onHistory }: { onHistory?: () => void }) =>
  <header data-original-header>{onHistory ? <button type="button" onClick={onHistory}>Header history</button> : null}</header> }))
vi.mock('../src/renderer/src/components/SessionResultReview', () => ({ SessionResultReview: () => null }))
vi.mock('../src/renderer/src/components/AgentLifecycleFeedback', () => ({ AgentLifecycleFeedback: () => null }))
vi.mock('@agentmux/client-ui/components/AgentInteractionCard', () => ({ AgentInteractionCard: () => null }))
vi.mock('../src/renderer/src/components/OpenDestinationBar', () => ({ OpenDestinationPopover: () => null }))

const dom = composerDOM(), session = composerSession('retained-owner')
const body = 'Original retained reading body'
const counts = { activity: 0, sequence: 0 }
let latest: { conversationReading?: ConversationReading; activitySemantic?: string }
let connect: ReturnType<typeof vi.spyOn>
let reading: Awaited<ReturnType<typeof conversationPagePortFixture>>
function page(): AgentSessionHistoryPage {
  return { agentSessionId: session.id, source: { providerId: 'codex', nativeSessionId: 'original-source' }, nextCursor: null,
    items: [{ id: 'original-record', kind: 'user-message', contentParts: [{ kind: 'text', text: body }] }] }
}
async function flush() {
  await waitForAgentCardReading(() => expect(dom.container.querySelector('.activity-feed')?.textContent).toContain(body))
}
const pane = (visible: boolean, regionId = 'region') => <SessionPane sessionId={session.id} surfaceKind="agent" interactiveResize={false} visible={visible}
  linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'group', tabId: 'tab', regionId }} />
const stage = (visible: boolean, semantic: 'active' | 'unknown' = 'active', nativePage = page(), regionId = 'region') => <SessionActivityPresentation
  target={{ hostId: 'original-secondary', active: true, visible, reference: { displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'tab', regionId } }}
  regionId={regionId} sourceKey="original-source" sessionId={session.id} name="Original Agent" executorLabel="Codex"
  executionHost={{ configured: true, id: 'local', cwd: session.workspacePath, label: 'Original host', kind: 'local' }}
  activity={{ sessionId: session.id, nativeHistoryPage: nativePage, capability: 'complete-events', activitySemantic: semantic,
    conversationReading: { reference: session.control, identity: session.control.run.runId, enabled: visible } }}
  eligible readOnly={false} resourceOrigin={{ workspaceId: 'workspace', tabId: 'tab', regionId: 'region' }} renderFrame={content => content} selectRegion={() => {}} />

beforeEach(async () => {
  counts.activity = 0; counts.sequence = 0; latest = {}
  vi.stubGlobal('__retainedActivityProbe', {
    activity: (props: typeof latest & { sessionId: string }) => { if (props.sessionId === session.id) { counts.activity++; latest = props } },
    sequence: () => { counts.sequence++ }
  })
  useAppStore.setState({ sessions: [session], viewModes: { [session.id]: 'activity' }, pendingAgentLaunches: {}, recoveryCandidates: [], runtimeOwnershipWarnings: [],
    timelines: { [session.id]: { agentSessionId: session.id, revision: 1, items: [] } }, agentComposerDrafts: { [session.id]: 'Original unsent draft' } })
  reading = await conversationPagePortFixture(session.control, page().source, async () => page())
  onTestFinished(reading.close)
  connect = vi.spyOn(Reflect.get(reading.client, 'kernel'), 'connect').mockImplementation(() => { throw Error('Reading cannot connect to Runtime') })
})
afterEach(() => {
  for (const control of [connect, ...reading.controls]) expect(control).not.toHaveBeenCalled()
  window.getSelection()?.removeAllRanges()
})
afterAll(() => vi.unstubAllGlobals())

for (const [name, render] of [['primary', pane], ['secondary', stage]] as const) {
  it(`${name} retained tree avoids unrelated parent and Session updates while preserving its original reading surface`, async () => {
    await dom.render(render(true)); await flush()
    const feed = dom.container.querySelector<HTMLElement>('.activity-feed')!
    expect(feed).not.toBeNull(); expect(feed.textContent).toContain(body)
    expect(counts.activity).toBeGreaterThan(0); expect(counts.sequence).toBeGreaterThan(0)
    const walker = document.createTreeWalker(feed, NodeFilter.SHOW_TEXT)
    let text: Node | null = null
    while (walker.nextNode()) if (walker.currentNode.textContent?.includes(body)) { text = walker.currentNode; break }
    expect(text).not.toBeNull()
    const range = document.createRange(); range.setStart(text!, 0); range.setEnd(text!, 8)
    window.getSelection()!.addRange(range); feed.scrollTop = 37
    await dom.render(render(false)); await flush()
    expect(latest.conversationReading?.enabled).toBe(false)
    const before = { ...counts }, reads = reading.nativeRead.mock.calls.length, changes = reading.nativeChanges.mock.calls.length
    for (let i = 0; i < 8; i++) {
      await act(async () => useAppStore.setState({ sessions: [session, { ...composerSession('unrelated'), updatedAt: i + 2 }] }))
      await dom.render(render(false)); await flush()
    }
    expect({ activity: counts.activity - before.activity, sequence: counts.sequence - before.sequence }).toEqual({ activity: 0, sequence: 0 })
    expect(reading.nativeRead).toHaveBeenCalledTimes(reads)
    expect(reading.nativeChanges).toHaveBeenCalledTimes(changes)
    expect(dom.container.querySelector('.activity-feed')).toBe(feed); expect(text!.isConnected).toBe(true)
    expect(window.getSelection()!.toString()).toBe('Original'); expect(feed.scrollTop).toBe(37)
    expect(dom.draft(session.id)).toBe('Original unsent draft')
    expect(useAppStore.getState().sessions[0]!.control).toBe(session.control)
    await dom.render(render(true)); await flush()
    expect(latest.conversationReading?.enabled).toBe(true); expect(counts.activity).toBeGreaterThan(before.activity)
    expect(dom.container.querySelector('.activity-feed')).toBe(feed)
    expect(window.getSelection()!.toString()).toBe('Original'); expect(dom.draft(session.id)).toBe('Original unsent draft')
  })
}

it('the primary hidden retained tree receives a real native source replacement', async () => {
  const original = { ...session, nativeHandle: { kind: 'provider' as const, providerId: 'codex', sessionId: 'original-source', transcriptPath: fixturePath('original-source') } }
  useAppStore.setState({ sessions: [original] })
  await dom.render(pane(true)); await flush()
  const feed = dom.container.querySelector('.activity-feed')
  expect(feed).not.toBeNull()
  await dom.render(pane(true)); await flush()
  expect(latest.conversationReading?.nativeSourceFacts?.nativeHandle).toBe(original.nativeHandle)
  const visibleControls = new WeakRef(latest.conversationReading!)
  await dom.render(pane(false)); await flush()
  const previous = latest.conversationReading?.nativeSourceFacts
  const replacement = { ...original, nativeHandle: { ...original.nativeHandle, sessionId: 'source-b' } }
  await act(async () => useAppStore.setState({ sessions: [replacement] })); await flush()
  expect(latest.conversationReading?.nativeSourceFacts).not.toBe(previous)
  expect(latest.conversationReading?.nativeSourceFacts?.nativeHandle).toBe(replacement.nativeHandle)
  expect(latest.conversationReading?.enabled).toBe(false)
  // Advance both React trees without showing the pane or replacing the mounted reader.
  for (const sessionId of ['source-c', 'source-d']) {
    await act(async () => useAppStore.setState({ sessions: [{ ...replacement, nativeHandle: { ...replacement.nativeHandle, sessionId } }] }))
    await flush()
  }
  expect(latest.conversationReading?.nativeSourceFacts?.nativeHandle?.sessionId).toBe('source-d')
  expect(globalThis.gc).toBeTypeOf('function')
  await new Promise(resolve => setTimeout(resolve, 0))
  globalThis.gc!()
  expect(dom.container.querySelector('.activity-feed')).toBe(feed)
  expect(visibleControls.deref() === undefined).toBe(true)
  expect(dom.container.textContent).toContain(body); expect(dom.draft(session.id)).toBe('Original unsent draft')
})

it('the secondary hidden retained tree still receives current semantic changes', async () => {
  await dom.render(stage(true)); await flush(); await dom.render(stage(false)); await flush()
  const before = counts.activity
  await dom.render(stage(false, 'unknown')); await flush()
  expect(counts.activity).toBeGreaterThan(before); expect(latest.activitySemantic).toBe('unknown')
  expect(latest.conversationReading?.enabled).toBe(false); expect(dom.container.textContent).toContain(body)
})

for (const [name, render] of [
  ['primary', (visible: boolean, regionId: string) => pane(visible, regionId)],
  ['secondary', (visible: boolean, regionId: string) => stage(visible, 'active', page(), regionId)]
] as const) {
  it(`${name} hidden retained tree receives current consumer placement without replacing its reading body`, async () => {
    await dom.render(render(true, 'region')); await flush()
    const feed = dom.container.querySelector('.activity-feed')
    await dom.render(render(false, 'region')); await flush()
    expect(latest.conversationReading?.consumer?.regionId).toBe('region')
    const before = counts.activity
    await dom.render(render(false, 'moved-region')); await flush()
    expect(counts.activity).toBeGreaterThan(before)
    expect(latest.conversationReading?.consumer?.regionId).toBe('moved-region')
    expect(latest.conversationReading?.enabled).toBe(false)
    expect(dom.container.querySelector('.activity-feed')).toBe(feed)
    expect(dom.draft(session.id)).toBe('Original unsent draft')
  })
}

it('the primary retained tree catches up related captured records when revealed', async () => {
  await dom.render(pane(true)); await flush(); await dom.render(pane(false)); await flush()
  const feed = dom.container.querySelector('.activity-feed')
  await act(async () => {
    await reading.publishCaptured([{ id: 'related-input', agentSessionId: session.id, kind: 'user_message', source: 'user', status: 'complete',
      title: 'Input', content: 'New related captured input', createdAt: _historyFixtureEpoch(0, 0, 1), updatedAt: _historyFixtureEpoch(0, 0, 1) }])
  })
  await flush(); expect(feed!.textContent).not.toContain('New related captured input')
  await dom.render(pane(true)); await flush()
  await waitForAgentCardReading(() => expect(feed!.textContent).toContain('New related captured input'))
  expect(dom.container.querySelector('.activity-feed')).toBe(feed)
  expect(feed!.textContent).toContain('New related captured input'); expect(dom.draft(session.id)).toBe('Original unsent draft')
})

it('the secondary retained tree catches up related native records when revealed', async () => {
  await dom.render(stage(true)); await flush(); await dom.render(stage(false)); await flush()
  const feed = dom.container.querySelector('.activity-feed')
  const next = page()
  next.items = [...next.items, { id: 'related-reply', kind: 'assistant-message', contentParts: [{ kind: 'text', text: 'New related native reply' }] }]
  reading.nativeRead.mockResolvedValue({ ...next, changesCursor: 'retained-native-next-cut' })
  reading.nativeChanges.mockImplementation(async (_id, input) => ({
    hostId: 'local', agentSessionId: session.id, source: next.source,
    items: input.checkpoint?.cursor !== 'retained-native-next-cut' ? [next.items.at(-1)!] : [],
    checkpoint: { agentSessionId: session.id, source: next.source, cursor: 'retained-native-next-cut' }, more: false
  }))
  await dom.render(stage(false, 'active', next)); await flush()
  expect(feed!.textContent).not.toContain('New related native reply')
  await dom.render(stage(true, 'active', next)); await flush()
  await waitForAgentCardReading(() => expect(feed!.textContent).toContain('New related native reply'))
  expect(dom.container.querySelector('.activity-feed')).toBe(feed)
  expect(feed!.textContent).toContain('New related native reply'); expect(dom.draft(session.id)).toBe('Original unsent draft')
})

it('Return consumes the current presentation callback after its original History was retained', async () => {
  const oldSelection = vi.fn(), currentSelection = vi.fn()
  const presentation = (visible: boolean, onSelectRegion: (regionId: string) => void) => <WorkbenchPresentationContext.Provider
    value={{ active: true, retainedRegionId: null, surface: 'focus', onSelectRegion }}>{pane(visible)}</WorkbenchPresentationContext.Provider>
  await dom.render(presentation(true, oldSelection)); await flush()
  const feed = dom.container.querySelector('.activity-feed')
  await dom.click('[data-original-header] button'); await flush()
  expect(latest.conversationReading?.opened).toBe(true)
  await dom.render(presentation(false, oldSelection)); await flush()
  const previousClose = latest.conversationReading?.onClose
  await dom.render(presentation(false, currentSelection)); await flush()
  expect(latest.conversationReading?.enabled).toBe(false)
  expect(latest.conversationReading?.onClose).not.toBe(previousClose)
  await dom.render(presentation(true, currentSelection)); await flush()
  const button = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === 'Return')!
  expect(button).toBeDefined(); await act(async () => button.click()); await flush()
  expect(oldSelection).not.toHaveBeenCalled(); expect(currentSelection).toHaveBeenCalledExactlyOnceWith('region')
  expect(dom.container.querySelector('.activity-feed')).toBe(feed); expect(dom.draft(session.id)).toBe('Original unsent draft')
})
