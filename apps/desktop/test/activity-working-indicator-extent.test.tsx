// @vitest-environment happy-dom
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryItem } from '@agentmux/core'
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { inspectConversationConsumers } from '../src/renderer/src/lib/conversation-consumer-observation'
import { activityReadingProps } from './helpers/activity-reading-props'
import { conversationPagePortFixture } from './helpers/conversation-page-port-fixture'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

// Exercise the ordinary SessionPane and its retained Activity, isolating unrelated native controls.
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => <div data-native-terminal /> }))
vi.mock('../src/renderer/src/components/AgentSessionComposer', () => ({ AgentSessionComposer: () => <div data-original-composer /> }))
vi.mock('../src/renderer/src/components/AgentRegionHeader', () => ({ AgentRegionHeader: () => <header data-original-header /> }))
vi.mock('../src/renderer/src/components/SessionResultReview', () => ({ SessionResultReview: () => null }))
vi.mock('../src/renderer/src/components/AgentLifecycleFeedback', () => ({ AgentLifecycleFeedback: () => null }))
vi.mock('@agentmux/client-ui/components/AgentInteractionCard', () => ({ AgentInteractionCard: () => null }))
vi.mock('../src/renderer/src/components/OpenDestinationBar', () => ({ OpenDestinationPopover: () => null }))

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
const dom = composerDOM()
const closes: Array<() => Promise<void>> = []
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(async () => {
  // Release the mounted reader before closing its backing IPC and temporary Store.
  await dom.render(null)
  try {
    const release = vi.mocked(api.conversation.releaseConversationView)
    const reads = [vi.mocked(api.conversation.readAgentConversation), vi.mocked(api.conversation.readConversationChanges),
      vi.mocked(api.conversation.observeConversation)]
    // Unmount cancels reads and submits the final Core release without blocking React.
    await Promise.allSettled(reads.flatMap(read => read.mock.results.map(call => call.value)))
    expect(release).toHaveBeenCalled()
    await Promise.all(release.mock.results.map(call => call.value))
  } finally {
    for (const close of closes.splice(0).reverse()) await close()
  }
})

