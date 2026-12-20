import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { openDemandStore } from '../src/demand-store.js'
import { goalTicketFindings, currentGoalGrounding, goalResultScope, goalClosureBasis, goalScopeReview } from '../src/goal-grounding.js'
import { parseGoalPlan, projectGoalPlan, type GoalPlanNodeInput, type GoalTicketRecheck } from '../src/goal-plan.js'
import { goalReviewFacts, alignmentConfirmationIssue, groundingAcceptanceIssue, parseAlignmentProposal } from '../src/goals.js'
import { currentGoalWorkStatus, demandResponsibilityScope } from '../src/responsibility.js'
import { goalTickets } from './helpers/goal-tickets.js'

const cleanup: string[] = []
afterEach(async () => { for (const path of cleanup.splice(0)) await rm(path, { recursive: true, force: true, maxRetries: 3 }) })
const manager = { kind: 'agent' as const, id: 'manager' }
const direction = { summary: 'Keep reading', boundaries: [{ id: 'place', is: 'stable paragraph', isNot: 'jump to end' }] }
const explanation = { reason: 'The previous check fails in the current build', evidence: ['checks/current.txt'] }
const node = (id: string, dependsOn: string[] = []): GoalPlanNodeInput => ({
  id, title: id, outcome: 'Observed ' + id, check: 'Verify ' + id, criterionIds: ['place'], dependsOn,
  executor: { agentSessionId: 'worker', hostId: 'local' } })

async function fixture(nodes: GoalPlanNodeInput[]) {
  const root = await mkdtemp(join(tmpdir(), 'goal-feedback-')); cleanup.push(root)
  const tickets = goalTickets(root), { store, id } = tickets
  await seedStoredDemand(store, { id: 'goal', title: 'Keep reading', status: 'in_progress', sessionIds: ['manager', 'worker'],
    supervisorSessionId: 'manager', assigneeSessionIds: ['manager', 'worker'] })
  await store.update('goal', { alignment: direction })
  await store.confirmAlignment('goal', 1)
  await tickets.revise('goal', { operationId: 'publish', expectedRevision: 0, alignmentRevision: 1, nodes }, manager)
  const read = async () => (await store.get('goal'))!
  const project = async () => {
    const goal = await read()
    return projectGoalPlan(goal.plan!, goal.delegations ?? [], goal.alignment!.criteria)
  }
  const dispatch = async (ticket: string, op = ticket, link = true) => {
    await store.prepareDelegation('goal', { operationId: op, sourceMessageId: 'source-' + op, hostId: 'local',
      ownerAgentSessionId: 'manager', ownerRunId: 'manager-run', workerAgentSessionId: 'worker', workerRunId: 'run-' + op,
      threadId: 'thread-' + op, text: 'Inspect current work', alignmentRevision: 1, criterionIds: ['place'], planNodeId: id(ticket) }, manager.id)
    if (link) await store.linkDelegation('goal', op, 'source-' + op, manager.id)
  }
  const report = async (op: string, outcome: 'met' | 'gap' = 'met') => tickets.submit('goal', op, { operationId: 'report-' + op, replyMessageId: 'reply-' + op, authorAgentSessionId: 'worker',
    grounding: { alignmentRevision: 1, summary: 'Observed ' + op, checks: [{ criterionId: 'place', outcome,
      evidence: ['checks/' + op + '.txt'], note: outcome === 'met' ? 'The paragraph remained visible.' : 'The paragraph disappeared.' }] } }, 'worker')
  const pass = async (ticket: string, op = ticket) => {
    await dispatch(ticket, op); await report(op)
    return tickets.review('goal', { operationId: 'review-' + op, nodeId: ticket, delegationOperationId: op, verdict: 'pass',
      check: { command: 'verify ' + ticket, result: 'observed', evidence: ['checks/' + op + '.txt'] }, note: '' }, { kind: 'agent', id: 'reviewer' })
  }
  const revision = (recheck: GoalTicketRecheck, operationId = 'verify', expectedRevision = 1) => ({ operationId, expectedRevision, alignmentRevision: 1, recheck, explanation })
  return { root, store, id, project, dispatch, read, report, pass, revision }
}

