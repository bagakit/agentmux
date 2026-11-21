// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { DEFAULT_AGENT_CONTINUITY_POLICY } from '@agentmux/core/agent-session-recovery'
import { AgentMuxError } from '@agentmux/core'
import { rpcFailure, parseRpcResponse, rpcResponseError } from '../../../packages/core/src/public-rpc-frame'
import type { RuntimeEvent } from '../src/shared/contracts'
import { sessionRecoveryOperationResult } from '../src/main/session-recovery-operation'
import { readSessionRecoveryReply } from '../src/shared/session-recovery-result'
import { sessionAgentLaunchResult, unwrapSessionAgentLaunchResult } from '../src/shared/session-agent-launch-result'
import { AgentLifecycleFeedback } from '../src/renderer/src/components/AgentLifecycleFeedback'
import { TerminalServiceNotices } from '../src/renderer/src/components/TerminalServiceNotices'
import { resumeFeedbackConfirmed, type AgentLifecycleFailure } from '../src/renderer/src/lib/agent-lifecycle-feedback'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const session = composerSession()
const failure = { step: 'resume', subject: session.control, lastProcessState: 'exited', operationId: 'original-resume' } as const satisfies AgentLifecycleFailure

function receipt(operationId: string = failure.operationId, hostId = session.hostId, previousRun = session.control.run): RuntimeEvent {
  return { type: 'core', hostId, event: { type: 'agent-lifecycle-observed', agentSessionId: session.id,
    lifecycle: { kind: 'resume', lifecycleOperationId: 'native-resume', operationId, phase: 'prepared-run', expectedRun: previousRun },
    evidence: { source: 'agentmux', observedAt: 2, run: { runId: 'resumed-run' } } } }
}

