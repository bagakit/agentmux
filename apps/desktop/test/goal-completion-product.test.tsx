// @vitest-environment happy-dom
import { bridge, demands, client, root, container, session, writes, manager, hostService, sourceCli, directory } from './helpers/current-demand-product'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { act, createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { openDemandStore } from '@agentmux/demand'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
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
  expectedSubmissionId: submission, acceptGaps, ...(finish === undefined ? {} : { finish, ...(finish ? { expectedWorkRound: 0 } : {}) }) })
function noLifecycleChange() {
  return [vi.spyOn(api.sessions, 'stop'), vi.spyOn(api.sessions, 'restart'), vi.spyOn(api.sessions, 'interrupt')]
}

it('mounted original acceptance leaves work open, then explicit Finish goal uses preload and Main with the same reviewed result', async () => {
  await demands.proposeGrounding('goal', report()); await publish(); await mount()
  const expected = (await demands.get('goal'))!, originalRun = structuredClone(session.run), lifecycle = noLifecycleChange()
  const originalInput = [...writes], originalSessions = useAppStore.getState().sessions.map(item => item.control)
  expect([...container.querySelectorAll('.goals-detail .primary-button')].map(node => node.textContent?.trim())).toEqual(['Review results'])
  expect(button('Accept and finish').classList.contains('primary-button')).toBe(false)
  expect(button('Accept and keep open').classList.contains('primary-button')).toBe(false)
  await click('Review results')
  expect(container.querySelector('.goal-review--report .goal-review__disclosure[open]')).toBeTruthy()
  expect(accepts()).toEqual([])
  expect(await demands.get('goal')).toEqual(expected)
  await click('Accept and keep open')
  await settled(async () => expect((await demands.get('goal'))!.grounding!.acceptedAt).toBeGreaterThan(0))
  const acceptedGoal = (await demands.get('goal'))!
  expect(acceptedGoal.status).toBe('todo')
  expect(accepts()).toEqual([accepted(expected.grounding!.submissionId, false)])
  // Persistence can precede the renderer receiving the acceptance receipt.
  await settled(() => expect(row()?.querySelector('.goals-row__next')?.textContent).toBe('Accepted · Goal open'))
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

it('explicit gap completion without a separate review click preserves the reviewed gap through actual IPC and durable storage', async () => {
  await demands.proposeGrounding('goal', report('gap')); await publish(); await mount()
  const submission = (await demands.get('goal'))!.grounding!.submissionId
  expect([...container.querySelectorAll('.goals-grounding .primary-button')].map(node => node.textContent?.trim())).toEqual(['Review results'])
  expect(button('Accept gaps and keep open').disabled).toBe(false)
  await click('Accept with gaps and finish')
  await settled(async () => expect((await demands.get('goal'))!.status).toBe('done'))
  expect(accepts()).toEqual([accepted(submission, true, true)])
  expect((await demands.get('goal'))!.grounding).toMatchObject({ submissionId: submission, acceptedAt: expect.any(Number), checks: report('gap').checks })
})

it('shows three distinct current gaps and their impacts before accepting the exact report', async () => {
  const criteria = [
    { id: 'format', text: 'Export shows the selected date format', note: 'The date still uses the default format.' },
    { id: 'metadata', text: 'Export includes search metadata', note: 'Search requires one extra manual step.' },
    { id: 'validation', text: 'Invalid rows are rejected before export', note: 'Invalid rows can reach the downstream reader.' }
  ]
  const alignment = await demands.proposeAlignment('goal', { summary: 'A reviewed export.', criteria: criteria.map(({ id, text }) => ({ id, text })), openQuestions: [] })
  const revision = alignment.demand.alignment!.revision
  await demands.confirmAlignment('goal', revision)
  const result = { alignmentRevision: revision, summary: 'The export report.', checks: criteria.map(({ id, note }) => ({
    criterionId: id, outcome: 'gap' as const, evidence: ['original-result.log'], note
  })) }
  const { demand: submitted } = await demands.proposeGrounding('goal', result)
  await publish(); await mount()
  const gaps = container.querySelector<HTMLElement>('[aria-label="Checks needing attention"]')!
  const finish = button('Accept with gaps and finish')
  expect(gaps).not.toBeNull()
  expect(gaps.closest('details')).toBeNull()
  expect(gaps.compareDocumentPosition(finish) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  for (const { id, text, note } of criteria) {
    const check = gaps.querySelector(`[data-goal-criterion-id="${id}"]`)!
    expect(check.textContent).toContain(text)
    expect(check.textContent).toContain(note)
    expect(check.querySelector('details')?.open).toBe(false)
    expect(container.querySelectorAll(`[data-goal-success-criterion="${id}"]`)).toHaveLength(1)
  }
  await click('Accept with gaps and finish')
  await settled(async () => expect((await demands.get('goal'))!.status).toBe('done'))
  expect(accepts()).toEqual([{ ...accepted(submitted.grounding!.submissionId, true, true), expectedAlignmentRevision: revision }])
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
  expect(row()?.querySelector('.goals-row__next')?.textContent).toBe('Accepted · Goal open')
  expect(useAppStore.getState().demands.goal!.dispatches).toEqual((await demands.get('goal'))!.dispatches)
  expect(container.querySelector('.goals-detail')?.textContent).toMatch(/Start|Original input/iu)
  expect(button('Finish goal')).toBeTruthy()
})

it('a stale explicit finish cannot close or accept a replacement report, and reload never retries the acknowledgement', async () => {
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

it('an explicit closure sends a retained Done Goal to History without accepting its report', async () => {
  await demands.proposeGrounding('goal', report())
  await demands.update('goal', { status: 'done' })
  const originalAt = Date.now() - 60 * 86_400_000
  await demands.addActivity('goal', { id: 'old-closure', kind: 'closure', message: 'An original closure note.', actorId: 'agent', createdAt: originalAt })
  const before = (await demands.get('goal'))!
  await publish(); await mount()
  expect(row()?.textContent).toContain('Marked done · Result not accepted')
  const real = bridge.invoke.getMockImplementation()!
  let closureRequests = 0
  bridge.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
    const response = await real(channel, ...args)
    if (channel === 'goals:execute' && (args[0] as { operation?: string }).operation === 'demand.close') {
      closureRequests++
      throw new Error('Original closure reply unavailable')
    }
    return response
  })
  const form = container.querySelector<HTMLFormElement>('.goals-detail__closure form')!
  await act(async () => {
    form.closest('details')!.open = true
    const reason = form.querySelector('textarea')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reason, 'Work was superseded.')
    reason.dispatchEvent(new Event('input', { bubbles: true }))
    const source = form.querySelector('select')!
    source.value = 'old-closure'
    source.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await click('Save closure decision')
  await settled(async () => expect((await demands.get('goal'))?.closures).toHaveLength(1))
  await settled(() => expect(button('Check closure receipt')).toBeTruthy())
  await click('Check closure receipt')
  const saved = (await openDemandStore({ root: demands.root }).get('goal'))!
  expect(saved.closures![0]).toMatchObject({ reason: 'Work was superseded.', activityId: 'old-closure', originalAt,
    expectedUpdatedAt: before.updatedAt, by: { kind: 'user' } })
  expect(saved.grounding).toEqual(before.grounding)
  expect(saved.activities).toEqual(before.activities)
  expect(closureRequests).toBe(1)
  await settled(() => expect(container.querySelector('[data-goal-detail-stage]')?.textContent).toBe('Closed'))
  expect(container.querySelector('[aria-label="Goal closure"]')?.textContent).toContain('Work was superseded.')
  expect(container.querySelector('[data-goal-finite-start]')).toBeNull()
  expect(await import('../src/renderer/src/lib/mote-goals').then(mote => mote.moteCurrentGoals([useAppStore.getState().demands.goal!]))).toEqual([])
  expect((await import('../../mobile/src/goals/presentation')).mobileGoalConclusion(saved)).toBe('已结案')
  expect(row()).toBeNull()
  await click('Show goal history')
  expect(row()?.closest('.goals-history')).not.toBeNull()
  expect(row()?.getAttribute('data-goal-freshness')).toBe('history')
})

it('the original public closure receipt survives reopen and cannot be replayed by a different author or payload', async () => {
  const rpc = hostService
  const actor = { principal: { kind: 'user' as const, id: 'fixture-human' } }
  const before = await rpc.call('goal.inspect', { goalId: 'goal' }, actor)
  const request = { goalId: 'goal', expectedBasis: before.goal!.closureBasis!, operationId: 'fixture-closure', reason: 'Work was cancelled outside the Goal.' }
  await expect(rpc.call('goal.close', request, {})).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(rpc.call('goal.close', { ...request, expectedBasis: 'stale-basis' }, actor)).rejects.toThrow('closure basis changed')
  await expect(rpc.call('goal.close', { ...request, activityId: 'foreign' }, actor)).rejects.toThrow('original closure activity')
  expect((await demands.get('goal'))!.closures).toBeUndefined()
  await demands.addActivity('goal', { kind: 'board', message: 'An unrelated activity was recorded.', actorId: null })
  const first = await rpc.call('goal.close', request, actor)
  expect(first.goal.status).toBe('done')
  expect(first.receipt.closure).toMatchObject({ operationId: request.operationId, by: actor.principal })
  await expect(rpc.call('goal.start', { goalId: 'goal', sessionId: session.agentSessionId, operationId: 'new-after-close' }, actor))
    .rejects.toThrow('Reopen the closed Goal')
  expect((await demands.get('goal'))!.dispatches).toEqual([])
  await demands.update('goal', { status: 'todo' })
  const replay = await rpc.call('goal.close', request, actor)
  expect(replay.goal.status).toBe('todo')
  expect(replay.receipt.closure).toEqual({ ...first.receipt.closure, reopenedAt: expect.any(Number) })
  await expect(rpc.call('goal.close', { ...request, reason: 'Different reason.' }, actor)).rejects.toThrow('different request or author')
  await expect(rpc.call('goal.close', request, { principal: { kind: 'user', id: 'someone-else' } })).rejects.toThrow('different request or author')
  expect((await demands.get('goal'))!.closures).toEqual([replay.receipt.closure])
})

it('the Source CLI saves and inspects the same public closure on the Unix Host', async () => {
  const server = new AgentMuxControlServer({ socketPath: join(directory, 'closure.sock'),
    coreClients: () => [{ hostId: 'local', client }], goalControl: (request, context) => bridge.controlOptions.execute(request, context) })
  await server.start()
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGENTMUX_') && !key.startsWith('CTXMUX_')))
    const cli = async (...args: string[]) => JSON.parse((await promisify(execFile)(process.execPath,
      [sourceCli, '--endpoint', 'unix:' + server.path, 'goal', ...args], { env, timeout: 10_000 })).stdout)
    const before = await cli('inspect', '--goal', 'goal')
    const saved = await cli('close', '--goal', 'goal', '--basis', before.result.goal.closureBasis,
      '--reason', '  The requested work was withdrawn.  ', '--operation-id', 'cli-closure')
    expect(saved).toMatchObject({ ok: true, result: { receipt: { goalId: 'goal',
      closure: { operationId: 'cli-closure', reason: 'The requested work was withdrawn.' } } } })
    const inspected = await cli('inspect', '--goal', 'goal')
    expect(inspected.result.goal.closures).toEqual([saved.result.receipt.closure])
  } finally { await server.stop() }
}, 15_000)

it('retains the original Finish receipt after reopening without accepting or closing the new round', async () => {
  const actor = { principal: { kind: 'user' as const, id: 'fixture-human' } }
  const original = await demands.proposeGrounding('goal', report())
  const request = { goalId: 'goal', expectedAlignmentRevision: 1, expectedSubmissionId: original.demand.grounding!.submissionId,
    acceptGaps: false, finish: true, expectedWorkRound: 0, operationId: 'finish-original-round' }
  const first = await hostService.call('goal.accept', request, actor)
  expect(first.goal.status).toBe('done')
  expect(first.receipt.closure?.result).toMatchObject({ expectedWorkRound: 0, submissionId: request.expectedSubmissionId })
  await demands.update('goal', { status: 'in_progress' })
  const current = await demands.proposeGrounding('goal', { ...report(), summary: 'Second round evidence' })
  const replay = await hostService.call('goal.accept', request, actor)
  expect(replay.receipt.closure).toEqual({ ...first.receipt.closure, reopenedAt: expect.any(Number) })
  expect(replay.goal).toMatchObject({ status: 'in_progress', workRound: 1, grounding: current.demand.grounding })
  await expect(hostService.call('goal.accept', { ...request, operationId: 'stale-round' }, actor)).rejects.toThrow(/work round changed/u)
  await expect(hostService.call('goal.accept', request, { principal: { kind: 'user', id: 'other-person' } })).rejects.toThrow(/different request or author/u)
  expect((await demands.get('goal'))!.grounding).toEqual(current.demand.grounding)
})

it.each(['done', 'cancelled'] as const)('refuses new Start against an ended %s round while preserving the report', async status => {
  const actor = { principal: { kind: 'user' as const, id: 'fixture-human' } }
  const submitted = await demands.proposeGrounding('goal', report())
  await demands.update('goal', { status })
  const before = await demands.get('goal')
  await expect(hostService.call('goal.start', { goalId: 'goal', sessionId: session.agentSessionId, operationId: 'new-start' }, actor)).rejects.toThrow(/Reopen/u)
  if (status === 'cancelled') {
    await expect(hostService.call('goal.accept', { goalId: 'goal', expectedAlignmentRevision: 1, expectedSubmissionId: submitted.demand.grounding!.submissionId,
      acceptGaps: false, finish: true, expectedWorkRound: 0, operationId: 'finish-cancelled' }, actor)).rejects.toThrow(/already closed/u)
  }
  expect(await demands.get('goal')).toEqual(before)
})

it('lists only the latest activity for the board and reads earlier entries on the original Goal', async () => {
  const actor = { principal: { kind: 'user' as const, id: 'fixture-human' } }
  const message = 'Long historical activity '.repeat(128)
  for (const index of [1, 2, 3]) await demands.addActivity('goal', { kind: 'board', actorId: null, message: message + index })
  const list = await hostService.call('goal.ls', { all: true, activity: 'latest' }, actor)
  const row = list.goals.find(goal => goal.id === 'goal')!
  expect(row.activityScope).toBe('latest')
  expect(row.activities?.map(entry => entry.message)).toEqual([message + '3'])
  expect(row.activityLog).toBeUndefined()
  const latest = await hostService.call('goal.inspect', { goalId: 'goal', activity: 'latest' }, actor)
  expect(latest.goal?.activities).toEqual(row.activities)
  expect(latest.goal?.activityScope).toBe('latest')
  const { goal } = await hostService.call('goal.inspect', { goalId: 'goal' }, actor)
  expect(goal?.activities?.slice(-3).map(entry => entry.message)).toEqual([message + '1', message + '2', message + '3'])
  expect(goal?.activityScope).toBeUndefined()
  expect(JSON.stringify(row).length).toBeLessThan(JSON.stringify(goal).length / 3)
})
