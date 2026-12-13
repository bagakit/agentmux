const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
import { ServiceWindowNotice } from '../src/renderer/src/components/ServiceWindowNotice'
import { TerminalServiceNotices } from '../src/renderer/src/components/TerminalServiceNotices'
import { GlobalSystemNotices } from '../src/renderer/src/components/GlobalSystemNotices'
import { AgentLifecycleFeedback } from '../src/renderer/src/components/AgentLifecycleFeedback'
import { agentLifecycleFailureNotice } from '../src/renderer/src/lib/agent-lifecycle-feedback'
import { useAppStore } from '../src/renderer/src/store'
import type { ContinuousProgressLoop } from '@agentmux/core'
import { api } from '../src/renderer/src/lib/api'
import { composerSession } from './helpers/composer-dom-fixture'
import { composerConfig } from './helpers/composer-dom-fixture'
import { AutomationEntry } from '../src/renderer/src/components/automation/AutomationEntry'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import type { RenderableServiceNotice } from '../src/renderer/src/lib/service-window-notice'
import { toggleNotificationCenter, toggleNotificationDetails } from './helpers/notification-center'

let container: HTMLDivElement, root: Root
const initial = useAppStore.getState()
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div'); document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); useAppStore.setState(initial, true); vi.restoreAllMocks() })

const notice: RenderableServiceNotice = { kind: 'process-degraded', notice: {
  step: 'Confirming replay geometry did not complete',
  mode: 'The terminal remains available. Retained output layout cannot be confirmed because its original size is unknown.',
  restore: 'Resize this pane to retry the current screen; historical layout cannot be reconstructed. FINAL RESTORATION FACT.'
} }
const summary = { step: 'Replay layout unconfirmed', mode: 'Terminal usable; retained layout is unknown.', restore: 'Resize to retry; historical layout remains unconfirmed.' }
const progressTrigger = () => container.querySelector<HTMLButtonElement>('.agent-automation-entry')!
const windowBody = () => document.querySelector<HTMLElement>('.automation-window')!
const progressStatus = () => windowBody().querySelector('.automation-window__status')?.textContent
async function renderProgress(session = composerSession(), disabled = false) {
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  useAppStore.setState({ config: composerConfig, sessions: [session] })
  await act(async () => root.render(<><AutomationEntry session={session} /><AgentSessionComposer sessionId={session.id} disabled={disabled} /></>))
}
async function openProgress() {
  await act(async () => {
    progressTrigger().click()
    await import('../src/renderer/src/components/automation/AutomationWindow')
  })
}
async function newProgress() {
  await act(async () => windowBody().querySelector<HTMLButtonElement>('.calendar-schedules__heading button')!.click())
  await act(async () => windowBody().querySelector<HTMLInputElement>('input[value="progress"]')!.click())
}
async function toggleOverview() {
  await act(async () => windowBody().querySelector<HTMLButtonElement>('.automation-window__target > header .automation-button')!.click())
  await act(async () => windowBody().querySelector<HTMLButtonElement>('[aria-label="Back to session"]')!.click())
}

it('mounts persistent truthful three-fact summary and explicit complete details without taking existing input focus', async () => {
  const input = document.createElement('textarea'); document.body.append(input); input.focus()
  try {
    await act(async () => root.render(<ServiceWindowNotice {...{ notice, summary }} />))
    const body = container.querySelector('.surface-state__heading')!
    expect(body.textContent).toContain(summary.step)
    expect(body.textContent).toContain(summary.mode)
    expect(body.textContent).toContain(summary.restore)
    const details = container.querySelector<HTMLDetailsElement>('.surface-state__details')
    expect(details).not.toBeNull()
    expect(details!.open).toBe(false)
    expect(details!.textContent).toContain(notice.notice.step)
    expect(details!.textContent).toContain(notice.notice.mode)
    expect(details!.textContent).toContain('FINAL RESTORATION FACT.')
    expect(details!.querySelector('[tabindex="0"]')).not.toBeNull()
    expect(document.activeElement).toBe(input)
    details!.open = true; details!.open = false
    expect(body.textContent).toContain(summary.mode)
    expect(container.querySelector('[role="status"]')!.getAttribute('aria-live')).toBe('polite')
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(container.querySelectorAll('button')).toHaveLength(0)
  } finally { input.remove() }
})

it('a rejected mounted progress list remains unconfirmed in the session window, with complete cause and manual input kept', async () => {
  vi.spyOn(api.continuousProgress, 'list').mockRejectedValue(new Error('Original list cause FINAL CAUSE'))
  await renderProgress()
  expect(api.continuousProgress.list).not.toHaveBeenCalled()
  await openProgress()
  await vi.waitFor(() => expect(windowBody().textContent).toContain('FINAL CAUSE'))
  expect(container.querySelector('.composer__mailbox')!.getAttribute('aria-label')).not.toContain('Automation')
  expect(progressStatus()).toBe('Status unknown')
  expect(windowBody().textContent).toContain('Manual input follows terminal readiness')
  await act(async () => root.unmount())
  const reads = vi.mocked(api.continuousProgress.list).mock.calls.length
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  expect(api.continuousProgress.list).toHaveBeenCalledTimes(reads)
})

