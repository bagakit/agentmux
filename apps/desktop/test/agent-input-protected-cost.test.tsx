// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryObservation } from '@agentmux/core'
import { requestRelativeConversationView, type AgentConversationReadPage } from '@agentmux/core/conversation'
import { AgentInputRecap } from '../src/renderer/src/components/AgentInputRecap'
import { api } from '../src/renderer/src/lib/api'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context'
import type { AgentInformationPreview } from '../src/renderer/src/lib/agent-information-preview'
import { useAppStore } from '../src/renderer/src/store'
import { agentCardConversationFixture, waitForAgentCardReading } from './helpers/agent-card-conversation-fixture'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'

const dom = composerDOM(), agent = composerSession('protected-input-agent'), source = { providerId: 'codex', nativeSessionId: 'original-input-source' }
const workspace = composerConfig.workspaces[0]!
const captured = [1, 2, 3].map(index => ({ id: 'captured-' + index, agentSessionId: agent.id, kind: 'user_message' as const,
  source: 'user' as const, title: 'Original input', status: 'complete' as const, content: 'Original captured input ' + index,
  createdAt: fixtureEpoch(0, 0, index), updatedAt: fixtureEpoch(0, 0, index) }))
const timeline = { agentSessionId: agent.id, revision: 1, items: captured }
const native = (text = 'Original in-flight native input') => ({ agentSessionId: agent.id, source, nextCursor: null,
  items: [{ id: 'native-original', kind: 'user-message' as const, contentParts: [{ kind: 'text' as const, text }] }] })