it('keeps the working indicator inside the readable extent that following pins to', async () => {
  const inherited = await mkdtemp(join(tmpdir(), 'amux-foreign-page-queue-'))
  closes.push(() => rm(inherited, { recursive: true, force: true }))
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(inherited, 'global-messages.ndjson'))
  const session = composerSession(); useAppStore.setState({ sessions: [session] })
  const source = { providerId: 'codex', nativeSessionId: 'native-working' }
  const f = await conversationPagePortFixture(session.control, source, async () => ({ agentSessionId: session.id, source, nextCursor: null,
    items: [{ id: 'asked', kind: 'user-message', contentParts: [{ kind: 'text', text: 'Run the tests' }] }] }))
  closes.push(f.close)
  await dom.render(<ActivityView {...activityReadingProps({ control: session.control })} displayState="working" />)
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve() })
    const consumer = inspectConversationConsumers(session.control).consumers[0]
    // Both first-page sources must have finished opening before this live tail is settled.
    expect(consumer?.accepted?.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual(expect.arrayContaining(['native', 'captured']))
    expect(consumer?.loading).toBe(false)
    expect(dom.container.querySelector('[data-native-record-id="asked"]')).not.toBeNull()
  })
  const working = dom.container.querySelector<HTMLElement>('.activity-working')
  const tail = dom.container.querySelector<HTMLElement>('[data-conversation-reading-tail]')
  expect(f.client.agentMessageQueuePath()).toBe(join(dirname(f.store.path), 'global-messages.ndjson'))
  expect(working).not.toBeNull(); expect(tail).not.toBeNull()
  // Following scrolls the tail marker to the bottom edge; whatever precedes it is visible there.
  expect(working!.compareDocumentPosition(tail!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

const source = { providerId: 'codex', nativeSessionId: 'native-working' }
const turnId = 'active-main-turn'
const answer: AgentSessionHistoryItem = {
  id: 'original-answer', kind: 'assistant-message', turnId, contentParts: [{ kind: 'text', text: 'Original answer body' }]
}
type Example = {
  name: string; record: AgentSessionHistoryItem; working: boolean
  oldCaptured?: boolean; missingCurrentTurn?: boolean; otherSource?: boolean
}
const examples: Example[] = [
  { name: 'shows the current native reply without a second working signal', record: answer, working: false },
  { name: 'keeps working after an earlier captured reply when the current turn only has input', oldCaptured: true,
    record: { ...answer, kind: 'user-message', contentParts: [{ kind: 'text', text: 'Current input' }] }, working: true },
  { name: 'keeps working while displaying the previous native turn', record: { ...answer, turnId: 'previous-turn' }, working: true },
  { name: 'keeps working when the Session observation has no turn', record: answer, missingCurrentTurn: true, working: true },
  { name: 'keeps working when the native reply has no turn', record: { id: answer.id, kind: answer.kind, contentParts: answer.contentParts }, working: true },
  { name: 'keeps the live signal off the historical window of a different native session', record: answer, otherSource: true, working: false },
  { name: 'keeps working when the current native message contains only whitespace', record: { ...answer, contentParts: [{ kind: 'text', text: '   ' }] }, working: true },
  { name: 'keeps working when the current native message only reports reasoning and tools', record: { ...answer,
    contentParts: [{ kind: 'reasoning', text: 'Considering options' }, { kind: 'tool-call', name: 'read', input: '{}' }] }, working: true },
  { name: 'keeps working when only the metadata portion of text is present', record: { ...answer,
    contentParts: [{ kind: 'text', text: 'Opaque envelope', readingRange: { start: 15, end: 15 } }] }, working: true },
  { name: 'keeps working when a child actor shares the same turn ID', record: { ...answer, kind: 'activity', collaboration: {
    kind: 'message', source, sender: 'child-actor', recipient: 'main-actor'
  } }, working: true }
]

it.each(examples)('SessionPane $name', async ({ record, oldCaptured, missingCurrentTurn, otherSource, working }) => {
  const session = composerSession()
  const f = await conversationPagePortFixture(session.control, source, async () => ({
    agentSessionId: session.id, source, nextCursor: null, items: [record]
  }))
  closes.push(f.close)
  const metadata = (await f.store.readMetadata(session.id))!
  session.control = { ...session.control, run: metadata.run }
  session.nativeHandle = { kind: 'provider', providerId: source.providerId, sessionId: otherSource ? 'other-native-session' : source.nativeSessionId }
  session.status = { state: 'working', source: 'native-hook', observedAt: Date.now(), ...(missingCurrentTurn ? {} : { nativeTurnId: turnId }) }
  session.semanticStatus = session.status
  if (oldCaptured) await f.publishCaptured([{ id: 'earlier-captured-reply', agentSessionId: session.id, kind: 'assistant_message',
    source: 'native-hook', status: 'complete', content: 'Earlier captured reply', title: 'Assistant response', createdAt: 1, updatedAt: 1 }])
  useAppStore.setState({ sessions: [session], viewModes: { [session.id]: 'activity' }, pendingAgentLaunches: {},
    recoveryCandidates: [], runtimeOwnershipWarnings: [] })
  await dom.render(<SessionPane sessionId={session.id} surfaceKind="agent" interactiveResize={false} visible
    linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'group', tabId: 'tab', regionId: 'region' }} />)
  const ref = { hostId: session.control.hostId, agentSessionId: session.id, source: { kind: 'native' as const, ...source, recordId: record.id } }
  const records = oldCaptured ? [ref, { ...session.control, source: { kind: 'captured' as const, recordId: 'earlier-captured-reply' } }] : [ref]
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve() })
    const consumer = inspectConversationConsumers({ ...session.control, records }).consumers[0]
    expect(consumer?.accepted?.membership.map(member => member.present)).toEqual(records.map(() => true))
    expect(consumer?.loading).toBe(false)
    if (oldCaptured) expect(dom.container.textContent).toContain('Earlier captured reply')
    expect(dom.container.querySelector('[data-conversation-reading-tail]')).not.toBeNull()
    if (record === answer) expect(dom.container.querySelector('.activity-feed')?.textContent).toContain('Original answer body')
    if (otherSource) expect(dom.container.querySelector('[data-message-tool-control="jump-to-latest"]')).not.toBeNull()
  }, { timeout: 5000 })
  expect(Boolean(dom.container.querySelector('.activity-working'))).toBe(working)
  expect(f.controls.every(control => control.mock.calls.length === 0)).toBe(true)
})