it('quotes a current Ticket finding without reviving a repaired gap or a stale check', async () => {
  const f = await fixture([node('audit'), node('repair', ['audit'])])
  await f.pass('audit')
  await f.pass('repair')
  const [audit, repair] = (await f.project()).nodes
  const finding = audit!.delegation!.report!.grounding.checks[0]!
  finding.outcome = 'gap'
  finding.note = 'Reading position changed.'
  const checks = [finding]
  expect(goalTicketFindings([audit!], checks).get('place')).toMatchObject({ title: 'audit', note: finding.note })
  expect(goalTicketFindings([{ ...audit!, staleCriteria: ['place'] }], checks).size).toBe(0)
  expect(goalTicketFindings([audit!, repair!], checks).size, 'The repair has a signed predecessor receipt').toBe(0)
  expect(goalTicketFindings([audit!, { ...repair!, review: null }], checks).size).toBe(1)
  expect(goalTicketFindings([audit!], [{ ...finding, outcome: 'unknown' }]).size).toBe(0)
  finding.outcome = 'unknown'
  expect(goalTicketFindings([audit!], checks).get('place')?.note).toBe(finding.note)
})

it('reopens only consumers of a lost signed delivery and converges on new evidence under the original identities', async () => {
  const f = await fixture([node('base'), node('child', ['base']), node('leaf', ['child']), node('independent')])
  for (const id of ['base', 'child', 'leaf', 'independent']) await f.pass(id)
  const before = await f.read(), original = currentGoalGrounding(before)!
  expect(groundingAcceptanceIssue(before.alignment, original)).toBeNull()
  const hash = before.plan!.reviews[0]!.completion!.hash
  const request = f.revision({ nodeId: f.id('base'), kind: 'delivery-lost', delegationOperationId: 'base', completionHash: hash })
  await expect(f.store.revisePlan('goal', { ...request, recheck: { nodeId: f.id('child'), kind: 'delivery-lost' as const,
    delegationOperationId: 'child', completionHash: hash } }, manager)).rejects.toThrow(/signed completion/)
  await f.store.revisePlan('goal', request, manager)
  await f.store.revisePlan('goal', request, manager)
  expect((await f.project()).nodes.map(i => i.state), 'only the proven dependency cone needs fresh evidence').toEqual(['ready', 'waiting', 'waiting', 'done'])
  const reopened = (await openDemandStore({ root: f.root }).get('goal'))!
  expect(reopened.plan!.history).toHaveLength(2)
  expect(reopened.plan!.reviews).toEqual(before.plan!.reviews)
  expect(reopened.delegations).toEqual(before.delegations)
  const redirected = structuredClone(reopened.plan!), entry = redirected.history.at(-1)!
  entry.recheck!.affected[2] = { nodeId: f.id('independent'), delegationOperationId: 'independent' }
  entry.changedNodes![2] = f.id('independent')
  expect(() => parseGoalPlan(redirected, { goalId: 'goal', delegations: reopened.delegations! })).toThrow(/completion chain/)
  expect(currentGoalGrounding(reopened)?.checks[0]?.outcome).toBe('unknown')
  await expect(f.store.acceptGrounding('goal', 1, original.submissionId)).rejects.toThrow()
  await expect(f.dispatch('child', 'too-early')).rejects.toThrow(/waiting/)
  await f.pass('base', 'base2')
  expect((await f.project()).nodes.map(i => i.state)).toEqual(['done', 'ready', 'waiting', 'done'])
  await expect(f.store.revisePlan('goal', { ...request, operationId: 'late', expectedRevision: 2 }, manager)).rejects.toThrow(/original dispatch/)
  await f.pass('child', 'child2'); await f.pass('leaf', 'leaf2')
  expect((await f.project()).done).toBe(4)
  const repaired = await f.read()
  expect(repaired.plan!.nodes).toEqual(before.plan!.nodes)
  expect(repaired.delegations!.at(-1)?.predecessors?.[0]?.completionHash).toBe(repaired.plan!.reviews.at(-2)?.completion?.hash)
  const fresh = currentGoalGrounding(repaired)!
  expect(fresh.submissionId).not.toBe(original.submissionId)
  expect(fresh.checks[0]?.outcome).toBe('met')
  expect(fresh.acceptedAt).toBeNull()
  expect(fresh.checks[0]?.evidence).not.toContain('checks/base.txt')
})

