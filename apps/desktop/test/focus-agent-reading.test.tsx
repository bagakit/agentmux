// @vitest-environment happy-dom
import { act, useMemo } from 'react'
import * as ContextMenu from '@radix-ui/react-context-menu'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout, regionIds } from '@agentmux/layout'
import { createClientUiRoot } from './helpers/client-ui-render'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { waitForAgentCardReading } from './helpers/agent-card-conversation-fixture'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { FocusContextRow } from '../src/renderer/src/components/FocusContextRow'
import { FocusContextMenu } from '../src/renderer/src/components/FocusContextMenu'
import { FocusAgentWorkspaceMenu } from '../src/renderer/src/components/FocusAgentWorkspaceMenu'
import { createFocusProjectionSelector, agentContextForSession } from '../src/renderer/src/lib/focus-context'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { focusAgentMenuLocation, requireFocusAgentMenuLocation } from '../src/renderer/src/lib/focus-agent-menu-location'

vi.mock('../src/renderer/src/components/AgentAvatar', async importOriginal => ({ ...await importOriginal<typeof import('../src/renderer/src/components/AgentAvatar')>(), AgentAvatar: () => <span /> }))
const initial = useAppStore.getState()
const target = { ...composerSession('presentation-target'), control: { ...composerSession('presentation-target').control, agentSessionId: 'canonical-target' } }
const peer = composerSession('peer')
const tab = createWorkbenchTab('target-tab', { kind: 'agent', phase: 'attached', regionId: 'target-region', workspaceId: 'workspace', sessionId: target.id })
let root: Root, host: HTMLDivElement
const closes: Array<() => unknown | Promise<unknown>> = []
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
function Scene() {
  const selector = useMemo(createFocusProjectionSelector, []), { contexts } = useAppStore(selector)
  return <>{contexts.map(context => <FocusContextRow key={context.id} context={context} selected={false} onSelect={() => {}} />)}<input aria-label="Later work" /></>
}
async function open() {
  const card = host.querySelector<HTMLButtonElement>(`[data-session-id="${target.id}"]`)!
  await act(async () => { card.focus(); card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 40 })) }); await settle()
  expect(document.querySelector('.focus-context-menu')).not.toBeNull()
}
async function choose(label: string) {
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => (item.getAttribute('aria-label') ?? item.textContent) === label)
  expect(item, `Real Focus menu item ${label}`).toBeTruthy()
  await act(async () => item!.click()); await settle()
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useAppStore.setState({ ...initial, config: composerConfig, sessions: [peer, target], agentNames: { [peer.id]: 'Same Agent', [target.id]: 'Same Agent' },
    tabs: { [tab.id]: tab }, layouts: { workspace: createWorkspaceLayout('target-group', [tab.id]) }, spaceZoneBindings: {}, scratchTopicSnapshots: {},
    mainSurface: 'agents', activeWorkspaceId: 'workspace', timelines: {}, agentComposerDrafts: { [target.id]: 'Unsent original draft', [peer.id]: 'Peer draft' },
    agentFocus: { execution: { sessionId: peer.id, history: [] }, pmo: { sessionId: null } } }, true)
  host = document.createElement('div'); document.body.append(host); root = createClientUiRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); for (const close of closes.splice(0).reverse()) await close(); useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

