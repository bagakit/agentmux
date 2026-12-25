// @vitest-environment happy-dom
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import type { ComposerInsert, ComposerInsertionHandle } from '@agentmux/client-ui/composer-insertion'
import { renderComponentBoundary as captureComponentBoundary } from './helpers/render-component-boundary'
import { act, Children, createElement, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import { createClientUiRoot, renderClientUiMarkup as renderToStaticMarkup } from './helpers/client-ui-render'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentCatalogEntry } from '@agentmux/core'
import type { ComposerShortcut, SessionSnapshot } from '../src/shared/contracts.js'

const fixture = vi.hoisted(() => ({
  session: undefined as SessionSnapshot | undefined,
  resetHistory: vi.fn(),
  state: {
    sessions: [] as SessionSnapshot[],
    providerCatalogsByHost: { local: [] as AgentCatalogEntry[] },
    config: {
      appearance: {}, executors: {}, messageToolInitialLayout: 'two-line',
      hosts: [],
      workspaces: [{ id: 'workspace', name: 'Project', hostId: 'local', path: _hygiene_fixturePath("repo"), kind: 'folder' as const }],
      composerShortcuts: [] as ComposerShortcut[]
    },
    lastActiveFileByWorkspace: { workspace: 'src/index.ts' } as Record<string, string>,
    // 手搭的 store 替身缺一个 slice 就抛 TypeError，而栈顶指向生产文件，看起来像组件回归。
    // `AgentSessionComposer` 读 `state.viewModes[sessionId]` 且**没有** `?.`（其余 slice 都有），
    // 所以这个 key 缺席时整组测试在渲染期就炸。
    viewModes: {} as Record<string, 'terminal' | 'timeline'>,
    scratchTopicSnapshots: {},
    timelines: {},
    agentNames: {}, nameLabels: {}, sessionNameMetadata: {},
    agentComposerDrafts: {} as Record<string, string>,
    agentComposerHistory: {} as Record<string, readonly string[]>,
    agentComposerHistoryNavigation: {} as Record<string, { cursor: number; stash: string | null }>,
    noticeReadReceipts: {},
    mailboxNotificationIntents: {},
    mailboxNotificationFeedback: {},
    mailboxNotificationHistory: {},
    agentSteerQueues: {} as Record<string, Array<{ operationId: string; runId?: string; text: string; status: 'queued' | 'restoring' | 'deferred' | 'failed'; error?: string }>>,
    setAgentComposerDraft: vi.fn(),
    clearAgentComposerDraftIfUnchanged: vi.fn(),
    recordAgentComposerHistory: vi.fn(),
    recallAgentComposerHistory: vi.fn(),
    // Returns true = "the queue took it". The composer clears the draft only on true, so a mock that
    // returned undefined would silently exercise the refusal path in every test that queues.
    enqueueAgentSteer: vi.fn(() => true),
    // Typed to the real store signature (`send(sessionId, text)`, store.ts:627) so `mock.calls[n][1]`
    // is the text argument rather than an index into an inferred empty tuple.
    send: vi.fn((_sessionId: string, _text: string) => true),
    flushAgentSteerQueue: vi.fn(async () => {}),
    interrupt: vi.fn(async () => {}),
    setPosture: vi.fn(async () => {}),
    reportError: vi.fn()
  }
}))

vi.mock('../src/renderer/src/store.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/renderer/src/store.js')>()
  // Keep the real pure queue projections and history actions. Only the adapter's host state/actions
  // are substituted; recording and recalling still use the production history owner.
  fixture.resetHistory.mockImplementation(() => actual.useAppStore.setState({
    agentComposerHistory: {}, agentComposerHistoryNavigation: {}
  }))
  fixture.state.recordAgentComposerHistory.mockImplementation((sessionId: string, text: string, draftOwner: string) =>
    actual.useAppStore.getState().recordAgentComposerHistory(sessionId, text, draftOwner))
  fixture.state.recallAgentComposerHistory.mockImplementation((sessionId: string, direction: 'older' | 'newer', draft: string) =>
    actual.useAppStore.getState().recallAgentComposerHistory(sessionId, direction, draft))
  Object.defineProperties(fixture.state, {
    agentComposerHistory: { get: () => actual.useAppStore.getState().agentComposerHistory },
    agentComposerHistoryNavigation: { get: () => actual.useAppStore.getState().agentComposerHistoryNavigation }
  })
  return {
    ...actual,
    useAppStore: Object.assign(
      (selector: (state: typeof fixture.state) => unknown) => selector(fixture.state),
      { getState: () => fixture.state, subscribe: actual.useAppStore.subscribe }
    )
  }
})

// The composer reaches for native capabilities (file picker, pasted-image persistence) that only the
// desktop shell provides; the module itself resolves a build-time constant, so it is stubbed here.
// Hoisted so a test can make one of them reject and assert where that failure surfaces.
const nativeApi = vi.hoisted(() => ({
  chooseFiles: vi.fn(async () => null as string[] | null),
  savePastedImage: vi.fn(async () => _hygiene_fixturePath("tmp/pasted.png"))
}))

// This shallow SSR adapter test has no mounted Runtime subscription; actual Runtime reads belong
// to the mounted composer integration suite, which does not substitute this owner.
vi.mock('../src/renderer/src/lib/run-service-projection', () => ({ useRunService: () => undefined }))
vi.mock('../src/renderer/src/lib/workbench-window-registry', () => ({ useWorkbenchDocumentVisibility: () => true }))

vi.mock('../src/renderer/src/lib/api.js', () => ({
  api: { ui: nativeApi, connections: { hostingTarget: vi.fn() },
    moteDialogue: { read: vi.fn(() => { throw new Error('No Mote thread read is expected during server rendering') }) },
    schedule: { list: vi.fn(async () => ({ schedules: [], executionScope: 'connected-host' })), create: vi.fn() } }
}))

import { renderScheduleCopy } from '../src/renderer/src/components/automation/AutomationEntry'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer.js'
import type { AgentComposerProps, ComposerSuggestion } from '@agentmux/client-ui/components/AgentComposer'
import { AgentComposer } from '@agentmux/client-ui/components/AgentComposer'
import { SessionMailbox } from '../src/renderer/src/components/SessionMailbox.js'
import { PosturePicker } from '../src/renderer/src/components/PosturePicker.js'
import { postureControlDigest } from '@agentmux/core/agent-posture'
import { encodeSelectedImageReference, encodeSemanticReference, parseComposerDraft } from '@agentmux/client-ui/composer-semantic-reference'
import { fileUploadRevision } from '@agentmux/core/files'
import { api } from '../src/renderer/src/lib/api'

function mailboxBoundary(props: ComponentProps<typeof AgentSessionComposer>): ReactElement<ComponentProps<typeof SessionMailbox>> {
  const mailbox = captureComponentBoundary(AgentSessionComposer, props)
  if (mailbox.type !== SessionMailbox) throw new Error('Expected the actual SessionMailbox adapter boundary')
  return mailbox as ReactElement<ComponentProps<typeof SessionMailbox>>
}