it('keeps each original Terminal capability distinct, unknown honest and complete causes reachable, without inventing recovery buttons', async () => {
  const unknown: RenderableServiceNotice = { kind: 'indeterminate', notice: {
    step: 'Original size failure', mode: 'We cannot confirm whether the Agent itself is affected.', restore: 'Original resize path FINAL UNKNOWN ACTION'
  } }
  await act(async () => root.render(<TerminalServiceNotices scope="terminal:quality:run" reveal={notice} replayGeometry={unknown}
    viewportSync={notice} continuation={notice} />))
  const notices = [...container.querySelectorAll('.service-window')]
  expect(notices).toHaveLength(4)
  expect(notices.map(n => n.querySelector('.surface-state__title')!.textContent)).toEqual([
    notice.notice.step, unknown.notice.step, notice.notice.step, notice.notice.step
  ])
  expect(notices[1]!.querySelector('.service-window__mode')!.textContent).toBe(unknown.notice.mode)
  expect(notices[1]!.querySelector('.service-window__restore')!.textContent).toContain('FINAL UNKNOWN ACTION')
  expect(notices.map(n => n.getAttribute('role'))).toEqual(['status', 'status', 'status', 'status'])
  expect(container.querySelectorAll('.service-disclosure__trigger')).toHaveLength(1)
  expect(container.querySelectorAll('.service-disclosure__close')).toHaveLength(2)
  expect(container.querySelectorAll('.surface-state__details')).toHaveLength(0)
  await act(async () => container.querySelector<HTMLButtonElement>('.service-disclosure > .service-disclosure__close')!.click())
  expect(container.querySelector('.service-disclosure__summary')).toBeNull()
  expect(container.querySelector('.service-disclosure__trigger')).not.toBeNull()
  expect(container.querySelectorAll('.service-window')).toHaveLength(4)
})

it('allocates no notice track when all existing facts are healthy', async () => {
  await act(async () => root.render(<TerminalServiceNotices scope="terminal:quality:run" reveal={null} replayGeometry={null} viewportSync={null} continuation={null} />))
  expect(container.innerHTML).toBe('')
})

it('keeps the real Progress form mounted through switching between the session and all automations, without another observer or action', async () => {
  const list = vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  const action = vi.spyOn(api.continuousProgress, 'action')
  await renderProgress()
  expect(container.querySelectorAll('.agent-automation-entry')).toHaveLength(1)
  expect(list).not.toHaveBeenCalled()
  expect(container.querySelectorAll('.composer__mailbox')).toHaveLength(1)
  expect(container.querySelector('.composer > .continuous-progress-control')).toBeNull()
  await openProgress()
  await newProgress()
  const form = windowBody().querySelector<HTMLFormElement>('form[aria-label="Continuous progress setup"]')!
  expect(form).not.toBeNull()
  const textarea = form.querySelector<HTMLTextAreaElement>('textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Kept continuation draft')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await toggleOverview()
  expect(windowBody().querySelector('form[aria-label="Continuous progress setup"]')).toBe(form)
  expect(textarea.value).toBe('Kept continuation draft')
  expect(list).toHaveBeenCalledTimes(2)
  expect(action).not.toHaveBeenCalled()
})

it('global and lifecycle consumers retain their complete three facts, polite ARIA and only their own recovery actions', async () => {
  const session = composerSession()
  const failure = { step: 'resume' as const, subject: session.control, lastProcessState: 'running' as const }
  useAppStore.setState({ sessions: [], loading: false, environmentWarning: 'Original shell cause', runtimeOwnershipWarnings: [],
    displacedAgentSessionIds: [], error: null, errorNoticeContext: undefined })
  await act(async () => root.render(<GlobalSystemNotices />))
  await toggleNotificationCenter(container, 'open')
  const global = container.querySelector<HTMLElement>('.notification-item[data-notice-id="shell"]')!
  await toggleNotificationDetails(global)
  expect(global.querySelector('.notification-item__title')!.textContent).toBe('Local shell environment is incomplete')
  expect(global.querySelector('.notification-item__original > p')!.textContent).toBe([
    'Local shell environment is incomplete', 'Original shell cause',
    'Check your shell startup scripts, then restart AgentMux and create a new Agent or terminal. Existing processes keep their original environment.'
  ].join('\n'))
  expect(global.getAttribute('aria-live')).toBe('polite')
  expect(container.querySelector('.notification-item__action')).toBeNull()
  await act(async () => useAppStore.getState().reportError('Original lifecycle cause', { kind: 'indeterminate', lifecycle: failure }))
  const retry = vi.fn()
  await act(async () => root.render(<AgentLifecycleFeedback owner={{ subject: session.control }} retry={retry} />))
  const expected = agentLifecycleFailureNotice(failure, 'Original lifecycle cause')
  const local = container.querySelector('.service-window')!
  expect(local.querySelector('.surface-state__title')!.textContent).toBe(expected.notice.step)
  expect(local.querySelector('.service-window__mode')!.textContent).toContain('current availability is not confirmed')
  expect(local.querySelector('.service-window__mode')!.textContent).toContain('last observed running')
  const original = local.querySelector('.surface-state__heading')!
  expect(original.textContent).toContain(expected.notice.step)
  expect(original.textContent).toContain(expected.notice.mode)
  expect(original.textContent).toContain(expected.notice.restore)
  expect(local.getAttribute('aria-live')).toBe('polite')
  expect(local.querySelectorAll('button')).toHaveLength(0)
  const retryButton = [...container.querySelectorAll('button')].find(b => b.textContent === 'Retry Resume')!
  await act(async () => retryButton.click())
  expect(retry).toHaveBeenCalledTimes(1)
})

