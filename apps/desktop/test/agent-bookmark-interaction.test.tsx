// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context'
import { waitForAgentCardReading } from './helpers/agent-card-conversation-fixture'
import { conversationPagePortFixture } from './helpers/conversation-page-port-fixture'
import { WorkspaceAgentRow } from '../src/renderer/src/components/WorkspaceAgentRow'
import { agentBookmarks } from '../src/renderer/src/lib/agent-bookmarks'
import { agentInformationPreview } from '../src/renderer/src/lib/agent-information-preview'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'

import * as Modal from '@agentmux/client-ui/components/Modal'
import { DocumentOverlayPortal } from '../src/renderer/src/components/WindowOverlayHost'
vi.mock('../src/renderer/src/components/AgentAvatar', async importOriginal => ({ ...await importOriginal<typeof import('../src/renderer/src/components/AgentAvatar')>(), AgentAvatar: () => createElement('span') }))
const dom = composerDOM({ agentInformation: true }), agent = composerSession('pinned-interaction')
const timeline = { agentSessionId: agent.id, revision: 1, items: [{ id: 'reply', agentSessionId: agent.id, kind: 'assistant_message' as const, source: 'native-hook' as const, status: 'complete' as const, title: 'Reply', content: 'Original reply.', createdAt: _historyFixtureEpoch(0, 0, 1), updatedAt: _historyFixtureEpoch(0, 0, 1) }] }
const panel = () => document.querySelector<HTMLElement>('.agent-information-reader')!
const entries = () => [...panel().querySelectorAll<HTMLElement>('.agent-input-recall__entry')]
const inspection = () => panel().querySelector<HTMLElement>('.agent-input-recall__original')
const sourceModalOpenChange = vi.fn()
let conversation: Awaited<ReturnType<typeof conversationPagePortFixture>>
async function open() {
  await dom.render(<WorkspaceAgentRow context={agentContextForSession(agent, timeline, 'Pinned reading', composerConfig.workspaces[0]!, null)} selected={false} selecting={false} disabled={false} onToggle={() => {}} onOpen={() => {}} />)
  await act(async () => dom.container.querySelector<HTMLElement>('.focus-context')!.focus())
  await waitForAgentCardReading(() => expect(entries()).toHaveLength(2))
}
async function sourceModal(open: boolean) {
  await dom.render(<Modal.Root open={open} onOpenChange={sourceModalOpenChange}>
    <DocumentOverlayPortal component={Modal.Portal} forceMount>
      <Modal.Overlay className="dialog-scrim" />
      <Modal.Content className="dialog-surface" aria-describedby={undefined}>
        <Modal.Title>Source Agent</Modal.Title>
        <WorkspaceAgentRow context={agentContextForSession(agent, timeline, 'Pinned reading', composerConfig.workspaces[0]!, null)} selected={false} selecting={false} disabled={false} onToggle={() => {}} onOpen={() => {}} />
      </Modal.Content>
    </DocumentOverlayPortal>
  </Modal.Root>)
}
async function openFromModal() {
  await sourceModal(true)
  await act(async () => document.querySelector<HTMLElement>('.dialog-surface .focus-context')!.focus())
  await waitForAgentCardReading(() => expect(entries()).toHaveLength(2))
  return document.querySelector<HTMLElement>('[data-overlay-modal-slot]')!
}
async function retireSourceModal(mode: 'close' | 'presentation failure') {
  if (mode === 'close') await sourceModal(false)
  else await act(async () => document.querySelector('[data-overlay-modal-scope]')!.dispatchEvent(new CustomEvent(Modal.MODAL_PRESENTATION_FAILURE_EVENT, { detail: { message: 'The original native paint failed' } })))
}
async function pin(height = 172) {
  const original = panel()
  vi.spyOn(original, 'getBoundingClientRect').mockImplementation(() => {
    const x = parseFloat(original.style.left) || 32, y = parseFloat(original.style.top) || 72
    const width = parseFloat(original.style.width) || 460, h = parseFloat(original.style.height) || height
    return { x, y, width, height: h, top: y, left: x, right: x + width, bottom: y + h, toJSON() {} }
  })
  await act(async () => original.querySelector<HTMLButtonElement>('.agent-information-reader__pin')!.click())
  expect(panel()).toBe(original)
  return original
}
async function hover(entry: HTMLElement) { await act(async () => entry.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))) }
async function settle() { await act(async () => new Promise(resolve => setTimeout(resolve, 200))) }
async function pointer(target: Element, type: string, id: number, x: number, y: number) {
  await act(async () => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: id, clientX: x, clientY: y })))
}
async function dragPinFromModal() {
  const slot = await openFromModal(), original = panel(), anchor = agentInformationPreview.get()!.anchor
  const reading = original.querySelector<HTMLElement>('.agent-information-reader__reading')!
  const text = [...original.querySelectorAll<HTMLElement>('.focus-context-hover__prose p')].find(node => node.textContent === 'Original reply.')?.firstChild
  expect(text).toBeDefined()
  const range = document.createRange(); range.setStart(text!, 0); range.setEnd(text!, 8)
  document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range)
  reading.scrollTop = 37
  vi.spyOn(original, 'getBoundingClientRect').mockImplementation(() => {
    const x = parseFloat(original.style.left) || 0, y = parseFloat(original.style.top) || 0
    const width = parseFloat(original.style.width) || 460, height = parseFloat(original.style.height) || 400
    return { x, y, width, height, top: y, left: x, right: x + width, bottom: y + height, toJSON() {} }
  })
  const header = original.querySelector<HTMLElement>('.agent-information-reader__header')!
  await pointer(header, 'pointerdown', 7, 100, 100)
  await pointer(header, 'pointermove', 7, 145, 130)
  expect(agentBookmarks.get().bookmarks).toHaveLength(1)
  expect(original.dataset.pinned).toBe('true')
  expect(slot.contains(original)).toBe(false)
  return { slot, original, anchor, reading, text, header }
}
beforeEach(async () => {
  sourceModalOpenChange.mockClear()
  for (const bookmark of agentBookmarks.get().bookmarks) agentBookmarks.remove(bookmark.key)
  useAppStore.setState({ sessions: [agent], timelines: { [agent.id]: timeline }, demands: {}, agentNames: {} })
  const source = { providerId: agent.providerId, nativeSessionId: 'pinned-original' }
  conversation = await conversationPagePortFixture(agent.control, source, async agentSessionId => ({ agentSessionId, source, nextCursor: null,
    items: [0, 1].map(index => ({ id: 'input-' + index, kind: 'user-message' as const, startedAt: index + 1, contentParts: [{ kind: 'text' as const, text: 'Original input ' + index }] })) }))
  onTestFinished(conversation.close)
  await conversation.publishCaptured(timeline.items)
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
})
afterEach(async () => { await act(async () => { for (const bookmark of agentBookmarks.get().bookmarks) agentBookmarks.remove(bookmark.key); await agentBookmarks.flush() }) })
it.each([1, 12])('keeps outside dismissal work off %i pinned readers and restores it on keyboard unpin', async count => {
  await open()
  const original = await pin()
  await act(async () => {
    for (let index = 1; index < count; index++) {
      const id = 'saved-' + index
      agentBookmarks.pin({ hostId: agent.hostId, agentSessionId: id, presentationId: id, label: id,
        workspaceName: 'Project', bounds: { x: 32, y: 72, width: 460, height: 172 } })
    }
  })
  const pinned = () => [...document.querySelectorAll<HTMLElement>('.agent-information-reader[data-pinned]')]
  expect(pinned()).toHaveLength(count)
  const checks = pinned().map(reader => vi.spyOn(reader, 'contains'))
  const dismiss = vi.spyOn(agentInformationPreview, 'dismiss')
  const scroll = () => act(async () => { dom.container.dispatchEvent(new Event('scroll')) })
  await scroll()
  await pointer(dom.container, 'pointerdown', 9, 10, 10)
  original.style.width = '1px'
  await act(async () => { window.dispatchEvent(new Event('resize')) })
  expect(original.style.width).toBe('460px')
  expect({ checks: checks.flatMap(check => check.mock.calls).filter(([target]) => target === dom.container).length,
    dismissals: dismiss.mock.calls.length }).toEqual({ checks: 0, dismissals: 0 })
  expect(pinned()).toHaveLength(count)
  await act(async () => original.focus())
  await dom.press('p', {}, original)
  expect(original.isConnected).toBe(true)
  expect(original.dataset.pinned).toBeUndefined()
  await scroll()
  expect(original.isConnected).toBe(false)
  expect(pinned()).toHaveLength(count - 1)
})
it.each([1, 512])('reads no unrelated Session IDs on draft edits with %i other Sessions', async count => {
  let reads = 0
  const others = Array.from({ length: count }, (_, index) => {
    const session = composerSession('background-' + index)
    return { ...session, get id() { reads++; return session.id } }
  })
  useAppStore.setState({ sessions: [...others, agent] })
  await open()
  expect(reads).toBeGreaterThanOrEqual(count)
  const original = panel()
  async function edit(value: string) {
    reads = 0
    await act(async () => useAppStore.getState().setAgentComposerDraft('agent-1', value))
    expect(dom.draft()).toBe(value)
    expect(reads).toBe(0)
    expect(panel()).toBe(original)
    expect(original.querySelector('[data-state-time]')).not.toBeNull()
  }
  await edit('a')
  const conflicts = [
    { ...agent, hostId: 'elsewhere' },
    { ...agent, control: { ...agent.control, run: { runId: 'other-run' } } },
    { ...agent, control: { ...agent.control, agentSessionId: 'other-subject' } },
    { ...agent, nativeHandle: { kind: 'provider' as const, providerId: agent.providerId, sessionId: 'other-source' } }
  ]
  await act(async () => useAppStore.setState({ sessions: [...others, ...conflicts, agent, { ...agent, hostId: 'another-host' }] }))
  await edit('ab')
  await act(async () => useAppStore.setState({ sessions: [...others, ...conflicts] }))
  expect(original.querySelector('[data-state-time]')).toBeNull()
  expect(original.textContent).toContain('Original reply.')
  await act(async () => useAppStore.setState({ sessions: [...others, agent] }))
  await pin()
  await edit('abc')
  await act(async () => original.querySelector<HTMLButtonElement>('.agent-information-reader__close')!.click())
  expect(original.isConnected).toBe(false)
  expect(agentBookmarks.get().bookmarks).toHaveLength(0)
  expect(dom.draft()).toBe('abc')
})
it('keeps a bookmark on a conflicting source and opens its original workface after confirmation', async () => {
  await open()
  const reader = await pin(), state = useAppStore.getState()
  const other = { ...agent, nativeHandle: { kind: 'provider' as const, providerId: agent.providerId, sessionId: 'other-source' } }
  const openAgent = () => reader.querySelector<HTMLButtonElement>('.agent-information-reader__open')!.click()
  await act(async () => useAppStore.setState({ sessions: [agent, other] }))
  await act(async () => openAgent())
  expect(useAppStore.getState().agentFocus).toBe(state.agentFocus)
  expect(useAppStore.getState().tabs).toBe(state.tabs)
  expect(reader.textContent).toContain('Try Open Agent again')
  expect(reader.textContent).toContain('Original reply.')
  await act(async () => useAppStore.setState({ sessions: [agent] }))
  await act(async () => openAgent())
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(agent.id)
  expect(panel()).toBe(reader)
  expect(reader.dataset.pinned).toBe('true')
})
it('dismisses a transient reading only on its exact source slot lifecycle receipt before the anchor leaves', async () => {
  const slot = await openFromModal(), original = panel()
  const anchor = agentInformationPreview.get()!.anchor
  await act(async () => original.dispatchEvent(new CustomEvent(Modal.MODAL_OVERLAY_SLOT_REMOVED, { bubbles: true })))
  expect(panel()).toBe(original)
  await act(async () => slot.dispatchEvent(new CustomEvent(Modal.MODAL_OVERLAY_SLOT_REMOVED)))
  expect(anchor.isConnected).toBe(true)
  expect(document.querySelector('.agent-information-reader')).toBeNull()
  expect(agentBookmarks.get().bookmarks).toHaveLength(0)
})
it('dismisses the focused modal Reader with Escape while retaining its source modal and original draft', async () => {
  await openFromModal()
  const content = document.querySelector<HTMLElement>('.dialog-surface')!, drafts = useAppStore.getState().agentComposerDrafts
  const reading = panel().querySelector<HTMLElement>('.agent-information-reader__reading')!
  await act(async () => reading.focus())
  await act(async () => reading.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true })))
  expect(panel()).not.toBeNull()
  expect(sourceModalOpenChange).not.toHaveBeenCalled()
  await act(async () => reading.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(document.querySelector('.agent-information-reader')).toBeNull()
  expect(content.closest<HTMLElement>('[data-overlay-modal-scope]')!.hidden).toBe(false)
  expect(content.dataset.state).toBe('open')
  expect(sourceModalOpenChange).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
})
it('returns Escape ownership to the original modal after pinning detaches the Reader', async () => {
  await openFromModal(); const original = await pin(400)
  const content = document.querySelector<HTMLElement>('.dialog-surface')!
  await act(async () => content.focus())
  await act(async () => content.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(sourceModalOpenChange).toHaveBeenCalledExactlyOnceWith(false)
  expect(panel()).toBe(original)
  expect(original.dataset.pinned).toBe('true')
  expect(original.closest('[data-overlay-modal-scope]')).toBeNull()
})
it('undoes a new drag-pin into its exact still-open modal slot without replacing or closing the original reading', async () => {
  const sessions = useAppStore.getState().sessions, drafts = useAppStore.getState().agentComposerDrafts
  const { slot, original, anchor, reading, text, header } = await dragPinFromModal()
  const sourceScope = slot.closest<HTMLElement>('[data-overlay-modal-scope]')!
  expect(Modal.getModalOverlayContainer(anchor)).toBe(slot)
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  await act(async () => window.dispatchEvent(escape))
  expect(escape.defaultPrevented).toBe(true)
  expect(agentBookmarks.get().bookmarks).toHaveLength(0)
  expect(original.dataset.pinned).toBeUndefined()
  expect(panel()).toBe(original)
  expect(slot.contains(original)).toBe(true)
  expect(original.closest('[data-overlay-modal-scope]')).toBe(sourceScope)
  expect(sourceScope.hidden).toBe(false)
  expect(original.querySelector('.agent-information-reader__reading')).toBe(reading)
  expect(reading.contains(text!)).toBe(true)
  expect(reading.scrollTop).toBe(37)
  expect(document.getSelection()!.toString()).toBe('Original')
  expect(sourceModalOpenChange).not.toHaveBeenCalled()
  await pointer(header, 'pointerup', 7, 145, 130)
  await act(async () => original.querySelector<HTMLButtonElement>('.agent-information-reader__close')!.click())
  expect(document.querySelector('.agent-information-reader')).toBeNull()
  expect(sourceScope.hidden).toBe(false)
  expect(sourceModalOpenChange).not.toHaveBeenCalled()
  expect(useAppStore.getState().sessions).toBe(sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
})
it('does not resurrect a source modal that closed before a new drag-pin is cancelled', async () => {
  const sessions = useAppStore.getState().sessions
  const { slot, original, anchor, reading, text, header } = await dragPinFromModal()
  await retireSourceModal('close')
  expect(Modal.getModalOverlayContainer(anchor)).toBeNull()
  expect(panel()).toBe(original)
  await pointer(header, 'pointercancel', 7, 145, 130)
  expect(agentBookmarks.get().bookmarks).toHaveLength(0)
  expect(original.dataset.pinned).toBeUndefined()
  expect(panel()).toBe(original)
  expect(slot.contains(original)).toBe(false)
  expect(original.closest('[data-overlay-modal-scope]')).toBeNull()
  expect(Modal.getModalOverlayContainer(anchor)).toBeNull()
  expect(original.querySelector('.agent-information-reader__reading')).toBe(reading)
  expect(reading.contains(text!)).toBe(true)
  expect(reading.scrollTop).toBe(37)
  expect(document.getSelection()!.toString()).toBe('Original')
  expect(sourceModalOpenChange).not.toHaveBeenCalled()
  await pointer(header, 'pointerup', 7, 145, 130)
  expect(agentBookmarks.get().bookmarks).toHaveLength(0)
  expect(useAppStore.getState().sessions).toBe(sessions)
})
it.each(['close', 'presentation failure'] as const)('keeps a transient global reader in its exact source modal and dismisses it on %s', async mode => {
  const sessions = useAppStore.getState().sessions, drafts = useAppStore.getState().agentComposerDrafts
  const slot = await openFromModal(), original = panel()
  expect(slot.contains(original)).toBe(true)
  expect(original.closest('.dialog-surface')).toBeNull()
  await retireSourceModal(mode)
  expect(original.isConnected).toBe(false)
  expect(document.querySelector('.agent-information-reader')).toBeNull()
  expect(agentBookmarks.get().bookmarks).toHaveLength(0)
  expect(useAppStore.getState().sessions).toBe(sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
})
it.each(['close', 'presentation failure'] as const)('detaches the same pinned reading tree and selection before source modal %s', async mode => {
  const slot = await openFromModal(), original = panel()
  const reading = original.querySelector<HTMLElement>('.agent-information-reader__reading')!
  reading.scrollTop = 37
  const text = [...original.querySelectorAll<HTMLElement>('.focus-context-hover__prose p')].find(node => node.textContent === 'Original reply.')?.firstChild
  expect(text).toBeDefined()
  const range = document.createRange(); range.setStart(text!, 0); range.setEnd(text!, 8)
  document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range)
  await pin(400)
  expect(slot.contains(original)).toBe(false)
  expect(original.closest('[data-overlay-modal-scope]')).toBeNull()
  expect(document.getSelection()!.toString()).toBe('Original')
  expect(reading.scrollTop).toBe(37)
  await retireSourceModal(mode)
  expect(panel()).toBe(original)
  expect(document.getSelection()!.toString()).toBe('Original')
  expect(agentBookmarks.get().bookmarks).toHaveLength(1)
  await act(async () => original.querySelector<HTMLButtonElement>('.agent-information-reader__pin')!.click())
  expect(panel()).toBe(original)
  expect(original.closest('[data-overlay-modal-scope]')).toBeNull()
})
it('preserves the actual short preview dimensions through pin, drag and content updates', async () => {
  await open(); const original = await pin()
  const start = agentBookmarks.get().bookmarks[0]!.bounds
  expect(original.style.width).toBe('460px'); expect(original.style.height).toBe('172px')
  const header = original.querySelector('header')!
  await pointer(header, 'pointerdown', 7, 100, 100); await pointer(header, 'pointermove', 7, 140, 125); await pointer(header, 'pointerup', 7, 140, 125)
  expect(agentBookmarks.get().bookmarks[0]!.bounds).toMatchObject({ x: start.x + 40, y: start.y + 25, width: 460, height: 172 })
  await act(async () => useAppStore.setState({ timelines: { [agent.id]: { ...timeline, revision: 2, items: [{ ...timeline.items[0]!, content: 'A much longer updated reply. '.repeat(40) }] } } }))
  expect(original.style.height).toBe('172px'); expect(panel()).toBe(original)
})
it('changes size only through the explicit corner and ignores another pointer cancellation', async () => {
  await open(); const original = await pin(), handle = original.querySelector('.agent-bookmark__resize')!
  await pointer(handle, 'pointerdown', 7, 100, 100); await pointer(handle, 'pointermove', 7, 160, 180)
  await act(async () => new Promise<void>(resolve => window.requestAnimationFrame(() => resolve())))
  await pointer(handle, 'pointercancel', 8, 160, 180); await pointer(handle, 'lostpointercapture', 8, 160, 180)
  await pointer(handle, 'pointerup', 7, 160, 180)
  expect(agentBookmarks.get().bookmarks[0]!.bounds).toMatchObject({ width: 520, height: 252 })
  expect(original.style.width).toBe('520px'); expect(original.style.height).toBe('252px')
})
it('keeps pinned hover on the summary without changing the Agent workface', async () => {
  await open(); await pin(400)
  const select = vi.spyOn(useAppStore.getState(), 'selectSession'), entry = entries()[0]!
  await hover(entry); await settle()
  expect(inspection()).toBeNull(); expect(entry.getAttribute('aria-expanded')).toBe('false')
  expect(panel().querySelector('.agent-information-reader__reading')!.textContent).toContain('Original reply.')
  expect(select).not.toHaveBeenCalled(); expect(conversation.nativeRead).toHaveBeenCalledTimes(1)
})
it('keeps original input closed across unpinned hover and pin', async () => {
  await open(); await hover(entries()[0]!); await pin(400); await settle()
  expect(inspection()).toBeNull(); expect(panel().dataset.pinned).toBe('true')
})
it('retains the explicitly inspected input across pin', async () => {
  await open(); await act(async () => entries()[0]!.click())
  const held = inspection()!; expect(held.textContent).toContain('Original input 0')
  await pin(400); await hover(entries()[1]!); await settle()
  expect(inspection()).toBe(held); expect(held.textContent).not.toContain('Original input 1')
})
it.each(['click', 'Enter', ' '] as const)('enters pinned original input explicitly with %s and returns to the same bookmark', async action => {
  await open(); const original = await pin(400), entry = entries()[1]!
  const select = vi.spyOn(useAppStore.getState(), 'selectSession')
  await act(async () => { entry.focus(); if (action === 'click') entry.click(); else entry.dispatchEvent(new KeyboardEvent('keydown', { key: action, bubbles: true, cancelable: true })) })
  const body = inspection()!.querySelector<HTMLElement>('[data-agent-input-reading]')!
  expect(body.textContent).toContain('Original input 1')
  await act(async () => body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(inspection()).toBeNull(); expect(panel()).toBe(original); expect(original.dataset.pinned).toBe('true')
  expect(document.activeElement).toBe(entry); expect(select).not.toHaveBeenCalled()
})
