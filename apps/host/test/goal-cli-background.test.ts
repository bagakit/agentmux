import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { formatAmuxObjectLink, parseGoalLink } from '@agentmux/core/sharing'
import { openDemandStore } from '@agentmux/demand'
import { crossHostOwner, type CrossHostCleanup } from './helpers/goal-cross-host-fixture.js'
import { workspaceProjectId } from '../src/workspace-projects.js'

const cleanup: CrossHostCleanup = []
beforeEach(() => {
  vi.stubEnv('NODE_OPTIONS', [process.env.NODE_OPTIONS, '--import ' + resolve('apps/host/test/goal-planning-discussion-node-loader.mjs')].filter(Boolean).join(' '))
})
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const proposal = { summary: 'Deliver a checked outcome', criteria: [{ id: 'result', text: 'Independently verified' }], openQuestions: [] }
const create = ['goal', 'create', '--title', 'Preserve this Goal', '--risk', 'low', '--confirm', 'user']
const supervisor = ['--supervisor', 'supervisor', '--assignees', '["supervisor"]']
const errorCode = (receipt: { code: number | null; stderr: string }) => {
  expect(receipt.code).toBe(1)
  const line = receipt.stderr.split('\n').findLast(value => value.startsWith('{'))
  expect(line, receipt.stderr).toBeDefined()
  return JSON.parse(line!).error.code
}

it('Goal link reads the original Goal and Ticket through the real CLI without a Desktop', async () => {
  const owner = await crossHostOwner(cleanup, 'background-link', ['supervisor'])
  const { goal } = await owner.call(null, [...create, ...supervisor])
  const { id, address } = goal
  await owner.call('supervisor', ['goal', 'update', '--goal', id, '--alignment', JSON.stringify(proposal)])
  const plan = await owner.call('supervisor', ['goal', 'plan', 'append', '--goal', id, '--alignment-revision', '1',
    '--operation-id', 'append-original', '--input', '-'], {
    nodes: [{ id: 'draft', title: 'Verification', outcome: 'Evidence', dependsOn: [], criterionIds: ['result'], check: 'verify', executor: null }],
  })
  const ticket = parseGoalLink(plan.ticketLinks[0])
  const text = (link: string) => ['goal', 'inspect', '--link', link]
  const qualified = { kind: 'goal' as const, goalId: id, runtimeId: address.runtimeId, namespace: address.namespace }
  for (const link of [address.goalUrl, address.planUrl, plan.ticketLinks[0], formatAmuxObjectLink({ ...qualified, nodeId: ticket.nodeId! })]) {
    const read = await owner.call('supervisor', text(link))
    expect(read.goal).toMatchObject({ id, address, plan: { nodes: [{ id: ticket.nodeId, title: 'Verification' }] } })
  }
  const wrongOwner = formatAmuxObjectLink({ ...qualified, namespace: 'different-store' })
  expect(errorCode(await owner.cli('supervisor', text(wrongOwner)))).toBe('CONTROL_REQUEST_CONFLICT')
  const unknownTicket = (await owner.call('supervisor', ['goal', 'plan', 'append', '--goal', id, '--alignment-revision', '1',
    '--operation-id', 'append-distinct', '--input', '-'], {
    nodes: [{ id: 'distinct', title: 'Another verification', outcome: 'Evidence', dependsOn: [], criterionIds: ['result'], check: 'verify', executor: null }],
  })).plan.nodes[1].id
  // A correctly formed Ticket ID still needs membership in this Goal.
  const old = await openDemandStore({ root: join(owner.original.root, 'demands') }).create({ title: 'Older Goal', description: '' })
  const olderId = old.demand.id
  expect(errorCode(await owner.cli('supervisor', text('amux://goal/' + encodeURIComponent(olderId))))).toBe('CONTROL_REQUEST_CONFLICT')
  expect(errorCode(await owner.cli('supervisor', text(formatAmuxObjectLink({ ...qualified, goalId: olderId, nodeId: unknownTicket }))))).toBe('TICKET_UNKNOWN')
  expect((await owner.call('supervisor', ['goal', 'inspect', '--goal', olderId])).goal.id).toBe(olderId)
  expect(errorCode(await owner.cli('supervisor', [...text(address.goalUrl), '--goal', id]))).toBe('INVALID_CLI_ARGUMENT')
  expect(owner.original.rawInput).not.toHaveBeenCalled()
  expect(owner.native.input).not.toHaveBeenCalled()
})