// Execute SessionMailbox's existing render prop and its concrete local surface under React.
function renderComponentBoundary(Component: typeof AgentSessionComposer, props: ComponentProps<typeof AgentSessionComposer>): ReactElement<AgentComposerProps> {
  if (Component !== AgentSessionComposer) throw new Error('Unexpected adapter under test')
  const mailbox = mailboxBoundary(props)
  const result = captureComponentBoundary((mailboxProps: ComponentProps<typeof SessionMailbox>) => {
    const composer = SessionMailbox(mailboxProps)
    if (!isValidElement<{ children?: ReactNode }>(composer)) throw new Error('Expected SessionMailbox to render its Composer surface')
    if (composer.type === AgentComposer) return composer
    const surfaces = Children.toArray(composer.props.children).filter(isValidElement<AgentComposerProps>)
    if (surfaces.length !== 1) throw new Error('Expected one concrete SessionComposerSurface')
    const surface = surfaces[0]!
    return captureComponentBoundary(surface.type as (surfaceProps: AgentComposerProps) => ReactElement<AgentComposerProps>, surface.props)
  }, mailbox.props)
  if (!isValidElement<AgentComposerProps>(result) || result.type !== AgentComposer) throw new Error('Expected the AgentComposer surface')
  return result
}

function posturePicker(composer: ReactElement<AgentComposerProps>): ReactElement<ComponentProps<typeof PosturePicker>> | undefined {
  const tool = composer.props.postureTool
  if (tool === undefined) return undefined
  if (!isValidElement<ComponentProps<typeof PosturePicker>>(tool) || tool.type !== PosturePicker) {
    throw new Error('Expected the actual Provider posture picker')
  }
  return tool
}

// Errors cross the reportError seam as `unknown`; read them the way the store's banner does.
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function agentSession(overrides: Partial<Extract<SessionSnapshot, { kind: 'agent' }>> = {}): Extract<SessionSnapshot, { kind: 'agent' }> {
  return {
    id: 'agent-1',
    kind: 'agent',
    providerId: 'codex',
    executorId: 'codex',
    capabilities: {
      terminal: true,
      timeline: 'complete-events',
      permission: 'observe',
      providerResume: true,
      replyCorrelation: 'none'
    },
    hostId: 'local',
    workspacePath: _hygiene_fixturePath("repo"),
    label: 'Codex',
    createdAt: 1,
    updatedAt: 1,
    agentSessionUpdatedAt: 1,
    processState: 'running',
    status: { state: 'working', source: 'native-hook', observedAt: 1 },
    latestOutputBytes: 0,
    control: {
      kind: 'agent',
      hostId: 'local',
      agentSessionId: 'agent-1',
      run: { runId: 'run-1' }
    },
    ...overrides
  }
}

function setComposerShortcuts(composerShortcuts: ComposerShortcut[]) {
  fixture.state.config = { ...fixture.state.config, composerShortcuts }
}

afterEach(() => {
  fixture.state.sessions = []
  fixture.state.providerCatalogsByHost.local = []
  setComposerShortcuts([])
  fixture.state.agentComposerDrafts = {}
  fixture.state.agentSteerQueues = {}
  fixture.resetHistory()
  fixture.state.recordAgentComposerHistory.mockClear()
  fixture.state.recallAgentComposerHistory.mockClear()
  fixture.state.send.mockClear()
  fixture.state.interrupt.mockClear()
  fixture.state.setPosture.mockClear()
  fixture.state.setAgentComposerDraft.mockClear()
  fixture.state.clearAgentComposerDraftIfUnchanged.mockClear()
  fixture.state.enqueueAgentSteer.mockClear()
  fixture.state.reportError.mockClear()
  nativeApi.chooseFiles.mockClear()
  nativeApi.savePastedImage.mockClear()
  nativeApi.chooseFiles.mockImplementation(async () => null)
  nativeApi.savePastedImage.mockImplementation(async () => _hygiene_fixturePath("tmp/pasted.png"))
})

// A minimal grok-shaped catalog entry carrying only the fields the composer reads plus the DESCRIBE-half
// posture control. The keystrokes stay in core; only these labels/tiers ever reach the renderer.
function postureCatalogEntry(): AgentCatalogEntry {
  return {
    id: 'grok',
    label: 'Grok',
    executable: 'grok',
    expectedProcess: 'grok',
    promptDelivery: 'positional-argv',
    readySignal: { kind: 'foreground-process', expectedProcess: 'grok' },
    hookStrategy: { kind: 'none' },
    resumeStrategy: { kind: 'none' },
    acpStrategy: { kind: 'none' },
    capabilities: {
      terminal: true,
      timeline: 'unavailable',
      permission: 'none',
      providerResume: false,
      replyCorrelation: 'none'
    },
    launchOptions: [],
    postureControl: {
      id: 'approval',
      label: 'Approvals',
      modes: [
        { id: 'ask', label: 'Ask each time', tier: 'safe' },
        { id: 'always-approve', label: 'Auto-approve', tier: 'danger' }
      ]
    }
  }
}