it('requires the original Run or explicit human takeover and a late reply never settles replacement work', async () => {
  const f = await fixture([node('a'), node('b'), node('c')])
  await f.dispatch('a'); await f.dispatch('b'); await f.dispatch('c', 'c', false)
  const request = (id: string, kind: 'execution-ended' | 'takeover', revision: number) =>
    f.revision({ nodeId: f.id(id), kind, delegationOperationId: id, workerRunId: 'run-' + id }, 'repair-' + id, revision)
  const confirm = vi.fn(async () => {})
  const receipt = { delegationOperationId: 'a', workerRunId: 'run-a', state: 'interrupted' as const, confirm }
  await expect(f.store.revisePlan('goal', request('a', 'execution-ended', 1), manager, [], undefined,
    { ...receipt, workerRunId: 'other' })).rejects.toThrow(/Run receipt/)
  const reopen = (revision: number, proof = receipt) =>
    f.store.revisePlan('goal', request('a', 'execution-ended', revision), manager, [], undefined, proof)
  await expect(reopen(2)).rejects.toThrow()
  expect(confirm).not.toHaveBeenCalled()
  await expect(reopen(1, { ...receipt, confirm: undefined } as unknown as typeof receipt)).rejects.toThrow(/Run receipt/)
  confirm.mockRejectedValueOnce(new Error('binding changed'))
  await expect(reopen(1)).rejects.toThrow('binding changed')
  expect((await f.read()).plan!.revision).toBe(1)
  await reopen(1)
  expect((await reopen(1)).replayed).toBe(true)
  expect(confirm).toHaveBeenCalledTimes(2)
  const person = { kind: 'user' as const, id: 'person' }
  await expect(f.store.revisePlan('goal', request('b', 'takeover', 2), manager)).rejects.toThrow(/person/)
  await expect(f.store.revisePlan('goal', request('c', 'takeover', 2), person)).rejects.toThrow(/dispatch/)
  await f.store.revisePlan('goal', request('b', 'takeover', 2), person)
  await f.report('a')
  const plan = await f.project()
  expect(plan.nodes[0]).toMatchObject({ state: 'ready', node: { executor: null }, delegation: null, attempts: 1 })
  expect(plan.nodes[1]).toMatchObject({ state: 'ready', node: { executor: null } })
  expect(plan.nodes[2]).toMatchObject({ state: 'unknown', unknown: ['dispatch-link'] })
  await f.pass('a', 'replacement')
  expect((await f.project()).nodes[0]).toMatchObject({ state: 'done', attempts: 2 })
})

it('retains one-sided counterexamples, rejects contradictions and rechecks assumptions on a new direction', async () => {
  const f = await fixture([node('a')]); await f.pass('a')
  const first = await f.read()
  expect(first.alignment?.boundaries).toEqual(direction.boundaries)
  expect(first.delegations?.[0]?.capturedCriteria[0]?.text, 'the negative example is frozen into the signed task').toContain('jump to end')
  await f.store.update('goal', { alignment: direction })
  expect((await f.read()).alignment?.revision).toBe(1)
  const changed = { summary: 'Keep reading', boundaries: [{ id: 'place', isNot: 'lose my place' }] }
  await f.store.update('goal', { alignment: changed })
  const next = await f.read()
  expect(next.alignment).toMatchObject({ ...changed, revision: 2, confirmedAt: null })
  expect((await f.project()).nodes[0]?.unknown).toContain('criteria')
  expect(alignmentConfirmationIssue({ ...next.alignment!, openQuestions: ['Which audience?'] })).toMatch(/open questions/)
  expect(() => parseAlignmentProposal({ ...changed, criteria: [{ id: 'place', text: 'Other scope' }] })).toThrow(/conflicts/)
  expect(() => parseAlignmentProposal({ ...changed, boundaries: [{ id: 'place' }] })).toThrow(/counterexample/)
})

it('adds one bounded receipt as unrelated Tickets grow and retains every original proof on reopen', async () => {
  const bytes = []
  for (const size of [0, 64]) {
    const f = await fixture([node('root'), ...Array.from({ length: size }, (_, i) => node('unrelated-' + i))])
    await f.pass('root')
    const before = (await f.read()).plan!
    await f.store.revisePlan('goal', f.revision({ nodeId: f.id('root'), kind: 'delivery-lost',
      delegationOperationId: 'root', completionHash: before.reviews[0]!.completion!.hash }), manager)
    const after = (await openDemandStore({ root: f.root }).get('goal'))!.plan!
    expect(after.history.slice(0, -1)).toEqual(before.history)
    expect(after.reviews).toEqual(before.reviews)
    expect(after.history.at(-1)?.recheck?.affected).toEqual([{ nodeId: f.id('root'), delegationOperationId: 'root' }])
    bytes.push(Buffer.byteLength(JSON.stringify(after.history.at(-1))))
  }
  expect(bytes[1]).toBe(bytes[0])
  expect(bytes[0]).toBeLessThan(1024)
})