it('real Focus action opens the original shared Reader with canonical host/SID only on demand and releases it on close', async () => {
  // Darwin's Unix socket limit applies to the private RPC fixture too. Keep its
  // own temp root short even when the mutation runner owns a nested cache root.
  vi.stubEnv('TMPDIR', fixturePath('tmp'))
  const fixture = await nativeHistoryFixture('claude', jsonl([{ type: 'assistant', uuid: 'original-answer', sessionId: 'native-main', message: { role: 'assistant', content: 'Original canonical conversation' } }]), { agentSessionId: target.control.agentSessionId })
  closes.push(fixture.close); await desktopConversationReadBridge(fixture, closes)
  await act(async () => root.render(<Scene />))
  expect(api.conversation.readAgentConversation).not.toHaveBeenCalled()
  await open(); expect(api.conversation.readAgentConversation).not.toHaveBeenCalled()
  const before = useAppStore.getState()
  await choose('Conversation history')
  await waitForAgentCardReading(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Original canonical conversation'))
  expect(vi.mocked(api.conversation.readAgentConversation).mock.calls.every(([input]) => input.hostId === target.control.hostId && input.agentSessionId === target.control.agentSessionId)).toBe(true)
  for (const key of ['sessions', 'tabs', 'layouts', 'agentComposerDrafts', 'agentFocus', 'timelines'] as const) expect(useAppStore.getState()[key]).toBe(before[key])
  expect(document.querySelector('[aria-label="Close Conversation history"] [data-semantic-icon="action.close"]')).not.toBeNull()
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close Conversation history"]')!.click()); await settle()
  expect(api.conversation.releaseConversationView).toHaveBeenCalled()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it('Focus hands Pass on experience and Take over to the one confirmed Region instead of a dialog', async () => {
  const call = vi.spyOn(api.agentLearning, 'call').mockRejectedValue(new Error('Private original operation listing unavailable'))
  await act(async () => root.render(<Scene />))
  for (const [label, actionId] of [['Pass on experience', 'pass-on-experience'], ['Take over', 'take-over']] as const) {
    await open(); await choose(label)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(useAppStore.getState().regionDerivedActionRequest).toMatchObject({ tabId: tab.id, regionId: 'target-region', sessionId: target.id,
      control: target.control, actionId })
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ tabId: tab.id, regionId: 'target-region' })
    expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(target.id)
  }
  expect(call).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts[target.id]).toBe('Unsent original draft')
})

it('Focus without a confirmed Region keeps the learning review in the Focus workspace, not a dialog', async () => {
  const call = vi.spyOn(api.agentLearning, 'call').mockRejectedValue(new Error('Private original operation listing unavailable'))
  useAppStore.setState({ tabs: {} })
  await act(async () => root.render(<section className="global-focus-surface"><Scene /></section>)); await open()
  await choose('Pass on experience')
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(target.id)
  expect(document.querySelector('.focus-workspace-stage [aria-label="Review Agent experience"]')).toBeTruthy()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(call).toHaveBeenCalledExactlyOnceWith('agent.learning.ls', { hostId: target.control.hostId, agentSessionId: target.control.agentSessionId })
  expect(document.querySelector('.focus-workspace-stage')?.textContent).toContain('Private original operation listing unavailable')
  expect(useAppStore.getState().regionDerivedActionRequest).toBeNull()
  expect(document.querySelector('[data-derived-page] h2')?.textContent).toBe('Pass on experience')
  await act(async () => { useAppStore.getState().focusExecutionSession(peer.id, undefined, { navigate: false }) })
  expect(document.querySelector('.focus-workspace-stage')).toBeNull()
  await act(async () => { useAppStore.getState().focusExecutionSession(target.id, undefined, { navigate: false }) })
  expect(document.querySelector('[data-derived-page]')).toBeNull()
  await open(); await choose('Pass on experience')
  expect(call).toHaveBeenCalledTimes(2)
  expect(call).toHaveBeenLastCalledWith('agent.learning.ls', { hostId: target.control.hostId, agentSessionId: target.control.agentSessionId })
})

