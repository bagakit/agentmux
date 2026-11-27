// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context'
import { focusAgentPinKey, focusAgentPinScope, focusLanePinEntries, setFocusAgentPinMode } from '../src/renderer/src/lib/focus-agent-pins'
import { readFocusAgentPresentation } from '../src/renderer/src/lib/desktop-presentation'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))
vi.mock('../src/renderer/src/components/RecentFocusTimeline', () => ({ RecentFocusTimeline: () => null }))

const dom = composerDOM({ agentInformation: true })
const workspace = composerConfig.workspaces[0]!
const group = { scope: focusAgentPinScope(JSON.stringify([workspace.hostId, workspace.id])), originalPins: [] }
const session = composerSession('approval-task')
const agent = { ...session, pendingInteraction: {
  id: 'request', kind: 'permission' as const, agentSessionId: session.id, title: 'Approve the pending edit?', options: [],
  evidence: { source: 'native-hook' as const, observedAt: 1, run: session.control.run }
} }
const context = () => agentContextForSession(agent, undefined, 'Patch review', workspace, null)
const pinKey = focusAgentPinKey(context())!

beforeEach(() => {
  useAppStore.setState({ loading: false, mainSurface: 'agents', focusView: 'list', activeWorkspaceId: workspace.id,
    pinnedItems: {}, sessions: [agent], agentNames: { [agent.id]: 'Patch review' }, timelines: {}, tabs: {}, layouts: {},
    agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } }, focusAgentReveal: null })
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: workspace.hostId, workspacePath: workspace.path })
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
})

const slotSelector = '.focus-context-card[data-focus-agent-pin][data-pin-mode]'
const pinnedSlot = () => dom.container.querySelector<HTMLElement>(slotSelector)
const cardButton = (slot: Element | null) => slot?.querySelector<HTMLButtonElement>('button.focus-context[data-session-id]')
const ordinarySlot = () => [...dom.container.querySelectorAll<HTMLElement>('.focus-context-card[data-focus-presentation-session]')]
  .find(slot => slot.dataset.focusPresentationSession === agent.id && !slot.closest('[data-focus-pin-group]')) ?? null

async function press(target: HTMLElement, key: string) {
  await act(async () => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
}

const layouts = ['cards', 'list'] as const
const modes = ['both', 'pinned-only'] as const
it.each(layouts.flatMap(layout => modes.map(mode => ({ layout, mode }))))(
  'uses the standard card and one navigation target in $layout with $mode', async ({ layout, mode }) => {
    const recap = 'The original callback is ready for review'
    useAppStore.setState({ focusTaskLayout: layout, pinnedItems: { [group.scope]: [pinKey] },
      timelines: { [agent.id]: { agentSessionId: agent.id, revision: 1, items: [
        { id: 'pin-reply', agentSessionId: agent.id, kind: 'assistant_message', title: 'Reply', status: 'complete',
          source: 'native-hook', content: recap, createdAt: 1, updatedAt: 1 }
      ] } } })
    setFocusAgentPinMode(group, pinKey, mode)
    const open = vi.fn()
    await dom.render(<GlobalFocusSurface onSelectContext={open} workspaceOpen={false} />)
    const original = useAppStore.getState()
    const slot = pinnedSlot()
    expect(slot?.dataset.focusAgentPin).toBe(pinKey)
    expect(slot?.dataset.pinMode).toBe(mode)
    const section = slot!.closest('section')!
    expect(section.querySelector('h3 strong')?.textContent).toBe('Pinned')
    expect(section.querySelector('h3 .focus-context-group__count')?.textContent).toBe('1')
    const pin = () => cardButton(pinnedSlot())!
    expect(pin().getAttribute('data-session-id')).toBe(agent.id)
    expect(pin().querySelector('.focus-context__identity strong')?.textContent).toBe('Patch review')
    expect(pin().querySelector('.focus-context__detail')?.textContent).toContain('Approve the pending edit?')
    const unpin = () => pinnedSlot()?.querySelector<HTMLButtonElement>('button[aria-label="Unpin Patch review from Project"]')
    expect(unpin()?.querySelector('[data-focus-pin-mark]')).toBeTruthy()
    expect(pin().contains(unpin()!)).toBe(false)
    expect(Boolean(ordinarySlot())).toBe(mode === 'both')
    expect(dom.container.querySelector('.focus-project-lanes__status-rail [data-bucket="attention"]')?.getAttribute('aria-label')).toBe('Attention · 1')

    await act(async () => pin().focus())
    await press(pin(), ' ')
    const reader = document.querySelector<HTMLElement>('.agent-information-reader__reading')!
    expect(reader?.textContent).toContain(recap)
    await vi.waitFor(() => expect(document.activeElement === reader).toBe(true))
    await press(reader, 'Escape')
    await act(async () => pin().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))
    const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Rename Agent')
    expect(rename).toBeTruthy()
    await act(async () => rename!.click())
    const editor = slot!.querySelector<HTMLElement>('.focus-context--renaming')!
    expect(editor.querySelector('.focus-context__identity input')).toBe(document.activeElement)
    expect(editor.querySelector('.focus-context__detail')?.textContent).toContain('Approve the pending edit?')
    expect(editor.querySelector('button[aria-label="Open Agent"]')).toBeTruthy()
    await act(async () => editor.querySelector<HTMLButtonElement>('button[aria-label="Cancel rename"]')!.click())
    expect(open).not.toHaveBeenCalled()

    const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
    const query = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await query('Patch review')
    await press(input, 'ArrowDown')
    const target = () => mode === 'both' ? ordinarySlot() : pinnedSlot()
    const activeId = input.getAttribute('aria-activedescendant')
    expect(activeId).toBeTruthy()
    expect(Array.from(dom.container.querySelectorAll('button.focus-context[data-search-active="true"]'))).toEqual([cardButton(target())])
    expect(Array.from(dom.container.querySelectorAll('[id="' + activeId + '"]'))).toEqual([cardButton(target())])
    await press(input, 'Enter')
    expect(open).toHaveBeenCalledExactlyOnceWith(agent.id, undefined)
    await query('Unrelated name')
    expect(pinnedSlot()).toBeNull()
    expect(ordinarySlot()).toBeNull()
    await query('')
    expect(pin()).toBeTruthy()

    const viewport = new DOMRect(0, 0, 120, 30)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(viewport)
    // Opposite sides of the scrollport make a reveal of the wrong copy observable.
    const scrollport = target()!.closest<HTMLElement>('.focus-project-lanes__rows')!
    vi.spyOn(target()!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 40, 120, 30))
    if (mode === 'both') vi.spyOn(pinnedSlot()!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -40, 120, 30))
    const scroll = vi.spyOn(scrollport, 'scrollBy').mockImplementation(() => {
      vi.mocked(target()!.getBoundingClientRect).mockReturnValue(viewport)
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(480)
    await act(async () => useAppStore.getState().revealFocusAgent({ hostId: agent.hostId, agentSessionId: agent.id }))
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 40, left: 0, behavior: 'instant' })
    expect(Array.from(dom.container.querySelectorAll('[data-focus-agent-selected="true"]'))).toEqual([target()])
    expect(useAppStore.getState().focusAgentReveal?.pending).toBe(false)
    expect(readFocusAgentPresentation(useAppStore.getState().focusAgentReveal)).toMatchObject({ state: 'visible', presentationSessionId: agent.id })
    await act(async () => pin().click())
    expect(open).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenLastCalledWith(agent.id, undefined)
    await act(async () => unpin()!.click())
    expect(pinnedSlot()).toBeNull()
    expect(cardButton(ordinarySlot())?.dataset.sessionId).toBe(agent.id)
    expect(open).toHaveBeenCalledTimes(2)
    expect(useAppStore.getState().agentComposerDrafts).toBe(original.agentComposerDrafts)
    expect(useAppStore.getState().sessions).toBe(original.sessions)
  }
)