it('shares one compact trigger and closes only the original confirmed Resume issue', async () => {
  const retry = vi.fn(), refresh = vi.fn()
  useAppStore.getState().reportError('Original Resume reply is unconfirmed', { kind: 'indeterminate', subject: session.control, lifecycle: failure })
  await dom.render(<TerminalServiceNotices scope="terminal" reveal={null} replayGeometry={null} viewportSync={null} continuation={null}
    sessionObservation={{ kind: 'indeterminate', notice: { step: 'Checking terminal capabilities', mode: 'Latest observation unavailable.', restore: 'Refresh this terminal.' } }}
    resumeFeedback={{ owner: { subject: session.control }, retry }} onRefreshObservation={refresh} />)
  const controls = () => [...dom.container.querySelectorAll('.service-disclosure__trigger')]
  const retryButton = () => [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Retry Resume')
  expect(controls()).toHaveLength(1)
  expect(dom.container.querySelector('.service-disclosure__summary')).toBeNull()
  expect(controls()[0]!.getAttribute('aria-label')).toContain('Session notices (2)')
  await act(async () => retryButton()?.click())
  expect(retry).toHaveBeenCalledOnce()

  for (const event of [receipt('different-resume'), receipt(failure.operationId, 'another-host'),
    receipt(failure.operationId, session.hostId, { runId: 'another-run' })]) {
    await act(async () => useAppStore.getState().applyEvent(event))
    expect(retryButton()).toBeDefined()
  }
  await act(async () => useAppStore.getState().applyEvent(receipt()))
  expect(retryButton()).toBeUndefined()
  expect(controls()).toHaveLength(1)
  expect(controls()[0]!.getAttribute('aria-label')).toContain('Checking terminal capabilities')
  expect(useAppStore.getState().notificationEvents).toHaveLength(0)
  expect(refresh).not.toHaveBeenCalled()
})

it.each([
  [Object.assign(new Error('Native start failed'), { code: 'ENOSPC' }), 'Disk full', 'Free up disk space on Host build-node.'],
  [rpcResponseError(parseRpcResponse(rpcFailure(1, Object.assign(new Error('Session Store write failed'), { code: 'ERR_SQLITE_ERROR', errcode: 13 }))))!,
    'Disk full', 'Free up disk space on Host build-node.'],
  [new AgentMuxError('Native journal is unavailable', 'CTXMUX_PERSISTENCE', undefined, undefined, undefined, undefined, {
    stage: 'start', sqlitePrimaryCode: 13, sqliteExtendedCode: 13, systemErrno: null, transactionOutcome: 'not_started'
  }), 'Disk full', 'Free up disk space on Host build-node.'],
  [Object.assign(new Error('Native storage failed'), { code: 'EDQUOT' }), 'Storage quota reached', 'Free up quota on Host build-node.'],
  [Object.assign(new Error('unable to open database file'), { code: 'ERR_SQLITE_ERROR', errcode: 14 }), 'Resuming this Session did not complete', undefined]
] as const)('preserves the owner storage cause through the true recovery IPC envelope', async (cause, title, instruction) => {
  const subject = { ...failure.subject, hostId: 'build-node' }
  const envelope = await sessionRecoveryOperationResult(async () => { throw cause })
  await readSessionRecoveryReply(async () => structuredClone(envelope)).catch(error =>
    useAppStore.getState().reportError(error, { kind: 'indeterminate', lifecycle: { ...failure, subject } }))
  await dom.render(<AgentLifecycleFeedback owner={{ subject }} />)
  expect(dom.container.querySelector('.service-disclosure__trigger')?.getAttribute('aria-label')).toContain(title)
  expect(dom.container.textContent).toContain(cause.message)
  if (instruction) expect(dom.container.textContent).toContain(instruction)
  else expect(dom.container.textContent).not.toContain('Free up disk space')
})

it('preserves SQLite capacity through the true creation IPC without guessing a launch outcome', async () => {
  const cause = new Error('Original journal write failed', { cause: Object.assign(new Error('database is full'), { code: 'ERR_SQLITE_ERROR', errcode: 13 }) })
  const envelope = await sessionAgentLaunchResult({ agentSessionId: session.id, createOperationId: 'original-create' }, async () => { throw cause })
  expect(envelope).toMatchObject({ ok: false, error: { storageCapacity: 'disk-full', createOperationId: 'original-create',
    controlFailure: { disposition: 'unknown', confirmedInputBytes: null } } })
  const owner = { regionId: 'launch-region' }
  try { unwrapSessionAgentLaunchResult(structuredClone(envelope)) } catch (error) {
    useAppStore.getState().reportError(error, { kind: 'indeterminate', lifecycle: { step: 'launch', ...owner, tabId: 'launch-tab', hostId: 'local' } })
  }
  await dom.render(<AgentLifecycleFeedback owner={owner} />)
  expect(dom.container.textContent).toContain('Disk full')
  expect(dom.container.textContent).toContain('Free up disk space on this machine.')
})

it('accepts an exact retained recovery result when the client missed the event', () => {
  const run = { runId: 'resumed-run' }
  const result = {
    operationId: failure.operationId, agentSessionId: session.id, trigger: 'manual',
    policy: DEFAULT_AGENT_CONTINUITY_POLICY, evidence: { kind: 'run-running' as const, observedAt: 2 },
    observedAt: 2, admittedAt: 1, rechecks: 0, previousRun: session.control.run, newRun: run,
    reason: 'resumed', kind: 'resumed' as const
  }
  const current = { ...session, control: { ...session.control, run }, continuity: result }
  expect(resumeFeedbackConfirmed(failure, session)).toBe(false)
  expect(resumeFeedbackConfirmed(failure, { ...current, continuity: { ...result, kind: 'pending' } })).toBe(false)
  expect(resumeFeedbackConfirmed(failure, { ...current, continuity: { ...result, operationId: 'other-resume' } })).toBe(false)
  expect(resumeFeedbackConfirmed(failure, { ...current, continuity: { ...result, previousRun: { runId: 'other-run' } } })).toBe(false)
  expect(resumeFeedbackConfirmed(failure, current)).toBe(true)
})
