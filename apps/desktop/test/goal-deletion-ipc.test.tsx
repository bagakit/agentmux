// @vitest-environment happy-dom
import { bridge, client, demands, directory, root, runtime } from './helpers/current-demand-product'
import { join } from 'node:path'
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { AgentMuxError, type AgentMuxHeadlessRuntime } from '@agentmux/core'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service'
import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { createHostGoals } from '../../host/src/goals'
import { goalDeletionKey, useAppStore } from '../src/renderer/src/store'
import { editGoalDraft } from '../src/renderer/src/lib/goal-edit-drafts'

const state = () => useAppStore.getState()

beforeEach(async () => {
  const invoke = bridge.invoke.getMockImplementation()!
  bridge.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
    if (channel !== 'goals:execute') return invoke(channel, ...args)
    try { return structuredClone(await invoke(channel, ...structuredClone(args))) }
    catch (error) { throw new Error(error instanceof Error ? error.message : String(error)) }
  })
  await act(async () => {
    root.render(null)
    await state().refreshDemand('goal')
    state().setSelectedDemand('goal')
    editGoalDraft('goal', 'title', 'Keep my changes')
  })
})

it('distinguishes an explicit refusal from the same message without a receipt across Goal IPC', async () => {
  const original = state().demands.goal!, key = goalDeletionKey(original)
  const remove = vi.spyOn(demands, 'delete')
  remove.mockRejectedValueOnce(new AgentMuxError('Unavailable', 'CONTROL_PERMISSION_DENIED', undefined,
    { disposition: 'not_applied', confirmedInputBytes: null }))
  await act(async () => { await state().deleteDemand('goal', original) })
  expect(remove).toHaveBeenCalledTimes(1)
  expect(state().goalDeletions[key]?.phase).toBe('rejected')
  remove.mockRejectedValueOnce(new Error('Unavailable'))
  await act(async () => { await state().deleteDemand('goal', original) })
  const pending = state().goalDeletions[key]!
  expect(pending.phase).toBe('unknown')
  expect(state().goalEditDrafts.goal?.title?.value).toBe('Keep my changes')
  await act(async () => { await state().checkGoalDeletion('goal', pending.requestId) })
  expect(state().goalDeletions[key]).toMatchObject({ requestId: pending.requestId, phase: 'present' })
  expect(remove).toHaveBeenCalledTimes(2)
  await act(async () => { await state().deleteDemand('goal', state().demands.goal!) })
  expect(await demands.get('goal')).toBeNull()
  expect(state().demands.goal).toBeUndefined()
})

it('binds delete and check to the original library before a same-Runtime Host can act', async () => {
  const original = state().demands.goal!, key = goalDeletionKey(original)
  const { runtimeId, namespace } = original.address!
  const other = createHostGoals({ configurationPath: join(directory, 'other', 'configuration.json'), projects: async () => [],
    runtime: () => ({ client, ownerIdentity: () => ({ runtimeId }) }) as AgentMuxHeadlessRuntime,
    coreCall: async () => { throw new Error('The other library must not invoke an Agent') } })
  const service = new AgentMuxRpcService({ goalControl: other.execute })
  try {
    await seedStoredDemand(other.demands, { id: 'goal', title: 'Another library', status: 'backlog', sessionIds: [] })
    const otherOwner = (await service.call('goal.inspect', { goalId: 'goal' })).goal!.address!
    expect(otherOwner.runtimeId).toBe(runtimeId)
    expect(otherOwner.namespace).not.toBe(namespace)
    const call = vi.mocked(runtime.callOriginalCore), originalCall = call.getMockImplementation()!
    const redirect: typeof originalCall = (hostId, method, params, context) => method.startsWith('goal.')
      ? service.call(method, params, context) : originalCall(hostId, method, params, context)
    const remove = vi.spyOn(other.demands, 'delete')
    call.mockImplementation(redirect)
    await act(async () => { await state().deleteDemand('goal', original) })
    expect(remove, 'The other owner must reject before deleting its own goal').not.toHaveBeenCalled()
    expect(await other.demands.get('goal')).toMatchObject({ title: 'Another library' })
    expect(state().goalDeletions[key]?.phase).toBe('rejected')
    expect(call).toHaveBeenCalledWith('local', 'goal.delete', expect.objectContaining({ goalId: 'goal', expectedOwner: { runtimeId, namespace } }), expect.anything())
    call.mockImplementation(originalCall)
    vi.spyOn(demands, 'delete').mockRejectedValueOnce(new Error('Reply unknown'))
    await act(async () => { await state().deleteDemand('goal', original) })
    const pending = state().goalDeletions[key]!
    expect(pending.phase).toBe('unknown')
    call.mockClear().mockImplementation(redirect)
    await act(async () => { await state().checkGoalDeletion('goal', pending.requestId) })
    expect(call).toHaveBeenCalledWith('local', 'goal.inspect', expect.objectContaining({ goalId: 'goal', expectedOwner: { runtimeId, namespace } }), expect.anything())
    expect(state().goalDeletions[key]).toMatchObject({ requestId: pending.requestId, phase: 'unknown' })
    expect(state().demands.goal?.address).toEqual(original.address)
    expect(state().goalEditDrafts.goal?.title?.value).toBe('Keep my changes')
    call.mockImplementation(originalCall)
    await act(async () => { await state().checkGoalDeletion('goal', pending.requestId) })
    expect(state().goalDeletions[key]?.phase).toBe('present')
    expect(await demands.get('goal')).toMatchObject({ title: original.title })
  } finally {
    await service.dispose()
    await other.dispose()
  }
})
