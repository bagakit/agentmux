const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSnapshot } from '../src/shared/contracts.js'
import type { AgentMuxInteractionRequest } from '@agentmux/core'
import { composerSession } from './helpers/composer-dom-fixture'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'
import { createWorkspaceLayout } from '@agentmux/layout'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { workbenchSelectionCatalog } from '../src/renderer/src/lib/desktop-focus-navigation'
import { mainFocusPresentation } from '../src/renderer/src/lib/focus-tab-projection'
import { summarizeAgentAttention } from '../src/renderer/src/lib/agent-attention'
import { dispatchNextAttention } from '../src/renderer/src/lib/workbench-shortcuts'
import { focusNavigationSummary } from '../src/renderer/src/lib/focus-context'

vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
// See attention-request-resolution.test.ts for the same reason: mock TerminalView so
// GlobalFocusSurface's fallback SessionObservationRegions path doesn't trip.
vi.mock('../src/renderer/src/components/TerminalView.js', () => ({ TerminalView: () => null }))
// Keep the original Focus/Attention request, without selecting a disabled duplicate in PTY paint.
vi.mock('../src/renderer/src/components/SessionPane.js', () => ({ SessionPane: () => null }))

import { AttentionRequestPanel } from '../src/renderer/src/components/AttentionRequestPanel.js'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface.js'
import { useAppStore } from '../src/renderer/src/store.js'
import { api } from '../src/renderer/src/lib/api.js'

type AgentSnapshot = Extract<SessionSnapshot, { kind: 'agent' }>
const accepted: typeof api.sessions.respondInteraction = async (control, response, intent) => ({
  ...intent, agentSessionId: control.agentSessionId, run: control.run, response, delivery: 'bytes-accepted', nativeAdoption: 'unknown'
})
const request = { kind: 'question', id: 'request-a', agentSessionId: 'attention-a', evidence: { source: 'native-hook', observedAt: 2, run: { runId: 'run-a' } }, questions: [{ id: 'channel', title: 'Choose a release channel', prompt: 'Where should this go?', options: [{ id: 'stable', label: 'Stable' }, { id: 'canary', label: 'Canary' }] }] } satisfies AgentMuxInteractionRequest
const session = {
  ...composerSession('attention-a'),
  id: 'attention-a', kind: 'agent', providerId: 'codex', executorId: 'codex', hostId: 'local', workspacePath: _hygiene_fixturePath("repo"), label: 'Release agent',
  createdAt: 1, updatedAt: 2, processState: 'running', latestOutputBytes: 0, status: { state: 'waiting', source: 'run-process', observedAt: 2 },
  pendingInteraction: request, control: { kind: 'agent', hostId: 'local', agentSessionId: 'attention-a', run: { runId: 'run-a' } }
} satisfies AgentSnapshot

// GlobalFocusSurface renders session cards inside project lanes derived from `config.workspaces`.
// Without a workspace matching fixtureRoot/repo, deriveFocusProjectLanes returns [] and no session card is
// rendered — every test below fails at the first `.click()` with "Cannot read properties of null".
const testConfig = {
  version: 9,
  hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
  executors: {},
  workspaces: [{ id: 'workspace', name: 'Repository', hostId: 'local', path: _hygiene_fixturePath("repo"), kind: 'folder' }],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
} as unknown as ReturnType<typeof useAppStore.getState>['config']

