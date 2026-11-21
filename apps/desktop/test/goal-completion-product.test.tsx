// @vitest-environment happy-dom
import { bridge, demands, client, root, container, session, writes, manager } from './helpers/current-demand-product'
import { act, createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { openDemandStore } from '@agentmux/demand'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service'
import type { DemandGroundingProposal } from '@agentmux/demand/goals'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { GlobalBoardSurface } from '../src/renderer/src/components/GlobalBoardSurface'

function report(outcome: 'met' | 'gap' | 'unknown' = 'met'): DemandGroundingProposal {
  return { alignmentRevision: 1, summary: 'The original output was checked.', checks: [{ criterionId: 'real', outcome,
    evidence: ['original-result.log'], note: outcome === 'gap' ? 'A reviewed limitation remains.' : '' }] }
}
async function publish() {
  await act(async () => { await useAppStore.getState().refreshDemand('goal'); useAppStore.setState({ selectedDemandId: 'goal' }) })
}
async function mount() { await act(async () => root.render(createElement(GlobalBoardSurface))) }
function button(label: string) {
  const found = [...container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === label || node.getAttribute('aria-label') === label)
  expect(found, label).toBeDefined(); return found!
}
async function click(label: string) { await act(async () => button(label).click()) }
async function settled(assertion: () => unknown | Promise<unknown>) {
  await vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }); await assertion() })
}
function row() { return container.querySelector('[data-demand-id="goal"]') }
// The exact public demand.accept requests the actual preload sent to Main's goals:execute channel.
function accepts() {
  return bridge.invoke.mock.calls.flatMap(([channel, request]) => channel === 'goals:execute' && (request as { operation?: string }).operation === 'demand.accept'
    ? [(({ schemaVersion: _schema, requestId: _id, ...body }) => body)(request as Record<string, unknown>)] : [])
}
const accepted = (submission: string, acceptGaps: boolean, finish?: boolean) => ({ operation: 'demand.accept', demandId: 'goal', expectedAlignmentRevision: 1,
  expectedSubmissionId: submission, acceptGaps, ...(finish === undefined ? {} : { finish }) })
function noLifecycleChange() {
  return [vi.spyOn(api.sessions, 'stop'), vi.spyOn(api.sessions, 'restart'), vi.spyOn(api.sessions, 'interrupt')]
}

it('mounted original acceptance leaves work open, then explicit Finish goal uses preload and Main with the same reviewed result', async () => {
  await demands.proposeGrounding('goal', report()); await publish(); await mount()
  const expected = (await demands.get('goal'))!, originalRun = structuredClone(session.run), lifecycle = noLifecycleChange()
  const originalInput = [...writes], originalSessions = useAppStore.getState().sessions.map(item => item.control)
  expect(button('Accept and finish').classList.contains('primary-button')).toBe(true)
  expect(button('Accept results').classList.contains('primary-button')).toBe(false)
  await click('Accept results')
  await settled(async () => expect((await demands.get('goal'))!.grounding!.acceptedAt).toBeGreaterThan(0))
  const acceptedGoal = (await demands.get('goal'))!
  expect(acceptedGoal.status).toBe('todo')
  expect(accepts()).toEqual([accepted(expected.grounding!.submissionId, false)])
  expect(row()?.querySelector('.goals-row__next')?.textContent).toBe('Accepted')
  await click('Finish goal')
  await settled(async () => expect((await demands.get('goal'))!.status).toBe('done'))
  expect(accepts()).toEqual([accepted(expected.grounding!.submissionId, false), accepted(expected.grounding!.submissionId, false, true)])
  const restored = (await openDemandStore({ root: demands.root }).get('goal'))!
  expect(restored.grounding).toEqual(acceptedGoal.grounding)
  expect(restored.sessionIds).toEqual(expected.sessionIds)
  expect(row()?.getAttribute('data-goal-freshness')).toBe('fresh')
  expect(container.querySelector('.goals-detail')).not.toBeNull()
  expect(useAppStore.getState().selectedDemandId).toBe('goal')
  expect(useAppStore.getState().sessions.map(item => item.control)).toEqual(originalSessions)
  expect((await client.agentSession(session.agentSessionId)).run).toEqual(originalRun)
  expect(writes).toEqual(originalInput); expect(manager.list()).toEqual([])
  for (const call of lifecycle) expect(call).not.toHaveBeenCalled()
})

it('the primary gap completion action preserves the reviewed gap through actual IPC and durable storage', async () => {
  await demands.proposeGrounding('goal', report('gap')); await publish(); await mount()
  const submission = (await demands.get('goal'))!.grounding!.submissionId
  const primary = container.querySelector<HTMLButtonElement>('.goals-grounding .primary-button')!
  expect(primary?.textContent).toMatch(/Accept/iu); expect(primary?.textContent).toMatch(/finish/iu); expect(primary?.textContent).toMatch(/gap/iu)
  await act(async () => primary.click())
  await settled(async () => expect((await demands.get('goal'))!.status).toBe('done'))
  expect(accepts()).toEqual([accepted(submission, true, true)])
  expect((await demands.get('goal'))!.grounding).toMatchObject({ submissionId: submission, acceptedAt: expect.any(Number), checks: report('gap').checks })
})

