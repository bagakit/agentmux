const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createWorkspaceLayout } from '@agentmux/layout'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSnapshot } from '../src/shared/contracts.js'
import type { AgentMuxInteractionRequest } from '@agentmux/core'

vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
// TerminalView requires a full linkOrigin/session-state graph to render; this test lives
// entirely at the AttentionRequestPanel / GlobalFocusSurface layer and never inspects a terminal.
// Mock it out so GlobalFocusSurface's fallback SessionObservationRegions path (used when no
// selectedTab is set in this test's minimal store) doesn't trip TerminalView invariants.
vi.mock('../src/renderer/src/components/TerminalView.js', () => ({ TerminalView: () => null }))

import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface.js'
import { executionFocusPresentation } from '../src/renderer/src/lib/focus-tab-projection.js'
import { spatialCatalog } from '../src/renderer/src/lib/space-agent-control.js'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs.js'
import { checkpointSpatialWorkbench, useAppStore } from '../src/renderer/src/store.js'

function session(id: string, pendingInteraction?: AgentMuxInteractionRequest): Extract<SessionSnapshot, {kind:'agent'}> {
  return {
    id, kind: 'agent', providerId: 'codex', executorId: 'codex', hostId: 'local', workspacePath: _hygiene_fixturePath("repo"), label: id,
    createdAt: 1, updatedAt: 2, agentSessionUpdatedAt: 2, processState: 'running', latestOutputBytes: 0,
    status: { state: 'waiting', source: 'run-process', observedAt: id === 'a' ? 1 : 2 },
    capabilities: {terminal:true,timeline:'complete-events',permission:'respond',providerResume:true,replyCorrelation:'none'},
    ...(pendingInteraction ? { pendingInteraction:{...pendingInteraction,agentSessionId:id,evidence:{...pendingInteraction.evidence,run:{runId:`run-${id}`}}} } : {}),
    control: { kind: 'agent', hostId: 'local', agentSessionId: id, run: { runId: `run-${id}` } }
  }
}

function completedSession(id: string): SessionSnapshot {
  const completion = { state: 'done' as const, source: 'native-hook' as const, observedAt: 3 }
  return { ...session(id), status: completion, semanticStatus: completion } as SessionSnapshot
}

const request: AgentMuxInteractionRequest = { kind: 'question', id: 'request-a', agentSessionId:'a', evidence:{source:'native-hook',observedAt:2,hookReceiptId:'request-a'}, questions: [{ id: 'q', title: 'Choose', prompt: 'Choose one', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }] }
const replacement: AgentMuxInteractionRequest = { kind: 'question', id: 'request-b', agentSessionId:'a', evidence:{source:'native-hook',observedAt:2,hookReceiptId:'request-b'}, questions: [{ id: 'q', title: 'New request', prompt: 'Choose the replacement', options: [{ id: 'next', label: 'Next' }] }] }

// GlobalFocusSurface renders session cards inside project lanes derived from `config.workspaces`.
// Without a workspace matching a session's workspacePath, deriveFocusProjectLanes returns [] and no
// `.focus-context` is rendered — every test below then fails at the first `.click()` with
// "Cannot read properties of null (reading 'click')". Pin one workspace matching fixtureRoot/repo.
const testConfig = {
  version: 9,
  hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
  executors: {},
  workspaces: [{ id: 'workspace', name: 'Repository', hostId: 'local', path: _hygiene_fixturePath("repo"), kind: 'folder' }],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
} as unknown as ReturnType<typeof useAppStore.getState>['config']

function FocusWithSelection() {
  const state = useAppStore()
  const presentation = executionFocusPresentation(state.agentFocus.execution, state.tabs, spatialCatalog(state, []),
    reference => state.selectMainRegion(reference, state.workbenchSpaceSelection))
  return createElement(GlobalFocusSurface, { presentation })
}