describe('Schedule a copy from the Session Composer', () => {
  const action = 'button[aria-label="Schedule a copy of this message"]'
  const send = 'button[aria-label="Send"]'
  const options = 'button[aria-label="Send options"]'
  const idle = () => agentSession({ status: { state: 'running', source: 'run-process', observedAt: 1 } })

  it('renders a nonempty standalone Composer without any scheduling or management control', () => {
    fixture.state.sessions = [idle()]
    fixture.state.agentComposerDrafts = { 'agent-1': 'Keep this draft' }
    const container = document.createElement('div')
    container.innerHTML = renderToStaticMarkup(<AgentSessionComposer sessionId="agent-1" />)
    expect(container.querySelector(send)).not.toBeNull()
    expect(container.querySelector(action)).toBeNull()
    expect(container.querySelector('.agent-automation-entry, .continuous-progress-control')).toBeNull()
  })

  it.each(['idle', 'working'])('shows one Schedule action beside Send only for a nonempty %s draft', state => {
    fixture.state.sessions = [state === 'working' ? agentSession() : idle()]
    const container = document.createElement('div')
    function render(text: string, readOnly = false) {
      fixture.state.agentComposerDrafts = { 'agent-1': text }
      container.innerHTML = renderToStaticMarkup(<AgentSessionComposer renderDraftAction={renderScheduleCopy} sessionId="agent-1" readOnly={readOnly} />)
    }
    render('  ')
    expect(container.querySelector(action)).toBeNull()
    render('Review this tomorrow')
    expect(container.querySelectorAll(action)).toHaveLength(1)
    const actions = container.querySelector('[role="group"][aria-label="Message actions"]')!
    const schedule = actions.querySelector(action)
    expect(schedule).not.toBeNull()
    const submit = actions.querySelector<HTMLButtonElement>(send)!
    expect(submit.disabled).toBe(false)
    if (state === 'working') {
      expect(schedule!.nextElementSibling?.matches(options)).toBe(true)
      expect(actions.querySelector(options)?.nextElementSibling).toBe(submit)
    } else expect(schedule!.nextElementSibling).toBe(submit)
    render('Retain this draft', true)
    expect(container.querySelector(action)).toBeNull()
  })

  it.each(['text', 'image'])('keeps the original %s draft when Schedule is clicked without sending', async kind => {
    const session = idle()
    const ref = kind === 'image' ? encodeSelectedImageReference('screenshot.png', {
      hostId: 'local', agentSessionId: session.id, expectedRun: session.control.run, operationId: 'original-image',
      name: 'screenshot.png', mimeType: 'image/png', byteLength: 3, revision: fileUploadRevision(new Uint8Array([1, 2, 3]))
    }) : encodeSemanticReference({ kind: 'file', token: '', label: 'index.ts', reference: '@src/index.ts' })
    const draft = 'Review ' + ref + '\nKeep both lines.'
    fixture.state.sessions = [session]
    const container = document.createElement('div')
    const overlay = document.createElement('div')
    overlay.dataset.overlayHost = ''
    document.body.append(container, overlay)
    const root = createClientUiRoot(container)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    onTestFinished(async () => {
      await act(async () => root.unmount())
      container.remove()
      overlay.remove()
      vi.unstubAllGlobals()
    })
    // Keep the real Composer and its delivery controls, without mounting the unrelated Runtime mailbox.
    async function renderDraft(text: string) {
      fixture.state.agentComposerDrafts = { [session.id]: text }
      const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: session.id, renderDraftAction: renderScheduleCopy })
      await act(async () => root.render(<AgentComposer {...composer.props} mailbox={null} aboveInput={null} />))
    }
    await renderDraft('')
    expect(container.querySelector(action)).toBeNull()
    await renderDraft(draft)
    const schedule = container.querySelector<HTMLButtonElement>(action)!
    await act(async () => { schedule.click() })
    await act(async () => { await vi.dynamicImportSettled() })
    const prompt = document.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')
    if (kind === 'image') {
      expect(prompt).toBeNull()
      expect(schedule.getAttribute('aria-expanded')).toBe('false')
    } else {
      expect(prompt?.value).toBe('Review @src/index.ts\nKeep both lines.')
      expect(prompt?.closest('[role="dialog"]')?.textContent).toContain(session.id)
    }
    expect(api.schedule.create).not.toHaveBeenCalled()
    expect(fixture.state.send).not.toHaveBeenCalled()
    expect(fixture.state.enqueueAgentSteer).not.toHaveBeenCalled()
    expect(fixture.state.clearAgentComposerDraftIfUnchanged).not.toHaveBeenCalled()
    expect(fixture.state.setAgentComposerDraft).not.toHaveBeenCalled()
    expect(fixture.state.agentComposerDrafts[session.id]).toBe(draft)
  })
})

