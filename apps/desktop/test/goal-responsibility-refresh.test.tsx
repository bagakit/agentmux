// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { formatGoalAddress } from '@agentmux/core/sharing'
import { demandExecutionReferences } from '@agentmux/demand'
import { fixture, semantic, settle } from './helpers/goal-responsibility-product'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { applyGoalDelegationResult, beginGoalDelegationRead, refreshGoalDelegations } from '../src/renderer/src/lib/goal-delegation-work'

it.each([
  ['failure', 3],
  ['progress receipt', 2],
  ['full observation', 2],
  ['full observation then failure', 3]
] as const)('covers a worker change only with an applied responsibility after %s', async (mode, expectedReads) => {
  const f = await fixture()
  await f.finite()
  await f.publish()
  const current = () => useAppStore.getState().demands.goal!
  const phase = () => current().responsibility?.executions[0]?.phase
  const worker = 'finite-worker'
  // Replaying a committed progress operation returns a real receipt without
  // changing this Goal version or taking a fresh responsibility observation.
  const progress = { goalId: 'goal', progress: { operationId: 'active-receipt',
    execution: demandExecutionReferences((await f.demands.get('goal'))!)[0]!, expectedScope: current().responsibility!.scope,
    phase: 'executing', summary: 'Working', evidence: [], nextAction: 'Continue' } }
  if (mode === 'progress receipt') {
    await f.action(worker, 'progress', progress)
    await f.flushMain()
    await f.publish()
  }
  await refreshGoalDelegations('goal')
  await settle()
  expect(phase()).toBe('executing')
  const before = current().responsibility, version = current().updatedAt
  const show = vi.mocked(api.goals.execute), execute = show.getMockImplementation()!, read = f.read.getMockImplementation()!
  const captured = Promise.withResolvers<void>(), releaseOld = Promise.withResolvers<void>()
  const snapshot = Promise.withResolvers<void>(), releaseShow = Promise.withResolvers<void>()
  show.mockClear()
  f.read.mockClear()
  f.read.mockImplementationOnce(async (method, input) => {
    const result = await read(method, input)
    captured.resolve()
    await releaseOld.promise
    return result
  })
  show.mockImplementationOnce(async request => {
    const result = await execute(request)
    snapshot.resolve()
    await releaseShow.promise
    return result
  })
  const old = refreshGoalDelegations('goal')
  try {
    await captured.promise
    f.statuses.set(worker, semantic(f.metadata.get(worker)!, 'error'))
    f.emit(worker)
    await f.flushMain()
    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce())
    await snapshot.promise
    releaseOld.resolve()
    await old
    expect(phase()).toBe('executing')
    expect(current().responsibility).not.toBe(before)
    if (mode === 'progress receipt') {
      const request = beginGoalDelegationRead()
      const response = await f.action(worker, 'progress', progress)
      expect(response.result.responsibility).toBeUndefined()
      applyGoalDelegationResult(response.result, request)
    }
    if (mode === 'full observation' || mode === 'full observation then failure') {
      await refreshGoalDelegations('goal')
      expect(phase()).toBe('blocked')
    }
    if (mode === 'failure' || mode === 'full observation then failure') {
      f.read.mockRejectedValueOnce(new Error('Temporary observation gap'))
      await refreshGoalDelegations('goal')
      expect(current().delegationObservationIssue).toBeTruthy()
    }
    expect(current().updatedAt).toBe(version)
    expect(current().delegationReadCut?.goalUpdatedAt).toBe(version)
  } finally {
    releaseOld.resolve()
    releaseShow.resolve()
    await show.mock.results[0]?.value
  }
  await settle()
  await vi.waitFor(() => expect(phase()).toBe('blocked'))
  expect(Boolean(current().delegationObservationIssue)).toBe(mode === 'full observation then failure')
  expect(show).toHaveBeenCalledOnce()
  expect(f.read).toHaveBeenCalledTimes(expectedReads)
})

it.each(['observation', 'failure'])('keeps a late %s from the previous Goal source out of a same-version refresh', async mode => {
  const f = await fixture({ addressable: true })
  await f.finite()
  await f.publish()
  await refreshGoalDelegations('goal')
  const current = () => useAppStore.getState().demands.goal!
  const original = current()
  expect(original.address).toBeDefined()
  expect(original.responsibility?.executions[0]?.phase).toBe('executing')
  // The retained board previously showed the same short id from another store.
  const address = formatGoalAddress('goal', original.address!.runtimeId, 'previous-store')
  useAppStore.setState({ demands: { goal: { ...original, address } } })
  const read = f.read.getMockImplementation()!
  const captured = Promise.withResolvers<void>(), releaseOld = Promise.withResolvers<void>()
  const fresh = Promise.withResolvers<void>(), releaseFresh = Promise.withResolvers<void>()
  f.read.mockClear()
  f.read.mockImplementationOnce(async (method, input) => {
    const result = await read(method, input)
    captured.resolve()
    await releaseOld.promise
    if (mode === 'failure') throw new Error('Previous source unavailable')
    return result
  }).mockImplementationOnce(async (method, input) => {
    fresh.resolve()
    await releaseFresh.promise
    return read(method, input)
  })
  const pending = refreshGoalDelegations('goal')
  try {
    await captured.promise
    await useAppStore.getState().refreshDemand('goal')
    expect(current().address).toEqual(original.address)
    expect(current().updatedAt).toBe(original.updatedAt)
    expect(current().responsibility).toBeUndefined()
    releaseOld.resolve()
    await fresh.promise
    expect(current().responsibility).toBeUndefined()
    expect(current().delegationObservationIssue).toBeUndefined()
    expect(current().delegationReadCut).toBeUndefined()
  } finally {
    releaseOld.resolve()
    releaseFresh.resolve()
    await pending
  }
  expect(current().responsibility?.executions[0]?.phase).toBe('executing')
  expect(f.read).toHaveBeenCalledTimes(2)
})
