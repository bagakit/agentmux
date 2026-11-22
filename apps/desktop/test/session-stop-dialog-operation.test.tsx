// @vitest-environment happy-dom
import { act, useMemo } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentMuxError } from '@agentmux/core'
import { createWorkspaceLayout } from '@agentmux/layout'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { sessionStopReceipt } from './helpers/session-stop-receipt'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
vi.mock('../src/renderer/src/components/AgentAvatar', async importOriginal => ({ ...await importOriginal<typeof import('../src/renderer/src/components/AgentAvatar')>(), AgentAvatar: () => <span /> }))
import { FocusContextRow } from '../src/renderer/src/components/FocusContextRow'
import { restoredAgentOperations } from '../src/renderer/src/lib/agent-operation'
import { useSessionStop } from '../src/renderer/src/components/SessionStop'

const initial = useAppStore.getState(), target = composerSession('stop-op-target')
const tab = createWorkbenchTab('stop-op-tab', { kind: 'agent', regionId: 'stop-op-region', phase: 'attached', workspaceId: 'workspace', sessionId: target.id })
let root: Root, container: HTMLDivElement
function Scene() {
  const project = useMemo(createFocusProjectionSelector, [])
  const { contexts } = useAppStore(project)
  return <><input aria-label="Other Focus work" />{contexts.map(context => <FocusContextRow key={context.id} context={context} selected={false} onSelect={() => {}} />)}</>
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]:not(.agent-operation-feedback__popover)')
const button = (label: string) => document.querySelector<HTMLButtonElement>(`[role="dialog"] [data-confirm-label="${label}"]`)
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
const stop = () => vi.mocked(api.sessions.stop)
const sentIds = () => stop().mock.calls.map(call => call[1])
async function open(action = 'Stop Agent') {
  const origin = container.querySelector<HTMLButtonElement>(`button[data-session-id="${target.id}"]`)!
  await act(async () => { origin.focus(); origin.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 40 })) })
  await settle()
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(entry => entry.textContent === action)!
  await act(async () => item.click()); await settle()
  expect(dialog()?.textContent).toContain(action.replace('…', '') + '?')
}
const timeout = () => Object.assign(new Error('Closing this session had no response from the Runtime within 60s.'), { code: 'SESSION_STOP_TIMEOUT' })

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useAppStore.setState({ ...initial, config: composerConfig, sessions: [target], agentNames: { [target.id]: 'Stop target' }, timelines: {},
    tabs: { [tab.id]: tab }, layouts: { workspace: createWorkspaceLayout('stop-op-group', [tab.id]) }, activeWorkspaceId: 'workspace', mainSurface: 'agents',
    scratchTopicSnapshots: {}, error: null, agentFocus: { execution: { sessionId: target.id, history: [] }, pmo: { sessionId: null } } }, true)
  vi.spyOn(api.sessions, 'stop').mockImplementation(async (control, operationId) => control.kind === 'agent' ? sessionStopReceipt(control, operationId!) : undefined)
  vi.spyOn(api.sessions, 'refresh')
  vi.spyOn(api.sessions, 'inspectStop').mockImplementation(async (control) => ({ agentSessionId: control.agentSessionId, expectedRun: control.run, phase: 'stopping', canRetry: true, operationIdMatched: true, failure: { stage: 'runtime-stop', code: 'SESSION_STOP_TIMEOUT', message: 'The original Stop still needs confirmation.', observedAt: Date.now() }, observedAt: Date.now() }))
  container = document.createElement('div'); document.body.append(container)
  root = createRoot(container); await act(async () => root.render(<Scene />))
})
afterEach(async () => {
  await act(async () => root.unmount()); container.remove()
  document.getElementById('agentmux-window-overlay-host')?.remove()
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals()
  useAppStore.setState(initial, true)
})

const operationPanel = () => document.querySelector<HTMLElement>('.agent-operation-feedback__popover')
const feedbackButton = (label: string) => [...operationPanel()!.querySelectorAll<HTMLButtonElement>('.agent-operation-feedback__actions button')].find(item => item.textContent === label)!
async function openOperation() {
  const trigger = container.querySelector<HTMLButtonElement>('[data-operation-action="details"]')!
  await act(async () => { trigger.focus(); trigger.click() }); await settle()
  return trigger
}
const operation = (operationId: string) => Object.values(useAppStore.getState().agentOperations).find(item => item.operationId === operationId)

