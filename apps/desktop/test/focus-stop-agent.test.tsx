// @vitest-environment happy-dom
import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
import { act, useMemo } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { sessionStopReceipt } from './helpers/session-stop-receipt'
import { agentContextForSession, createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
vi.mock('../src/renderer/src/components/AgentAvatar', async importOriginal => ({ ...await importOriginal<typeof import('../src/renderer/src/components/AgentAvatar')>(), AgentAvatar: () => <span /> }))
import { FocusContextRow } from '../src/renderer/src/components/FocusContextRow'
import { FocusContextMenu } from '../src/renderer/src/components/FocusContextMenu'
import { FocusToolbar } from '../src/renderer/src/components/FocusToolbar'

const initial = useAppStore.getState(), first = composerSession('stop-first'), target = composerSession('stop-target')
const tab = createWorkbenchTab('stop-tab', { kind: 'agent', regionId: 'stop-region', phase: 'attached', workspaceId: 'workspace', sessionId: target.id }, 'Original Focus Tab')
let root: Root, container: HTMLDivElement, later: HTMLInputElement
const select = vi.fn(), collapse = vi.fn()
function Scene() {
  const project = useMemo(createFocusProjectionSelector, [])
  const { contexts } = useAppStore(project)
  const selected = contexts.find(item => item.id === target.id)
  return <>{contexts.map(context => <FocusContextRow key={context.id} context={context} selected={false} onSelect={select} />)}
    <FocusToolbar selectedId={target.id} selected={selected} tabId={tab.id} reference={{ displayWorkspaceId: 'workspace', groupId: 'stop-group', tabId: tab.id, regionId: 'stop-region' }} onReview={() => {}} onCloseWorkspace={collapse}>Filters</FocusToolbar></>
}
const card = () => container.querySelector<HTMLButtonElement>(`button[data-session-id="${target.id}"]`)!
const confirm = () => document.querySelector<HTMLButtonElement>('[role="dialog"] [data-confirm-label="Stop Agent"]')!
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
async function open(action: 'Stop Agent' | 'Restart Session…' = 'Stop Agent') {
  const origin = card()
  expect(origin).toBeTruthy()
  await act(async () => {
    origin.focus()
    origin.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 40 }))
  })
  await settle()
  const stop = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === action)
  expect(stop).toBeTruthy()
  await act(async () => stop!.click()); await settle()
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(action === 'Stop Agent' ? 'Stop Agent?' : 'Restart Session?')
  if (action === 'Stop Agent') expect(document.querySelector('.confirmation-dialog__subject')?.textContent).toBe('Same Agent')
  expect(api.sessions.stop).not.toHaveBeenCalled()
  return origin
}
function retained(before = initial) {
  const now = useAppStore.getState()
  for (const key of ['tabs', 'layouts', 'agentComposerDrafts', 'agentFocus', 'timelines'] as const) expect(now[key]).toBe(before[key])
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useAppStore.setState({ ...initial, config: composerConfig, sessions: [first, target], agentNames: { [first.id]: 'Same Agent', [target.id]: 'Same Agent' },
    timelines: {}, tabs: { [tab.id]: tab }, layouts: { workspace: createWorkspaceLayout('stop-group', [tab.id]) },
    activeWorkspaceId: 'workspace', mainSurface: 'agents', scratchTopicSnapshots: {},
    agentComposerDrafts: { [first.id]: 'Neighbor draft', [target.id]: 'Target unsent' }, error: null,
    agentFocus: { execution: { sessionId: target.id, history: [] }, pmo: { sessionId: null } } }, true)
  select.mockClear(); collapse.mockClear()
  vi.spyOn(api.sessions, 'stop').mockImplementation(async (control, operationId) => control.kind === 'agent' ? sessionStopReceipt(control, operationId!) : undefined)
  vi.spyOn(api.sessions, 'inspectStop').mockImplementation(async control => ({ agentSessionId: control.agentSessionId, expectedRun: control.run, phase: 'stopping', canRetry: true, operationIdMatched: true, failure: { stage: 'runtime-stop', code: 'STOP_UNCONFIRMED', message: 'The original Stop remains unconfirmed.', observedAt: Date.now() }, observedAt: Date.now() }))
  container = document.createElement('div'); later = document.createElement('input'); document.body.append(container, later)
  root = createRoot(container); await act(async () => root.render(<Scene />))
})
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); later.remove()
  document.getElementById('agentmux-window-overlay-host')?.remove()
  useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
})