describe('attention request resolution boundaries', () => {
  const baseline = useAppStore.getState()
  let root: Root
  let container: HTMLDivElement
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const tabs = ['a', 'b'].map(sessionId => createWorkbenchTab(sessionId, {
      kind: 'agent', phase: 'attached', sessionId, workspaceId: 'workspace', regionId: 'region-' + sessionId
    }))
    useAppStore.setState({ mainSurface: 'agents', focusView: 'list', activeWorkspaceId: 'workspace',
      tabs: Object.fromEntries(tabs.map(tab => [tab.id, tab])), layouts: { workspace: createWorkspaceLayout('group', tabs.map(tab => tab.id)) } })
    container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  })
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); useAppStore.setState(baseline, true); vi.restoreAllMocks() })

  async function renderFocus(): Promise<void> {
    await initializeSpatialControlFixture()
    await checkpointSpatialWorkbench()
    await act(async () => root.render(createElement(FocusWithSelection)))
  }

  function reviewButton(): HTMLButtonElement {
    const button = container.querySelector<HTMLButtonElement>('.focus-toolbar__review')
    expect(button).toBeTruthy()
    return button!
  }

  it('does not invent answer controls when Core has no typed request', async () => {
    useAppStore.setState({ config: testConfig, sessions: [session('a')], providerCatalog: [] })
    await renderFocus()
    await act(async () => (container.querySelector('[data-session-id="a"]') as HTMLElement).click())
    await act(async () => reviewButton().click())
    expect(container.querySelector('.attention-request-panel [aria-label="Agent question"]')).toBeNull()
    expect(container.textContent).toContain('Core has not exposed a typed request')
  })

  it('keeps A and B request identities separate when the list changes', async () => {
    const selectSession = vi.fn()
    useAppStore.setState({ config: testConfig, sessions: [session('a', request), session('b', request)], providerCatalog: [], selectSession: selectSession as never })
    await renderFocus()
    const rows = [...container.querySelectorAll<HTMLElement>('.focus-context')]
    await act(async () => rows[1]!.click())
    await act(async () => reviewButton().click())
    expect(container.querySelector('.attention-request-panel')?.textContent).toContain('b')
    expect(selectSession).not.toHaveBeenCalled()
  })


  async function openReview(id: string): Promise<void> {
    await renderFocus()
    await act(async () => (container.querySelector(`[data-session-id="${id}"]`) as HTMLElement).click())
    await act(async () => reviewButton().click())
  }

  it('waits for Core to clear the request and report completion before moving to the next Agent', async () => {
    let resolveResponse!: () => void
    const response = new Promise<void>((resolve) => { resolveResponse = resolve })
    useAppStore.setState({ config: testConfig, sessions: [session('a', request), session('b', replacement)], providerCatalog: [], respondInteraction: vi.fn(() => response) as never })
    await openReview('a')
    const answer = [...container.querySelectorAll<HTMLButtonElement>('.attention-request-panel .agent-interaction button')].find((button) => button.textContent?.includes('Yes'))!
    await act(async () => answer.click())
    resolveResponse()
    await act(async () => response)
    expect(container.querySelector('.attention-request-panel')?.textContent).toContain('Choose one')
    expect(answer.disabled).toBe(true)

    await act(async () => useAppStore.setState({ sessions: [completedSession('a'), session('b', replacement)] }))
    expect(container.querySelector('.attention-request-panel')?.textContent).toContain('New request')
    expect(container.querySelector('.attention-request-panel')?.textContent).toContain('Choose the replacement')
  })

  it('keeps the answered Session while Core still reports waiting, then advances on its later completion', async () => {
    const response = Promise.resolve()
    useAppStore.setState({ config: testConfig, sessions: [session('a', request), session('b', replacement)], providerCatalog: [], respondInteraction: vi.fn(() => response) as never })
    await openReview('a')
    const answer = [...container.querySelectorAll<HTMLButtonElement>('.attention-request-panel .agent-interaction button')].find((button) => button.textContent?.includes('Yes'))!
    await act(async () => answer.click())
    await act(async () => response)
    expect(container.querySelector('.attention-request-panel [aria-label="Agent question"]')).not.toBeNull()
    expect(answer.disabled).toBe(true)

    await act(async () => useAppStore.setState({ sessions: [session('a'), session('b', replacement)] }))
    expect(useAppStore.getState().sessions).toHaveLength(2)
    expect(useAppStore.getState().sessions[0]!.status.state).toBe('waiting')
    expect(container.querySelector('.attention-request-panel')?.getAttribute('aria-label')).toBe('Request from a')
    expect(container.querySelector('.attention-request-panel [aria-label="Agent question"]')).toBeNull()
    expect(container.querySelector('.attention-request-panel')?.textContent).toContain('Core has not exposed a typed request')
    expect(container.querySelector('.attention-request-panel')?.textContent).not.toContain('All caught up')
    expect(container.querySelector('.attention-request-panel')?.textContent).not.toContain('Choose the replacement')

    await act(async () => useAppStore.setState({ sessions: [completedSession('a'), session('b', replacement)] }))
    expect(useAppStore.getState().sessions).toHaveLength(2)
    expect(container.querySelector('.attention-request-panel')?.getAttribute('aria-label')).toBe('Request from b')
    expect(container.querySelector('.attention-request-panel')?.textContent).toContain('Choose the replacement')
    expect(container.querySelector('.attention-request-panel [aria-label="Agent question"]')).not.toBeNull()
    const nextAnswer = [...container.querySelectorAll<HTMLButtonElement>('.attention-request-panel .agent-interaction__options button')].find((button) => button.textContent === 'Next')
    expect(nextAnswer).toBeDefined()
    expect(nextAnswer!.disabled).toBe(false)
  })

  it('does not paint the next request when an old response rejects late', async () => {
    let rejectResponse!: (error: Error) => void
    const response = new Promise<void>((_resolve, reject) => { rejectResponse = reject })
    useAppStore.setState({ config: testConfig, sessions: [session('a', request), session('b', replacement)], providerCatalog: [], respondInteraction: vi.fn(() => response) as never })
    await openReview('a')
    const answer = [...container.querySelectorAll<HTMLButtonElement>('.attention-request-panel .agent-interaction button')].find((button) => button.textContent?.includes('Yes'))!
    await act(async () => answer.click())
    await act(async () => useAppStore.setState({ sessions: [completedSession('a'), session('b', replacement)] }))
    expect(container.querySelector('.attention-request-panel')?.textContent).toContain('New request')
    rejectResponse(new Error('late old response failure'))
    await act(async () => response.catch(() => undefined))
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector('.attention-request-panel')?.textContent).toContain('New request')
  })

  it('keeps the same request and reports an answer failure', async () => {
    useAppStore.setState({ config: testConfig, sessions: [session('a', request)], providerCatalog: [], respondInteraction: vi.fn(() => Promise.reject(new Error('Core rejected answer'))) as never })
    await openReview('a')
    const answer = [...container.querySelectorAll<HTMLButtonElement>('.attention-request-panel .agent-interaction button')].find((button) => button.textContent?.includes('Yes'))!
    await act(async () => answer.click())
    expect(container.querySelector('.agent-interaction__error')?.textContent).toContain('Core rejected answer')
    expect(answer.disabled).toBe(false)
    expect(container.querySelector('.attention-request-panel')?.textContent).toContain('Choose one')
  })

  it('shows a replacement request and never advances the old response', async () => {
    let resolveResponse!: () => void
    const response = new Promise<void>((resolve) => { resolveResponse = resolve })
    useAppStore.setState({ config: testConfig, sessions: [session('a', request)], providerCatalog: [], respondInteraction: vi.fn(() => response) as never })
    await openReview('a')
    const answer = [...container.querySelectorAll<HTMLButtonElement>('.attention-request-panel .agent-interaction button')].find((button) => button.textContent?.includes('Yes'))!
    await act(async () => answer.click())
    await act(async () => useAppStore.setState({ sessions: [session('a', replacement)] }))
    expect(container.querySelector('.attention-request-panel')?.textContent).toContain('New request')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('request changed')
    resolveResponse()
    await act(async () => response)
    expect(container.querySelector('.attention-request-panel')?.textContent).toContain('New request')
  })

  it('returns focus to Review here when Escape closes the panel', async () => {
    useAppStore.setState({ config: testConfig, sessions: [session('a', request)], providerCatalog: [] })
    await renderFocus()
    await act(async () => (container.querySelector('[data-session-id="a"]') as HTMLElement).click())
    const review = reviewButton()
    review.focus()
    await act(async () => review.click())
    const panel = container.querySelector('.attention-request-panel') as HTMLElement
    expect(panel.contains(document.activeElement)).toBe(true)
    await act(async () => panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    expect(container.querySelector('.attention-request-panel')).toBeNull()
    expect(document.activeElement).toBe(review)
  })
})