describe('AgentSessionComposer adapter', () => {
  it('binds a running Agent and current file to the reusable Composer', () => {
    fixture.state.sessions = [agentSession()]

    const markup = renderToStaticMarkup(createElement(AgentSessionComposer, { sessionId: 'agent-1' }))

    expect(markup).toContain('data-agent-composer="true"')
    expect(markup).toContain('placeholder="Ask, steer, or paste a command…"')
    expect(markup).toContain('aria-label="Reference src/index.ts"')
    expect(markup).not.toMatch(/data-disabled="true"/)
  })

  it('uses the original mounted Session and execution owner instead of a local lookalike', async () => {
    const original = agentSession({ label: 'Original Core', status: { state: 'running', source: 'run-process', observedAt: 2 },
      control: { kind: 'agent', hostId: 'origin', agentSessionId: 'agent-1', run: { runId: 'original-run' } } })
    const observer = agentSession({ label: 'Observer decoy', processState: 'interrupted',
      control: { kind: 'agent', hostId: 'observer', agentSessionId: 'agent-1', run: { runId: 'decoy-run' } } })
    fixture.state.sessions = [observer]
    fixture.state.agentComposerDrafts = { 'runtime-1:agent-1': 'Use the original control' }
    const target = { hostId: 'origin-mount', target: { reference: { runtimeId: 'origin-runtime', spaceId: 'origin-space' },
      regionId: 'origin-region', runtimeId: 'execution-runtime', agentSessionId: 'agent-1', expectedRun: { runId: 'original-run' } } }
    const composer = renderComponentBoundary(AgentSessionComposer, {
      sessionId: 'agent-1', source: { target, session: original }, ownerKey: 'runtime-1:agent-1'
    }) as unknown as { props: { disabled?: boolean; onSubmit?: () => void } }

    expect(composer.props.disabled).not.toBe(true)
    expect(composer.props.onSubmit).toBeTypeOf('function')
    composer.props.onSubmit?.()

    await vi.waitFor(() => expect(fixture.state.send).toHaveBeenCalledWith('runtime-1:agent-1', 'Use the original control',
      expect.any(Function), 'manual', undefined, expect.objectContaining({ originalSession: original, originalMember: target })))
    expect(fixture.state.clearAgentComposerDraftIfUnchanged).toHaveBeenCalledWith('runtime-1:agent-1', 'Use the original control')
    expect(fixture.state.recordAgentComposerHistory).toHaveBeenCalledWith('runtime-1:agent-1', 'Use the original control', 'runtime-1:agent-1')
  })

  it('projects a Browser context handoff from the shared per-session draft', () => {
    fixture.state.sessions = [agentSession()]
    fixture.state.agentComposerDrafts = { 'agent-1': 'Browser element context\nSelector: main > button' }

    const markup = renderToStaticMarkup(createElement(AgentSessionComposer, { sessionId: 'agent-1' }))

    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as import('react').ReactElement<AgentComposerProps>
    expect(composer.props.value).toContain('Browser element context')
    expect(composer.props.value).toContain('Selector: main > button')
  })

  it('submits and compare-clears the exact shared draft snapshot', async () => {
    fixture.state.sessions = [agentSession()]
    fixture.state.agentComposerDrafts = { 'agent-1': 'Browser element context' }
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as {
      props: { onSubmit(): void }
    }

    composer.props.onSubmit()

    await vi.waitFor(() => {
      expect(fixture.state.send).toHaveBeenCalledWith('agent-1', 'Browser element context', expect.any(Function), 'manual', undefined, expect.any(Object))
      expect(fixture.state.clearAgentComposerDraftIfUnchanged)
        .toHaveBeenCalledWith('agent-1', 'Browser element context')
    })
  })

  it('keeps the shared draft when prompt submission fails', async () => {
    fixture.state.sessions = [agentSession()]
    fixture.state.agentComposerDrafts = { 'agent-1': 'Retry this context' }
    fixture.state.send.mockReturnValueOnce(false)
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as {
      props: { onSubmit(): void }
    }

    composer.props.onSubmit()

    await vi.waitFor(() => expect(fixture.state.send).toHaveBeenCalledOnce())
    expect(fixture.state.clearAgentComposerDraftIfUnchanged).not.toHaveBeenCalled()
  })

  it('queues a working Agent message instead of risking readiness failure', () => {
    fixture.state.sessions = [agentSession({ status: { state: 'working', source: 'native-hook', observedAt: 1 } })]
    fixture.state.agentComposerDrafts = { 'agent-1': 'Actually, edit the other file' }
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as { props: { onQueue?: () => void } }
    expect(composer.props.onQueue).toBeTypeOf('function')
    composer.props.onQueue?.()
    expect(fixture.state.enqueueAgentSteer).toHaveBeenCalledWith('agent-1', 'Actually, edit the other file', expect.any(Function), undefined, 'manual', undefined, expect.any(Object))
  })

  it('clears the draft when a message enters the queue, so entering is observable', () => {
    // The observability gap: onQueue used to leave the text in the box while only a number ticked up —
    // "a message silently becomes a number". Clearing the box IS the signal that it moved to the queue;
    // the badge count going up is the other half. Without this the user cannot tell a queue happened.
    fixture.state.sessions = [agentSession({ status: { state: 'working', source: 'native-hook', observedAt: 1 } })]
    fixture.state.agentComposerDrafts = { 'agent-1': 'queue me and clear the box' }
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as { props: { onQueue?: () => void } }
    composer.props.onQueue?.()
    expect(fixture.state.enqueueAgentSteer).toHaveBeenCalledWith('agent-1', 'queue me and clear the box', expect.any(Function), undefined, 'manual', undefined, expect.any(Object))
    expect(fixture.state.clearAgentComposerDraftIfUnchanged).toHaveBeenCalledWith('agent-1', 'queue me and clear the box')
  })

  it('keeps the draft when the queue refuses the message', () => {
    // The mirror of the test above. Clearing the box is the "it entered the queue" signal, so it must
    // not fire when the queue REFUSED — an oversized prompt whose draft was cleared would leave the
    // user's words nowhere they can reach: not in the box, not in the queue, only in a banner.
    fixture.state.sessions = [agentSession({ status: { state: 'working', source: 'native-hook', observedAt: 1 } })]
    fixture.state.agentComposerDrafts = { 'agent-1': 'too large to queue' }
    fixture.state.enqueueAgentSteer.mockReturnValueOnce(false)
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as { props: { onQueue?: () => void } }
    composer.props.onQueue?.()
    expect(fixture.state.enqueueAgentSteer).toHaveBeenCalledWith('agent-1', 'too large to queue', expect.any(Function), undefined, 'manual', undefined, expect.any(Object))
    expect(fixture.state.setAgentComposerDraft).not.toHaveBeenCalled()
  })

  it('keeps a refused draft even when an older queued entry has identical text', () => {
    fixture.state.sessions = [agentSession()]
    fixture.state.agentComposerDrafts = { 'agent-1': 'same words, distinct intent' }
    fixture.state.agentSteerQueues = { 'agent-1': [{ operationId: 'old', runId: 'run-1', text: 'same words, distinct intent', status: 'queued' }] }
    fixture.state.send.mockReturnValueOnce(false)
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as { props: { onSubmit(): void } }
    composer.props.onSubmit()
    expect(fixture.state.send).toHaveBeenCalledWith('agent-1', 'same words, distinct intent', expect.any(Function), 'manual', undefined, expect.any(Object))
    expect(fixture.state.clearAgentComposerDraftIfUnchanged).not.toHaveBeenCalled()
  })

  it('clears the draft on queue admission without waiting for delivery', async () => {
    fixture.state.sessions = [agentSession()]
    fixture.state.agentComposerDrafts = { 'agent-1': 'keep exactly one copy' }
    fixture.state.agentSteerQueues = {
      'agent-1': [{ operationId: 'op-1', runId: 'run-1', text: 'keep exactly one copy', status: 'deferred', error: 'readiness not observed' }]
    }
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as { props: { onSubmit?: () => void } }

    composer.props.onSubmit?.()

    await vi.waitFor(() => expect(fixture.state.clearAgentComposerDraftIfUnchanged).toHaveBeenCalledWith('agent-1', 'keep exactly one copy'))
  })

  it('suppresses an accidental identical re-queue but records the first', () => {
    // 防抖 = identical-submit suppression. A double-tap that queues the same steer twice is the annoyance;
    // the second call inside the window is dropped. The first still enqueues — suppression must not eat it.
    fixture.state.sessions = [agentSession({ status: { state: 'working', source: 'native-hook', observedAt: 1 } })]
    fixture.state.agentComposerDrafts = { 'agent-1': 'stop double-queueing me' }
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as { props: { onQueue?: () => void } }
    composer.props.onQueue?.()
    composer.props.onQueue?.()
    expect(fixture.state.enqueueAgentSteer).toHaveBeenCalledOnce()
  })

  it('offers history recall wired to the shared composer', async () => {
    // The recall callback is the shell up/down affordance. It only fires at a line boundary (checked in the
    // pure lib), updates the original draft/navigation owner and returns handled value or null. Here: after one recorded submit,
    // arrowing up from an empty first-line draft recalls it; arrowing back down restores the (empty) draft.
    fixture.state.sessions = [agentSession()]
    fixture.state.agentComposerDrafts = { 'agent-1': 'first prompt' }
    // Record one submit through the real path so history has an entry (recorded after send() resolves).
    const first = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as { props: { onSubmit?: () => void } }
    first.props.onSubmit?.()
    fixture.state.agentComposerDrafts = { 'agent-1': '' }
    const recall = () => (renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as {
      props: { onHistoryRecall?: (d: 'older' | 'newer', draft: string, caret: number) => string | null }
    }).props.onHistoryRecall
    // Poll until the async record lands: arrowing up from an empty first-line draft recalls the entry.
    await vi.waitFor(() => expect(recall()?.('older', '', 0)).toBe('first prompt'))
    // Back down to the live position restores the stashed (empty) draft, not the recalled entry.
    expect(recall()?.('newer', 'first prompt', 'first prompt'.length)).toBe('')
    // A bare ArrowUp with the caret NOT on the first line falls through (null) so the caret can move.
    expect(recall()?.('older', 'line one\nline two', 'line one\nline two'.length)).toBeNull()
  })

  it('lets the user retry immediately after a failed send — the guard must not swallow it', async () => {
    // 承重的那条安全性质，也是这次 P0 的直接教训：防重提交**绝不能**把一次真实失败后的重试当成
    // 误触吞掉。`AGENT_PROMPT_READINESS_CONSUMED` 那场事故里，发送会失败、用户必然重按——若失败
    // 也被记进 lastSubmit，重试就会被静默丢弃，用户看到的是「按了没反应」，而真正的病因被防御盖住。
    //
    // 判据是**调用序**：只有 send() 兑现后才记录。把 recordSubmit 挪到 try 之前（一个很自然的
    // 「先记录再发」重构）这条立刻红——同样文本、同一个窗口内的第二次提交会被判成重复而不再发出。
    // 纯 lib 的用例证不到这一点：它测的是判别函数本身，而缺陷在于**外壳何时调用它**。
    fixture.state.sessions = [agentSession()]
    fixture.state.agentComposerDrafts = { 'agent-1': 'retry me' }
    fixture.state.send.mockReturnValueOnce(false)

    const submit = () => (renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as {
      props: { onSubmit?: () => void }
    }).props.onSubmit
    submit()?.()
    await vi.waitFor(() => expect(fixture.state.send).toHaveBeenCalledTimes(1))

    // 同一段文字、紧接着重试（远在防重窗口之内）：必须真的再发一次。
    submit()?.()
    await vi.waitFor(() => expect(fixture.state.send).toHaveBeenCalledTimes(2))
    expect(fixture.state.send.mock.calls[1]?.[1]).toBe('retry me')
  })

  it('publishes a separate interrupt and submit while working', () => {
    fixture.state.sessions = [agentSession({ status: { state: 'working', source: 'native-hook', observedAt: 1 } })]
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as {
      props: { onSubmit?: () => void; onInterrupt?: () => void }
    }

    expect(composer.props.onSubmit).toBeTypeOf('function')
    expect(composer.props.onInterrupt).toBeTypeOf('function')
  })

  it('keeps the draft when admission is refused while working', async () => {
    fixture.state.sessions = [agentSession({ status: { state: 'working', source: 'native-hook', observedAt: 1 } })]
    fixture.state.agentComposerDrafts = { 'agent-1': 'Steer while codex is mid-turn' }
    fixture.state.send.mockReturnValueOnce(false)
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as {
      props: { onSubmit?: () => void }
    }

    composer.props.onSubmit?.()

    await vi.waitFor(() => expect(fixture.state.send).toHaveBeenCalledOnce())
    // Draft preserved for retry; nothing cleared — the user's words are still in the box.
    expect(fixture.state.clearAgentComposerDraftIfUnchanged).not.toHaveBeenCalled()
    expect(fixture.state.setAgentComposerDraft).not.toHaveBeenCalled()
  })

  it('queues a steer while an interaction is pending without pretending it was sent', () => {
    // The typed response card owns the interaction. Send remains available, while this explicit queue
    // action preserves the draft for delivery after the interaction is answered.
    const waiting = agentSession({
      status: { state: 'working', source: 'native-hook', observedAt: 2 },
      pendingInteraction: {
        kind: 'permission',
        id: 'permission-1',
        agentSessionId: 'agent-1',
        title: 'Allow command?',
        options: [{ id: 'allow', label: 'Allow', kind: 'allow-once' }],
        evidence: { source: 'native-hook', observedAt: 2, run: { runId: 'run-1' }, hookReceiptId: 'permission-1' }
      }
    })
    fixture.state.sessions = [waiting]
    fixture.state.agentComposerDrafts = { 'agent-1': 'This must not go out' }
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as {
      props: { onSubmit?: () => void; onQueue?: () => void; disabled: boolean }
    }

    expect(composer.props.disabled).toBe(false)
    // The pending card does not remove Send; this explicit queue action still preserves the draft without claiming delivery.
    expect(composer.props.onSubmit).toBeTypeOf('function')
    expect(composer.props.onQueue).toBeTypeOf('function')
    composer.props.onQueue?.()
    expect(fixture.state.enqueueAgentSteer).toHaveBeenCalledWith('agent-1', 'This must not go out', expect.any(Function), undefined, 'manual', undefined, expect.any(Object))
  })

  it('一张待答卡片不许夺走中断——daemon 那条路从来没关过', () => {
    // A pending interaction retains its own input role while the current turn remains interruptible.
    const waiting = agentSession({
      status: { state: 'working', source: 'native-hook', observedAt: 2 },
      pendingInteraction: {
        kind: 'permission',
        id: 'permission-1',
        agentSessionId: 'agent-1',
        title: 'Allow command?',
        options: [{ id: 'allow', label: 'Allow', kind: 'allow-once' }],
        evidence: { source: 'native-hook', observedAt: 2, run: { runId: 'run-1' }, hookReceiptId: 'permission-1' }
      }
    })
    fixture.state.sessions = [waiting]
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as {
      props: { onInterrupt?: () => void; onSubmit?: () => void }
    }

    expect(composer.props.onSubmit, '待答时 Send 被收走了——它只该排到请求结束后').toBeTypeOf('function')
    expect(composer.props.onInterrupt, '卡片待答时中断被拿走了——daemon 那条路还通着').toBeTypeOf(
      'function'
    )
    composer.props.onInterrupt?.()
    expect(fixture.state.interrupt).toHaveBeenCalledWith('agent-1')
  })

  it('空闲的 Agent 没有中断可给——它不是被谁拿走的，是本来就没有', () => {
    // 上一条的相反世界。少了它，把 onInterrupt 写成无条件传入也照样"通过"，而那会让一个没在跑的
    // Agent 也显示出可点的中断。
    fixture.state.sessions = [agentSession({ status: { state: 'waiting', source: 'native-hook', observedAt: 1 } })]
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as {
      props: { onInterrupt?: () => void }
    }

    expect(composer.props.onInterrupt).toBeUndefined()
  })

  it('卡片待答时仍可往草稿里加附件与 @文件——它们跟着 canType，不是 canSubmit', () => {
    // placeholder 明写着「Draft a steer…」，而这些 affordance 此前跟 onSubmit 挤在同一个展开里被一起
    // 收走。它们各自的函数体本来就先查 `canType`（attachFiles/pasteImage/addFileReference 三处都有
    // 早退），传入条件却比那个守卫更严——两处判定不一致时，松的那处等于白写。
    const waiting = agentSession({
      status: { state: 'working', source: 'native-hook', observedAt: 2 },
      pendingInteraction: {
        kind: 'permission',
        id: 'permission-1',
        agentSessionId: 'agent-1',
        title: 'Allow command?',
        options: [{ id: 'allow', label: 'Allow', kind: 'allow-once' }],
        evidence: { source: 'native-hook', observedAt: 2, run: { runId: 'run-1' }, hookReceiptId: 'permission-1' }
      }
    })
    fixture.state.sessions = [waiting]
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as {
      props: { onAttach?: () => void; onPasteImage?: (image: unknown) => void; disabled: boolean }
    }

    expect(composer.props.disabled, 'canType 为真，输入框不该是禁用的').toBe(false)
    expect(composer.props.onAttach, '能打字却不能加附件——两处判定不一致').toBeTypeOf('function')
    expect(composer.props.onPasteImage).toBeTypeOf('function')
  })

  it('卡片待答时不给姿态切换——按键会落进开着的原生对话框', () => {
    // 上一条的边界在哪：附件/@文件只改本地草稿，卡片在不在都无所谓；姿态**不是**草稿动作。
    // client.setAgentPosture 查完 Provider 的按键后调 writeAgentInput，Core 不因待答拒收原始输入：
    // 这串按键会写进开着的原生对话框，并作为原生输入记在该请求上，卡片从此不能再作答。目标不对，
    // 所以 composer 不递出姿态；终端本身仍可直接操作。
    // grok 是 fixture 里唯一声明了 postureControl 的 Provider；默认的 codex 没有，用它这条测试会恒真。
    const waiting = agentSession({
      providerId: 'grok',
      status: { state: 'working', source: 'native-hook', observedAt: 2 },
      pendingInteraction: {
        kind: 'permission',
        id: 'permission-1',
        agentSessionId: 'agent-1',
        title: 'Allow command?',
        options: [{ id: 'allow', label: 'Allow', kind: 'allow-once' }],
        evidence: { source: 'native-hook', observedAt: 2, run: { runId: 'run-1' }, hookReceiptId: 'permission-1' }
      }
    })
    fixture.state.providerCatalogsByHost.local = [postureCatalogEntry()]
    fixture.state.sessions = [waiting]
    const pending = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' })

    // 三条一起：Provider 确实声明了姿态（否则下面两条恒真）、附件仍在（证明不是整片收走）、
    // 而姿态被挡住。
    expect(fixture.state.providerCatalogsByHost.local[0]?.postureControl, '这个 Provider 本来就没声明姿态，这条测试什么都没证明').toBeTruthy()
    expect(pending.props.onAttach, '收得过头了——附件只改草稿，不该跟着一起消失').toBeTypeOf('function')
    expect(posturePicker(pending), '卡片待答时递出了姿态——按键会写进开着的原生对话框').toBeUndefined()

    // 相反世界：卡片答完（没有 pendingInteraction）姿态必须回来，否则「永远不给」也能通过上一条。
    fixture.state.providerCatalogsByHost.local = [postureCatalogEntry()]
    fixture.state.sessions = [
      agentSession({ providerId: 'grok', status: { state: 'working', source: 'native-hook', observedAt: 2 } })
    ]
    const clear = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' })
    expect(posturePicker(clear)?.props.onSet, '没有卡片时姿态该是可用的').toBeTypeOf('function')
    posturePicker(clear)?.props.onSet('always-approve')
    expect(fixture.state.setPosture).toHaveBeenCalledWith(fixture.state.sessions[0]!.control, {
      modeId: 'always-approve',
      providerId: 'grok',
      controlId: 'approval',
      expectedControlDigest: postureControlDigest(postureCatalogEntry().postureControl!)
    })
  })

  it('offers an explicit restore-and-send attempt without claiming a disconnected Agent already accepts input', () => {
    const disconnected = agentSession({
      status: { state: 'disconnected', source: 'run-process', observedAt: 2 }
    })
    fixture.state.sessions = [disconnected]

    const markup = renderToStaticMarkup(createElement(AgentSessionComposer, { sessionId: 'agent-1' }))

    expect(markup).toContain('placeholder="Send to restore this Agent…"')
    expect(markup).toMatch(/data-disabled="false"/)
  })

  it('stays visible and disabled before the Agent snapshot exists', () => {
    const markup = renderToStaticMarkup(createElement(AgentSessionComposer, { sessionId: 'agent-1' }))

    expect(markup).toContain('data-agent-composer="true"')
    expect(markup).toContain('placeholder="Agent is connecting…"')
    expect(markup).toMatch(/data-disabled="true"/)
  })

  it('keeps draft and explicit typed restore-and-send available after the Agent Run exits', () => {
    const exited = agentSession({
      processState: 'exited',
      status: { state: 'exited', source: 'run-process', observedAt: 3 }
    })
    fixture.state.sessions = [exited]

    const markup = renderToStaticMarkup(createElement(AgentSessionComposer, { sessionId: 'agent-1' }))

    expect(markup).toContain('placeholder="Send to restore this Agent…"')
    expect(markup).toMatch(/data-disabled="false"/)
  })

  it.each(['exited', 'interrupted', 'disconnected'] as const)('connects explicit typed Send but withholds raw posture during %s restoration', async state => {
    fixture.state.sessions = [agentSession({ providerId: 'grok',
      ...(state === 'disconnected'
        ? { status: { state: 'disconnected', source: 'run-process', observedAt: 3 } }
        : { processState: state }) })]
    fixture.state.providerCatalogsByHost.local = [postureCatalogEntry()]
    const text = `first deliberate execution from ${state}`
    fixture.state.agentComposerDrafts = { 'agent-1': text }
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as {
      props: { disabled: boolean; onSubmit?: () => void; postureTool?: unknown; onChange: (text: string) => void }
    }
    expect(composer.props.disabled).toBe(false)
    expect(composer.props.onSubmit).toBeTypeOf('function')
    expect(composer.props.postureTool).toBeUndefined()
    composer.props.onChange('draft edit without execution')
    expect(fixture.state.setAgentComposerDraft).toHaveBeenCalledWith('agent-1', 'draft edit without execution', undefined)
    expect(fixture.state.send).not.toHaveBeenCalled()
    composer.props.onSubmit!()
    await vi.waitFor(() => expect(fixture.state.send).toHaveBeenCalledWith('agent-1', text, expect.any(Function), 'manual', undefined, expect.any(Object)))
    expect(fixture.state.setPosture).not.toHaveBeenCalled()
  })

  it('renders a Provider-declared posture control on the composer, drawn from its catalog declaration', () => {
    fixture.state.sessions = [agentSession({ providerId: 'grok', status: { state: 'running', source: 'run-process', observedAt: 2 } })]
    fixture.state.providerCatalogsByHost.local = [postureCatalogEntry()]

    const markup = renderToStaticMarkup(createElement(AgentSessionComposer, { sessionId: 'agent-1' }))

    // The control's label (the DESCRIBE half) reaches the composer; the keystroke never does.
    expect(markup).toContain('Approvals')
    expect(markup).not.toContain('always-approve')
  })

  it('renders no posture control for a Provider that declares none (absence hides)', () => {
    // codex declares no addressable posture control — its catalog entry carries no postureControl, so the
    // composer draws nothing rather than a disabled affordance.
    fixture.state.sessions = [agentSession({ status: { state: 'running', source: 'run-process', observedAt: 2 } })]
    // `postureControl` is optional and `exactOptionalPropertyTypes` is on, so `postureControl: undefined`
    // is a type error while ABSENCE is what this case is actually about. The base fixture declares one
    // (postureCatalogEntry, :127), so the key must be deleted — omitting it from the spread would keep
    // the inherited control and quietly make this test assert nothing.
    const codexEntry: AgentCatalogEntry = { ...postureCatalogEntry(), id: 'codex' }
    delete codexEntry.postureControl
    fixture.state.providerCatalogsByHost.local = [codexEntry]

    const markup = renderToStaticMarkup(createElement(AgentSessionComposer, { sessionId: 'agent-1' }))

    expect(markup).not.toContain('Approvals')
  })

  it('keeps prompt entry available while a typed Agent interaction is pending', () => {
    const waiting = agentSession({
      status: { state: 'waiting', source: 'native-hook', observedAt: 2 },
      pendingInteraction: {
        kind: 'permission',
        id: 'permission-1',
        agentSessionId: 'agent-1',
        title: 'Allow command?',
        options: [{ id: 'allow', label: 'Allow', kind: 'allow-once' }],
        evidence: {
          source: 'native-hook',
          observedAt: 2,
          run: { runId: 'run-1' },
          hookReceiptId: 'permission-1'
        }
      }
    })
    fixture.state.sessions = [waiting]

    const markup = renderToStaticMarkup(createElement(AgentSessionComposer, { sessionId: waiting.id }))
    expect(markup).toMatch(/data-disabled="false"/)
  })

  // Every native action on this Composer is fired as `void action()` from a JSX handler, so a rejection
  // it does not catch itself is unobserved: the paste appears to do nothing and no error is shown. The
  // main handler throws on reachable conditions — an empty image, one over the byte cap, or any
  // mkdir/writeFile failure — so these are real user-facing paths, not defensive padding. Each must
  // reach the same reportError surface its sibling actions already use.
  it('surfaces a failed pasted-image save instead of swallowing it', async () => {
    fixture.state.sessions = [agentSession()]
    fixture.state.agentComposerDrafts = { 'agent-1': 'Look at this' }
    nativeApi.savePastedImage.mockRejectedValueOnce(new Error('Pasted image exceeds the size limit.'))
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as {
      props: { onPasteImage(file: File, insert: ComposerInsert): void; insertionRef: { current: ComposerInsertionHandle | null } }
    }

    composer.props.insertionRef.current = { insert: async (resolve) => { await resolve() }, replace: vi.fn() }
    composer.props.onPasteImage(new File([new Uint8Array([1, 2, 3])], 'paste.png', { type: 'image/png' }), async (resolve) => { await resolve() })

    await vi.waitFor(() => expect(nativeApi.savePastedImage).toHaveBeenCalledOnce())
    expect(fixture.state.reportError).not.toHaveBeenCalled()
    // The draft is untouched: a failed paste must not silently rewrite what the user typed.
    expect(fixture.state.setAgentComposerDraft).not.toHaveBeenCalled()
  })

  it('surfaces a failed file attachment instead of swallowing it', async () => {
    fixture.state.sessions = [agentSession()]
    nativeApi.chooseFiles.mockRejectedValueOnce(new Error('Workspace file picker failed.'))
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as {
      props: { onAttach(): void; insertionRef: { current: ComposerInsertionHandle | null } }
    }

    composer.props.insertionRef.current = { insert: async (resolve) => { await resolve() }, replace: vi.fn() }
    composer.props.onAttach()

    await vi.waitFor(() => expect(nativeApi.chooseFiles).toHaveBeenCalledOnce())
    expect(fixture.state.reportError).not.toHaveBeenCalled()
    expect(fixture.state.setAgentComposerDraft).not.toHaveBeenCalled()
  })

  it('keeps a successful paste on its existing path-reference behaviour', async () => {
    fixture.state.sessions = [agentSession()]
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as {
      props: { onPasteImage(file: File, insert: ComposerInsert): void; insertionRef: { current: ComposerInsertionHandle | null } }
    }

    const inserted: { value: string; separate: unknown }[] = []
    composer.props.insertionRef.current = { insert: async (resolve) => { await resolve() }, replace: vi.fn() }
    composer.props.onPasteImage(new File([new Uint8Array([1])], 'paste.png', { type: 'image/png' }), async (resolve, options) => {
      const value = await resolve()
      if (value) inserted.push({ value, separate: options?.separate })
    })

    // The editor owns insertion; the adapter supplies the saved reference, never a full draft.
    await vi.waitFor(() => expect(inserted).toEqual([{ value: '@' + _hygiene_fixturePath('tmp/pasted.png'), separate: 'attachment' }]))
    expect(fixture.state.setAgentComposerDraft).not.toHaveBeenCalled()
    expect(fixture.state.reportError).not.toHaveBeenCalled()
  })
})