const loop: ContinuousProgressLoop = { loopId: 'owned-loop', hostId: 'local', agentSessionId: 'agent-1', providerId: 'codex',
  workspacePath: _hygiene_fixturePath("repo"), intervalMs: 60_000, prompt: 'Continue the original task', nextCheckAt: 60_000, status: 'active' }

it('a rejected mounted progress action remains visible on return, preserves complete cause and keeps the exact target', async () => {
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [loop] })
  const action = vi.spyOn(api.continuousProgress, 'action').mockRejectedValue(new Error('Original action cause FINAL ACTION CAUSE'))
  await renderProgress()
  await openProgress()
  await vi.waitFor(() => expect(windowBody().querySelector('[aria-label="Pause continuous progress"]')).not.toBeNull())
  await act(async () => windowBody().querySelector<HTMLButtonElement>('[aria-label="Pause continuous progress"]')!.click())
  await vi.waitFor(() => expect(action).toHaveBeenCalledOnce())
  await toggleOverview()
  expect(progressStatus()).toBe('Status unknown')
  expect(windowBody().textContent).toContain('FINAL ACTION CAUSE')
  expect(action.mock.calls).toEqual([[{ hostId: 'local', agentSessionId: 'agent-1', providerId: 'codex', workspacePath: _hygiene_fixturePath("repo") }, 'owned-loop', 'pause', loop, expect.any(String)]])
  expect(windowBody().querySelectorAll('.continuous-progress-control')).toHaveLength(1)
})

it('current loop unknown outcome remains visible even without a rejected call, and disposal rejects unrelated or late list updates', async () => {
  const list = vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [
    { ...loop, lastOutcome: 'unknown', lastDecision: 'Original admission unknown' },
    { ...loop, agentSessionId: 'unrelated-agent', lastOutcome: 'sent', prompt: 'Unrelated active prompt' }
  ] })
  await renderProgress()
  await openProgress()
  await vi.waitFor(() => expect(progressStatus()).toBe('Status unknown'))
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  expect(list).toHaveBeenCalledTimes(2)
  expect(windowBody().textContent).not.toContain('Unrelated active prompt')
  expect(progressStatus()).toBe('Status unknown')
  await act(async () => root.unmount())
  const reads = vi.mocked(api.continuousProgress.list).mock.calls.length
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  expect(api.continuousProgress.list).toHaveBeenCalledTimes(reads)
})

it.each(['interrupted', 'attachment-pending'] as const)('the actual Session Composer host never declares input ready after a rejected list: %s', async state => {
  const session = composerSession()
  if (state === 'interrupted') { session.processState = 'interrupted'; session.status = { state: 'disconnected', source: 'run-process', observedAt: 1 } }
  useAppStore.setState({ config: composerConfig, sessions: [session], agentComposerDrafts: { 'agent-1': 'Preserved draft' } })
  vi.spyOn(api.continuousProgress, 'list').mockRejectedValue(new Error('Readiness unknown FINAL HOST CAUSE'))
  await renderProgress(session, state === 'attachment-pending')
  await openProgress()
  await vi.waitFor(() => expect(windowBody().textContent).toContain('FINAL HOST CAUSE'))
  // Interrupted hosts deliberately keep a writable restore draft; that is not proof of a ready Run.
  expect(container.querySelector('.tiptap')!.getAttribute('contenteditable')).toBe(state === 'attachment-pending' ? 'false' : 'true')
  if (state === 'interrupted') expect(container.querySelector('.tiptap')!.getAttribute('data-placeholder')).toContain('restore this Agent')
  expect(progressStatus()).toBe('Status unknown')
  expect(container.textContent).not.toMatch(/manual input remains available/i)
  expect(useAppStore.getState().agentComposerDrafts['agent-1']).toBe('Preserved draft')
})