it('a second unplaced action replaces the first and isolates only the covered workspace', async () => {
  vi.spyOn(api.agentLearning, 'call').mockRejectedValue(new Error('Original unavailable'))
  useAppStore.setState({ tabs: {} })
  await act(async () => root.render(<section className="global-focus-surface"><Scene /><aside className="global-session-workspace">
    <main data-original-work><input /></main><section data-already-inert inert />
  </aside></section>))
  await open(); await choose('Pass on experience')
  const covered = host.querySelector<HTMLElement>('[data-original-work]')!
  expect(covered.inert).toBe(true)
  await open(); await choose('Take over')
  expect(host.querySelectorAll('.focus-workspace-stage')).toHaveLength(1)
  expect(host.querySelector('.focus-workspace-stage .session-learning')).toBeNull()
  expect(covered.inert).toBe(true)
  expect(host.querySelector('[aria-label="Later work"]')?.closest('[inert]')).toBeNull()
  await act(async () => { useAppStore.getState().focusExecutionSession(peer.id, undefined, { navigate: false }) })
  expect(host.querySelector('.focus-workspace-stage')).toBeNull()
  expect(covered.inert).toBe(false)
  expect(host.querySelector<HTMLElement>('[data-already-inert]')!.inert).toBe(true)
})

it('closed cards add no Store observer, reader or hidden SessionPane', async () => {
  // Mount the real platform's shared configuration observer before measuring what the card adds.
  await act(async () => root.render(<button>Original card</button>))
  const subscribe = vi.spyOn(useAppStore, 'subscribe'), read = vi.spyOn(api.conversation, 'readAgentConversation')
  const context = agentContextForSession(target, undefined, 'Same Agent', composerConfig.workspaces[0], null)
  await act(async () => root.render(<FocusContextMenu context={context} open={false} onOpenChange={() => {}} onRename={() => {}} onRestoreFocus={() => {}}><button>Original card</button></FocusContextMenu>))
  expect(subscribe).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled(); expect(host.querySelector('.agent-surface')).toBeNull()
  await act(async () => useAppStore.setState({ sessions: [peer, { ...target, updatedAt: 200 }] }))
  expect(read).not.toHaveBeenCalled(); expect(host.textContent).toBe('Original card')
})

it('the actual Focus split changes only its exact Tab using the existing layout owner', async () => {
  const neighbor = createWorkbenchTab('peer-tab', { kind: 'agent', phase: 'attached', regionId: 'peer-region', workspaceId: 'workspace', sessionId: peer.id })
  useAppStore.setState({ tabs: { [neighbor.id]: neighbor, [tab.id]: tab } })
  await act(async () => root.render(<Scene />)); await open()
  expect(document.querySelector('[aria-label="Copy Region Link"]')).toBeTruthy()
  const before = useAppStore.getState(); await choose('Split Right')
  const after = useAppStore.getState()
  expect(regionIds(after.tabs[tab.id]!.layout.root)).toHaveLength(2)
  expect(after.tabs[neighbor.id]).toBe(before.tabs[neighbor.id]); expect(after.tabs[tab.id]!.regions['target-region']).toBe(before.tabs[tab.id]!.regions['target-region'])
  for (const key of ['sessions', 'agentComposerDrafts', 'agentFocus', 'timelines'] as const) expect(after[key]).toBe(before[key])
})

it('multiple occurrences never choose the first Tab and stale Region/Run callbacks reject only that operation', async () => {
  const second = createWorkbenchTab('second-tab', { kind: 'agent', phase: 'attached', regionId: 'second-region', workspaceId: 'workspace', sessionId: target.id })
  useAppStore.setState({ tabs: { [second.id]: second, [tab.id]: tab }, layouts: { workspace: createWorkspaceLayout('target-group', [second.id, tab.id]) } })
  const location = focusAgentMenuLocation(useAppStore.getState(), target)
  expect(location.references).toHaveLength(2); expect(location.reference).toBeUndefined()
  await act(async () => root.render(<Scene />)); await open()
  expect(document.querySelector('[aria-label="Copy Region Link"]')).toBeNull()
  expect(document.querySelector('.focus-context-menu')?.textContent).toContain('Choose workface…')
  const chosen = location.references.find(item => item.regionId === 'target-region')!
  expect(requireFocusAgentMenuLocation(useAppStore.getState(), target, chosen).reference).toEqual(chosen)
  await act(async () => useAppStore.setState({ sessions: [peer, { ...target, control: { ...target.control, run: { runId: 'new-run' } } }] }))
  expect(() => requireFocusAgentMenuLocation(useAppStore.getState(), target, chosen)).toThrow('Run changed')
  expect(useAppStore.getState().agentComposerDrafts[target.id]).toBe('Unsent original draft')
})