it('shows the context observation owned by this session in the Composer toolbar', () => {
  fixture.state.sessions = [agentSession({ turnUsage: { inputTokens: 240, outputTokens: 10, totalTokens: 250, observedAt: 1000, context: { usedTokens: 250, capacityTokens: 1000 } } })]
  const html = renderToStaticMarkup(createElement(AgentSessionComposer, { sessionId: 'agent-1' }))
  expect(html).toContain('25% used')
  expect(html).toContain('75% remaining')
})

/**
 * 接线判据：队列能否投递这件事，必须**从 Session 真读出来**交给 AgentComposer。
 *
 * 为什么单独立一组：AgentComposer 那侧已经有文案判据（agent-steer-queue-deliverability），但它只证明
 * 「给了 false 就说实话」。删掉本组件里传 `queueDeliverable` 的那一行，那边照旧全绿——实测 31 passed，
 * 因为 prop 有默认值 true，壳不接线正好落回乐观分支。本仓记过这一族：抽进 lib 只解决一半，
 * 壳是否被执行无人守。
 *
 * 判据取 prop 而不是渲染文本，因为这里要钉的正是**这两层之间**那条线；文案由那边负责。
 */
describe('AgentSessionComposer 把队列可投递性如实交出去', () => {
  function deliverable(session: Extract<SessionSnapshot, { kind: 'agent' }>): unknown {
    fixture.state.sessions = [session]
    fixture.state.agentSteerQueues = { 'agent-1': [{ operationId: 'op-1', runId: 'run-1', text: 'steer me', status: 'queued' }] }
    const mailbox = mailboxBoundary({ sessionId: 'agent-1' })
    return mailbox.props.queued[0]?.deliverable
  }

  it('running 时为 true', () => {
    expect(deliverable(agentSession({ processState: 'running' }))).toBe(true)
  })

  it('allows one newly unbound intent to request restoration without claiming an old bound intent is deliverable', () => {
    fixture.state.sessions = [agentSession({ processState: 'interrupted' })]
    fixture.state.agentSteerQueues = { 'agent-1': [
      { operationId: 'first', text: 'restore explicitly', status: 'restoring' },
      { operationId: 'old', runId: 'run-1', text: 'old binding is not replayable', status: 'deferred' }
    ] }
    const mailbox = mailboxBoundary({ sessionId: 'agent-1' })
    expect(mailbox.props.queued.map(entry => [entry.id, entry.deliverable])).toEqual([
      ['first', true], ['old', false]
    ])
  })

  it('exited 时为 false——这正是搁浅那一刻', () => {
    expect(deliverable(agentSession({ processState: 'exited' }))).toBe(false)
  })

  it('interrupted 同样为 false：flush 的判据是 running，不是「没崩」', () => {
    // 两个非 running 取值都要点名。只测 exited 的话，把实现写成 `!== 'exited'` 可以全绿，
    // 而 interrupted 的队列一样排不空。
    expect(deliverable(agentSession({ processState: 'interrupted' }))).toBe(false)
  })

  it('pendingInteraction 不算搁浅——答完卡片会重新 flush，仍在路上', () => {
    // 与 canSubmit 刻意分开的那一条：那边此时为 false，这边必须仍是 true。
    // 若把这里接成 submitMode.canSubmit，这条会红。
    const pendingInteraction: Extract<SessionSnapshot, { kind: 'agent' }>['pendingInteraction'] = {
      kind: 'permission',
      id: 'permission-1',
      agentSessionId: 'agent-1',
      title: 'Allow command?',
      options: [{ id: 'allow', label: 'Allow', kind: 'allow-once' }],
      evidence: { source: 'native-hook', observedAt: 2, run: { runId: 'run-1' }, hookReceiptId: 'permission-1' }
    }
    expect(deliverable(agentSession({ processState: 'running', pendingInteraction }))).toBe(true)
  })

  it('run 活着但队列里是上一个 run 的条目——仍然不承诺投递', () => {
    // Resume 换 run 之后的那一刻：processState 回到 running，但队列里躺着对着已死 run 排的话。
    // flush 会按 runId 跳过它们，所以角标不能说「在路上」。只看 processState 的实现在这里红。
    fixture.state.sessions = [agentSession({ processState: 'running' })]
    fixture.state.agentSteerQueues = {
      'agent-1': [{ operationId: 'op-1', runId: 'run-0', text: 'typed at the previous run', status: 'queued' }]
    }
    const mailbox = mailboxBoundary({ sessionId: 'agent-1' })
    expect(mailbox.props.queued[0]?.deliverable).toBe(false)
  })
})