it('the confirmation closes immediately and unknown Stop is checked without replay before explicit same-operation continuation', async () => {
  stop().mockRejectedValueOnce(timeout())
  await open()
  await act(async () => button('Stop Agent')!.click()); await settle()
  expect(stop()).toHaveBeenCalledTimes(1)
  const [control, operationId] = stop().mock.calls[0]!
  expect(control).toEqual(target.control)
  expect(operationId).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
  expect(dialog()).toBeNull()
  expect(container.textContent).toContain('停止未确认')
  expect(operation(operationId!)?.phase).toBe('unconfirmed')
  expect(useAppStore.getState().errorNoticeContext?.summary).toContain(operationId)
  const trigger = await openOperation()
  expect(container.contains(operationPanel())).toBe(false)
  await act(async () => operationPanel()!.querySelector<HTMLButtonElement>('[aria-label="关闭操作详情"]')!.click()); await settle()
  expect(operationPanel()).toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(operation(operationId!)?.phase).toBe('unconfirmed')
  expect(stop()).toHaveBeenCalledTimes(1)
  await openOperation()
  await act(async () => feedbackButton('核对原操作').click()); await settle()
  expect(api.sessions.inspectStop).toHaveBeenCalledExactlyOnceWith(target.control, operationId)
  expect(stop()).toHaveBeenCalledTimes(1)
  await act(async () => feedbackButton('继续同次停止').click()); await settle()
  expect(stop()).toHaveBeenCalledTimes(2)
  expect(stop().mock.calls[1]).toEqual([target.control, operationId])
  expect(dialog()).toBeNull()
})

it('a new explicit Stop request after a confirmed receipt is a new intent', async () => {
  await open(); await act(async () => button('Stop Agent')!.click()); await settle()
  await open(); await act(async () => button('Stop Agent')!.click()); await settle()
  expect(new Set(sentIds()).size).toBe(2)
})

it('reopening Stop for an unconfirmed Run retains its original durable operation reference', async () => {
  stop().mockRejectedValueOnce(timeout())
  await open(); await act(async () => button('Stop Agent')!.click()); await settle()
  const retained = structuredClone(useAppStore.getState().agentOperations)
  await act(async () => useAppStore.setState({ agentOperations: retained }))
  await open(); await act(async () => button('Stop Agent')!.click()); await settle()
  expect(sentIds()[1]).toBe(sentIds()[0])
  expect(dialog()).toBeNull()
})

it('the failed stage and code Core recorded remain in the shared operation details', async () => {
  stop().mockRejectedValueOnce(Object.assign(new Error('Runtime refused the stop frame.'), { code: 'CTXMUX_TIMEOUT', stage: 'runtime-stop' }))
  await open(); await act(async () => button('Stop Agent')!.click()); await settle()
  expect(dialog()).toBeNull()
  await openOperation()
  expect(operationPanel()?.textContent).toContain('runtime-stop')
  expect(operationPanel()?.textContent).toContain('CTXMUX_TIMEOUT')
  expect(feedbackButton('核对原操作').disabled).toBe(false)
})

it('a pending Stop leaves the original card readable with 停止中 and does not keep a modal open', async () => {
  let release!: () => void
  stop().mockImplementationOnce((control, operationId) => new Promise(resolve => {
    release = () => resolve(control.kind === 'agent' ? sessionStopReceipt(control, operationId!) : undefined)
  }))
  await open()
  const confirm = button('Stop Agent')!
  await act(async () => { confirm.click(); confirm.click() })
  try {
    expect(dialog()).toBeNull()
    expect(container.querySelector('.agent-operation-feedback[data-phase="pending"]')?.textContent).toContain('停止中')
    expect(container.querySelector(`button[data-session-id="${target.id}"]`)).not.toBeNull()
    expect(stop()).toHaveBeenCalledTimes(1)
  } finally { await act(async () => release()); await settle() }
  expect(dialog()).toBeNull()
})

it('a Run changed in the renderer is still sent once with the original frozen expectedRun', async () => {
  await open()
  await act(async () => useAppStore.setState({ sessions: [{ ...target, control: { ...target.control, run: { runId: 'new-run' } } }] }))
  await act(async () => button('Stop Agent')!.click()); await settle()
  expect(stop()).toHaveBeenCalledExactlyOnceWith(target.control, expect.any(String))
})

it.each(['missing', 'newer-run'] as const)('an explicit frozen Stop can be confirmed when its cached observation is %s', async observation => {
  function FrozenStop() {
    const stop = useSessionStop()
    return <><button onClick={event => stop.requestStop({ id: target.id, hostId: target.hostId, control: target.control }, 'Stop target', event.currentTarget)}>Request frozen Stop</button>{stop.dialog}</>
  }
  await act(async () => {
    root.render(<FrozenStop />)
    useAppStore.setState({ sessions: observation === 'missing' ? [] : [{ ...target, control: { ...target.control, run: { runId: 'observed-new-run' } } }] })
  })
  await act(async () => container.querySelector<HTMLButtonElement>('button')!.click()); await settle()
  expect(dialog()?.textContent).toContain('original Run’s current state is unknown')
  await act(async () => button('Stop Agent')!.click()); await settle()
  expect(stop()).toHaveBeenCalledExactlyOnceWith(target.control, expect.any(String))
  expect(dialog()).toBeNull()
})