it('Goal patch saves and clears original Desktop properties through the real CLI', async () => {
  const owner = await crossHostOwner(cleanup, 'background-edit', ['supervisor'])
  const parent = (await owner.call(null, ['goal', 'create', '--title', 'Parent', '--risk', 'low', '--confirm', 'user'])).goal
  const { goal } = await owner.call(null, [...create, ...supervisor])
  const edit = (updatedAt: number) => ['goal', 'update', '--goal', goal.id, '--expected-updated-at', String(updatedAt), '--input', '-']
  const projectId = workspaceProjectId({ id: 'original-project', name: 'Original project', hostId: 'local', path: owner.original.root })
  const fields = { tags: ['release'], plannedStartAt: fixtureEpoch(2), targetAt: fixtureEpoch(3), phaseIndex: 2, parentGoalId: parent.id, projectId }
  const edited = await owner.call('supervisor', edit(goal.updatedAt), { ...fields, description: 'Original accepted scope', alignment: proposal })
  expect(edited.goal).toMatchObject({ id: goal.id, ...fields, description: 'Original accepted scope',
    alignment: { revision: 1, confirmedAt: null, ...proposal } })
  expect((await owner.call('supervisor', ['goal', 'inspect', '--link', goal.address.goalUrl])).goal).toMatchObject(fields)
  expect((await owner.cli('supervisor', edit(goal.updatedAt), { tags: ['stale edit'] })).code).toBe(1)
  expect(errorCode(await owner.cli('supervisor', [...edit(edited.goal.updatedAt), '--title', 'Two edit forms'], { tags: [] }))).toBe('INVALID_CLI_ARGUMENT')
  const cleared = { tags: [], plannedStartAt: null, targetAt: null, phaseIndex: null, parentGoalId: null, projectId: null }
  const result = await owner.call('supervisor', edit(edited.goal.updatedAt), cleared)
  expect(result.goal).toMatchObject({ id: goal.id, ...cleared, alignment: { revision: 1 } })
  expect((await owner.call('supervisor', ['goal', 'inspect', '--goal', goal.id])).goal).toMatchObject(cleared)
  expect(owner.original.rawInput).not.toHaveBeenCalled()
})

it('Goal guide leads with the background path and keeps detailed help reachable without a Host', async () => {
  const cli = async (...args: string[]) => (await promisify(execFile)(process.execPath, [
    '--experimental-transform-types', resolve('packages/core/bin/amux'),
    '--endpoint', 'unix:/tmp/amux-goal-guide-unavailable.sock', ...args,
  ])).stdout
  const [goal, space, focus, plan, start, activity, patrol, pmo] = await Promise.all([
    cli('goal', '--skill'), cli('space', '--skill'), cli('goal', 'focus', '--help'), cli('goal', 'plan', '--help'),
    cli('goal', 'start', '--help'), cli('goal', 'activity', '--help'), cli('goal', 'patrol', 'all', '--help'),
    cli('mote', 'playbook', 'pmo'),
  ])
  const first = goal.split('## Plan and review')[0]
  expect(first).toContain('goal inspect --link URL')
  expect(first).toContain('goal update --goal ID --expected-updated-at MS --input FILE')
  expect(first).toContain('goal plan append')
  expect(first).toContain('goal plan revise')
  expect(first).toContain('Only use `goal focus` for a request to')
  expect(space).toContain('Read a copied Goal, plan or Ticket with `goal inspect --link URL`')
  expect(focus.split('\n')[0]).toContain('Switch the Desktop main view')
  expect(plan).toContain('## Reconcile existing work')
  expect(start).toContain('--resume-original')
  expect(activity).toContain('goal activity inspect')
  expect(patrol).toContain('Global inspection is an inspection and discussion request')
  expect(JSON.parse(pmo).result.document).toContain('Read a Goal, plan or Ticket in the current conversation')
  expect(goal).not.toContain('workflowLoopId')
  expect(plan).toContain('workflowLoopId')
})