let conversation: Awaited<ReturnType<typeof agentCardConversationFixture>>, request: AgentInformationPreview
let notify: (observation: AgentSessionHistoryObservation) => void
const watching = new Set<typeof notify>()
const inputs = () => [...dom.container.querySelectorAll<HTMLElement>('[data-hover-input-id]')]
const tick = async () => { await act(async () => { await new Promise(done => setTimeout(done, 100)) }) }
const render = async (follow: boolean) => dom.render(<AgentInputRecap request={request} enabled available follow={follow} />)
const reference = { hostId: 'local', agentSessionId: agent.id }
const invalidate = () => notify({ kind: 'invalidated', agentSessionId: agent.id, source })
function demand() {
  return {
    pages: vi.mocked(api.conversation.readAgentConversation).mock.calls.length,
    changes: vi.mocked(api.conversation.readConversationChanges).mock.calls.length,
    watches: vi.mocked(api.conversation.observeConversation).mock.calls.length,
    nativePages: vi.mocked(api.sessions.historyPage).mock.calls.length,
    nativeChanges: vi.mocked(conversation.clientFor('local').readSessionHistoryChanges).mock.calls.length
  }
}
async function releases(id: string) {
  const receipts = await Promise.all(vi.mocked(api.conversation.releaseConversationView).mock.results.map(result => result.value))
  return receipts.filter(receipt => receipt.viewId === id)
}
function expectOriginalInputs(original: readonly HTMLElement[]) {
  const current = inputs()
  expect(current).toHaveLength(original.length)
  original.forEach((node, index) => expect(current[index]).toBe(node))
}
async function openReading(): Promise<AgentConversationReadPage> {
  await render(true)
  await waitForAgentCardReading(() => {
    expect(inputs()).toHaveLength(captured.length)
    expect(watching).toEqual(new Set([notify]))
    const latest = vi.mocked(api.conversation.readConversationChanges).mock.settledResults.at(-1)
    expect(latest?.type === 'fulfilled' && latest.value.window.itemCount).toBe(captured.length)
    expect(latest?.type === 'fulfilled' && latest.value.more).toBe(false)
  })
  return await vi.mocked(api.conversation.readConversationChanges).mock.results.at(-1)!.value
}
async function verifyParked(frame: AgentConversationReadPage, publishCaptured: boolean) {
  const { window } = frame
  const first = await vi.mocked(api.conversation.readAgentConversation).mock.results[0]!.value
  expect(window.id).toBe(first.window.id)
  await waitForAgentCardReading(() => expect(watching.size).toBe(0))
  const parked = demand()
  for (let index = 0; index < 3; index++) {
    await act(async () => {
      if (publishCaptured) {
        useAppStore.setState({ timelines: { [agent.id]: { ...timeline, revision: index + 2,
          items: [...captured, { ...captured[0]!, id: 'later-' + index, content: 'Later captured request ' + index,
            createdAt: fixtureEpoch(0, 0, 10 + index), updatedAt: fixtureEpoch(0, 0, 10 + index) }] } } })
        await conversation.sync(reference)
      }
      invalidate()
    })
    await tick()
    expect(demand()).toEqual(parked)
  }
  // A failed recovery can release its own temporary view. No revision of this reading can be released.
  expect(await releases(window.id)).toHaveLength(0)
  return async () => {
    const previous = notify
    expect(demand()).toEqual(parked)
    await render(true)
    await waitForAgentCardReading(() => {
      const changes = vi.mocked(api.conversation.readConversationChanges).mock
      expect(changes.calls[parked.changes]?.[0]).toMatchObject({ ...reference,
        view: requestRelativeConversationView(window.view!), checkpoint: window.checkpoint })
      expect(vi.mocked(api.conversation.observeConversation).mock.calls[parked.watches]?.[0]).toEqual({ ...reference, view: window.view })
      expect(notify).not.toBe(previous)
      expect(watching.has(notify)).toBe(true)
      const receipt = changes.settledResults[parked.changes]
      expect(receipt?.type === 'fulfilled' && receipt.value.window.id).toBe(window.id)
    })
    expect(api.conversation.readAgentConversation).toHaveBeenCalledTimes(parked.pages)
    expect(await releases(window.id)).toHaveLength(0)
  }
}
async function closeReading(id: string) {
  await dom.render(null)
  expect(await releases(id)).toEqual([expect.objectContaining({ ...reference, released: true })])
}
beforeEach(async () => {
  useAppStore.setState({ sessions: [agent], timelines: { [agent.id]: timeline }, agentNames: {} })
  watching.clear()
  vi.spyOn(api.sessions, 'historyPage').mockResolvedValue({ ...native(), items: [] })
  vi.spyOn(api.sessions, 'observeHistory').mockImplementation(async (_control, listener) => {
    notify = listener
    watching.add(listener)
    return { agentSessionId: agent.id, source, dispose() { watching.delete(listener) } }
  })
  conversation = await agentCardConversationFixture(() => source)
  // Qualified watches go directly to the native owner after discovery hands off the view.
  const client = conversation.clientFor('local')
  vi.spyOn(client as unknown as { watchSessionHistory: typeof client['watchSessionHistory'] }, 'watchSessionHistory')
    .mockImplementation((id, listener, options, exact) => {
      expect(id).toBe(agent.id)
      expect(exact).toMatchObject(source)
      return api.sessions.observeHistory(agent.control, listener, options)
    })
  request = { token: {}, id: 'protected-input-reading', context: agentContextForSession(agent, timeline, 'Original Agent', workspace, null),
    anchor: document.createElement('button'), keepOpen() {}, restoreFocus() {}, openWorkface() {}, session: agent, control: agent.control,
    sourceKey: 'original-input-source', enterReading: false, pinned: true, contentChanged: false,
    bookmark: { key: 'original-input-bookmark', hostId: 'local', agentSessionId: agent.id, presentationId: agent.id,
      label: 'Original Agent', workspaceName: workspace.name, bounds: { x: 0, y: 0, width: 400, height: 600 } } }
})

