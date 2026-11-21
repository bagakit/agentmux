import { expect, it, vi } from 'vitest'
import { AgentMuxError } from '@agentmux/core'
import { sessionInputWriteResult, unwrapSessionInputWriteResult } from '../src/shared/session-input-result'

it.each([3, 0, null])('keeps confirmed request prefix %s across the Main/preload structured clone with one write attempt', async confirmedInputBytes => {
  const write = vi.fn(async () => { throw new AgentMuxError('Native input outcome unconfirmed.', 'CTXMUX_io', 'unknown', { disposition: 'unknown', confirmedInputBytes }) })
  const result = structuredClone(await sessionInputWriteResult(write))
  expect(() => unwrapSessionInputWriteResult(result)).toThrow(expect.objectContaining({
    code: 'CTXMUX_io', detail: 'unknown', controlFailure: { disposition: 'unknown', confirmedInputBytes }
  }))
  expect(write).toHaveBeenCalledOnce()
})

it('lets the normal successful write resolve through the same Main/preload boundary', async () => {
  const write = vi.fn(async () => {})
  const awaitedResult = await sessionInputWriteResult(write)
  expect(() => unwrapSessionInputWriteResult(structuredClone(awaitedResult))).not.toThrow()
  expect(awaitedResult).toEqual({ ok: true })
  expect(write).toHaveBeenCalledOnce()
})

it('retains the original storage transaction and zero-byte disposition across the write bridge', async () => {
  const storageFailure = { stage: 'append', sqlitePrimaryCode: 13, sqliteExtendedCode: 13,
    systemErrno: 28, transactionOutcome: 'not_committed' } as const
  const controlFailure = { disposition: 'not_applied', confirmedInputBytes: 0 } as const
  const original = new AgentMuxError('The first input save needs writable storage.',
    'AGENT_INPUT_INTAKE_RETRYABLE', undefined, controlFailure, undefined, undefined, storageFailure)

  const result = structuredClone(await sessionInputWriteResult(async () => { throw original }))
  expect(() => unwrapSessionInputWriteResult(result)).toThrow(expect.objectContaining({
    code: original.code, storageFailure, storageCapacity: 'disk-full', controlFailure
  }))
})