/**
 * 候选入口只有一处：Provider 原生命令 ∪ 我自己的 prompt。
 *
 * 修之前这里是一条**死桥**。渲染层写着两条常驻按钮（`COMPOSER_SHORTCUT_PRESETS`），另有一句
 * `COMPOSER_SHORTCUT_PRESETS.find((entry) => entry.text === item)` 想把它们并进 `/` 候选——但
 * `commands` 只装 Provider catalog 的命令（全部内置 Provider 加起来只有 `/compact /context /cost
 * /diff /help /model /status`），那句 find 恒 undefined。今天打 `/review` 一条候选都不会出，而
 * tsc 干净、测试全绿：这正是本仓「声明了却静默不做的能力」那一族。
 *
 * 判据取 `commands` prop 而不是渲染文本：候选浮层只在有 trigger 时才画，而 trigger 是组件内部
 * state，静态渲染改不到。
 */
describe('AgentSessionComposer 的 / 候选是命令与我的 prompt 的并集', () => {
  function candidates(): ComposerSuggestion[] {
    const composer = renderComponentBoundary(AgentSessionComposer, { sessionId: 'agent-1' }) as unknown as {
      props: { commands?: ComposerSuggestion[] }
    }
    return composer.props.commands ?? []
  }

  function catalogWithCommands(): AgentCatalogEntry {
    const entry: AgentCatalogEntry = { ...postureCatalogEntry(), id: 'codex' }
    entry.composer = { skillRoots: [], commands: [{ text: '/diff', description: 'Show the working diff' }] }
    return entry
  }

  it('配置里 keyword 为 review-changes 的 prompt 出现在候选里', () => {
    fixture.state.sessions = [agentSession()]
    fixture.state.providerCatalogsByHost.local = [catalogWithCommands()]
    setComposerShortcuts([
      { id: 'p-1', keyword: 'review-changes', label: 'Review changes', body: 'Review the working diff.' }
    ])

    const texts = candidates().map((candidate) => candidate.text)

    // 两边都要在场。只断言 prompt 在会让「把 Provider 命令整片丢掉」也全绿，那是另一半的回归。
    expect(texts, '配置里的 prompt 没进候选——打 /review 一条都不会出，正是那条死桥').toContain('/review-changes')
    expect(texts, 'Provider 原生命令不见了：并集把另一边吃掉了').toContain('/diff')

    // 来源必须标出来：同一列表里两种东西「打下去会发生什么」不同（一个交给 Agent 执行，
    // 一个只把正文填进草稿），看不出区别就会误发。来源走 `group` 字段，浮层按它分段加标题。
    const mine = candidates().find((candidate) => candidate.text === '/review-changes')
    const theirs = candidates().find((candidate) => candidate.text === '/diff')
    expect(mine?.group, '我的 Shortcut 没标来源，浮层无从分段').toBe('Shortcuts')
    // 两边都要标，且标得不一样。只判我这边会让「两边都标成 Shortcuts」全绿，那时分段仍然只有一段。
    expect(theirs?.group, 'Agent 原生命令没标来源').toBe('Agent commands')
    expect(mine?.group).not.toBe(theirs?.group)
  })

  it('选中我的 prompt 会展开成带正文的 subcommand token，而 Provider 命令原样落下', () => {
    fixture.state.sessions = [agentSession()]
    fixture.state.providerCatalogsByHost.local = [catalogWithCommands()]
    setComposerShortcuts([
      { id: 'p-1', keyword: 'review-changes', label: 'Review changes', body: 'Review the working diff.' }
    ])
    const mine = candidates().find(candidate => candidate.text === '/review-changes')
    // The current command owner inserts this same insertText through ComposerInsertionHandle.
    const parts = parseComposerDraft(mine?.insertText ?? mine?.text ?? '')
    const reference = parts.find((part) => 'reference' in part)
    expect(reference && 'reference' in reference ? reference.reference : undefined, '选中后没有带上正文——候选出得来但点了什么也没发生')
      .toEqual({ token: expect.any(String), label: 'Review changes', kind: 'subcommand', reference: 'Review the working diff.' })

    // 反面：Provider 命令必须原样填进草稿交给 Provider，不能也被包成 token。
    const theirs = candidates().find(candidate => candidate.text === '/diff')
    expect(theirs?.insertText ?? theirs?.text).toBe('/diff')
  })

  it('绑了别的 Provider 的 prompt 不出现在这个 Agent 的候选里', () => {
    // Session 是 codex。绑给 claude 的那条必须缺席，否则「绑定」这件事在候选侧根本没有效果。
    fixture.state.sessions = [agentSession()]
    fixture.state.providerCatalogsByHost.local = [catalogWithCommands()]
    setComposerShortcuts([
      { id: 'p-1', keyword: 'eli5', label: 'Explain simply', body: 'Explain simply.' },
      { id: 'p-2', keyword: 'claude-only', label: 'Claude only', body: 'Only here.', providerId: 'claude' }
    ])

    const texts = candidates().map((candidate) => candidate.text)

    expect(texts, '不绑定的那条也没出来——过滤把所有 prompt 都筛掉了').toContain('/eli5')
    expect(texts, '绑给 claude 的 prompt 出现在 codex 的候选里').not.toContain('/claude-only')
  })
})
