import { expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { CtxmuxRunAdapter } from '../src/ctxmux-run-adapter.js'
import { decodePreparedRun } from '../src/prepared-run.js'
import { parseRawTerminalRun } from '../src/terminal-observation.js'
import { parseTerminalRecoveryResult } from '../src/terminal-recovery.js'
import type { AgentMuxTerminalReplySelection } from '../src/types.js'
import { fixturePath } from './helpers/fixture-values.js'

const workspacePath = fixturePath('private/native-reply')
async function prepare(terminalReplyProfile?: AgentMuxTerminalReplySelection) {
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

it('binds the palette to the original request and checks the capability of that selection', async () => {
  const selected = await prepare('native_dsr_da')
  const original = await prepare()
  const colors: AgentMuxTerminalReplySelection = { xterm_sixel_with_default_colors: {
    foreground: [255, 240, 200], background: [0, 10, 12]
  } }
  const palette = await prepare(colors)
  const input = { program: 'shell', args: [], cwd: workspacePath }
  const prepared = new CtxmuxRunAdapter(colors).prepareStart(input)
  colors.xterm_sixel_with_default_colors.foreground[0] = 0
  expect(prepared.terminal_replies).toEqual(palette.request.terminal_replies)
  expect(palette.request.terminal_replies).toEqual({ xterm_sixel_with_default_colors: {
    foreground: [255, 240, 200], background: [0, 10, 12]
  } })
  for (const invalid of ['xterm_sixel_with_default_colors', { xterm_sixel_with_default_colors: {
    foreground: [256, 0, 0], background: [0, 0, 0]
  } }]) {
    const frozen = JSON.parse(palette.prepared.launch)
    expect(() => new CtxmuxRunAdapter(invalid as AgentMuxTerminalReplySelection).prepareStart(input))
      .toThrow('profile is invalid')
    frozen.request.terminal_replies = invalid
    expect(() => decodePreparedRun({ ...palette.prepared, launch: JSON.stringify(frozen) })).toThrow('original Run preparation')
  }
  const adapter = new CtxmuxRunAdapter('xterm_sixel_identity')
  const start = vi.fn(async () => { throw new Error('stop at SDK dispatch') })
  for (const version of [0, 1, 5]) {
    Object.assign(adapter, { client: { start }, runtime: { capabilities: version ? { 'native.terminal_replies': version } : {} } })
    for (const [source, required] of [[original, 0], [selected, 1], [palette, 5]] as const) {
      start.mockClear()
      const attempt = adapter.startPrepared(source.request, source.prepared.createOperationId)
      if (version < required) {
        await expect(attempt).rejects.toMatchObject({ code: 'PREPARED_START_PROFILE_UNCONFIRMED' })
        expect(start).not.toHaveBeenCalled()
      } else {
        await expect(attempt).rejects.toThrow('stop at SDK dispatch')
        expect(start).toHaveBeenCalledExactlyOnceWith(source.request, expect.anything())
      }
    }
  }
})

it('checks the original Native profile on raw Terminal inspection and recovery', () => {
  const input = { expectedRun: { runId: 'original' }, runtimeId: 'runtime', operationId: 'recover', workspacePath }
  const raw = { ...input.expectedRun, kind: 'terminal', providerId: null, executorId: null, agentSessionId: null,
    workspacePath, state: 'running', pid: 42, cols: 80, rows: 24, observedAt: 1, latestOutputBytes: 3,
    acceptedInputBytes: 0, nativeService: null }
  const recover = (run: unknown) => parseTerminalRecoveryResult({ expectedRun: input.expectedRun, runtimeId: input.runtimeId,
    operationId: input.operationId, kind: 'reattachable', run }, input)
  for (const run of [raw, { ...raw, terminalReplyProfile: 'native_dsr_da' }, { ...raw, terminalReplyProfile: 'xterm_sixel_identity' },
    { ...raw, terminalReplyProfile: 'xterm_sixel_with_default_colors' }]) {
    expect(parseRawTerminalRun(run, raw.runId)).toEqual(run)
    expect(recover(run)).toMatchObject({ run })
  }
  const invalid = { ...raw, terminalReplyProfile: 'unknown' }
  expect(() => parseRawTerminalRun(invalid, raw.runId)).toThrow()
  expect(() => recover(invalid)).toThrow()
})