describe('Needs you request panel', () => {
  const baseline = useAppStore.getState()
  let root: Root
  let container: HTMLDivElement
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div'); document.body.append(container); root = createRoot(container)
    useAppStore.setState({ config: testConfig, sessions: [session], providerCatalog: [], mainSurface: 'agents', tabs: {}, timelines: {}, agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } })
  })
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); useAppStore.setState(baseline, true); vi.restoreAllMocks() })

  it.each(['working', 'waiting', 'disconnected'] as const)('keeps the same next pending request in Focus, Dock and the shortcut while %s', async state => {
    const next = { ...session, id: 'b', label: 'Other work', status: { ...session.status, state },
      control: { ...session.control, agentSessionId: 'b', run: { runId: 'run-b' } },
      pendingInteraction: { ...request, id: 'request-b', agentSessionId: 'b', evidence: { ...request.evidence, run: { runId: 'run-b' } } } } satisfies AgentSnapshot
    const respond = vi.spyOn(api.sessions, 'respondInteraction').mockImplementation(accepted)
    useAppStore.setState({ sessions: [session, next] })
    await act(async () => root.render(<AttentionRequestPanel sessionId={session.id} onClose={vi.fn()} />))
    const answer = () => [...container.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Canary')!
    await act(async () => answer().click())
    expect(respond).toHaveBeenCalledTimes(1)
    const { pendingInteraction: _answered, ...completed } = session
    const done = { ...completed, status: { ...session.status, state: 'working' as const } }
    await act(async () => useAppStore.setState({ sessions: [done, next] }))
    const current = useAppStore.getState(), selectSession = vi.fn()
    expect(summarizeAgentAttention(current.sessions).needsYou).toBe(1)
    expect(focusNavigationSummary(current).requests).toBe(1)
    expect(dispatchNextAttention({ ...current, selectSession })).toBe(true)
    expect(selectSession).toHaveBeenCalledExactlyOnceWith('b')
    expect(container.textContent).not.toContain('All caught up')
    expect(container.querySelector('[data-request-id="request-b"]')).toBeTruthy()
    expect(answer().disabled).toBe(state === 'disconnected')
    expect(respond).toHaveBeenCalledTimes(1)
  })

  async function renderFocus() {
    const workspace = testConfig!.workspaces[0]!
    const choice = { spaceId: null, zoneId: null, topicId: null, workspaceId: workspace.id, groupId: 'release-group', tabId: 'release-tab', regionId: 'release-region' }
    const tab = createWorkbenchTab(choice.tabId, { kind: 'agent', phase: 'attached', workspaceId: workspace.id,
      regionId: choice.regionId, sessionId: session.id })
    await act(async () => useAppStore.setState({ tabs: { [tab.id]: tab },
      layouts: { [workspace.id]: createWorkspaceLayout(choice.groupId, [tab.id]) } }))
    vi.spyOn(api.spatial, 'read').mockResolvedValue({ schemaVersion: 1, revision: 1, graph: desktopSpatialGraph(useAppStore.getState(), []) })
    vi.spyOn(api.sessions, 'timeline').mockImplementation(async control => ({ agentSessionId: control.agentSessionId, revision: 1, items: [] }))
    await initializeSpatialControlFixture()
    const state = useAppStore.getState()
    const presentation = mainFocusPresentation(choice, state.tabs, workbenchSelectionCatalog(state), () => {})
    expect(presentation.projection?.selection[0]?.regionId).toBe(choice.regionId)
    await act(async () => root.render(<GlobalFocusSurface presentation={presentation} workspaceOpen={false} />))
  }

  function reviewButton(): HTMLButtonElement {
    const button = container.querySelector<HTMLButtonElement>('.focus-toolbar__review')
    expect(button).toBeTruthy()
    return button!
  }

  it('restores checked and typed answers through the actual Focus entry without dispatching', async () => {
    const original = { ...request, id: 'versioned-question', questions: [...request.questions, {
      id: 'notes', prompt: 'Release notes', options: [], acceptsText: true as const
    }] }
    const source = { ...session, pendingInteraction: original }
    const respond = vi.spyOn(api.sessions, 'respondInteraction')
    const load = vi.spyOn(api.ui, 'readAttentionQuestionDraft')
    const save = vi.spyOn(api.ui, 'editAttentionQuestionDraft')
    const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === label)!
    const textarea = () => container.querySelector<HTMLTextAreaElement>('.attention-request-panel textarea')!
    const close = () => container.querySelector('.attention-request-panel')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await act(async () => useAppStore.setState({ sessions: [source] }))
    await renderFocus()
    await act(async () => (container.querySelector('[data-session-id="attention-a"]') as HTMLElement).click())
    expect(load).not.toHaveBeenCalled()
    await act(async () => reviewButton().click())
    await act(async () => button('Canary').click())
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea(), 'Keep the current rollout')
      textarea().dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(button('Send answers').disabled).toBe(false)
    await act(async () => { close() })
    expect(container.querySelector('.attention-request-panel')).toBeNull()
    expect(save).toHaveBeenCalledTimes(1)
    await act(async () => reviewButton().click())
    expect(button('Canary').getAttribute('aria-pressed')).toBe('true')
    expect(textarea().value).toBe('Keep the current rollout')
    expect(container.querySelector('.attention-request-panel__context summary')?.textContent).toContain('Draft restored')
    await act(async () => button('Review later').click())
    expect(container.querySelector('.attention-request-panel__later')?.textContent).toBe('Where should this go?')
    expect(textarea().closest('[hidden]')).not.toBeNull()
    expect(summarizeAgentAttention(useAppStore.getState().sessions).needsYou).toBe(1)
    expect(respond).not.toHaveBeenCalled()

    const changed = { ...original, questions: [original.questions[0]!, { ...original.questions[1]!, prompt: 'New release instructions' }] }
    await act(async () => useAppStore.setState({ sessions: [{ ...source, pendingInteraction: changed }] }))
    expect(textarea().value).toBe('')
    expect(button('Canary').getAttribute('aria-pressed')).toBe('false')
    expect(button('Send answers').disabled).toBe(true)
    expect(container.querySelector('.attention-request-panel__context summary')?.textContent).toContain('Earlier answers are kept.')
    expect(container.querySelectorAll('.agent-question__unanswered button')).toHaveLength(2)

    await act(async () => useAppStore.setState({ sessions: [source] }))
    expect(textarea().value).toBe('Keep the current rollout')
    expect(container.querySelector('.agent-question__unanswered')).toBeNull()
    respond.mockResolvedValueOnce({ delivery: 'not-dispatched', operationId: 'different-operation', issue: 'Original response unconfirmed' })
    await act(async () => button('Send answers').click())
    expect(respond).toHaveBeenCalledExactlyOnceWith(session.control, { kind: 'question', requestId: original.id, outcome: 'answered',
      answers: [{ questionId: 'channel', optionId: 'canary' }, { questionId: 'notes', text: 'Keep the current rollout' }] },
    { operationId: expect.any(String), expectedRequest: original })
  })

  it('returns to each unanswered question without writing or submitting and uses the original text rules', async () => {
    const original = { ...request, id: 'mixed-form', evidence: { ...request.evidence, source: 'native-rpc' as const },
      questions: [...request.questions, { id: 'notes', prompt: 'Release notes', options: [], acceptsText: true as const },
        { id: 'destination', prompt: 'Send where?', acceptsText: true as const, options: [{ id: 'team', label: 'Team' }] }] }
    useAppStore.setState({ sessions: [{ ...session, pendingInteraction: original }] })
    const respond = vi.spyOn(api.sessions, 'respondInteraction').mockImplementation(accepted)
    const save = vi.spyOn(api.ui, 'editAttentionQuestionDraft')
    await act(async () => root.render(<AttentionRequestPanel sessionId={session.id} onClose={vi.fn()} />))
    const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]')!
    const jumps = () => [...container.querySelectorAll<HTMLButtonElement>('.agent-question__unanswered button')]
    const [first, notes, destination] = container.querySelectorAll('fieldset')
    const type = async (field: HTMLFieldSetElement, value: string) => act(async () => {
      const text = field.querySelector('textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, value)
      text.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(jumps().map(button => button.textContent)).toEqual(['1', '2', '3'])
    await act(async () => jumps()[1]!.click())
    expect(document.activeElement).toBe(notes!.querySelector('textarea'))
    expect(save).not.toHaveBeenCalled()
    await type(notes!, 'Draft')
    await type(notes!, '')
    await type(destination!, '  ')
    expect(jumps().map(button => button.textContent)).toEqual(['1', '3'])
    expect(jumps()[1]!.getAttribute('aria-label')).toBe('Go to question 3 · Send where?')
    await act(async () => jumps()[1]!.click())
    expect(document.activeElement).toBe(destination!.querySelector('button'))
    expect(submit.disabled).toBe(true)
    await type(destination!, 'Another team')
    expect(jumps()).toHaveLength(1)
    await act(async () => jumps()[0]!.click())
    expect(document.activeElement).toBe(first!.querySelector('button'))
    await act(async () => first!.querySelector('button')!.click())
    expect(jumps()).toHaveLength(0)
    expect(submit.disabled).toBe(false)
    expect(respond).not.toHaveBeenCalled()
    await act(async () => submit.click())
    expect(respond).toHaveBeenCalledExactlyOnceWith(session.control, { kind: 'question', requestId: original.id, outcome: 'answered',
      answers: [{ questionId: 'channel', optionId: 'stable' }, { questionId: 'notes', text: '' }, { questionId: 'destination', text: 'Another team' }] },
    { operationId: expect.any(String), expectedRequest: original })
  })

  it('keeps the original answer action available during a failed draft read', async () => {
    const original = { ...request, id: 'failed-draft-read', questions: [...request.questions, {
      id: 'notes', prompt: 'Release notes', options: [], acceptsText: true as const, textInitialValue: 'Original starting text'
    }] }
    vi.spyOn(api.ui, 'readAttentionQuestionDraft').mockRejectedValueOnce(new Error('Private draft file unavailable'))
    const deliver = vi.spyOn(api.sessions, 'respondInteraction').mockImplementation(accepted)
    await act(async () => useAppStore.setState({ sessions: [{ ...session, pendingInteraction: original }] }))
    await act(async () => root.render(createElement(AttentionRequestPanel, { sessionId: session.id, onClose: vi.fn() })))
    const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === label)!
    expect(container.querySelector('.agent-interaction__source-notice')?.textContent).toContain('Couldn’t read the saved answers')
    expect(button('Retry draft')).toBeTruthy()
    await act(async () => button('Canary').click())
    expect(button('Send answers').disabled).toBe(false)
    await act(async () => button('Send answers').click())
    expect(deliver).toHaveBeenCalledTimes(1)
    await act(async () => button('Retry draft').click())
    expect(container.querySelector('.agent-interaction__source-notice')).toBeNull()
  })

  it('opens the typed request from the Focus toolbar without leaving the selected context', async () => {
    await renderFocus()
    await act(async () => (container.querySelector('[data-session-id="attention-a"]') as HTMLElement).click())
    const review = reviewButton()
    await act(async () => review.click())
    expect(container.querySelector('.attention-request-panel')).toBeTruthy()
    expect(container.querySelector('[aria-label="Agent question"]')).toBeTruthy()
    expect(useAppStore.getState().mainSurface).toBe('agents')
    expect(useAppStore.getState().agentFocus.execution.sessionId).toBe('attention-a')
  })

  it('routes the response through the existing Core interaction owner', async () => {
    const respondInteraction = vi.spyOn(api.sessions, 'respondInteraction').mockImplementation(accepted)
    await renderFocus()
    await act(async () => (container.querySelector('[data-session-id="attention-a"]') as HTMLElement).click())
    await act(async () => reviewButton().click())
    const answer = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Stable')) as HTMLButtonElement
    await act(async () => answer.click())
    expect(respondInteraction).toHaveBeenCalledExactlyOnceWith(session.control, { kind: 'question', requestId: 'request-a', outcome: 'answered', answers: [{ questionId: 'channel', optionId: 'stable' }] }, { operationId: expect.any(String), expectedRequest: request })
    expect(useAppStore.getState().agentFocus.execution.sessionId).toBe('attention-a')
  })

  it.each(['saved', 'unknown'] as const)('keeps %s attached to the original request until the published operation confirms Native completion', async delivery => {
    const respond = vi.spyOn(api.sessions, 'respondInteraction').mockImplementation(async (_control, response, intent) => ({
      ...intent, agentSessionId: session.id, run: session.control.run, response, delivery,
      nativeAdoption: 'unknown', nativeCompleted: request.evidence
    }))
    const inspect = vi.spyOn(api.sessions, 'inspectInteraction')
    await act(async () => root.render(createElement(AttentionRequestPanel, { sessionId: session.id, onClose: vi.fn() })))
    const named = (label: string) => [...container.querySelectorAll('button')].find(button => button.textContent?.trim() === label)!
    await act(async () => named('Stable').click())
    const [, response, intent] = respond.mock.calls[0]!
    const exact = { ...intent, agentSessionId: session.id, run: session.control.run, response,
      delivery: 'bytes-accepted' as const, inputByteRange: { startByte: 0, endByte: 1 }, nativeAdoption: 'unknown' as const,
      nativeCompleted: request.evidence }
    expect(container.textContent).toContain(delivery === 'saved' ? 'Answer saved' : 'Delivery unknown')
    expect(container.querySelector('[data-request-id="request-a"]')?.getAttribute('data-completed')).toBe('false')
    inspect.mockResolvedValueOnce({ ...exact, operationId: 'foreign-operation' }).mockResolvedValueOnce(exact)
    await act(async () => named('Check original response').click())
    expect(container.querySelector('[data-request-id="request-a"]')?.getAttribute('data-completed')).toBe('false')
    await act(async () => named('Check original response').click())
    expect(inspect.mock.calls).toEqual([[session.control, intent.operationId], [session.control, intent.operationId]])
    expect(container.textContent).toContain('Original request completed')
    expect(respond).toHaveBeenCalledOnce()
    expect(useAppStore.getState().sessions[0]?.control).toEqual(session.control)
  })

  it.each([
    ['Allow once This request', { outcome: 'selected', optionId: 'once' }],
    ['Deny This request', { outcome: 'selected', optionId: 'deny' }],
    ['Cancel', { outcome: 'cancelled' }]
  ])('reviews a permission from the actual Focus card and sends %s to its original owner', async (label, decision) => {
    const permission = {
      ...session,
      pendingInteraction: {
        kind: 'permission', id: 'permission-a', agentSessionId: session.id, title: 'Write the release note?',
        options: [{ id: 'once', label: 'Allow once', kind: 'allow-once' }, { id: 'deny', label: 'Deny', kind: 'reject-once' }],
        evidence: { source: 'native-hook', observedAt: 2, run: { runId: 'run-a' }, hookReceiptId: 'permission-receipt-a' }
      }
    } satisfies AgentSnapshot
    const { pendingInteraction: _pending, ...healthy } = session
    const neighbor = {
      ...healthy, id: 'healthy-neighbor', label: 'Other work',
      status: { state: 'working', source: 'native-hook', observedAt: 2 },
      control: { kind: 'agent', hostId: 'local', agentSessionId: 'healthy-neighbor', run: { runId: 'neighbor-run' } }
    } satisfies AgentSnapshot
    useAppStore.setState({ sessions: [permission, neighbor] })
    const respondInteraction = vi.spyOn(api.sessions, 'respondInteraction').mockImplementation(accepted)
    await renderFocus()
    const card = container.querySelector<HTMLElement>('[data-session-id="attention-a"]')
    expect(card).not.toBeNull()
    await act(async () => card!.click())
    const opener = reviewButton()
    opener.focus()
    await act(async () => opener.click())
    const request = container.querySelector('[aria-label="Agent permission request"]')
    expect(request?.getAttribute('data-request-id')).toBe('permission-a')
    const option = [...request!.querySelectorAll('button')].find(button => button.textContent?.trim() === label)
    expect(option).toBeDefined()
    await act(async () => option!.click())
    expect(respondInteraction).toHaveBeenCalledExactlyOnceWith(permission.control, { kind: 'permission', requestId: 'permission-a', decision },
      { operationId: expect.any(String), expectedRequest: permission.pendingInteraction })
    expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(permission.id)
    expect(useAppStore.getState().sessions).toEqual([permission, neighbor])
    // An accepted API call is not confirmation that Core cleared the request.
    expect(container.querySelector('[data-request-id="permission-a"]')).not.toBeNull()
    expect(option!.disabled).toBe(true)
    await act(async () => option!.click())
    expect(respondInteraction).toHaveBeenCalledTimes(1)
    // This is a typed publication fixture, not a native Provider/Hook producer.
    const { pendingInteraction: _answered, ...completed } = permission
    await act(async () => useAppStore.setState({ sessions: [{ ...completed, status: { state: 'working', source: 'native-hook', observedAt: 3 } }, neighbor] }))
    expect(container.querySelector('[data-request-id="permission-a"]')).toBeNull()
    expect(container.querySelector('.attention-request-panel__empty')?.textContent).toContain('All caught up')
    expect(opener.isConnected).toBe(false)
    const close = container.querySelector<HTMLButtonElement>('[aria-label="Close request"]')!
    close.focus()
    await act(async () => close.click())
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    expect(container.querySelector('.attention-request-panel')).toBeNull()
    expect(document.activeElement).toBe(container.querySelector('[aria-label="Search contexts"]'))
    expect(useAppStore.getState().mainSurface).toBe('agents')
    expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(permission.id)
    expect(useAppStore.getState().sessions[1]).toBe(neighbor)
  })

  it('keeps a later control focus when the request close callback runs', async () => {
    await renderFocus()
    await act(async () => container.querySelector<HTMLElement>('[data-session-id="attention-a"]')!.click())
    const opener = reviewButton()
    opener.focus()
    await act(async () => opener.click())
    const callbacks: FrameRequestCallback[] = []
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(callback => { callbacks.push(callback); return callbacks.length })
    const close = container.querySelector<HTMLButtonElement>('[aria-label="Close request"]')!
    close.focus()
    await act(async () => close.click())
    const laterControl = container.querySelector<HTMLButtonElement>('.focus-toolbar__identity')!
    laterControl.focus()
    expect(callbacks).toHaveLength(1)
    await act(async () => callbacks[0]!(0))
    expect(document.activeElement).toBe(laterControl)
    expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(session.id)
    expect(useAppStore.getState().sessions).toEqual([session])
  })

  it('returns to the original focused Review control after Escape', async () => {
    await renderFocus()
    await act(async () => container.querySelector<HTMLElement>('[data-session-id="attention-a"]')!.click())
    const review = reviewButton()
    review.focus()
    await act(async () => review.click())
    const panel = container.querySelector('.attention-request-panel')!
    expect(panel).not.toBeNull()
    const close = panel.querySelector<HTMLButtonElement>('[aria-label="Close request"]')!
    close.focus()
    await act(async () => close.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    expect(document.activeElement).toBe(review)
    expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(session.id)
    expect(useAppStore.getState().sessions).toEqual([session])
  })

  it('does not focus the old search when the user has already left Focus', async () => {
    await renderFocus()
    await act(async () => container.querySelector<HTMLElement>('[data-session-id="attention-a"]')!.click())
    const opener = reviewButton()
    opener.focus()
    await act(async () => opener.click())
    const { pendingInteraction: _answered, ...completed } = session
    await act(async () => useAppStore.setState({ sessions: [{ ...completed, status: { state: 'working', source: 'native-hook', observedAt: 3 } }] }))
    expect(opener.isConnected).toBe(false)
    const callbacks: FrameRequestCallback[] = []
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(callback => { callbacks.push(callback); return callbacks.length })
    const close = container.querySelector<HTMLButtonElement>('[aria-label="Close request"]')!
    close.focus()
    await act(async () => close.click())
    await act(async () => useAppStore.getState().setMainSurface('workbench'))
    expect(callbacks).toHaveLength(1)
    await act(async () => callbacks[0]!(0))
    expect(document.activeElement).toBe(document.body)
    expect(useAppStore.getState().mainSurface).toBe('workbench')
    expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(session.id)
  })

  it('returns to the search when Review was activated without first focusing its button', async () => {
    await renderFocus()
    await act(async () => container.querySelector<HTMLElement>('[data-session-id="attention-a"]')!.click())
    expect(document.activeElement).toBe(document.body)
    await act(async () => reviewButton().click())
    const panel = container.querySelector('.attention-request-panel')!
    expect(panel.contains(document.activeElement)).toBe(true)
    const close = panel.querySelector<HTMLButtonElement>('[aria-label="Close request"]')!
    close.focus()
    await act(async () => close.click())
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    expect(document.activeElement).toBe(container.querySelector('[aria-label="Search contexts"]'))
    expect(useAppStore.getState().sessions).toEqual([session])
  })
})