it('opens Agent confirmation, cancels with exact focus return and keeps collapse separate', async () => {
  const before = useAppStore.getState(), origin = await open()
  const cancel = document.querySelector<HTMLButtonElement>('.confirmation-dialog__cancel')!
  expect(document.activeElement).toBe(cancel)
  await act(async () => cancel.click()); await settle()
  expect(document.activeElement).toBe(origin); expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(api.sessions.stop).not.toHaveBeenCalled(); retained(before)
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close Focus workspace"]')!.click())
  expect(collapse).toHaveBeenCalledOnce(); expect(api.sessions.stop).not.toHaveBeenCalled(); expect(select).not.toHaveBeenCalled()
})

it.each(['toolbar', 'title'] as const)('the %s Tab menu excludes Agent lifecycle actions and keeps its exact Tab scope', async entry => {
  const origin = container.querySelector<HTMLButtonElement>(entry === 'title' ? '.focus-toolbar__identity' : '[aria-label="Tab actions"]')!
  await act(async () => {
    origin.focus()
    origin.dispatchEvent(entry === 'toolbar'
      ? new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' })
      : new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
  })
  await settle()
  const labels = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(item => item.textContent)
  expect(labels.length).toBeGreaterThan(0)
  expect(labels).toContain('Rename Tab')
  expect(labels).not.toContain('Stop Agent')
  expect(labels).not.toContain('Restart Session…')
  expect(labels).not.toContain('Review request')
  expect(document.querySelector('[data-focus-tab-menu-context]')?.textContent).toBe('Tab actions · Original Focus Tab')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('sends one exact host/SID/Run from the card, holds pending and never invents stopped facts', async () => {
  let release!: () => void
  vi.mocked(api.sessions.stop).mockImplementation((control, operationId) => new Promise(resolve => { release = () => resolve(control.kind === 'agent' ? sessionStopReceipt(control, operationId!) : undefined) }))
  const before = useAppStore.getState()
  await open()
  await act(async () => { confirm().click(); confirm().click() })
  expect(api.sessions.stop).toHaveBeenCalledExactlyOnceWith(target.control, expect.any(String))
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(card().closest('.focus-context-card')?.textContent).toContain('停止中'); retained(before)
  later.focus()
  await act(async () => release()); await settle()
  expect(document.activeElement).toBe(later); expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(useAppStore.getState().sessions).toBe(before.sessions); retained(before)
})

it('the card stops its original semantic Agent rather than the active workspace or same-name neighbor', async () => {
  await open()
  await act(async () => useAppStore.setState({ activeWorkspaceId: 'other', agentFocus: { execution: { sessionId: first.id, history: [] }, pmo: { sessionId: null } } }))
  await act(async () => confirm().click()); await settle()
  expect(api.sessions.stop).toHaveBeenCalledExactlyOnceWith(target.control, expect.any(String))
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(first.id)
})

it.each(['run', 'host'] as const)('a changed %s after confirmation opened still stops only the original frozen control; Core checks its Run', async field => {
  await open()
  const replacement = { ...target, control: { ...target.control, ...(field === 'run' ? { run: { runId: 'new-run' } } : { hostId: 'other-host' }) } }
  await act(async () => useAppStore.setState({ sessions: [first, replacement] }))
  vi.mocked(api.sessions.stop).mockRejectedValueOnce(Object.assign(new Error('Agent Session changed before its Run was stopped.'), { code: 'STALE_AGENT_SESSION' }))
  vi.spyOn(api.sessions, 'refresh').mockResolvedValueOnce(replacement)
  const before = useAppStore.getState()
  await act(async () => confirm().click()); await settle()
  // The original exact identity is the only target; the replacement is never stopped by this intent.
  expect(api.sessions.stop).toHaveBeenCalledExactlyOnceWith(target.control, expect.any(String))
  expect(useAppStore.getState().sessions).toBe(before.sessions); retained(before)
  // No replacement is automatically adopted or offered by the settled confirmation.
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(api.sessions.refresh).not.toHaveBeenCalled()
  expect(Object.values(useAppStore.getState().agentOperations)).toEqual([expect.objectContaining({
    phase: 'failed', control: target.control
  })])
})

it('a rejected or timed-out stop preserves state, reports its exact subject and permits explicit retry', async () => {
  vi.mocked(api.sessions.stop).mockRejectedValueOnce(new Error('Stop result is unknown: timeout'))
  const before = useAppStore.getState(); await open()
  await act(async () => confirm().click()); await settle()
  expect(useAppStore.getState().error).toContain('timeout'); expect(useAppStore.getState().errorNoticeContext?.summary).toContain('unconfirmed')
  expect(useAppStore.getState().errorNoticeContext?.subject).toEqual(target.control); retained(before)
  expect(api.sessions.stop).toHaveBeenCalledTimes(1)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(card().closest('.focus-context-card')?.textContent).toContain('停止未确认')
  const operationId = vi.mocked(api.sessions.stop).mock.calls[0]![1]
  const details = card().closest('.focus-context-card')!.querySelector<HTMLButtonElement>('[data-operation-action="details"]')!
  await act(async () => details.click()); await settle()
  const feedbackAction = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.agent-operation-feedback__popover .agent-operation-feedback__actions button')].find(item => item.textContent === label)!
  await act(async () => feedbackAction('核对原操作').click()); await settle()
  expect(api.sessions.inspectStop).toHaveBeenCalledExactlyOnceWith(target.control, operationId)
  expect(api.sessions.stop).toHaveBeenCalledTimes(1)
  vi.mocked(api.sessions.stop).mockClear()
  await act(async () => feedbackAction('继续同次停止').click()); await settle()
  expect(api.sessions.stop).toHaveBeenCalledExactlyOnceWith(target.control, operationId); retained(before)
})

it('unknown observation still allows explicit Stop; disappearing identity never borrows another Agent', async () => {
  await act(async () => useAppStore.setState({ sessions: [first, { ...target, processState: 'running', status: { state: 'disconnected', source: 'native-hook', observedAt: _tailFixtureEpoch(0, 0, 2), detail: 'Connection observation unavailable; current Run is unconfirmed' } }] }))
  await open(); await act(async () => confirm().click()); await settle()
  expect(api.sessions.stop).toHaveBeenCalledExactlyOnceWith(target.control, expect.any(String))
  vi.mocked(api.sessions.stop).mockClear()
  await open(); await act(async () => useAppStore.setState({ sessions: [first] }))
  await settle()
  expect(api.sessions.stop).not.toHaveBeenCalled(); expect(useAppStore.getState().sessions).toEqual([first])
})

it('leaving a pending confirmation does not refocus or mutate a later work surface', async () => {
  let release!: () => void
  vi.mocked(api.sessions.stop).mockImplementation((control, operationId) => new Promise(resolve => { release = () => resolve(control.kind === 'agent' ? sessionStopReceipt(control, operationId!) : undefined) }))
  await open(); await act(async () => confirm().click())
  await act(async () => root.render(null)); later.focus()
  const before = useAppStore.getState()
  await act(async () => release()); await settle()
  expect(document.activeElement).toBe(later); retained(before)
  expect(useAppStore.getState().sessions).toBe(before.sessions)
})


it('offers explicit Restart from the original Agent card without executing before confirmation', async () => {
  const restart = vi.spyOn(api.sessions, 'restart')
  const before = useAppStore.getState()
  await open('Restart Session…')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Running work will be interrupted')
  expect(document.querySelector('[data-confirmation-object="executor"]')?.getAttribute('aria-label')).toBe('Executor: Codex')
  expect(document.querySelector('[data-confirmation-object="project"]')?.getAttribute('aria-label')).toBe('Project: Project')
  expect(restart).not.toHaveBeenCalled(); expect(api.sessions.stop).not.toHaveBeenCalled()
  await act(async () => document.querySelector<HTMLButtonElement>('.confirmation-dialog__cancel')!.click()); await settle()
  retained(before)
})

function ExactTargetScene({ session, withControl = true }: { session: typeof target; withControl?: boolean }) {
  const { control, ...presentation } = agentContextForSession(session, undefined, 'Same Agent', composerConfig.workspaces[0], null)
  const context = { ...presentation, ...(withControl && control ? { control } : {}) }
  return <><FocusContextRow context={context} selected={false} onSelect={select} />
    <FocusToolbar selectedId={session.id} selected={context} tabId={tab.id} reference={{ displayWorkspaceId: 'workspace', groupId: 'stop-group', tabId: tab.id, regionId: 'stop-region' }} onReview={() => {}} onCloseWorkspace={collapse}>Filters</FocusToolbar></>
}
async function exactTarget(session: typeof target, neighbors: typeof target[] = [first], withControl = true) {
  await act(async () => {
    useAppStore.setState({ sessions: [...neighbors, session] })
    root.render(<ExactTargetScene session={session} withControl={withControl} />)
  })
}
it('the original Agent target keeps a same-SID remote Host, even with a local match first', async () => {
  const remote = { ...target, hostId: 'remote', control: { ...target.control, hostId: 'remote', run: { runId: 'remote-original-run' } } }
  await exactTarget(remote, [target])
  const before = useAppStore.getState()
  await open(); await act(async () => confirm().click()); await settle()
  expect(api.sessions.stop).toHaveBeenCalledExactlyOnceWith(remote.control, expect.any(String))
  expect(useAppStore.getState().sessions).toBe(before.sessions); retained(before)
})
it('the original Agent target uses its canonical control while retaining a presentation alias', async () => {
  const alias = { ...target, control: { ...target.control, agentSessionId: 'canonical-original-agent' } }
  const unrelated = composerSession(alias.control.agentSessionId)
  await exactTarget(alias, [unrelated])
  const before = useAppStore.getState()
  await open(); await act(async () => confirm().click()); await settle()
  expect(api.sessions.stop).toHaveBeenCalledExactlyOnceWith(alias.control, expect.any(String)); retained(before)
})
it('copies the canonical Agent link from the original alias card', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const alias = { ...target, control: { ...target.control, agentSessionId: 'canonical-original-agent' } }
  await exactTarget(alias)
  await act(async () => card().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))); await settle()
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.getAttribute('aria-label') === 'Copy Agent Link')
  expect(item).toBeDefined()
  await act(async () => item!.click()); await settle()
  expect(copy).toHaveBeenCalledExactlyOnceWith('amux://agent/canonical-original-agent')
})
it('reports missing card control and keeps the healthy original workface', async () => {
  await exactTarget(target, [first], false)
  const before = useAppStore.getState()
  await act(async () => card().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))); await settle()
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Stop Agent')
  expect(item).toBeDefined(); await act(async () => item!.click()); await settle()
  expect(document.querySelector('[role="dialog"]')).toBeNull(); expect(api.sessions.stop).not.toHaveBeenCalled()
  expect(useAppStore.getState().errorNoticeContext?.summary).toContain('original work surface is kept')
  expect(useAppStore.getState().sessions).toBe(before.sessions); retained(before)
})
it('sends the card’s frozen Run when Core reports that it was replaced before the menu opened', async () => {
  await exactTarget(target)
  const replacement = { ...target, control: { ...target.control, run: { runId: 'changed-before-menu' } } }
  await act(async () => useAppStore.setState({ sessions: [first, replacement] }))
  const before = useAppStore.getState()
  const refresh = vi.spyOn(api.sessions, 'refresh')
  vi.mocked(api.sessions.stop).mockRejectedValueOnce(Object.assign(new Error('The original Run changed.'), { code: 'STALE_AGENT_SESSION' }))
  await open()
  expect(document.querySelector('[data-session-stop-status]')?.textContent).toBe('The original Run’s current state is unknown.')
  await act(async () => confirm().click()); await settle()
  expect(api.sessions.stop).toHaveBeenCalledExactlyOnceWith(target.control, expect.any(String))
  expect(refresh).not.toHaveBeenCalled()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(Object.values(useAppStore.getState().agentOperations)).toEqual([expect.objectContaining({ phase: 'failed', control: target.control })])
  expect(useAppStore.getState().sessions).toBe(before.sessions); retained(before)
})
it('passes an exact original control to Core when the Run becomes unobserved during confirmation', async () => {
  const remote = { ...target, hostId: 'remote', control: { ...target.control, hostId: 'remote' } }
  vi.mocked(api.sessions.stop).mockRejectedValueOnce(new Error('Original Core stop receipt is unknown'))
  await exactTarget(remote, [target]); await open()
  await act(async () => useAppStore.setState({ sessions: [target, { ...remote, runUnobserved: true }] }))
  const before = useAppStore.getState()
  await act(async () => confirm().click()); await settle()
  expect(api.sessions.stop).toHaveBeenCalledExactlyOnceWith(remote.control, expect.any(String)); retained(before)
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().errorNoticeContext?.subject).toEqual(remote.control)
  expect(useAppStore.getState().errorNoticeContext?.summary).toContain('unconfirmed')
})

