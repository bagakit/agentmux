import type { TerminalReplyObservation } from '@ctxmux/sdk'
import { describe, expect, it, vi } from 'vitest'
import { nativeTerminalRepliesCoverInput } from '../src/terminal-native-receipt.js'
import { creditNativeTerminalReplyInput, type AgentPromptProtocolInputBoundary } from '../src/prompt-submission.js'
import type { CtxmuxAdapterRun } from '../src/ctxmux-run-adapter.js'

const run = { runId: 'original-run', pid: 42 }
const applied = (queryEndByte: number, start: number, end: number) => ({
  query_end_byte: queryEndByte,
  outcome: { state: 'applied' as const, applied_range: { start_byte: start, end_byte: end } }
})

function preparedRun() {
  const original: CtxmuxAdapterRun = {
    ...run, program: null, args: [], workspacePath: null, lifecycleOperationId: null, state: { type: 'running' },
    cols: 80, rows: 24, latestOutputBytes: 220, firstAvailableByte: 100,
    acceptedInputBytes: 117, nativeService: null, terminalReplyProfile: 'native_dsr_da'
  }
  const protocol: AgentPromptProtocolInputBoundary = {
    requiresFrozenCursor: true, invalid: false, origin: { inputByte: 101, processId: run.pid },
    acknowledged: { startByte: 106, endByte: 111, processId: run.pid },
    preclaim: { claimStarted: false, interruption: new Error('private read fence') }
  }
  return { original, protocol, signal: new AbortController().signal }
}

it('joins the Native bytes before and after the existing Core receipt in one exact observation', async () => {
  const { original, protocol, signal } = preparedRun()
  const confirmNativeTerminalReplyInput = vi.fn(async () => true)
  await creditNativeTerminalReplyInput({ confirmNativeTerminalReplyInput }, protocol, original, signal)
  expect(confirmNativeTerminalReplyInput).toHaveBeenCalledExactlyOnceWith(original,
    [{ startByte: 101, endByte: 106 }, { startByte: 111, endByte: 117 }], signal)
  expect(protocol.acknowledged).toEqual({ startByte: 101, endByte: 117, processId: run.pid })
})

it('keeps the original provisional range when one gap is unknown or a claim is made during observation', async () => {
  const { original, protocol, signal } = preparedRun()
  const known = protocol.acknowledged
  await creditNativeTerminalReplyInput({ confirmNativeTerminalReplyInput: async () => false }, protocol, original, signal)
  expect(protocol.acknowledged).toBe(known)
  await creditNativeTerminalReplyInput({ confirmNativeTerminalReplyInput: async () => {
    protocol.preclaim!.claimStarted = true
    return true
  } }, protocol, original, signal)
  expect(protocol.acknowledged).toBe(known)
})

it('only credits the required opening gap for a manual mouse acknowledgement', async () => {
  const { original, protocol, signal } = preparedRun()
  protocol.requiresFrozenCursor = false
  const confirmNativeTerminalReplyInput = vi.fn(async () => true)
  await creditNativeTerminalReplyInput({ confirmNativeTerminalReplyInput }, protocol, original, signal)
  expect(confirmNativeTerminalReplyInput).toHaveBeenCalledExactlyOnceWith(original,
    [{ startByte: 101, endByte: 106 }], signal)
  expect(protocol.acknowledged).toEqual({ startByte: 101, endByte: 111, processId: run.pid })
})
const observation = (replies: TerminalReplyObservation['replies']): TerminalReplyObservation => ({
  run_id: run.runId, process_id: run.pid, through_output_byte: 220, covers_after_output_byte: 100,
  applied_input_bytes: 120, replies
})

describe('original Native terminal input range', () => {
  it('uses confirmed input ranges independently of output positions and outside bytes', () => {
    const original = observation([applied(110, 106, 111), applied(120, 101, 106), applied(125, 111, 117)])
    expect(nativeTerminalRepliesCoverInput(original, run, 101, 117)).toBe(true)
    expect(nativeTerminalRepliesCoverInput(original, run, 105, 112)).toBe(true)
    expect(nativeTerminalRepliesCoverInput(original, run, 101, 118)).toBe(false)
  })

  it('does not credit an unconfirmed or intervening input byte', () => {
    const original = observation([applied(110, 101, 106),
      { query_end_byte: 120, outcome: { state: 'unknown', confirmed_input_bytes: 1 } },
      applied(125, 107, 118)])
    expect(nativeTerminalRepliesCoverInput(original, run, 101, 118)).toBe(false)
    expect(nativeTerminalRepliesCoverInput(original, run, 107, 118)).toBe(true)
    expect(nativeTerminalRepliesCoverInput(observation([]), run, 101, 118)).toBe(false)
  })

  it('does not accept another child or a target beyond the observed input cursor', () => {
    const original = observation([applied(110, 101, 120)])
    expect(nativeTerminalRepliesCoverInput(original, { ...run, pid: 43 }, 101, 120)).toBe(false)
    expect(nativeTerminalRepliesCoverInput(original, { ...run, runId: 'other-run' }, 101, 120)).toBe(false)
    expect(nativeTerminalRepliesCoverInput(original, run, 101, 121)).toBe(false)
  })
})