it('keeps created Agents and native subagents attached to their original identities as a creator moves into the pin strip', async () => {
  const child = composerSession('created-task')
  const creator: typeof session = { ...session, nativeSessionId: 'native-parent', nativeSubagents: {
    providerId: session.providerId, run: session.control.run, nativeSessionId: 'native-parent', unconfirmed: false,
    sessions: [{ nativeAgentId: 'native-child', hookReceiptId: 'finish', state: 'done', phase: 'ended', outcome: 'completed', observedAt: 1 }]
  } }
  vi.mocked(api.sessions.historySources).mockResolvedValue({ warnings: [], sources: [{
    hostId: child.hostId, agentSessionId: child.id, state: 'active', history: { providerId: child.providerId, executorId: child.executorId,
      workspacePath: child.workspacePath, createdAt: child.createdAt, creation: { createOperationId: 'spawn-child', initialPrompt: 'not-requested',
        createdBy: { agentSessionId: creator.id, owner: { kind: 'local' }, run: creator.control.run } } }
  }] })
  useAppStore.setState({ focusTaskLayout: 'list', sessions: [creator, child], agentNames: { [creator.id]: 'Creator', [child.id]: 'Child' } })
  await dom.render(<GlobalFocusSurface workspaceOpen={false} />)
  const childCard = () => dom.container.querySelector<HTMLElement>('.focus-context-card[data-focus-presentation-session="created-task"]')
  expect(childCard()?.dataset.focusCreationDepth).toBe('1')

  await act(async () => setFocusAgentPinMode(group, pinKey, 'pinned-only'))
  const slot = pinnedSlot()!
  const pin = cardButton(slot)!
  expect(pin.getAttribute('aria-description')).toContain('Created 1 Agent')
  expect(childCard()?.querySelector('.focus-context')?.getAttribute('aria-description')).toContain('Created by Creator')
  expect(childCard()?.dataset.focusCreationDepth).toBeUndefined()
  expect(ordinarySlot()).toBeNull()
  await press(pin, ' ')
  const details = document.querySelector<HTMLDetailsElement>('.agent-information-reader .agent-subagent-details')!
  expect(details.querySelector('summary')?.textContent).toMatch(/1 completed/i)
  await act(async () => details.querySelector('summary')!.click())
  expect(details.open).toBe(true)
  expect(details.querySelector('[data-subagent-id="native-child"]')?.textContent).toContain('Completed')
  expect(dom.container.querySelector('[data-session-id="native-child"]')).toBeNull()
})

it('removes only a unique confirmed occurrence, preserving ambiguous aliases, other groups and unrelated hosts', () => {
  const one = context(), alias = { ...one, id: 'other-presentation' }
  const foreign = { ...one, hostId: 'remote', control: { ...agent.control, hostId: 'remote' } }
  const pins = [{ key: pinKey, mode: 'pinned-only' as const }]
  expect(focusLanePinEntries(pins, [one, foreign], false)).toMatchObject({ entries: [{ context: one }], ordinary: [foreign] })
  expect(focusLanePinEntries([], [one], false).ordinary).toEqual([one])
  const ambiguous = [one, alias]
  const result = focusLanePinEntries(pins, ambiguous, false)
  expect(result.ordinary).toBe(ambiguous)
  expect(result.entries).toEqual([{ ...pins[0], context: undefined }])
  expect(focusLanePinEntries(pins, ambiguous, true).entries).toHaveLength(0)
})