it('Done without current acceptance stays in the default list, including when an earlier accepted goal is revised', async () => {
  await demands.update('goal', { status: 'done' }); await publish(); await mount()
  expect(row()).not.toBeNull(); expect(row()?.textContent).toContain('Marked done · No verification report')
  expect(container.querySelector('[data-goal-accept], [data-goal-finish]')).toBeNull()
  const grounded = await demands.proposeGrounding('goal', report())
  await demands.acceptGrounding('goal', 1, grounded.demand.grounding!.submissionId)
  await publish(); expect(row()?.querySelector('.goals-row__next')?.textContent).toBe('Accepted · Finished')
  await demands.proposeAlignment('goal', { summary: 'A revised outcome needs review.', criteria: [{ id: 'real', text: 'Revised expected output' }], openQuestions: [] })
  await publish(); expect(row()).not.toBeNull()
  expect(container.textContent).toContain('A revised outcome needs review.')
})

it('a currently accepted report stays the list conclusion while original finite execution facts remain readable', async () => {
  await demands.prepareDispatch('goal', { operationId: 'historical-start', agentSessionId: session.agentSessionId, hostId: 'local', runId: session.run.runId,
    execution: 'finite', prompt: 'The original finite task.' })
  const submitted = await demands.proposeGrounding('goal', report())
  await demands.acceptGrounding('goal', 1, submitted.demand.grounding!.submissionId)
  await publish(); await mount()
  expect(row()?.querySelector('.goals-row__next')?.textContent).toBe('Accepted')
  expect(useAppStore.getState().demands.goal!.dispatches).toEqual((await demands.get('goal'))!.dispatches)
  expect(container.querySelector('.goals-detail')?.textContent).toMatch(/Start|Original input/iu)
  expect(button('Finish goal')).toBeTruthy()
})

it('a stale primary finish cannot close or accept a replacement report, and reload never retries the acknowledgement', async () => {
  await demands.proposeGrounding('goal', report()); await publish(); await mount()
  const old = (await demands.get('goal'))!
  await openDemandStore({ root: demands.root }).proposeGrounding('goal', { ...report(), summary: 'New report requiring review.' })
  await click('Accept and finish')
  await settled(() => expect(container.querySelector('[data-goal-acknowledgement-failure]')).not.toBeNull())
  const current = (await demands.get('goal'))!
  expect(current.status).toBe('todo'); expect(current.grounding!.acceptedAt).toBeNull()
  expect(accepts()).toEqual([accepted(old.grounding!.submissionId, false, true)])
  expect([...container.querySelectorAll('.goals-detail .primary-button')].map(node => node.textContent?.trim())).toEqual(['Reload current proposal'])
  await click('Reload current proposal')
  await settled(() => expect(container.textContent).toContain('New report requiring review.'))
  expect(accepts()).toHaveLength(1); expect((await demands.get('goal'))!.status).toBe('todo')
})

it('lost finish receipt reloads the original committed result without a duplicate acceptance or input', async () => {
  await demands.proposeGrounding('goal', report()); await publish(); await mount()
  const real = bridge.invoke.getMockImplementation()!, originalInput = [...writes]
  let lost = false
  bridge.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
    const response = await real(channel, ...args)
    if (channel === 'goals:execute' && (args[0] as { operation?: string }).operation === 'demand.accept' && !lost) { lost = true; throw new Error('Original finish receipt unavailable') }
    return response
  })
  await click('Accept and finish')
  await settled(() => expect(container.querySelector('[data-goal-acknowledgement-failure]')).not.toBeNull())
  const committed = (await openDemandStore({ root: demands.root }).get('goal'))!
  expect(committed.status).toBe('done'); expect(committed.grounding!.acceptedAt).toBeGreaterThan(0)
  await click('Reload current proposal')
  await settled(() => expect(container.querySelector('[data-goal-acknowledgement-failure]')).toBeNull())
  expect(accepts()).toHaveLength(1)
  expect(useAppStore.getState().demands.goal!.grounding).toEqual(committed.grounding)
  expect((await demands.get('goal'))!.activities).toEqual(committed.activities)
  expect(writes).toEqual(originalInput)
})


it('explicit finish stops the Goal follow-up while retaining the original Run and avoiding further input', async () => {
  await act(async () => root.render(null))
  const rpc = new AgentMuxRpcService({ execute: (...args) => bridge.controlOptions.execute(...args), coreClients: () => [{ hostId: 'local', client }] })
  const originalRun = structuredClone(session.run)
  await rpc.call('goal.start', { goalId: 'goal', sessionId: session.agentSessionId, operationId: 'original-follow-up', continuation: { intervalMs: 60_000, alignmentRevision: 1 } }, { principal: { kind: 'user', id: 'fixture-human' } })
  expect(manager.list()).toEqual([expect.objectContaining({ status: 'active', agentSessionId: session.agentSessionId })])
  const before = [...writes], lifecycle = noLifecycleChange()
  await demands.proposeGrounding('goal', report()); await publish(); await mount()
  await click('Accept and finish')
  await settled(() => expect(manager.list()[0]!.status).toBe('stopped'))
  expect((await demands.get('goal'))!.status).toBe('done')
  expect((await client.agentSession(session.agentSessionId)).run).toEqual(originalRun)
  expect(writes).toEqual(before)
  for (const call of lifecycle) expect(call).not.toHaveBeenCalled()
})