it('keeps Copy available for an unobserved canonical identity and reports without writing the clipboard', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  await exactTarget(target, [first], false)
  const before = useAppStore.getState()
  await act(async () => card().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))); await settle()
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.getAttribute('aria-label') === 'Copy Agent Link')
  expect(item).toBeDefined(); await act(async () => item!.click()); await settle()
  expect(copy).not.toHaveBeenCalled()
  expect(useAppStore.getState().error).toContain('canonical Agent identity is not confirmed')
  expect(useAppStore.getState().errorNoticeContext?.summary).toContain('Refresh this Agent’s identity')
  expect(useAppStore.getState().sessions).toBe(before.sessions); retained(before)
})

it('shares Session details and observation actions with Region menus without guessing a position or reading history on open', async () => {
  const alias = { ...target, control: { ...target.control, agentSessionId: 'canonical-card-agent' } }
  await exactTarget(alias)
  const history = vi.spyOn(api.sessions, 'historyPage'), before = useAppStore.getState()
  await act(async () => card().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))); await settle()
  const menu = document.querySelector<HTMLElement>('.focus-context-menu')!
  const labels = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(item => item.getAttribute('aria-label') ?? item.textContent)
  expect(labels).toEqual(expect.arrayContaining(['Copy Agent Link', 'Rename Agent', 'Conversation history', 'Pass on experience', 'Session details', 'Restart Session…', 'Stop Agent']))
  expect(labels).not.toContain('Refresh observation')
  expect(labels[labels.indexOf('Conversation history') + 1]).toBe('Session details')
  expect(labels).not.toEqual(expect.arrayContaining(['Paste', 'Find', 'Copy Output']))
  const details = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Session details')!
  await act(async () => { details.focus(); details.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' })) }); await settle()
  const content = document.getElementById(details.getAttribute('aria-controls')!)!
  expect(content.textContent).toContain('Session: canonical-card-agent')
  expect(content.textContent).toContain(`Host ID: ${alias.control.hostId}`)
  expect([...content.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual(expect.arrayContaining(['Check native source', 'Refresh observation']))
  expect(history).not.toHaveBeenCalled(); expect(select).not.toHaveBeenCalled(); retained(before)
})

it('closed card menus add no Store listeners while an open menu reads current Session facts', async () => {
  await act(async () => root.render(null))
  const subscribe = vi.spyOn(useAppStore, 'subscribe')
  const context = agentContextForSession(target, undefined, 'Original Agent', composerConfig.workspaces[0], null)
  const render = (open: boolean) => root.render(<FocusContextMenu open={open} context={context} onOpenChange={() => {}}
    onRename={() => {}} onRestoreFocus={() => {}}><button>Agent</button></FocusContextMenu>)
  await act(async () => render(false))
  expect(subscribe).not.toHaveBeenCalled()
  await act(async () => render(true)); await settle()
  expect(subscribe).toHaveBeenCalledTimes(2) // Open menu facts plus its exact Tab label consumer.
  await act(async () => render(false)); await settle()
  subscribe.mockClear()
  await act(async () => useAppStore.setState({ errorDismissed: !useAppStore.getState().errorDismissed }))
  expect(subscribe).not.toHaveBeenCalled()
})

it('confirms the canonical alias source and reports the original failed operation after menu unmount', async () => {
  const alias = { ...target, hostId: 'original-remote', control: { ...target.control, hostId: 'original-remote', agentSessionId: 'canonical-source-agent', run: { runId: 'original-source-run' } },
    nativeHandle: { kind: 'provider' as const, providerId: target.providerId, sessionId: 'old-source' },
    observedNativeHandle: { kind: 'provider' as const, providerId: target.providerId, sessionId: 'new-source' },
    nativeSourceObservation: { state: 'changed' as const, run: { runId: 'original-source-run' }, observedAt: Date.now(), reason: 'An authoritative source change' } }
  await exactTarget(alias)
  vi.spyOn(useAppStore.getState(), 'refreshSession').mockResolvedValue(undefined)
  let reject!: (reason: Error) => void
  const confirmation = vi.spyOn(api.sessions, 'confirmNativeSession').mockReturnValue(new Promise<never>((_, fail) => { reject = fail }))
  await act(async () => card().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))); await settle()
  const action = (label: string) => {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === label)
    expect(item, label).toBeDefined(); return item!
  }
  await act(async () => { const details = action('Session details'); details.focus(); details.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' })) }); await settle()
  await act(async () => action('Review source change…').click()); await settle()
  await act(async () => action('Confirm this native source').click()); await settle()
  expect(confirmation).toHaveBeenCalledOnce()
  const [control, input] = confirmation.mock.calls[0]!
  expect(control).toEqual(alias.control)
  expect(input.agentSessionId).toBe(alias.control.agentSessionId)
  expect(input.expectedRun).toEqual(alias.control.run)
  await act(async () => root.render(null)); later.focus()
  await act(async () => reject(new Error('Original confirmation receipt unavailable'))); await settle()
  expect(useAppStore.getState().errorNoticeContext?.subject).toEqual(alias.control)
  expect(useAppStore.getState().errorNoticeContext?.summary).toContain(input.operationId)
  expect(confirmation).toHaveBeenCalledOnce(); expect(document.activeElement).toBe(later)
})

it('admits the original card with an unobserved Run and retains the Core failure service window', async () => {
  const original = { ...target, runUnobserved: true as const }
  await exactTarget(original)
  vi.mocked(api.sessions.stop).mockRejectedValueOnce(new Error('Core could not confirm the original stop result'))
  const before = useAppStore.getState(); await open(); await act(async () => confirm().click()); await settle()
  expect(api.sessions.stop).toHaveBeenCalledExactlyOnceWith(original.control, expect.any(String))
  expect(useAppStore.getState().sessions).toBe(before.sessions); retained(before)
  expect(useAppStore.getState().error).toContain('Core could not confirm')
  expect(useAppStore.getState().errorNoticeContext?.subject).toEqual(original.control)
  expect(useAppStore.getState().errorNoticeContext?.summary).toContain('Check this same operation')
})
