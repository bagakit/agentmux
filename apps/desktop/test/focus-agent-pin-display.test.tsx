// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { focusLanePinEntries } from '../src/renderer/src/components/FocusPinnedAgents'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context'
import { focusAgentPinKey, focusAgentPinScope, setFocusAgentPinMode } from '../src/renderer/src/lib/focus-agent-pins'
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

it.each(['cards', 'list'] as const)('keeps the only task in its group pin, with its true status, search, reveal and open action in %s', async layout => {
  useAppStore.setState({ focusTaskLayout: layout, pinnedItems: { [group.scope]: [pinKey] } })
  const open = vi.fn()
  await dom.render(<GlobalFocusSurface onSelectContext={open} workspaceOpen={false} />)
  const original = useAppStore.getState()
  const task = () => dom.container.querySelector('.focus-context-group__cards button.focus-context')
  const pin = () => dom.container.querySelector<HTMLButtonElement>('[data-focus-agent-pin] button.focus-agent-pin__open')
  expect(task()?.getAttribute('data-session-id')).toBe(agent.id)
  expect(pin()?.parentElement?.getAttribute('data-focus-agent-pin')).toBe(pinKey)
  await act(async () => setFocusAgentPinMode(group, pinKey, 'pinned-only'))
  expect(task()).toBeNull()
  const section = pin()?.closest('section')
  expect(section?.querySelector('h3 strong')?.textContent).toBe('Pinned')
  expect(section?.querySelector('h3 .focus-context-group__count')?.textContent).toBe('1')
  expect(section?.querySelectorAll('ul > li')).toHaveLength(1)
  expect(pin()?.querySelector('.focus-agent-pin__title')?.textContent).toBe('Patch review')
  expect(pin()?.querySelector('.focus-task-list__state')?.getAttribute('title')).toContain('Approve the pending edit?')
  expect(pin()?.querySelector('.focus-agent-pin__summary')?.textContent).toContain('Approve the pending edit?')
  const recap = 'The original callback is ready for review'
  await act(async () => useAppStore.setState({ timelines: { [agent.id]: { agentSessionId: agent.id, revision: 1, items: [
    { id: 'pin-reply', agentSessionId: agent.id, kind: 'assistant_message', title: 'Reply', status: 'complete',
      source: 'native-hook', content: recap, createdAt: 1, updatedAt: 1 }
  ] } } }))
  await vi.waitFor(() => expect(pin()?.querySelector('.focus-agent-pin__summary')?.textContent).toContain(recap))
  expect(pin()?.getAttribute('aria-description')).toContain('Approve the pending edit?')
  expect(dom.container.querySelector('.focus-project-lanes__status-rail [data-bucket="attention"]')?.getAttribute('aria-label')).toBe('Attention · 1')

  await act(async () => pin()!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))
  const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Rename Agent')
  expect(rename).toBeTruthy()
  await act(async () => rename!.click())
  const editor = section!.querySelector<HTMLElement>('.focus-context--renaming')!
  expect(editor.querySelector('.focus-agent-pin__title input')).toBe(document.activeElement)
  expect(editor.textContent!.split(recap)).toHaveLength(2)
  expect(editor.textContent!.split('Approve the pending edit?')).toHaveLength(2)
  expect(editor.querySelector('button[aria-label="Open Agent"]')).not.toBeNull()
  await act(async () => editor.querySelector<HTMLButtonElement>('button[aria-label="Cancel rename"]')!.click())
  expect(open).not.toHaveBeenCalled()

  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
  const query = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const key = (value: string) => act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })) })
  await query('Patch review')
  await key('ArrowDown')
  expect(pin()?.dataset.searchActive).toBe('true')
  expect(Array.from(dom.container.querySelectorAll('[id="' + input.getAttribute('aria-activedescendant') + '"]'))).toEqual([pin()])
  await key('Enter')
  expect(open).toHaveBeenCalledExactlyOnceWith(agent.id, undefined)
  await query('Unrelated name')
  expect(pin()).toBeNull()
  await query('')
  expect(pin()).toBeTruthy()
  expect(useAppStore.getState().agentComposerDrafts).toBe(original.agentComposerDrafts)
  expect(useAppStore.getState().sessions).toBe(original.sessions)

  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 120, 30))
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(480)
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
  await act(async () => useAppStore.getState().revealFocusAgent({ hostId: agent.hostId, agentSessionId: agent.id }))
  expect(scroll.mock.instances).toContain(pin())
  expect(useAppStore.getState().focusAgentReveal?.pending).toBe(false)
  expect(readFocusAgentPresentation(useAppStore.getState().focusAgentReveal)).toMatchObject({ state: 'visible', presentationSessionId: agent.id })
  await act(async () => setFocusAgentPinMode(group, pinKey, 'both'))
  expect(task()?.getAttribute('data-session-id')).toBe(agent.id)
  expect(pin()).toBeTruthy()
})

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
  const pin = dom.container.querySelector<HTMLButtonElement>('button.focus-agent-pin__open')!
  expect(pin.querySelector('.focus-task-list__subagent-states')?.textContent).toMatch(/1 completed/i)
  expect(pin.getAttribute('aria-description')).toContain('Subagents · 1 completed')
  expect(pin.getAttribute('aria-description')).toContain('Created 1 Agent')
  expect(childCard()?.querySelector('.focus-context')?.getAttribute('aria-description')).toContain('Created by Creator')
  expect(childCard()?.dataset.focusCreationDepth).toBeUndefined()
  expect(Array.from(pin.closest('[data-lane-id]')!.querySelectorAll('.focus-context-group__cards .focus-context'), row => row.getAttribute('data-session-id'))).toEqual([child.id])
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
