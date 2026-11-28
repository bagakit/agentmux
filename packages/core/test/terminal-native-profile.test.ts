import { expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { CtxmuxRunAdapter } from '../src/ctxmux-run-adapter.js'
import { decodePreparedRun } from '../src/prepared-run.js'
import { parseRawTerminalRun } from '../src/terminal-observation.js'
import { parseTerminalRecoveryResult } from '../src/terminal-recovery.js'
import type { AgentMuxTerminalReplyProfile } from '../src/types.js'
import { fixturePath } from './helpers/fixture-values.js'

const workspacePath = fixturePath('private/native-reply')
async function prepare(terminalReplyProfile?: AgentMuxTerminalReplyProfile) {
  const core = new AgentMuxClient({ store: new AgentMuxMemoryAgentSessionStore(),
    ...(terminalReplyProfile === undefined ? {} : { terminalReplyProfile }) })
  try {
    return decodePreparedRun(await core.prepareTerminal({ workspacePath, createOperationId: 'original-operation' }))
  } finally { await core.dispose() }
}

it('keeps original requests unchanged and opts in only during a new Core preparation', async () => {
  const original = await prepare()
  expect(original.request).not.toHaveProperty('terminal_replies')
  for (const profile of ['native_dsr_da', 'xterm_sixel_identity'] as const) {
    const { request, prepared } = await prepare(profile)
    expect(request.terminal_replies).toBe(profile)
    expect(decodePreparedRun(prepared).request).toEqual(request)
    expect(() => decodePreparedRun({ ...prepared, launch: JSON.stringify({
      createOperationId: prepared.createOperationId, request: { ...request, terminal_replies: 'unknown' }
    }) })).toThrow('The original Run preparation is invalid')
  }
  expect(decodePreparedRun(original.prepared).request).toEqual(original.request)
})

it('does not dispatch a frozen profile to an unqualified Runtime or upgrade an old request on retry', async () => {
  const selected = await prepare('native_dsr_da')
  const original = await prepare()
  const adapter = new CtxmuxRunAdapter('xterm_sixel_identity')
  const start = vi.fn(async () => { throw new Error('stop at SDK dispatch') })
  for (const capabilities of [{}, { 'native.terminal_replies': 2 }]) {
    Object.assign(adapter, { client: { start }, runtime: { capabilities } })
    await expect(adapter.startPrepared(selected.request, selected.prepared.createOperationId))
      .rejects.toMatchObject({ code: 'PREPARED_START_PROFILE_UNCONFIRMED' })
  }
  expect(start).not.toHaveBeenCalled()
  await expect(adapter.startPrepared(original.request, original.prepared.createOperationId)).rejects.toThrow('stop at SDK dispatch')
  expect(start).toHaveBeenCalledExactlyOnceWith(original.request, expect.anything())
})

it('checks the original Native profile on raw Terminal inspection and recovery', () => {
  const input = { expectedRun: { runId: 'original' }, runtimeId: 'runtime', operationId: 'recover', workspacePath }
  const raw = { ...input.expectedRun, kind: 'terminal', providerId: null, executorId: null, agentSessionId: null,
    workspacePath, state: 'running', pid: 42, cols: 80, rows: 24, observedAt: 1, latestOutputBytes: 3,
    acceptedInputBytes: 0, nativeService: null }
  const recover = (run: unknown) => parseTerminalRecoveryResult({ expectedRun: input.expectedRun, runtimeId: input.runtimeId,
    operationId: input.operationId, kind: 'reattachable', run }, input)
  for (const run of [raw, { ...raw, terminalReplyProfile: 'native_dsr_da' }, { ...raw, terminalReplyProfile: 'xterm_sixel_identity' }]) {
    expect(parseRawTerminalRun(run, raw.runId)).toEqual(run)
    expect(recover(run)).toMatchObject({ run })
  }
  const invalid = { ...raw, terminalReplyProfile: 'unknown' }
  expect(() => parseRawTerminalRun(invalid, raw.runId)).toThrow()
  expect(() => recover(invalid)).toThrow()
})