it('retains an in-flight consumer and uses the exact late delivery to revisit outdated prerequisites', async () => {
  const f = await fixture([node('base'), node('running', ['base'])])
  await f.pass('base'); await f.dispatch('running')
  const before = await f.read()
  await f.store.revisePlan('goal', f.revision({ nodeId: f.id('base'), kind: 'delivery-lost', delegationOperationId: 'base',
    completionHash: before.plan!.reviews[0]!.completion!.hash }), manager)
  expect((await f.project()).nodes[1]).toMatchObject({ state: 'unknown', unknown: ['predecessors'], delegation: { operationId: 'running' } })
  const request = (deliveryHash: string) => f.revision({ kind: 'dependency-changed', nodeId: f.id('running'),
    delegationOperationId: 'running', deliveryHash }, 'stale', 2)
  await expect(f.store.revisePlan('goal', request('a'.repeat(64)), manager)).rejects.toThrow(/original report/)
  await f.report('running')
  const hash = (await f.read()).delegations!.at(-1)!.report!.delivery!.hash
  await f.store.revisePlan('goal', request(hash), manager)
  expect((await f.project()).nodes[1]?.state).toBe('waiting')
  await f.pass('base', 'fixed')
  await f.pass('running', 'current')
  expect((await f.project()).done).toBe(2)
  expect((await f.read()).delegations![1]!.report!.delivery!.hash).toBe(hash)
})

const observed = (summary: string) => ({ alignmentRevision: 1, summary,
  checks: [{ criterionId: 'place', outcome: 'met' as const, evidence: ['checks/current.txt'], note: 'Checked original criterion' }] })