it('Core stale-Run failure stays on the original operation; stopping a replacement Run needs a new explicit confirmation', async () => {
  const current = { ...target, control: { ...target.control, run: { runId: 'current-run' } } }
  stop().mockRejectedValueOnce(new AgentMuxError('Agent Session changed before its Run was stopped.', 'STALE_AGENT_SESSION'))
  await open(); await act(async () => button('Stop Agent')!.click()); await settle()
  expect(api.sessions.refresh).not.toHaveBeenCalled()
  expect(dialog()).toBeNull()
  expect(operation(sentIds()[0]!)?.phase).toBe('failed')
  expect(operation(sentIds()[0]!)?.message).toContain('原 Run 未停止')
  expect(stop()).toHaveBeenCalledTimes(1)
  await act(async () => useAppStore.setState({ sessions: [current] }))
  await open(); await act(async () => button('Stop Agent')!.click()); await settle()
  expect(stop().mock.calls[1]![0]).toEqual(current.control)
  expect(sentIds()[1]).not.toBe(sentIds()[0])
})

it('unmounting the confirmation caller cannot cancel the already submitted original Stop', async () => {
  let release!: () => void
  stop().mockImplementationOnce((control, operationId) => new Promise(resolve => {
    release = () => resolve(control.kind === 'agent' ? sessionStopReceipt(control, operationId!) : undefined)
  }))
  await open(); await act(async () => button('Stop Agent')!.click())
  const operationId = sentIds()[0]!
  await act(async () => root.render(null))
  await act(async () => release()); await settle()
  expect(operation(operationId)?.phase).toBe('succeeded')
  expect(stop()).toHaveBeenCalledTimes(1)
  expect(dialog()).toBeNull()
})

it('a pending Restart releases Focus and checks the retained original before explicit continuation', async () => {
  let rejectWrite!: (error: Error) => void
  const inspection = {
    agentSessionId: target.control.agentSessionId, expectedRun: target.control.run, previousRun: target.control.run,
    phase: 'not-found' as const, canRetry: true, observedAt: 42
  }
  const restart = vi.spyOn(api.sessions, 'restart')
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectWrite = reject }))
    .mockImplementation(async (_control, operationId, observeOnly) => ({
      ...inspection, operationId, ...(observeOnly ? {} : { phase: 'restarted' as const, canRetry: false })
    }))
  const otherWork = container.querySelector<HTMLInputElement>('input[aria-label="Other Focus work"]')!
  await open('Restart Session…')
  const confirm = button('Restart Session')!
  await act(async () => { confirm.click(); confirm.click() })
  const operationId = restart.mock.calls[0]![1]
  try {
    expect(dialog()).toBeNull()
    expect(restart).toHaveBeenCalledExactlyOnceWith(target.control, operationId, false)
    expect(container.querySelector('[data-kind="restart"][data-phase="pending"]')?.textContent).toContain('重启中')
    expect(container.querySelector(`button[data-session-id="${target.id}"]`)).not.toBeNull()
    otherWork.focus()
    expect(document.activeElement).toBe(otherWork)
  } finally {
    await act(async () => rejectWrite(Error('Restart acknowledgement unavailable.')))
    await settle()
  }
  expect(document.activeElement).toBe(otherWork)
  expect(operation(operationId)?.phase).toBe('unconfirmed')
  await act(async () => {
    useAppStore.setState({ agentOperations: restoredAgentOperations(structuredClone(useAppStore.getState().agentOperations)) })
  })
  expect(restart).toHaveBeenCalledTimes(1)
  await openOperation()
  expect(operation(operationId)?.canContinue).toBe(false)
  expect(operationPanel()?.textContent).toContain('Restart acknowledgement unavailable.')
  await act(async () => feedbackButton('核对原操作').click())
  await settle()
  expect(restart.mock.calls).toEqual([[target.control, operationId, false], [target.control, operationId, true]])
  await act(async () => feedbackButton('继续同次重启').click())
  await settle()
  expect(restart.mock.calls[2]).toEqual([target.control, operationId, false])
  expect(restart).toHaveBeenCalledTimes(3)
  expect(dialog()).toBeNull()
})