it('Focus chooses one exact workface before offering its layout, move and close commands', async () => {
  const second = createWorkbenchTab('other-tab', { kind: 'agent', phase: 'attached', regionId: 'other-region', workspaceId: 'workspace', sessionId: target.id })
  useAppStore.setState({ tabs: { [second.id]: second, [tab.id]: tab }, layouts: { workspace: createWorkspaceLayout('target-group', [second.id, tab.id]) } })
  await act(async () => root.render(<Scene />)); await open()
  const menu = document.querySelector<HTMLElement>('.focus-context-menu')!
  const find = (container: ParentNode, label: string) => [...container.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(item => (item.getAttribute('aria-label') ?? item.textContent) === label)
  expect(find(menu, 'Conversation history')).toBeDefined()
  expect(find(menu, 'Stop Agent')).toBeDefined()
  expect(find(menu, 'Split Right')).toBeUndefined()
  expect(find(menu, 'Close workface…')).toBeUndefined()
  const chooser = find(menu, 'Choose workface…')!
  await act(async () => {
    chooser.focus()
    chooser.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
  })
  const choices = document.getElementById(chooser.getAttribute('aria-controls')!)!
  const selected = [...choices.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.endsWith('target-region'))!
  expect(selected).toBeDefined()
  const before = useAppStore.getState()
  await act(async () => {
    selected.focus()
    selected.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(document.activeElement).toBe(find(menu, 'Change workface…'))
  expect(choices.isConnected).toBe(false)
  expect(find(menu, 'Move or open')).toBeDefined()
  expect(find(menu, 'Close workface…')).toBeDefined()
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().agentFocus).toBe(before.agentFocus)
  await choose('Split Right')
  const after = useAppStore.getState()
  expect(regionIds(after.tabs[tab.id]!.layout.root)).toHaveLength(2)
  expect(after.tabs[second.id]).toBe(before.tabs[second.id])
  expect(after.agentComposerDrafts).toBe(before.agentComposerDrafts)
  await open()
  const reopened = document.querySelector<HTMLElement>('.focus-context-menu')!
  const again = find(reopened, 'Choose workface…')!
  await act(async () => {
    again.focus()
    again.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
  })
  const locations = document.getElementById(again.getAttribute('aria-controls')!)!
  const other = [...locations.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.endsWith('other-region'))!
  await act(async () => other.click())
  await choose('Close workface…')
  expect(useAppStore.getState().closeTabRequest).toMatchObject({ workspaceId: 'workspace', tabGroupId: 'target-group', tabId: second.id })
  expect(useAppStore.getState().closeRegionRequest).toBe(before.closeRegionRequest)
})

it('a captured location whose Tab disappeared keeps the original Agent and a readable menu', async () => {
  const { references } = focusAgentMenuLocation(useAppStore.getState(), target)
  expect(references).toHaveLength(1)
  const before = useAppStore.getState()
  useAppStore.setState({ tabs: {} })
  await act(async () => root.render(<ContextMenu.Root><ContextMenu.Trigger>Original location</ContextMenu.Trigger>
    <ContextMenu.Content><FocusAgentWorkspaceMenu target={target} references={references} issue={null} /></ContextMenu.Content>
  </ContextMenu.Root>))
  await expect(act(async () => { host.querySelector<HTMLElement>('[data-state]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })) })).resolves.toBeUndefined()
  await settle()
  expect(document.querySelector('[role="menu"]')?.textContent).toContain('This work surface changed')
  expect(document.querySelector('[aria-label="Split Right"]')).toBeNull()
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})