it('requires a new independent submission after reopening even for the same criteria and report body', async () => {
  const { root, store, pass, project, id } = await fixture([node('signed'), node('unused')])
  await pass('signed')
  const proposal = observed('Checked the original paragraph')
  const submit = (operationId: string, expectedUpdatedAt?: number) =>
    openDemandStore({ root }).update('goal', { grounding: proposal }, { operationId, ...(expectedUpdatedAt !== undefined && { expectedUpdatedAt }) })
  const before = (await submit('original-report')).demand
  const alias = await submit('same-body')
  expect(alias.demand.grounding).toEqual(before.grounding)
  const read = async () => (await openDemandStore({ root }).get('goal'))!
  const original = { submissionId: before.grounding!.submissionId, workRound: 0, nodeIds: [id('unused')] }
  const revise = (retire: typeof original, expectedRevision: number) => store.revisePlan('goal',
    { operationId: 'retire', alignmentRevision: 1, expectedRevision, explanation, retire }, manager)
  expect(goalScopeReview(await read(), await project())).toEqual({ ...original, nodeIds: new Set(original.nodeIds) })
  const stopped = await store.update('goal', { status: 'done' })
  await expect(store.update('goal', { status: 'in_progress', grounding: proposal },
    { operationId: 'reopen-with-report', expectedUpdatedAt: stopped.demand.updatedAt })).rejects.toThrow(/Reopen the Goal first/)
  expect(await read()).toEqual(stopped.demand)
  await store.update('goal', { status: 'in_progress' })
  await expect(revise(original, 1)).rejects.toThrow(/unused Tickets/)
  await store.revisePlan('goal', { operationId: 'append', alignmentRevision: 1, appendNodes: [node('new')] }, manager)
  const reopened = await read()
  expect(reopened.grounding).toEqual(before.grounding)
  expect(reopened.alignment).toEqual(before.alignment)
  expect(reopened.workRound).toBe(1)
  const renewed = { ...original, workRound: reopened.workRound!, nodeIds: reopened.plan!.nodes.slice(1).map(ticket => ticket.id) }
  const forged = { groundingWorkRound: reopened.workRound, grounding: proposal }
  await expect(store.update('goal', forged)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  for (const operation of ['original-report', 'same-body'])
    await expect(submit(operation)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(revise(renewed, reopened.plan!.revision)).rejects.toThrow(/unused Tickets/)
  expect(await read()).toEqual(reopened)
  expect(goalScopeReview(reopened, await project())).toBeUndefined()
  const next = async () => (await openDemandStore({ root }).readActivePlans({ goalId: 'goal' }))[0]!.nodes.map(ticket => ticket.next)
  expect(await next()).toEqual(['dispatch', 'dispatch'])
  await expect(submit('unrecorded-report')).rejects.toThrow(/current Goal version/)
  await expect(submit('unrecorded-report', before.updatedAt)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect(await read()).toEqual(reopened)
  const fresh = (await submit('new-report', reopened.updatedAt)).demand.grounding!
  expect(fresh.submissionId).not.toBe(original.submissionId)
  await expect(submit('new-report')).resolves.toMatchObject({ replayed: true })
  await expect(submit('original-report')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect((await openDemandStore({ root }).proposeGrounding('goal', proposal)).demand.grounding).toEqual(fresh)
  expect(await next()).toEqual(['review-scope', 'review-scope'])
  await expect(revise(renewed, 2)).rejects.toThrow(/unused Tickets/)
  await expect(revise({ ...original, submissionId: fresh.submissionId }, 2)).rejects.toThrow(/unused Tickets/)
  await revise({ ...renewed, submissionId: fresh.submissionId }, 2)
  const saved = await read()
  expect(saved.plan!.reviews).toEqual(before.plan!.reviews)
  expect(saved.delegations).toEqual(before.delegations)
  expect(saved.plan!.history.at(-1)?.retiredFor).toEqual({ submissionId: fresh.submissionId, workRound: 1 })
  expect((await project()).nodes.map(ticket => ticket.state)).toEqual(['done', 'cancelled', 'cancelled'])
})

it('binds a compound rename to the original report while ignoring a renamed project label', async () => {
  const { root, store } = await fixture([node('unused')])
  const patch = { title: 'Checked', projectId: 'project', projectName: 'Original label', grounding: observed('First check') }
  const options = { operationId: 'rename-and-report' }
  const accepted = await store.update('goal', patch, options)
  const current = openDemandStore({ root })
  await expect(current.update('goal', patch, options)).resolves.toMatchObject({ replayed: true, revision: accepted.revision })
  await expect(current.update('goal', { ...patch, projectName: 'New label' }, options))
    .resolves.toMatchObject({ replayed: true, revision: accepted.revision })
  await expect(current.update('goal', { ...patch, grounding: observed('Another check') }, options)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(current.update('goal', { title: patch.title }, options)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect(await current.get('goal')).toEqual(accepted.demand)
  const { title, ...report } = patch
  const rename = { operationId: 'rename-only' }
  const original = await store.update('goal', { title }, rename)
  await expect(current.update('goal', report, rename)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(current.update('goal', { title }, rename)).resolves.toMatchObject({ replayed: true, revision: original.revision })
  await store.update('goal', report, { operationId: 'report-only' })
  const renamed = await store.update('goal', { projectId: patch.projectId, projectName: 'New label' })
  await expect(current.update('goal', patch, options)).resolves.toMatchObject({ replayed: true, demand: renamed.demand })
  await expect(current.update('goal', { ...report, projectName: 'New label' }, { operationId: 'report-only' }))
    .resolves.toMatchObject({ replayed: true })
})

it('refuses a rename that would consume an existing report operation without recording a failed rename', async () => {
  const { store } = await fixture([node('unused')])
  const patch = { grounding: observed('Checked before renaming') }, options = { operationId: 'original-report' }
  const original = await store.update('goal', patch, options)
  await expect(store.update('goal', { title: 'Conflicting rename' }, options)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(store.update('goal', patch, options)).resolves.toMatchObject({ replayed: true, revision: original.revision })
  const another = await store.create({ title: 'Another Goal' })
  await expect(store.update(another.demand.id, { title: 'Rejected change' }, { ...options, expectedRevision: original.revision }))
    .rejects.toMatchObject({ code: 'INVALID_INPUT' })
  const before = await store.snapshot()
  await expect(openDemandStore({ root: store.root }).update('goal', patch, options)).resolves.toMatchObject({ replayed: true })
  expect(await store.snapshot()).toEqual(before)
})

it('rebuilds the obsolete scope index without changing the original Goal', async () => {
  const { root, store } = await fixture([node('unused')])
  const before = await store.snapshot()
  const index = new DatabaseSync(join(root, 'active-goals.sqlite'))
  try {
    index.exec(`UPDATE active_generation SET snapshot = 'ticket-scope-review:' || substr(snapshot, instr(snapshot, ':') + 1);
      UPDATE active_goal SET content = json_set(content, '$.nodes[0].next', 'review-scope')`)
  } finally { index.close() }
  const reopened = openDemandStore({ root })
  const read = () => reopened.readActivePlans({ goalId: 'goal' })
  await expect(read()).rejects.toMatchObject({ code: 'READ_FAILED' })
  await vi.waitFor(async () => expect((await read())[0]?.nodes[0]?.next).toBe('dispatch'))
  expect(await reopened.snapshot()).toEqual(before)
})

it('replays the exact original report without rolling back later evidence, edits or acceptance', async () => {
  const { root, store, pass, read } = await fixture([node('signed')])
  await pass('signed')
  const first = { grounding: observed('Original evidence'), priority: 'high' as const }
  const submit = (patch = first) => openDemandStore({ root }).update('goal', patch, { operationId: 'original-report' })
  const original = await submit()
  await expect(submit()).resolves.toMatchObject({ replayed: true, revision: original.revision })
  const updated = (await store.update('goal', { grounding: observed('New evidence'), priority: 'low' })).demand
  const accepted = await store.acceptGrounding('goal', 1, currentGoalGrounding(updated)!.submissionId)
  await expect(submit({ ...first, grounding: observed('Different evidence') })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(submit()).resolves.toMatchObject({ replayed: true, revision: accepted.revision })
  expect(await read()).toEqual(accepted.demand)
  await store.update('goal', { status: 'done' })
  const next = await store.update('goal', { status: 'in_progress' })
  await expect(submit()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect(await read()).toEqual(next.demand)
})

it('keeps an accepted independent source in its own round when the same report is submitted again', async () => {
  const { root, store, pass, read, project } = await fixture([node('signed')])
  await pass('signed')
  const proposal = observed('Verified original result')
  const submitted = (await store.proposeGrounding('goal', proposal)).demand
  const accepted = (await store.acceptGrounding('goal', 1, currentGoalGrounding(submitted)!.submissionId)).demand
  await store.update('goal', { status: 'cancelled' })
  await store.update('goal', { status: 'in_progress' })
  await store.revisePlan('goal', { operationId: 'append', alignmentRevision: 1, appendNodes: [node('unused')] }, manager)
  const reopened = (await openDemandStore({ root }).get('goal'))!
  expect(reopened.acceptedGroundingSource).toEqual(submitted.grounding)
  expect(goalScopeReview(reopened, await project())).toBeUndefined()
  await store.proposeGrounding('goal', proposal)
  const current = await read()
  expect(current.acceptedResults).toEqual([accepted.grounding])
  expect(goalScopeReview(current, await project())?.submissionId).toBe(current.grounding!.submissionId)
})

it('keeps acceptance readable without carrying a retired plan into the next responsibility review', async () => {
  const { root, store, project, id } = await fixture([node('unused')])
  const proposal = observed('Original verification')
  const submit = async () => (await store.proposeGrounding('goal', proposal)).demand
  const read = async () => (await openDemandStore({ root }).get('goal'))!
  const original = await submit()
  await store.revisePlan('goal', { operationId: 'retire', alignmentRevision: 1, expectedRevision: 1, explanation,
    retire: { submissionId: original.grounding!.submissionId, nodeIds: [id('unused')], workRound: 0 } }, manager)
  const result = currentGoalGrounding(await read())!
  const accepted = (await store.acceptGrounding('goal', 1, result.submissionId)).demand.grounding!
  await store.update('goal', { status: 'done' })
  await store.update('goal', { status: 'in_progress' })
  const reopened = await read()
  expect(reopened.grounding).toEqual(accepted)
  expect(reopened.acceptedGroundingSource).toEqual(original.grounding)
  expect(currentGoalWorkStatus(reopened, await project())).toBe('in_progress')
  const pending = currentGoalGrounding(reopened)!
  expect(pending.submissionId).not.toBe(accepted.submissionId)
  expect(pending.checks[0]?.outcome).toBe('unknown')
  expect(JSON.parse(demandResponsibilityScope(reopened))).toMatchObject({ workRound: 1, acceptedAt: null, grounding: pending.submissionId })
  await expect(store.acceptGrounding('goal', 1, accepted.submissionId)).rejects.toThrow(/changed/)
  await store.revisePlan('goal', { operationId: 'append', alignmentRevision: 1, appendNodes: [node('follow-up')] }, manager)
  expect(goalScopeReview(await read(), await project())).toBeUndefined()
  const { groundingWorkRound: _missing, ...unmarked } = await submit()
  expect(goalScopeReview(unmarked, await project())).toBeUndefined()
  const scope = goalScopeReview(await read(), await project())!
  await store.revisePlan('goal', { operationId: 'retire-again', alignmentRevision: 1, expectedRevision: 3, explanation,
    retire: { ...scope, nodeIds: [...scope.nodeIds] } }, manager)
  const reviewed = await read()
  expect(reviewed.acceptedResults).toEqual([accepted])
  expect(currentGoalWorkStatus(reviewed, await project())).toBe('in_review')
  expect(JSON.parse(demandResponsibilityScope(reviewed)).grounding).toBe(currentGoalGrounding(reviewed)!.submissionId)
})

it('keeps unattempted work when a new Ticket reports a counterexample to the current independent check', async () => {
  const { store, project, dispatch, report, read, id } = await fixture([node('audit'), node('unused')])
  await store.proposeGrounding('goal', observed('Verified original result'))
  const scope = goalScopeReview(await read(), await project())!
  expect(scope.nodeIds.has(id('unused'))).toBe(true)
  await dispatch('audit')
  await report('audit', 'gap')
  const before = await read()
  await expect(store.revisePlan('goal', { operationId: 'retire', alignmentRevision: 1, expectedRevision: 1, explanation,
    retire: { ...scope, nodeIds: [id('unused')] } }, manager)).rejects.toThrow(/unused Tickets/)
  expect(await read()).toEqual(before)
  expect(goalScopeReview(before, await project())).toBeUndefined()
})

it('revalidates independent evidence, occupied work and the entire dependency branch under the original writer', async () => {
  const f = await fixture([node('root'), node('child', ['root']), node('other')])
  const apply = (submissionId: string, ...ids: string[]) => f.store.revisePlan('goal', {
    operationId: 'scope', alignmentRevision: 1, expectedRevision: 1, explanation,
    retire: { submissionId, workRound: 0, nodeIds: ids.map(f.id) } }, manager)
  await f.store.update('goal', { grounding: observed('Before change') })
  const old = (await f.read()).grounding!.submissionId
  await f.store.update('goal', { grounding: observed('Current') })
  const current = (await f.read()).grounding!.submissionId
  expect(await apply(old, 'child').then(() => true, () => false), 'a superseded report cannot retire work').toBe(false)
  expect(await apply(current, 'root').then(() => true, () => false), 'a dependent cannot lose its prerequisite').toBe(false)
  await f.dispatch('other', 'pending', false)
  await expect(apply(current, 'other')).rejects.toThrow(/unused Tickets/)
  const before = await f.read()
  await apply(current, 'root', 'child')
  await apply(current, 'root', 'child')
  const after = (await openDemandStore({ root: f.root }).get('goal'))!
  expect(after.delegations).toEqual(before.delegations)
  expect(after.plan!.history).toHaveLength(2)
  expect(after.plan!.history.at(-1)).toMatchObject({ retiredFor: { submissionId: current, workRound: 0 }, changedNodes: ['root', 'child'].map(f.id), explanation })
  expect(after.plan!.reviews).toEqual([])
  expect((await f.project()).nodes.map(item => item.state)).toEqual(['cancelled', 'cancelled', 'unknown'])
  expect(currentGoalGrounding(after)?.checks[0]?.outcome).toBe('unknown')
})

it('keeps unsupported reports, open claims and their transitive prerequisites outside scope review', async () => {
  const f = await fixture([node('root'), node('mid', ['root']), node('end', ['mid']), { ...node('claim'), executor: null }, node('free')])
  const read = async () => [...(goalScopeReview(await f.read(), await f.project())?.nodeIds ?? [])]
  await f.store.update('goal', { grounding: { ...observed('Missing evidence'),
    checks: [{ ...observed('').checks[0]!, evidence: [] }] } })
  expect(await read()).toEqual([])
  await f.store.changePlanAssignment('goal', 1, 'open', { nodeId: f.id('claim'), assignment: { kind: 'open' } }, manager, () => {})
  await f.store.update('goal', { grounding: observed('New evidence') })
  const goal = await f.read(), branch = await f.project()
  // Another live consumer still needs the intermediate artifact.
  branch.nodes[2]!.node.criterionIds = ['another']
  expect([...(goalScopeReview(goal, branch)?.nodeIds ?? [])]).toEqual([f.id('free')])
  expect(await read()).toEqual(['root', 'mid', 'end', 'free'].map(f.id))
})

it('writes one bounded scope decision and retains unrelated proofs after reopening', async () => {
  const sizes: number[] = []
  for (const count of [0, 100]) {
    const f = await fixture([node('unused'), ...Array.from({ length: count }, (_, i) => node('unrelated-' + i))])
    await f.store.update('goal', { grounding: observed('Verified') })
    const before = await f.read(), report = before.grounding!
    await f.store.revisePlan('goal', { expectedRevision: 1, alignmentRevision: 1, operationId: 'retire', explanation,
      retire: { workRound: 0, nodeIds: [f.id('unused')], submissionId: report.submissionId } }, manager)
    const saved = (await openDemandStore({ root: f.root }).get('goal'))!
    expect(saved.plan!.history.slice(0, -1)).toEqual(before.plan!.history)
    expect(saved.plan!.nodes.slice(1)).toEqual(before.plan!.nodes.slice(1))
    expect(saved.grounding).toEqual(report)
    sizes.push(Buffer.byteLength(JSON.stringify(saved.plan!.history.at(-1))))
  }
  expect(sizes[0]).toBeLessThan(650)
  expect(sizes[1]).toBe(sizes[0])
})

it('shows a pending human decision in the completed Ticket index and restores the original review when answered', async () => {
  const f = await fixture([node('base')])
  await f.pass('base')
  const goal = await f.read()
  const states = async () => (await openDemandStore({ root: f.root }).readActivePlans({ goalId: goal.id })).map(p => p.resultState)
  expect(await states()).toEqual(['verify-scope'])
  const pending = await f.store.decideGoal(goal.id, 'ask', { kind: 'ask', basis: goalClosureBasis(goal), question: 'Keep this layout?',
    context: 'The paragraph remained visible.', recommendedId: 'keep', options: [
      { id: 'keep', label: 'Keep', consequence: 'Use the verified layout.' },
      { id: 'revise', label: 'Revise', consequence: 'Review the compact layout next.' }
    ] }, { ...manager, hostId: 'local', runtimeId: 'owner-runtime' }, goal.updatedAt)
  expect(await states()).toEqual(['awaiting-decision'])
  const handoff = { operationId: 'transfer', basis: 'current', hostId: 'local', agentSessionId: 'mote', delivery: 'confirmed' as const }
  const grounding = currentGoalGrounding(goal)
  const review = { status: 'in_review' as const, alignment: goal.alignment, grounding,
    resultScope: goalResultScope(goal, grounding), closeoutHandoff: handoff }
  expect(goalReviewFacts({ ...pending.demand, ...review })).toMatchObject({ step: 'awaiting-decision', checkScope: false })
  expect(goalReviewFacts(review)).toMatchObject({ step: 'mote-verifying', ready: true, checkScope: false })
  expect(goalReviewFacts({ ...review, closeoutHandoff: { ...handoff, delivery: 'unconfirmed' } }).step).toBe('handoff-unconfirmed')
  await f.store.decideGoal(goal.id, 'choose', { kind: 'answer', decisionId: 'ask', optionId: 'keep' }, { kind: 'user', id: 'reader' }, pending.demand.updatedAt)
  expect(await states()).toEqual(['verify-scope'])
})

it('distinguishes signed Ticket evidence from a separate check of the full Goal without rewriting acceptance', async () => {
  const f = await fixture([node('base')])
  await f.pass('base')
  const goal = await f.read(), report = currentGoalGrounding(goal)!
  expect(goalResultScope(goal, report)).toEqual({ submissionId: report.submissionId, ticketOnly: ['place'] })
  const independent = { ...goal, grounding: { ...report, submissionId: 'standalone', summary: 'Separate inspection of the full criterion' } }
  const next = currentGoalGrounding(independent)!
  expect(next.submissionId).not.toEqual(report.submissionId)
  const review = { status: 'in_review' as const, alignment: goal.alignment, grounding: report, resultScope: goalResultScope(goal, report) }
  expect(goalReviewFacts(review)).toMatchObject({ checkScope: true, ready: true })
  expect(goalReviewFacts({ ...review, grounding: next })).toMatchObject({ checkScope: false, ready: true })
  expect(goalResultScope(independent, next)).toBeUndefined()
  expect(goalResultScope(goal, { ...report, acceptedAt: 1 })).toBeUndefined()
  expect((await f.read()).grounding).toEqual(goal.grounding)
})