it('settles the original batch once, parks the accepted view and preserves DOM, Range and expanded input until explicit follow', async () => {
  const client = conversation.clientFor('local')
  const opening = await openReading()
  // Opening can hand off from an empty native page to captured inputs across
  // several receipts. Stage a single in-flight update on the installed watch.
  const before = demand()
  let resolve!: (value: Awaited<ReturnType<typeof client.readSessionHistoryChanges>>) => void
  vi.mocked(client.readSessionHistoryChanges).mockImplementationOnce(() => new Promise(done => { resolve = done }))
  await act(async () => invalidate())
  await waitForAgentCardReading(() => { expect(inputs()).toHaveLength(3); expect(resolve).toBeTypeOf('function') })
  const original = inputs(), entry = original[0]!.querySelector<HTMLElement>('[role=button]')!
  await act(async () => entry.click())
  const expanded = dom.container.querySelector<HTMLElement>('[data-agent-input-reading]')!, prose = expanded.querySelector('p')!
  const range = document.createRange(); range.selectNodeContents(prose)
  document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range)
  const selection = document.getSelection()!.toString()
  expanded.scrollTop = 61
  await render(false)
  expect(watching.has(notify)).toBe(true)
  const checkpoint = { agentSessionId: agent.id, source, cursor: 'original-input-next-cut' }
  vi.mocked(client.readSessionHistoryChanges).mockResolvedValue({ ...reference, source, items: [], checkpoint, more: false })
  const pending = vi.mocked(api.conversation.readConversationChanges).mock.results[before.changes]!.value
  await act(async () => {
    resolve({ ...reference, source, items: native().items, checkpoint, more: false })
    await pending
  })
  const accepted: AgentConversationReadPage = await pending
  expect(accepted.window.id).toBe(opening.window.id)
  expect(accepted.items.some(row => row.kind === 'item' && row.item.event.reference?.source.kind === 'native' &&
    row.item.event.reference.source.recordId === 'native-original')).toBe(true)
  expect(JSON.stringify(accepted.items)).toContain('Original in-flight native input')
  const resume = await verifyParked(accepted, true)
  expect(demand()).toEqual({ ...before, changes: before.changes + 1, nativeChanges: before.nativeChanges + 1 })
  expectOriginalInputs(original)
  expect(dom.container.querySelector('[data-agent-input-reading]')).toBe(expanded)
  expect(expanded.scrollTop).toBe(61)
  expect(document.getSelection()!.getRangeAt(0)).toBe(range)
  expect(document.getSelection()!.toString()).toBe(selection)
  expect(dom.container.textContent).not.toContain('Original in-flight native input')
  expect(dom.container.textContent).not.toContain('Later captured request')
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[aria-label="Back to recent inputs"]')!.click())
  await resume()
  await waitForAgentCardReading(() => expect(dom.container.textContent).toContain('Later captured request'))
  await tick()
  const followed = demand()
  await act(async () => invalidate())
  await waitForAgentCardReading(() => {
    const changes = vi.mocked(api.conversation.readConversationChanges).mock
    expect(changes.calls[followed.changes]?.[0]).toMatchObject({ ...reference, source: { kind: 'native', ...source } })
    expect(changes.settledResults[followed.changes]?.type).toBe('fulfilled')
    expect(demand().nativeChanges).toBe(followed.nativeChanges + 1)
  })
  expect(api.sessions.historyPage).toHaveBeenCalledTimes(1)
  await closeReading(accepted.window.id)
})

it('retains original source failure and captured inputs while parking, then retries the same view only after explicit follow', async () => {
  vi.mocked(api.sessions.historyPage).mockRejectedValue(new Error('Original native source is unavailable'))
  vi.mocked(conversation.clientFor('local').readSessionHistoryChanges).mockRejectedValue(new Error('Original native source remains unavailable'))
  const frame = await openReading(), original = inputs()
  expect(dom.container.textContent).toContain('Recent message reading unavailable')
  expect(frame.coverage.some(row => row.source.kind === 'native' && row.current === 'unavailable')).toBe(true)
  await render(false)
  const resume = await verifyParked(frame, false)
  expectOriginalInputs(original)
  expect(dom.container.textContent).toContain('Recent message reading unavailable')
  await resume()
  expectOriginalInputs(original)
  await closeReading(frame.window.id)
})
