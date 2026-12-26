// @vitest-environment happy-dom
import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { spawn } from 'node:child_process'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GoalPlanRevisionInput, GoalPlanState } from '@agentmux/demand/goal-plan'
import type { DemandSpaceMemberReference } from '@agentmux/demand/relations'
import { parseGoalDelegationParams } from '@agentmux/core/goal-delegation'
import type { AppConfig } from '../src/shared/contracts'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { readGoalDiscussionBinding } from '../../host/src/goal-discussion-bindings'

// The original Unix Host, Core input journal and Demand file are real. Only
// Electron IPC and Native I/O are controlled. No model or Native daemon is run.
// Collect the real cold module graph outside the per-case fixture deadline.
// The store defers hydration until initialize(), after the private IPC is bound.
async function loadWorkbench() {
  vi.resetModules()
  window.localStorage.clear()
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true)
  const { api } = await import('../src/renderer/src/lib/api')
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
  const { useAppStore, currentCoreSpatialGraph, prepareRendererUpdate } = await import('../src/renderer/src/store')
  const { GlobalBoardSurface } = await import('../src/renderer/src/components/GlobalBoardSurface')
  const { openHostGoalDiscussionFixture } = await import('./helpers/host-goal-discussion-fixture')
  return { api, useAppStore, currentCoreSpatialGraph, prepareRendererUpdate, GlobalBoardSurface, openHostGoalDiscussionFixture }
}
let collected: Awaited<ReturnType<typeof loadWorkbench>> | undefined = await loadWorkbench()
let { api, useAppStore, currentCoreSpatialGraph, prepareRendererUpdate, GlobalBoardSurface, openHostGoalDiscussionFixture } = collected
const config = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private Host' }],
  workspaces: [{ id: SCRATCH_WORKSPACE_ID, name: 'Private Mote', path: '.', hostId: 'local', kind: 'scratch' }],
  executors: { private: { label: 'Private Agent', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: false } },
  goals: { requesterAsSupervisor: false }, appearance: { terminalTheme: 'graphite' } } as unknown as AppConfig
const proposal = { summary: 'Preserve the same original work.', criteria: [{ id: 'original', text: 'The original intent and work stay readable.' }], openQuestions: [] }
const originalDescription = 'Keep my original work, including the unsent draft.'
let fixture: Awaited<ReturnType<typeof openHostGoalDiscussionFixture>>, root: Root, container: HTMLDivElement
let user: WorkbenchUserStateStore, userWrites: Array<{ payload: string; receipt: unknown }>
let evidence: unknown[], caseName: string
let cleanup: AsyncDisposableStack, starting: Promise<void>
beforeEach(context => {
  cleanup = new AsyncDisposableStack()
  starting = startCase(context.task.name)
  return starting
})
async function startCase(name: string) {
  caseName = name; evidence = []; fixture = undefined as never; container = undefined as never
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  cleanup.defer(() => { vi.restoreAllMocks(); vi.unstubAllEnvs() })
  if (!collected) {
    ;({ api, useAppStore, currentCoreSpatialGraph, prepareRendererUpdate, GlobalBoardSurface, openHostGoalDiscussionFixture } = await loadWorkbench())
  }
  collected = undefined
  const userRoot = await mkdtemp(join(tmpdir(), 'amux-goal-plan-user-'))
  cleanup.defer(() => rm(userRoot, { recursive: true, force: true }))
  user = new WorkbenchUserStateStore(join(userRoot, 'workbench-user-state.json')); userWrites = []
  await user.write(JSON.stringify({ state: {}, version: 1 }))
  vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(() => user.read())
  vi.spyOn(api.ui, 'importWorkbenchState').mockImplementation(value => user.importIfAbsent(value))
  vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(async payload => { const receipt = await user.write(payload); userWrites.push({ payload, receipt }); return receipt })
  vi.spyOn(api.ui, 'requestStorageFlush').mockImplementation(async () => { await user.read() })
  useAppStore.setState({ config, demands: {}, selectedDemandId: null, sessions: [], tabs: {}, layouts: {}, mainSurface: 'board', demandPmoTabIds: {} })
  fixture = await openHostGoalDiscussionFixture(config)
  cleanup.defer(fixture.dispose)
  // Main forwards Goal delegation reads to the Host's public RPC as the user; so does this controlled IPC.
  vi.spyOn(api.demands, 'delegation').mockImplementation(async (method, input) =>
    await fixture.host.rpc.call(method, parseGoalDelegationParams(method, input) as never) as never)
  container = cleanup.adopt(document.createElement('div'), element => element.remove())
  document.body.append(container)
  root = cleanup.adopt(createRoot(container), async mounted => { await act(async () => mounted.unmount()) })
  // DOM geometry is the only graph layout input missing in happy-dom. Positions
  // follow actual rendered columns; neither nodes nor dependency facts are seeded.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const card = this.closest<HTMLElement>('[data-goal-plan-node]'), column = card?.closest<HTMLElement>('[data-goal-plan-column]')
    const left = column ? Number(column.dataset.goalPlanColumn) * 280 : 0
    return { x: left, y: 20, left, top: 20, right: left + (card ? 220 : 800), bottom: 100, width: card ? 220 : 800, height: 80, toJSON: () => ({}) }
  })
}
afterEach(async () => {
  // A timed-out hook keeps running. Join it before another case resets modules.
  await starting.catch(() => {}) // Vitest reports the original setup failure.
  try {
    if (!fixture || !container) return
    evidence.push({ phase: 'final-owner', goal: await fixture.host.demands.get('discovery'), requests: fixture.host.executed('demand.discuss'),
      controlledNativeWrites: [...fixture.core.writes], nativeUserWrites: userWrites, dom: container.innerHTML })
  } finally { await cleanup.disposeAsync() }
  await expect(access(fixture.host.directory)).rejects.toMatchObject({ code: 'ENOENT' })
  evidence.push({ phase: 'cleanup', removedPrivateRoot: true, unixServerAndCoreDisposed: true, nativeDaemonStarted: false })
  if (process.env.GOAL_PLAN_DISCOVERY_EVIDENCE) {
    const directory = process.env.GOAL_PLAN_DISCOVERY_EVIDENCE; await mkdir(directory, { recursive: true })
    await writeFile(join(directory, caseName.replace(/[^a-z0-9]+/giu, '-').slice(0, 100) + '.json'), JSON.stringify({ caseName, evidence }, null, 2) + '\n')
  }
})
async function mount() { await act(async () => root.render(<GlobalBoardSurface />)) }
async function save(alignment = true, supervisor: string | null = fixture.primary.agentSessionId) {
  await seedStoredDemand(fixture.host.demands, { id: 'discovery', title: 'Preserve the same work', description: originalDescription,
    supervisorSessionId: supervisor, assigneeSessionIds: supervisor ? [supervisor] : [], sessionIds: [], status: 'in_progress' })
  await useAppStore.getState().refreshDemand('discovery')
  if (alignment) await useAppStore.getState().updateDemand('discovery', { alignment: proposal })
  useAppStore.setState({ selectedDemandId: 'discovery' }); fixture.host.clear(); await mount()
  expect((await fixture.host.demands.get('discovery'))?.plan).toBeUndefined()
  expect(renderedStates()).toEqual([['discovery', 'goal']])
}
async function requestPlan() {
  const button = container.querySelector<HTMLButtonElement>('[data-goal-plan-request]')
  expect(button, 'The single Goal node exposes its split action').not.toBeNull()
  await act(async () => { button!.click(); await fixture.host.settle() })
  await vi.waitFor(async () => { await act(async () => {}); expect(button!.isConnected && button!.disabled).toBe(false) }, { timeout: 10_000 })
  const request = fixture.host.executed('demand.discuss').at(-1)!
  expect(request).toMatchObject({ operation: 'demand.discuss', demandId: 'discovery', mode: 'plan', requestId: expect.any(String) })
  return request
}
function binding() {
  const original = readGoalDiscussionBinding(currentCoreSpatialGraph()!, 'discovery')!
  expect(original?.recipient.kind).toBe('agent')
  if (original.recipient.kind !== 'agent') throw Error('An exact original discussion Agent is required')
  return { ...original, recipient: original.recipient }
}
function revision(operationId = 'original-plan') {
  return { operationId, expectedRevision: 0, alignmentRevision: 1,
    nodes: [{ id: 'inspect', title: 'Inspect the original work', outcome: 'Read the original intent', dependsOn: [], criterionIds: ['original'], check: 'node --test checks/original.test.mjs', executor: null },
      { id: 'preserve', title: 'Preserve the same work', outcome: 'Keep the original work', dependsOn: ['inspect'], criterionIds: ['original'], check: 'node --test checks/preserve.test.mjs', executor: null }] } satisfies GoalPlanRevisionInput
}
async function cli(args: string[], input?: unknown, caller?: { id: string; capability: string }) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(AGENTMUX_|CTXMUX_|CODEX_)/u.test(key)))
  Object.assign(env, { AGENTMUX_STATE_DIRECTORY: join(fixture.host.directory, 'cli-state'), AGENTMUX_RUNTIME_DIRECTORY: join(fixture.host.directory, 'cli-runtime'),
    AGENTMUX_HOST_CONFIGURATION_PATH: fixture.host.configurationPath, ...(caller ? { AGENTMUX_AGENT_SESSION_ID: caller.id, AGENTMUX_AGENT_CAPABILITY: caller.capability } : {}) })
  if (process.env.GOAL_PLAN_DISCOVERY_CLI_LOADED) env.GOAL_CROSS_HOST_LOADED = process.env.GOAL_PLAN_DISCOVERY_CLI_LOADED
  const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((yes, no) => {
    const child = spawn(process.execPath, ['--experimental-transform-types', '--import', resolve('apps/host/test/goal-cross-host-node-loader.mjs'), resolve('packages/core/bin/amux'),
      '--endpoint', 'unix:' + join(fixture.host.directory, 'rpc.sock'), ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    const timer = setTimeout(() => { child.kill('SIGKILL'); no(Error('Private CLI exceeded its bounded deadline')) }, 20_000)
    child.stdout.on('data', data => { stdout += data }); child.stderr.on('data', data => { stderr += data })
    child.once('error', error => { clearTimeout(timer); no(error) }); child.once('close', code => { clearTimeout(timer); yes({ code, stdout, stderr }) })
    child.stdin.end(input === undefined ? '' : JSON.stringify(input))
  })
  evidence.push({ phase: 'original-public-cli', args, input, actor: caller?.id ?? 'transport-user', ...result })
  return result
}
const renderedStates = () => [...container.querySelectorAll<HTMLElement>('[data-goal-plan-node]')].map(node => [node.dataset.goalPlanNode, node.dataset.goalPlanState])
async function expectSavedGraph() {
  // Original product refresh reads the same Host owner; the mounted component is
  // retained. No test writes any Renderer plan or Domain plan field.
  const goal = (await fixture.host.demands.get('discovery'))!
  const [inspect, preserve] = goal.plan!.nodes
  const issued = goal.plan!.history[0]!.createdTickets!
  expect(issued.map(ticket => [ticket.record.kind === 'issued' && ticket.record.draftId, ticket.hash])).toEqual([
    ['inspect', inspect!.id], ['preserve', preserve!.id]
  ])
  expect(goal.plan!.nodes.map(node => node.dependsOn)).toEqual([[], [inspect!.id]])
  await vi.waitFor(() => {
    expect([...container.querySelectorAll<HTMLElement>('[data-goal-plan-edge]')].map(edge => edge.dataset.goalPlanEdge)).toEqual([`${inspect!.id}>${preserve!.id}`])
    // States and progress are the Host owner's derivation returned with the record.
    expect(renderedStates()).toEqual([[inspect!.id, 'ready'], [preserve!.id, 'waiting']])
    expect(container.querySelector('[data-goal-meta-plan]')?.textContent).toBe('0 of 2 Tickets passed')
    expect(container.querySelector('[data-goal-plan-progress]')?.textContent).toBe('Revision 1')
  })
  expect(goal.alignment?.confirmedAt).toBeNull(); expect(goal.description).toBe(originalDescription)
  expect(goal.delegations ?? []).toEqual([]); expect(goal.dispatches ?? []).toEqual([])
  evidence.push({ phase: 'real-owner-to-mounted-graph', goal, nodes: [inspect!.id, preserve!.id], edge: `${inspect!.id}>${preserve!.id}`, states: renderedStates() })
}

it('the original Goal record reaches the store and mounted graph before a delegation observer can repair it', async () => {
  const supervisor = fixture.primary.agentSessionId
  await seedStoredDemand(fixture.host.demands, { id: 'discovery', title: 'Preserve the same work', description: originalDescription,
    supervisorSessionId: supervisor, assigneeSessionIds: [supervisor], sessionIds: [], status: 'in_progress' })
  await useAppStore.getState().refreshDemand('discovery')
  await useAppStore.getState().updateDemand('discovery', { alignment: proposal })
  const saved = await cli(['goal', 'plan', 'revise', '--input', '-'], { goalId: 'discovery', revision: revision() }, supervisorCredentials())
  expect(saved.code, saved.stderr).toBe(0)
  const owned = await fixture.host.rpc.call('goal.plan', { goalId: 'discovery' })
  expect(owned.planState).toBeDefined()
  await useAppStore.getState().refreshDemand('discovery')
  // No component or delegation observer has been mounted. This exact record path
  // must retain the owner state before another legitimate observation can supply it.
  expect(useAppStore.getState().demands.discovery?.planState).toEqual(owned.planState)
  useAppStore.setState({ selectedDemandId: 'discovery' }); await mount()
  await expectSavedGraph()
})

it('a node delegation read returns the Host owner derivation to the mounted graph', async () => {
  const owner = fixture.primary.agentSessionId
  const worker = await fixture.core.core.createAgent({ agentSessionId: 'worker', providerId: 'codex', executorId: 'private',
    workspacePath: fixture.topic.physicalDirectoryPath!, createOperationId: 'fixture-worker', injectAgentMuxGuide: false })
  await seedStoredDemand(fixture.host.demands, { id: 'discovery', title: 'Preserve the same work', description: originalDescription, status: 'in_progress',
    supervisorSessionId: owner, assigneeSessionIds: [owner, worker.agentSessionId], sessionIds: [owner, worker.agentSessionId] })
  await useAppStore.getState().refreshDemand('discovery')
  await useAppStore.getState().updateDemand('discovery', { alignment: proposal })
  const planned = await fixture.host.rpc.call('goal.plan.revise', { goalId: 'discovery', revision: revision('delegated-plan') })
  const inspectTicketId = planned.plan!.nodes[0]!.id
  const supervisor = fixture.core.core.agentSession(owner)
  const capability = fixture.core.start.mock.calls.map(([spec]) => (spec as { env?: Record<string, string | undefined> }).env)
    .find(env => env?.AGENTMUX_AGENT_SESSION_ID === owner)?.AGENTMUX_AGENT_CAPABILITY
  expect(capability, 'The real Core issued the Supervisor Run its capability').toEqual(expect.any(String))
  const { connectAgentMuxRpc } = await import('@agentmux/core')
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(fixture.host.directory, 'rpc.sock') }, credentials: { agentSessionId: owner, capability: capability! } })
  try {
    await client.call('goal.delegation.prepare', { goalId: 'discovery', intent: { operationId: 'delegate-inspect', sourceMessageId: 'source-inspect', hostId: 'local',
      ownerAgentSessionId: owner, workerAgentSessionId: worker.agentSessionId, ownerRunId: supervisor.run.runId, workerRunId: worker.run.runId,
      threadId: 'thread-inspect', text: 'Inspect the original work.', alignmentRevision: 1, criterionIds: ['original'], planNodeId: inspectTicketId } })
  } finally { await client.dispose() }
  useAppStore.setState({ selectedDemandId: 'discovery' }); await mount()
  await act(async () => useAppStore.getState().refreshDemand('discovery'))
  // The mounted delegation work reads goal.delegations; that result replaces the plan and its derivation together.
  await vi.waitFor(async () => { await act(async () => {}); expect(useAppStore.getState().demands.discovery?.delegationObservations).toBeDefined() }, { timeout: 15_000 })
  const goal = useAppStore.getState().demands.discovery!
  expect(goal.delegationObservationIssue).toBeUndefined()
  expect(goal.delegations?.map(item => item.planNodeId)).toEqual([inspectTicketId])
  const owned = await fixture.host.rpc.call('goal.plan', { goalId: 'discovery' })
  expect(owned.planState, 'The Host returns its derivation with the plan').toBeDefined()
  expect(renderedStates()).toEqual(owned.planState!.nodes.map(node => [node.id, node.state]))
  expect(renderedStates().map(([, state]) => state)).not.toContain('unavailable')
  evidence.push({ phase: 'delegation-read-to-mounted-graph', goal, owned, rendered: renderedStates() })
})


async function nativeState(state: 'done' | 'working', id = fixture.primary.agentSessionId) {
  const previous = (await fixture.core.store.readMetadata(id))!, now = Date.now()
  await fixture.core.store.compareAndSwapMetadata(previous, { ...previous, semanticStatus: { state, source: 'native-hook', observedAt: now, stateEnteredAt: now,
    nativeTurnId: 'planning-' + now }, updatedAt: now })
  await (fixture.core.core as unknown as { registry: { load(host: string): Promise<void> } }).registry.load('local')
}
function supervisorCredentials(id = fixture.primary.agentSessionId) {
  const capability = fixture.core.start.mock.calls.map(([spec]) => (spec as { env?: Record<string, string | undefined> }).env)
    .find(env => env?.AGENTMUX_AGENT_SESSION_ID === id)?.AGENTMUX_AGENT_CAPABILITY
  expect(capability).toEqual(expect.any(String)); return { id, capability: capability! }
}
function planningRequest() {
  return (useAppStore.getState().demands.discovery?.patrols ?? []).find(item => item.purpose === 'plan')!
}

it('only the Supervisor’s saved public plan replaces the single Goal node with the owner DAG', async () => {
  await save(); await nativeState('done')
  const before = (await fixture.host.demands.get('discovery'))!, starts = fixture.core.start.mock.calls.length
  const originalCanvas = container.querySelector('[aria-label="Execution graph"]')
  expect(originalCanvas).not.toBeNull()
  const request = await requestPlan(), original = planningRequest()
  expect(original, 'The new planning request belongs to the Supervisor request owner').toBeDefined()
  const attempt = original.attempts[0]!
  expect(original).toMatchObject({ purpose: 'plan', operationId: request.requestId, supervisorAgentSessionId: fixture.primary.agentSessionId, planRevision: 0 })
  expect(attempt.target.agentSessionId).toBe(fixture.primary.agentSessionId)
  const admitted = await fixture.core.core.inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId: attempt.target.agentSessionId,
    expectedRun: { runId: attempt.target.runId }, submissionId: attempt.operationId })
  expect(admitted?.admission?.acknowledged).toBe(true)
  expect(admitted?.admission?.intent?.message?.systemContext).toContain('goal plan revise')
  expect(admitted?.admission?.intent?.message?.authorHuman).toBeUndefined()
  expect(container.querySelector('[data-goal-plan-request-feedback]')?.textContent).toContain('waiting for a saved plan')
  expect(container.querySelector('[aria-label="PMO 巡查"]')).toBeNull()
  expect(fixture.core.start.mock.calls.length).toBe(starts)
  expect((await fixture.host.demands.get('discovery'))!.discussionIntent).toBeUndefined()
  expect((await fixture.host.demands.get('discovery'))!.discussionOperationId).toBe(before.discussionOperationId)
  expect(renderedStates()).toEqual([['discovery', 'goal']])
  const saved = await cli(['goal', 'plan', 'revise', '--input', '-'], { goalId: 'discovery', revision: revision() }, supervisorCredentials())
  expect(saved.code, saved.stderr).toBe(0)
  expect(JSON.parse(saved.stdout).result.plan.history[0].author).toMatchObject({ kind: 'agent', id: fixture.primary.agentSessionId })
  await expectSavedGraph()
  expect(container.querySelector('[aria-label="Execution graph"]')).toBe(originalCanvas)
  await vi.waitFor(() => expect(container.querySelector<HTMLDetailsElement>('.goal-plan__request > details')?.open).toBe(false))
  const listed = await cli(['goal', 'ls', '--goal', 'discovery'])
  expect(listed.code, listed.stderr).toBe(0)
  const [record] = JSON.parse(listed.stdout).result.goals as Array<{ id: string; planState?: GoalPlanState }>
  expect(record?.planState?.nodes.map(node => [node.id, node.state])).toEqual(renderedStates())
})

it('without a Supervisor the original action is saved before the picker and only an explicit later click sends', async () => {
  await save(true, null)
  await act(async () => useAppStore.setState(state => ({ agentNames: { ...state.agentNames, [fixture.primary.agentSessionId]: 'Planning Supervisor' } })))
  const before = (await fixture.host.demands.get('discovery'))!
  await act(async () => container.querySelector<HTMLButtonElement>('[data-goal-plan-request]')!.click())
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  const key = JSON.stringify(['discovery', 'plan']), reference = useAppStore.getState().goalDiscussionRequests[key]!
  expect((await user.read())!).toContain(reference.requestId)
  expect(fixture.host.executed('demand.discuss')).toEqual([])
  expect(await fixture.host.demands.get('discovery')).toEqual(before)
  await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Cancel')!.click() })
  await act(async () => useAppStore.getState().updateDemand('discovery', { supervisorSessionId: fixture.primary.agentSessionId, assigneeSessionIds: [fixture.primary.agentSessionId] }))
  expect(fixture.host.executed('demand.discuss')).toEqual([])
  expect(container.querySelector('[data-goal-plan-request]')?.textContent).toMatch(/^Ask (?:Planning )?Supervisor to split work$/u)
  await nativeState('done'); const request = await requestPlan()
  expect(request.requestId).toBe(reference.requestId)
  expect(planningRequest().supervisorAgentSessionId).toBe(fixture.primary.agentSessionId)
  expect(container.querySelector('[data-goal-plan-request]')?.textContent).toMatch(/^Check request to (?:(?:original|Planning) )?Supervisor$/u)
})

it('missing alignment keeps its real gap in the Supervisor request and refuses a fabricated plan', async () => {
  await save(false); await nativeState('done'); await requestPlan()
  const goal = (await fixture.host.demands.get('discovery'))!, attempt = goal.patrols![0]!.attempts[0]!
  expect(goal.alignment).toBeUndefined(); expect(goal.plan).toBeUndefined()
  const [instructions, record] = attempt.agentMuxNote.split('\n\n')
  const request = JSON.parse(record!)
  expect(request).not.toHaveProperty('next')
  expect(request).toMatchObject({ goalId: goal.id, context: { alignment: null, planRevision: 0 } })
  expect(instructions).toContain('A boundary can start with an example or a counterexample.')
  const rejected = await cli(['goal', 'plan', 'revise', '--input', '-'], { goalId: 'discovery', revision: revision() }, supervisorCredentials())
  expect(rejected.code).toBe(1); expect(rejected.stderr).toContain('current Goal proposal version')
  expect(renderedStates()).toEqual([['discovery', 'goal']])
})

it('lost planning receipt retains the original request through Renderer rehydrate without repeating input', async () => {
  await save(); await nativeState('done')
  await act(async () => useAppStore.setState(state => ({ agentNames: { ...state.agentNames, [fixture.primary.agentSessionId]: 'Original Supervisor' } })))
  const gate = fixture.host.once('demand.discuss', { kind: 'lose-receipt' }, request => request.mode === 'plan')
  const request = await requestPlan(); await gate.committed
  const accepted = [...fixture.core.writes], original = (await fixture.host.demands.get('discovery'))!.patrols!.find(item => item.purpose === 'plan')!
  const storage = (await user.read())!
  expect(storage).toContain(request.requestId)
  expect(userWrites.some(write => write.payload.includes(request.requestId))).toBe(true)
  expect(user.observe().lastConfirmedWrite?.diskDurability).toBe('confirmed')
  await act(async () => root.unmount()); await useAppStore.persist.rehydrate(); root = createRoot(container); await mount()
  expect(container.querySelector('[data-goal-plan-request]')?.textContent).toBe('Check request to Original Supervisor')
  await requestPlan()
  const attempts = fixture.host.executed('demand.discuss').filter(value => value.mode === 'plan')
  expect(attempts.map(value => value.requestId)).toEqual([request.requestId, request.requestId])
  expect(fixture.core.writes).toEqual(accepted)
  expect(planningRequest().operationId).toBe(original.operationId)
  expect((await fixture.host.demands.get('discovery'))!.plan).toBeUndefined()
  expect(renderedStates()).toEqual([['discovery', 'goal']])
})

it('a failed native planning-reference save sends no Host request and retry keeps the original reference', async () => {
  await save(); await nativeState('done')
  const accepted = [...fixture.core.writes]; let rejectedPayload = ''
  vi.mocked(api.ui.writeWorkbenchState).mockImplementationOnce(async payload => { rejectedPayload = payload; throw Error('Private planning-reference save refused') })
  await act(async () => container.querySelector<HTMLButtonElement>('[data-goal-plan-request]')!.click())
  await vi.waitFor(() => expect(container.textContent).toContain('Private planning-reference save refused'))
  expect(fixture.host.executed('demand.discuss').filter(value => value.mode === 'plan')).toEqual([])
  expect(fixture.core.writes).toEqual(accepted)
  const reference = JSON.parse(rejectedPayload).state.goalDiscussionRequests[JSON.stringify(['discovery', 'plan'])]
  expect(reference.requestId).toEqual(expect.any(String))
  const request = await requestPlan(); expect(request.requestId).toBe(reference.requestId)
})

it('an existing dedicated discussion is retained while a new plan request goes only to its distinct Supervisor', async () => {
  await save(); await act(async () => useAppStore.getState().openDemandPmo('discovery'))
  const original = binding(), starts = fixture.core.start.mock.calls.length
  expect(original.recipient.agentSessionId).not.toBe(fixture.primary.agentSessionId)
  await nativeState('done'); await requestPlan()
  expect(planningRequest().attempts[0]!.target.agentSessionId).toBe(fixture.primary.agentSessionId)
  expect(binding()).toEqual(original); expect(fixture.core.start.mock.calls.length).toBe(starts)
  expect((await fixture.host.demands.get('discovery'))!.delegations ?? []).toEqual([])
})

/** Mount the same destination hook consumed by the floating conversation workface. */
async function mountPlanningDestination() {
  const { usePmoTeamsTopicFloatingState } = await import('../src/renderer/src/lib/pmo-teams-topic-floating')
  const { usePmoTeamsTopicTarget } = await import('../src/renderer/src/lib/pmo-teams-topic-target')
  function Destination() {
    const [floating] = usePmoTeamsTopicFloatingState(), target = usePmoTeamsTopicTarget(floating)
    return <output data-planning-destination data-pmo-teams-topic-floating tabIndex={-1} data-host={target.session?.hostId ?? ''} data-session={target.session?.kind === 'agent' ? target.session.control.agentSessionId : ''}
      data-tab={target.tabId ?? ''} data-issue={target.identityIssue ?? ''}>{target.label}</output>
  }
  await act(async () => root.render(<><GlobalBoardSurface /><Destination /></>))
}
async function addPlanningNamesake() {
  const { createWorkbenchTab } = await import('../src/renderer/src/lib/workbench-tabs')
  await act(async () => useAppStore.setState(state => {
    const primary = state.sessions.find(session => session.id === fixture.primary.agentSessionId)!
    if (primary.kind !== 'agent') throw Error('The original Supervisor presentation is required')
    const duplicate = { ...primary, id: 'other-host-primary', hostId: 'other-host', control: { ...primary.control, hostId: 'other-host' } }
    const original = state.tabs['primary-tab']!, region = original.regions['primary-region']!
    if (region.kind !== 'agent') throw Error('The original Agent Region is required')
    return { sessions: [...state.sessions, duplicate], tabs: { ...state.tabs, 'other-host-tab': createWorkbenchTab('other-host-tab', {
      ...region, regionId: 'other-host-region', sessionId: duplicate.id
    }) } }
  }))
}

it.each(['another-supervisor', 'no-supervisor'] as const)('checking a retained planning request opens its original Supervisor and Host after the Goal chooses %s', async choice => {
  await save(); await nativeState('done'); const request = await requestPlan()
  await useAppStore.getState().openDemandPmo('discovery')
  const replacement = binding().recipient.agentSessionId
  expect(replacement).not.toBe(fixture.primary.agentSessionId)
  await act(async () => useAppStore.getState().updateDemand('discovery', { supervisorSessionId: choice === 'no-supervisor' ? null : replacement, assigneeSessionIds: [fixture.primary.agentSessionId, replacement] }))
  await addPlanningNamesake(); await mountPlanningDestination()
  const before = structuredClone(planningRequest()), writes = [...fixture.core.writes], starts = fixture.core.start.mock.calls.length
  expect(container.querySelector('[data-goal-plan-request]')?.textContent).toContain('Check request')
  const { readPmoTeamsTopicFloatingState } = await import('../src/renderer/src/lib/pmo-teams-topic-floating')
  const gate = fixture.host.once('demand.discuss', { kind: 'hold-receipt' }, request => request.mode === 'plan')
  await act(async () => container.querySelector<HTMLButtonElement>('[data-goal-plan-request]')!.click())
  try {
    await gate.committed
    expect(readPmoTeamsTopicFloatingState()).toMatchObject({ agentTarget: { agentSessionId: fixture.primary.agentSessionId, hostId: 'local' }, targetTabId: 'primary-tab' })
  } finally { gate.release(); await act(async () => fixture.host.settle()) }
  const replay = fixture.host.executed('demand.discuss').at(-1)!
  expect(replay.requestId).toBe(request.requestId)
  expect(readPmoTeamsTopicFloatingState()).toMatchObject({ agentTarget: { agentSessionId: fixture.primary.agentSessionId, hostId: 'local' }, targetTabId: 'primary-tab' })
  expect(container.querySelector('[data-planning-destination]')?.getAttribute('data-host')).toBe('local')
  expect(container.querySelector('[data-planning-destination]')?.getAttribute('data-session')).toBe(fixture.primary.agentSessionId)
  expect(container.querySelector('[data-planning-destination]')?.getAttribute('data-tab')).toBe('primary-tab')
  expect(planningRequest()).toEqual(before); expect(fixture.core.writes).toEqual(writes); expect(fixture.core.start.mock.calls.length).toBe(starts)
})

it('a planning receipt binds the exact Host while an unknown destination never chooses a namesake from inventory', async () => {
  await save(); await nativeState('done'); await addPlanningNamesake(); await mountPlanningDestination()
  const { readPmoTeamsTopicFloatingState } = await import('../src/renderer/src/lib/pmo-teams-topic-floating')
  const frames: FrameRequestCallback[] = []
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(callback => { frames.push(callback); return frames.length })
  const gate = fixture.host.once('demand.discuss', { kind: 'hold-receipt' }, request => request.mode === 'plan')
  await act(async () => container.querySelector<HTMLButtonElement>('[data-goal-plan-request]')!.click())
  try {
    const result = await gate.committed
    expect(result.operation).toBe('demand.discuss')
    expect(readPmoTeamsTopicFloatingState()).toMatchObject({ open: true, agentTarget: { agentSessionId: null }, targetTabId: null })
    expect(container.querySelector('[data-planning-destination]')?.getAttribute('data-session')).toBe('')
    expect(container.querySelector('[data-planning-destination]')?.getAttribute('data-tab')).toBe('')
  } finally { gate.release(); await act(async () => fixture.host.settle()) }
  await vi.waitFor(() => expect(container.querySelector('[data-planning-destination]')?.getAttribute('data-session')).toBe(fixture.primary.agentSessionId))
  expect(readPmoTeamsTopicFloatingState()).toMatchObject({ agentTarget: { agentSessionId: fixture.primary.agentSessionId, hostId: 'local' }, targetTabId: 'primary-tab' })
  expect(container.querySelector('[data-planning-destination]')?.getAttribute('data-host')).toBe('local')
  await act(async () => { for (const frame of frames.splice(0)) frame(0) })
  expect(document.activeElement).toBe(container.querySelector('[data-planning-destination]'))
  expect(planningRequest().attempts).toHaveLength(1)
})

it.each(['another-conversation', 'closed'] as const)('a late planning destination receipt preserves the later %s choice, focus and unsent draft', async choice => {
  await save(); await nativeState('done'); await useAppStore.getState().openDemandPmo('discovery')
  const other = binding().recipient.agentSessionId
  await mountPlanningDestination()
  const floating = await import('../src/renderer/src/lib/pmo-teams-topic-floating')
  const gate = fixture.host.once('demand.discuss', { kind: 'hold-receipt' }, request => request.mode === 'plan')
  await act(async () => container.querySelector<HTMLButtonElement>('[data-goal-plan-request]')!.click())
  await gate.committed
  const writes = [...fixture.core.writes], original = structuredClone((await fixture.host.demands.get('discovery'))!.patrols!)
  await act(async () => {
    if (choice === 'another-conversation') floating.requestAgentConversationFloatingOpen(other, 'local')
    else floating.requestPmoTeamsTopicFloatingClose({ restoreFocus: false })
    await new Promise(resolve => requestAnimationFrame(resolve))
  })
  const selected = structuredClone(floating.readPmoTeamsTopicFloatingState())
  const draft = document.createElement('textarea'); draft.value = 'Keep my exact unsent words\nand the original focus.'; container.append(draft); draft.focus()
  gate.release(); await act(async () => fixture.host.settle())
  await new Promise(resolve => requestAnimationFrame(resolve))
  expect(floating.readPmoTeamsTopicFloatingState()).toEqual(selected)
  expect(document.activeElement).toBe(draft); expect(draft.value).toBe('Keep my exact unsent words\nand the original focus.')
  expect(fixture.core.writes).toEqual(writes)
  expect((await fixture.host.demands.get('discovery'))!.patrols).toEqual(original)
  expect(fixture.host.executed('demand.discuss').filter(request => request.mode === 'plan')).toHaveLength(1)
})

it('a late planning receipt never republishes an older Goal over a newer owner read', async () => {
  // An unopened Goal has no delegation read cut. Its real public write/refresh chain
  // must protect newer facts even without a mounted observer later healing a rollback.
  await seedStoredDemand(fixture.host.demands, { id: 'discovery', title: 'Original Goal', description: originalDescription,
    supervisorSessionId: fixture.primary.agentSessionId, assigneeSessionIds: [fixture.primary.agentSessionId], sessionIds: [], status: 'in_progress' })
  await useAppStore.getState().refreshDemand('discovery')
  await useAppStore.getState().updateDemand('discovery', { alignment: proposal })
  await nativeState('working')
  expect(useAppStore.getState().demands.discovery!.delegationReadCut).toBeUndefined()
  const held = fixture.host.once('demand.discuss', { kind: 'hold-receipt' })
  const pending = useAppStore.getState().requestDemandPmoTask('discovery', 'plan')
  await held.committed
  await fixture.host.demands.update('discovery', { title: 'Newer authoritative Goal' })
  await act(async () => useAppStore.getState().refreshDemand('discovery'))
  const current = useAppStore.getState().demands.discovery!
  expect(current.title).toBe('Newer authoritative Goal'); expect(current.delegationReadCut).toBeUndefined()
  const published: Array<{ title: string; at: number }> = []
  const release = useAppStore.subscribe(state => { const goal = state.demands.discovery; if (goal) published.push({ title: goal.title, at: goal.updatedAt }) })
  try {
    await act(async () => { held.release(); await pending; await fixture.host.settle() })
    expect(published.length).toBeGreaterThan(0)
    expect(published.every(goal => goal.at >= current.updatedAt && goal.title === current.title)).toBe(true)
    expect((await fixture.host.demands.get('discovery'))!.title).toBe(current.title)
    expect(fixture.host.executed('demand.discuss')).toHaveLength(1)
  } finally { release() }
})

it('an original planning request with no confirmed Host keeps navigation unknown despite a lone foreign namesake', async () => {
  await save(); await addPlanningNamesake()
  // Observation fails at the real Host's Core port; the durable request and healthy Core remain.
  const agentSession = fixture.core.core.agentSession.bind(fixture.core.core)
  vi.spyOn(fixture.core.core, 'agentSession').mockImplementation(id => {
    if (id === fixture.primary.agentSessionId) throw Error('The exact original Supervisor observation is unavailable.')
    return agentSession(id)
  })
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.filter(session => session.id !== fixture.primary.agentSessionId) })))
  await mountPlanningDestination()
  const { readPmoTeamsTopicFloatingState } = await import('../src/renderer/src/lib/pmo-teams-topic-floating')
  const request = await requestPlan(), original = structuredClone(planningRequest()), writes = [...fixture.core.writes]
  expect(original.attempts).toEqual([])
  expect(readPmoTeamsTopicFloatingState()).toMatchObject({ open: true, agentTarget: { agentSessionId: null }, targetTabId: null })
  const open = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Open Supervisor conversation')!
  expect(open).toBeDefined(); await act(async () => open.click())
  expect(readPmoTeamsTopicFloatingState()).toMatchObject({ open: true, agentTarget: { agentSessionId: null }, targetTabId: null })
  expect(container.querySelector('[data-planning-destination]')?.getAttribute('data-session')).toBe('')
  expect(container.querySelector('[data-planning-destination]')?.getAttribute('data-tab')).toBe('')
  const repeated = await requestPlan()
  expect(repeated.requestId).toBe(request.requestId); expect(planningRequest()).toEqual(original)
  expect(fixture.core.writes).toEqual(writes)
})

it('a bare current Supervisor never borrows a foreign Open target and the same unaligned Goal still reaches its real Host owner', async () => {
  await save(false); await nativeState('done'); await addPlanningNamesake()
  const { goalSupervisorHostWitnesses } = await import('@agentmux/demand/relations')
  expect(goalSupervisorHostWitnesses(useAppStore.getState().demands.discovery!)).toEqual([])
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.filter(session => session.id !== fixture.primary.agentSessionId),
    agentNames: { ...state.agentNames, 'other-host-primary': 'Foreign namesake' }, agentComposerDrafts: { original: 'Keep the original unsent draft' } })))
  await mountPlanningDestination()
  const floating = await import('../src/renderer/src/lib/pmo-teams-topic-floating')
  const open = () => [...container.querySelectorAll<HTMLButtonElement>('.goal-plan__request button')].find(button => button.textContent?.trim().endsWith('conversation'))!
  expect(container.querySelector('.goal-plan__request')?.textContent).not.toContain('Foreign namesake')
  expect(container.querySelector('[data-goal-plan-request]')?.textContent).toBe('Ask Supervisor to split work')
  await act(async () => open().click())
  expect(floating.readPmoTeamsTopicFloatingState()).toMatchObject({ agentTarget: { agentSessionId: null }, targetTabId: null })
  expect(floating.readPmoTeamsTopicFloatingState()?.targetAgent).toBeUndefined()
  const starts = fixture.core.start.mock.calls.length
  const held = fixture.host.once('demand.discuss', { kind: 'hold-receipt' }, request => request.mode === 'plan')
  await act(async () => container.querySelector<HTMLButtonElement>('[data-goal-plan-request]')!.click())
  try {
    const receipt = await held.committed
    expect(receipt.operation).toBe('demand.discuss')
    expect(floating.readPmoTeamsTopicFloatingState()).toMatchObject({ agentTarget: { agentSessionId: null }, targetTabId: null })
  } finally { held.release(); await act(async () => fixture.host.settle()) }
  await vi.waitFor(() => expect(floating.readPmoTeamsTopicFloatingState()?.agentTarget).toEqual({ agentSessionId: fixture.primary.agentSessionId, hostId: 'local' }))
  await act(async () => open().click())
  expect(floating.readPmoTeamsTopicFloatingState()?.agentTarget).toEqual({ agentSessionId: fixture.primary.agentSessionId, hostId: 'local' })
  const saved = (await fixture.host.demands.get('discovery'))!
  expect(saved.alignment).toBeUndefined(); expect(saved.patrols).toHaveLength(1)
  expect(saved.patrols![0]!.attempts[0]!.target).toMatchObject({ agentSessionId: fixture.primary.agentSessionId, hostId: 'local' })
  expect(fixture.host.executed('demand.discuss')).toHaveLength(1)
  expect(fixture.core.start.mock.calls.length).toBe(starts)
  expect(useAppStore.getState().agentComposerDrafts.original).toBe('Keep the original unsent draft')
})

it.each(['same-entry', 'later-conversation'] as const)('an explicit first planning send keeps the original operation and respects the %s receipt entry', async choice => {
  await save(false); await nativeState('done')
  await useAppStore.getState().openDemandPmo('discovery')
  const other = (await vi.waitFor(binding)).recipient.agentSessionId
  const agentSession = fixture.core.core.agentSession.bind(fixture.core.core)
  let available = false
  vi.spyOn(fixture.core.core, 'agentSession').mockImplementation(id => {
    if (id === fixture.primary.agentSessionId && !available) throw Error('The original route is unavailable.')
    return agentSession(id)
  })
  const before = [...fixture.core.writes], request = await requestPlan()
  expect(planningRequest().attempts).toEqual([]); expect(fixture.core.writes).toEqual(before)
  available = true
  const { refreshGoalDelegations } = await import('../src/renderer/src/lib/goal-delegation-work')
  await act(async () => refreshGoalDelegations('discovery'))
  const floating = await import('../src/renderer/src/lib/pmo-teams-topic-floating')
  const send = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Send planning request')
  expect(send).toBeDefined(); expect(send!.disabled).toBe(false)
  expect(container.querySelector('.goal-plan__request')?.textContent).toContain('First send to')
  const feedback = container.querySelector('.goal-plan__request > [role="status"]')!
  expect(feedback.textContent).toBe('Planning request saved · Not sent yet')
  expect(feedback.classList.contains('goals-service')).toBe(false)
  const observation = container.querySelector('.goal-plan__request > details')!
  expect(observation.querySelector('summary')?.textContent).toBe('Original request observation')
  expect(observation.textContent).toContain(useAppStore.getState().demands.discovery!.patrolObservations!.find(item => item.operationId === request.requestId)!.reason)
  evidence.push({ phase: 'first-destination-candidate', goal: structuredClone(useAppStore.getState().demands.discovery),
    sessions: structuredClone(useAppStore.getState().sessions), config: structuredClone(useAppStore.getState().config),
    tabs: structuredClone(useAppStore.getState().tabs), layouts: structuredClone(useAppStore.getState().layouts) })
  expect(planningRequest().attempts).toEqual([]); expect(fixture.core.writes).toEqual(before)
  const open = [...container.querySelectorAll<HTMLButtonElement>('.goal-plan__request button')].find(button => button.textContent?.trim() === 'Open Supervisor conversation')!
  expect(open).toBeDefined(); await act(async () => open.click())
  expect(floating.readPmoTeamsTopicFloatingState()).toMatchObject({ agentTarget: { agentSessionId: null }, targetTabId: null })
  const invoke = vi.mocked(api.demands.delegation).getMockImplementation()!
  let release!: () => void, committed!: () => void
  const returned = new Promise<void>(resolve => { committed = resolve }), held = new Promise<void>(resolve => { release = resolve })
  vi.mocked(api.demands.delegation).mockImplementation(async (method, input) => {
    const result = await invoke(method, input)
    if (method === 'goal.patrol.continue') { committed(); await held }
    return result
  })
  await act(async () => send!.click())
  await returned
  const index = vi.mocked(api.demands.delegation).mock.calls.map(([method]) => method).lastIndexOf('goal.patrol.continue')
  const pending = vi.mocked(api.demands.delegation).mock.results[index]!.value
  expect(floating.readPmoTeamsTopicFloatingState()).toMatchObject({ agentTarget: { agentSessionId: null } })
  if (choice === 'later-conversation') await act(async () => { floating.requestAgentConversationFloatingOpen(other, 'local') })
  const selected = structuredClone(floating.readPmoTeamsTopicFloatingState())
  const draft = document.createElement('textarea'); draft.value = 'Keep the later unsent draft'; container.append(draft); draft.focus()
  try { await act(async () => { release(); await pending }) } finally { release() }
  if (choice === 'same-entry') expect(floating.readPmoTeamsTopicFloatingState()?.agentTarget).toEqual({ agentSessionId: fixture.primary.agentSessionId, hostId: 'local' })
  else expect(floating.readPmoTeamsTopicFloatingState()).toEqual(selected)
  expect(document.activeElement).toBe(draft); expect(draft.value).toBe('Keep the later unsent draft')
  expect(planningRequest().operationId).toBe(request.requestId); expect(planningRequest().attempts).toHaveLength(1)
  expect(planningRequest().attempts[0]!.target).toMatchObject({ agentSessionId: fixture.primary.agentSessionId, hostId: 'local' })
  expect(fixture.host.executed('demand.discuss').filter(request => request.mode === 'plan')).toHaveLength(1)
  expect(vi.mocked(api.demands.delegation).mock.calls.filter(([method]) => method === 'goal.patrol.continue')).toHaveLength(1)
})

it('first planning send remains eligible when unrelated worker facts change before the responsibility snapshot refreshes', async () => {
  await save(false); await nativeState('done')
  const agentSession = fixture.core.core.agentSession.bind(fixture.core.core)
  let available = false
  vi.spyOn(fixture.core.core, 'agentSession').mockImplementation(id => {
    if (id === fixture.primary.agentSessionId && !available) throw Error('The original route is unavailable.')
    return agentSession(id)
  })
  const request = await requestPlan()
  available = true
  const { refreshGoalDelegations } = await import('../src/renderer/src/lib/goal-delegation-work')
  const { demandPatrolScope } = await import('@agentmux/demand/goal-patrol')
  const { demandResponsibilityScope } = await import('@agentmux/demand/responsibility')
  await act(async () => refreshGoalDelegations('discovery'))
  const original = structuredClone(planningRequest()), manager = structuredClone(useAppStore.getState().demands.discovery!.responsibility!)
  const invoke = vi.mocked(api.demands.delegation).getMockImplementation()!
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  vi.mocked(api.demands.delegation).mockImplementation(async (method, input) => { if (method === 'goal.delegations') await held; return invoke(method, input) })
  try {
    await fixture.host.demands.update('discovery', { assigneeSessionIds: [fixture.primary.agentSessionId, 'unrelated-worker'], sessionIds: [fixture.primary.agentSessionId, 'unrelated-worker'] })
    await fixture.host.demands.prepareDispatch('discovery', { operationId: 'unrelated-worker-intent', agentSessionId: 'unrelated-worker', hostId: 'local', runId: 'unrelated-worker-run', execution: 'finite', prompt: 'A separate retained task intent' })
    await act(async () => useAppStore.getState().refreshDemand('discovery'))
    const current = useAppStore.getState().demands.discovery!
    expect(current.responsibility?.scope).toBe(manager.scope)
    expect(current.responsibility?.scope).not.toBe(demandResponsibilityScope({ ...current, supervisorSessionId: current.supervisorSessionId ?? null }))
    expect(demandPatrolScope((await fixture.host.demands.get('discovery'))!, 'plan')).toBe(original.expectedScope)
    const send = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Send planning request')
    expect(send, 'Unrelated worker facts are outside the original planning scope').toBeDefined()
    const callsBefore = vi.mocked(api.demands.delegation).mock.calls.length
    await act(async () => send!.click())
    await vi.waitFor(() => expect(vi.mocked(api.demands.delegation).mock.calls.slice(callsBefore).some(([method]) => method === 'goal.patrol.continue')).toBe(true))
    const index = vi.mocked(api.demands.delegation).mock.calls.map(([method]) => method).lastIndexOf('goal.patrol.continue')
    await act(async () => { await vi.mocked(api.demands.delegation).mock.results[index]!.value })
    expect(planningRequest().operationId).toBe(request.requestId)
    expect(planningRequest().attempts).toHaveLength(1)
    expect(planningRequest().attempts[0]!.target).toMatchObject({ agentSessionId: fixture.primary.agentSessionId, hostId: manager.supervisor.hostId, runId: manager.supervisor.runId })
  } finally { release(); await act(async () => refreshGoalDelegations('discovery')) }
})

it('Mote closeout uses the original human handoff through the mounted board, Core input and exact CLI finish', async () => {
  const goalId = 'discovery'
  await seedStoredDemand(fixture.host.demands, { id: goalId, title: 'Check the existing delivery', description: originalDescription, status: 'done' })
  await fixture.host.rpc.call('goal.update', { goalId, patch: { alignment: proposal } })
  await fixture.host.rpc.call('goal.confirm', { goalId, expectedRevision: 1 })
  await useAppStore.getState().refreshDemand(goalId)
  const outdatedBasis = useAppStore.getState().demands[goalId]!.closureBasis!
  await fixture.host.demands.update(goalId, { projectId: 'reassigned-project' })
  const starts = fixture.core.start.mock.calls.length
  await expect(fixture.host.rpc.call('goal.discuss', { goalId, mode: 'closeout', operationId: 'stale-project',
    expectedCloseoutBasis: outdatedBasis })).rejects.toThrow(/Read the current Goal/)
  expect(fixture.core.start.mock.calls).toHaveLength(starts)
  expect((await fixture.host.demands.get(goalId))?.discussionInputs).toBeUndefined()
  await fixture.host.demands.update(goalId, { projectId: null })
  await useAppStore.getState().refreshDemand(goalId)
  useAppStore.setState(state => ({ selectedDemandId: null, config: { ...state.config!, goals: { ...state.config!.goals, defaultView: 'board' } } }))
  await mount()
  const action = () => container.querySelector<HTMLButtonElement>('[data-goal-closeout-handoff] button')!
  const lane = () => container.querySelector('[data-demand-id="discovery"]')?.closest('[data-status]')?.getAttribute('data-status')
  const lost = fixture.host.once('demand.discuss', { kind: 'lose-receipt' }, request => request.mode === 'closeout')
  expect(action()?.textContent).toBe('Hand off to Mote')
  expect(lane()).toBe('needs-closeout')
  await act(async () => { action().click(); await fixture.host.settle() })
  await lost.committed
  const saved = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  const handoff = saved.closeoutHandoff!
  expect(handoff).toMatchObject({ delivery: 'confirmed', hostId: 'local', agentSessionId: expect.any(String) })
  expect(saved.status).toBe('in_progress')
  expect(saved.workRound).toBe(1)
  expect(saved.closures).toBeUndefined()
  expect(fixture.core.writes.some(write => JSON.stringify(write).includes('Review this Goal'))).toBe(true)
  const writes = fixture.core.writes.length
  const sent = fixture.host.executed('demand.discuss').filter(request => request.mode === 'closeout')
  expect(sent.map(request => request.requestId)).toEqual([handoff.operationId])
  const readBack = await fixture.host.rpc.call('goal.discuss', { goalId, mode: 'closeout', operationId: handoff.operationId, expectedCloseoutBasis: handoff.basis })
  expect(readBack.goal.closeoutHandoff).toEqual(handoff)
  await act(async () => { await useAppStore.getState().refreshDemand(goalId) })
  expect(action().textContent).toMatch(/^Open .*discussion$/)
  expect(lane(), 'A confirmed handoff stays in Needs closeout while the original work round is in progress').toBe('needs-closeout')
  expect(fixture.core.writes).toHaveLength(writes)

  const capability = fixture.core.start.mock.calls.map(([spec]) => (spec as { env?: Record<string, string | undefined> }).env)
    .find(env => env?.AGENTMUX_AGENT_SESSION_ID === handoff.agentSessionId)?.AGENTMUX_AGENT_CAPABILITY
  expect(capability).toEqual(expect.any(String))
  const actor = { id: handoff.agentSessionId, capability: capability! }
  const { connectAgentMuxRpc } = await import('@agentmux/core')
  async function acceptAs(caller: typeof actor, submission: string, operationId: string, workRound: number) {
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(fixture.host.directory, 'rpc.sock') },
      credentials: { agentSessionId: caller.id, capability: caller.capability } })
    try { return await client.call('goal.accept', { goalId, expectedAlignmentRevision: 1, expectedSubmissionId: submission, acceptGaps: false,
      finish: true, expectedWorkRound: workRound, operationId, handoffOperationId: handoff.operationId }) }
    finally { await client.dispose() }
  }
  const report = (outcome: 'met' | 'gap') => ({ alignmentRevision: 1, summary: 'Existing work checked on the original version.',
    checks: [{ criterionId: 'original', outcome, note: 'Reproduced the original check.', evidence: ['checks/original.test.mjs'] }] })
  await act(async () => { await fixture.host.rpc.call('goal.update', { goalId, expectedUpdatedAt: readBack.goal.updatedAt, patch: { grounding: report('gap') } }) })
  const gap = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  await expect(acceptAs(actor, gap.grounding!.submissionId, 'gap-finish', saved.workRound!)).rejects.toThrow()
  await act(async () => { await fixture.host.rpc.call('goal.update', { goalId, expectedUpdatedAt: gap.updatedAt, patch: { status: 'in_progress', grounding: report('met') } }) })
  const resolved = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  expect(resolved.workRound).toBe(saved.workRound)
  expect(resolved.closeoutHandoff?.operationId).toBe(handoff.operationId)
  const round = resolved.workRound!
  const extra = revision('remaining-ticket')
  let plan = (await fixture.host.rpc.call('goal.plan.revise', { goalId, revision: { ...extra, nodes: extra.nodes.slice(0, 1) } })).plan!
  const open = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  expect(open.planState?.nodes[0]?.state).toBe('ready')
  await expect(acceptAs(actor, open.grounding!.submissionId, 'pending-ticket-finish', round)).rejects.toThrow()
  plan = (await fixture.host.rpc.call('goal.plan.revise', { goalId, revision: { ...extra, operationId: 'existing-evidence-sufficient',
    expectedRevision: plan.revision, nodes: plan.nodes.map(node => ({ ...node, cancelled: true })) } })).plan!
  expect(plan.nodes.every(node => node.cancelled)).toBe(true)
  const verified = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!.grounding!
  const args = ['goal', 'accept', '--goal', goalId, '--revision', '1', '--submission', verified.submissionId,
    '--finish', '--work-round', String(round), '--operation-id', 'verified-finish', '--handoff', handoff.operationId]
  await expect(acceptAs(supervisorCredentials(), verified.submissionId, 'verified-finish', round)).rejects.toThrow(/matching closeout authorization/)
  const result = await act(async () => await cli(args, undefined, actor))
  expect(result.code, result.stderr + result.stdout).toBe(0)
  const closed = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  expect(closed.closeoutHandoff).toBeUndefined()
  expect(closed.closures).toMatchObject([{ operationId: 'verified-finish', by: { kind: 'agent', id: actor.id,
    handoffOperationId: handoff.operationId, runtimeId: expect.any(String), authorizedBy: { id: expect.any(String) } },
    result: { submissionId: verified.submissionId, acceptedWithGaps: false } }])
  await act(async () => { await useAppStore.getState().refreshDemand(goalId) })
  expect(container.querySelector('[data-goal-closeout-handoff]')).toBeNull()
  expect(lane()).toBe('done')
  await expect(acceptAs(actor, verified.submissionId, 'verified-finish', round)).resolves.toMatchObject({ receipt: { closure: closed.closures?.[0] } })
  expect((await fixture.host.demands.get(goalId))?.closures).toHaveLength(1)
  await act(async () => {
    await fixture.host.rpc.call('goal.update', { goalId, patch: { status: 'in_progress' } })
    const reopened = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
    await fixture.host.rpc.call('goal.update', { goalId, expectedUpdatedAt: reopened.updatedAt, patch: { grounding: { ...report('met'), summary: 'Verified in a later round.' } } })
  })
  const later = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  expect(later.closeoutHandoff).toBeUndefined()
  await expect(acceptAs(actor, later.grounding!.submissionId, 'stale-finish', later.workRound!)).rejects.toThrow(/matching closeout authorization/)
  expect((await fixture.host.demands.get(goalId))?.closures).toHaveLength(1)
})

async function saveUnconfirmedOriginal(goalId: string, originalSupervisor: string) {
  const original = { operationId: 'original-theme-start', execution: 'finite' as const,
    hostId: 'local', agentSessionId: originalSupervisor, runId: 'original-theme-run',
    prompt: 'The original theme request' }
  await seedStoredDemand(fixture.host.demands, { id: goalId, title: 'Reconcile the theme delivery', description: originalDescription,
    status: 'in_progress', supervisorSessionId: originalSupervisor, assigneeSessionIds: [originalSupervisor] })
  await fixture.host.demands.prepareDispatch(goalId, original)
  await fixture.host.demands.recordDispatchPhase(goalId, original.operationId, { stage: 'confirmed',
    receipt: { kind: 'core-prompt', itemId: `prompt:${original.operationId}`, createdAt: 3 } })
  const before = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  await useAppStore.getState().refreshDemand(goalId)
  const { refreshGoalDelegations } = await import('../src/renderer/src/lib/goal-delegation-work')
  await refreshGoalDelegations(goalId)
  return before
}

it('Mote closeout reconciles an unconfirmed original execution from the board without replaying it', async () => {
  const goalId = 'discovery', originalSupervisor = 'missing-theme-supervisor'
  const before = await saveUnconfirmedOriginal(goalId, originalSupervisor)
  useAppStore.setState(state => ({ selectedDemandId: null, config: { ...state.config!, goals: { ...state.config!.goals, defaultView: 'board' } } }))
  await mount()
  const row = () => container.querySelector('[data-demand-id="discovery"]')
  const action = () => row()?.parentElement?.querySelector<HTMLButtonElement>('[data-goal-closeout-handoff] button')
  expect(row()?.textContent).toContain('Original execution unconfirmed · Needs verification')
  expect(action()?.textContent).toBe('Hand off to Mote')
  await act(async () => { action()!.click(); await fixture.host.settle() })
  await vi.waitFor(() => expect(action()?.textContent, row()?.parentElement?.textContent ?? '').toMatch(/^Open .*discussion$/), { timeout: 5000 })
  const saved = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  expect(saved).toMatchObject({ status: 'in_progress', workRound: before.workRound, supervisorSessionId: originalSupervisor, dispatches: before.dispatches,
    closeoutHandoff: { operationId: expect.any(String), delivery: 'confirmed' } })
  expect(saved.closures).toBeUndefined()
  expect(useAppStore.getState().selectedDemandId).toBeNull()
  expect(action()?.textContent).toMatch(/^Open .*discussion$/)
  const writes = fixture.core.writes.length
  const handoff = saved.closeoutHandoff!
  const checked = await cli(['goal', 'discuss', '--goal', goalId, '--mode', 'closeout', '--basis', handoff.basis, '--operation-id', handoff.operationId])
  expect(checked.code, checked.stderr + checked.stdout).toBe(0)
  expect(fixture.core.writes).toHaveLength(writes)
  evidence.push({ phase: 'board-recheck', handoff, originalSupervisor, originalDispatches: before.dispatches,
    savedDispatches: saved.dispatches, additionalWrites: fixture.core.writes.length - writes })
})

it('opens the original proposal for confirmation directly from the Goal row', async () => {
  await save(true, null)
  await act(async () => useAppStore.getState().setSelectedDemand(null))
  const action = container.querySelector<HTMLButtonElement>('[data-goal-next-entry="discovery"]')
  expect(action?.textContent).toBe('Review proposal')
  await act(async () => action!.click())
  const disclosure = container.querySelector<HTMLDetailsElement>('.goal-review__disclosure')
  expect(disclosure?.open).toBe(true)
  expect(disclosure?.textContent).toContain(proposal.criteria[0]!.text)
  expect(container.querySelector('[data-goal-confirm]')).not.toBeNull()
  expect((await fixture.host.demands.get('discovery'))!.alignment?.confirmedAt).toBeNull()
  expect(fixture.host.executed('demand.discuss')).toEqual([])
})

it('lets a person assign and inspect through the selected original Supervisor', async () => {
  const goalId = 'discovery', originalSupervisor = 'missing-theme-supervisor'
  const original = await saveUnconfirmedOriginal(goalId, originalSupervisor)
  await nativeState('done')
  const sid = fixture.primary.agentSessionId
  const agent = useAppStore.getState().sessions.find(item => item.kind === 'agent' && item.control.agentSessionId === sid)
  expect(agent?.kind).toBe('agent')
  if (!agent || agent.kind !== 'agent') throw Error('The real picker needs a current Supervisor candidate')
  const target = { hostId: agent.control.hostId, agentSessionId: sid, runId: agent.control.run.runId }
  useAppStore.setState({ selectedDemandId: goalId })
  await mount()
  const choose = container.querySelector<HTMLButtonElement>('.goal-handoff-options .goals-detail__current-work')
  expect(choose?.textContent).toBe('Choose Supervisor to inspect')
  await act(async () => choose!.click())
  const dialog = document.querySelector('.goal-agent-picker')!
  const row = dialog.querySelector<HTMLInputElement>(`[data-session-id="${sid}"] input`)!
  await act(async () => row.click())
  const submit = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!
  expect(submit.textContent).toBe('Assign and inspect')
  expect(submit.disabled).toBe(false)
  await act(async () => { submit.click(); await fixture.host.settle() })
  let saved = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  await vi.waitFor(async () => {
    saved = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
    expect(saved.patrols?.some(patrol => patrol.attempts.some(attempt => attempt.target.runId === target.runId))).toBe(true)
  }, { timeout: 10_000 })
  expect(saved).toMatchObject({ supervisorSessionId: sid, assigneeSessionIds: [originalSupervisor, sid], dispatches: original.dispatches })
  const patrol = saved.patrols!.at(-1)!
  expect(patrol.attempts[0]?.target).toMatchObject(target)
  expect(useAppStore.getState().selectedDemandId).toBe(goalId)
  await vi.waitFor(async () => {
    const work = await fixture.host.rpc.call('goal.delegations', { goalId })
    expect(work.patrolObservations?.find(item => item.operationId === patrol.operationId)?.state).toBe('delivered')
  }, { timeout: 10_000 })
  const writes = [...fixture.core.writes]
  expect(writes.length).toBeGreaterThan(0)
  const sameOperation = await cli(['goal', 'patrol', '--goal', goalId, '--operation-id', patrol.operationId, '--expect-supervisor', JSON.stringify(target), '--assign-at-updated-at', String(original.updatedAt)])
  expect(sameOperation.code, sameOperation.stderr + sameOperation.stdout).toBe(0)
  await expect(fixture.host.rpc.call('goal.patrol', { goalId, operationId: patrol.operationId,
    expectedSupervisor: { ...target, runId: 'another-run' } })).rejects.toThrow(/original operation belongs to another/)
  await fixture.host.rpc.call('goal.update', { goalId, patch: { supervisorSessionId: originalSupervisor } })
  await expect(fixture.host.rpc.call('goal.patrol', { goalId, operationId: 'redirected-inspection', expectedSupervisor: target }))
    .rejects.toThrow(/chosen Supervisor changed/)
  expect(fixture.core.writes).toEqual(writes)
  expect((await fixture.host.demands.get(goalId))!.patrols?.map(item => item.operationId)).toEqual([patrol.operationId])
})

it('assigns the chosen Supervisor and advances the original plan with zero executions', async () => {
  const goalId = 'discovery', sid = fixture.primary.agentSessionId
  await save(true, null)
  const plan = (await fixture.host.rpc.call('goal.plan.revise', { goalId, revision: revision() })).plan!
  await fixture.host.rpc.call('goal.confirm', { goalId, expectedRevision: 1 })
  await nativeState('done')
  await act(async () => useAppStore.getState().refreshDemand(goalId))
  const original = (await fixture.host.demands.get(goalId))!
  const binding = { hostId: 'local', agentSessionId: sid, runId: fixture.primary.run.runId }
  await expect(fixture.host.rpc.call('goal.patrol', { goalId, operationId: 'stale-assignment', assignAtUpdatedAt: original.updatedAt - 1, expectedSupervisor: binding })).rejects.toThrow(/Goal changed/)
  await expect(fixture.host.rpc.call('goal.patrol', { goalId, operationId: 'wrong-run', assignAtUpdatedAt: original.updatedAt, expectedSupervisor: { ...binding, runId: 'different-run' } })).rejects.toThrow(/Host or Run changed/)
  expect(await fixture.host.demands.get(goalId)).toEqual(original)
  await pickSupervisor(sid, 'advance')
  await vi.waitFor(() => expect(container.querySelector('[data-goal-detail-stage]')?.textContent).toContain('Goal advance request delivered'))
  const recorded = (await fixture.host.demands.get(goalId))!
  expect(recorded).toMatchObject({ supervisorSessionId: sid, assigneeSessionIds: [sid], plan, alignment: original.alignment })
  const patrol = recorded.patrols![0]!
  expect(patrol.executions).toEqual([])
  expect(patrol.attempts[0]?.target).toMatchObject(binding)
  expect(patrol.attempts[0]?.agentMuxNote).toContain('advance its ready Tickets')
  expect(recorded.delegations ?? []).toEqual([])
  await act(async () => { useAppStore.getState().setSelectedDemand(null); await mount() })
  await act(async () => useAppStore.getState().setSelectedDemand(goalId))
  await vi.waitFor(() => expect(container.querySelector('[data-goal-detail-stage]')?.textContent).toContain('Goal advance request delivered'))
})

it('resolves a coalesced inspection after a lost response through its original request ID', async () => {
  const goalId = 'discovery', sid = fixture.primary.agentSessionId
  await saveUnconfirmedOriginal(goalId, 'missing-theme-supervisor')
  await nativeState('done')
  useAppStore.setState({ selectedDemandId: goalId })
  await mount()
  const host = vi.mocked(api.demands.delegation).getMockImplementation()!
  let lostRequest: string | undefined
  vi.mocked(api.demands.delegation).mockImplementation(async (method, input) => {
    if (method !== 'goal.patrol') return await host(method, input)
    const actual = parseGoalDelegationParams('goal.patrol', input)
    const { assignAtUpdatedAt: _version, ...inspect } = actual
    await host(method, { ...actual, operationId: 'first-original-inspection' } as never)
    lostRequest = actual.operationId
    await host(method, inspect as never)
    throw new Error('Transport lost the original response after the Host persisted it.')
  })
  await pickSupervisor(sid, 'inspect')
  await vi.waitFor(() => {
    expect(lostRequest).toBeDefined()
    expect(document.querySelector('.goal-agent-picker')).toBeNull()
    expect(container.querySelector('[data-goal-detail-stage]')?.textContent).toContain('Inspection delivered')
  }, { timeout: 10_000 })
  const original = (await fixture.host.rpc.call('goal.delegations', { goalId })).patrols!
  expect(original).toHaveLength(1)
  expect(original[0]).toMatchObject({ operationId: 'first-original-inspection', requestOperationIds: [lostRequest] })
  const writes = [...fixture.core.writes]
  const result = await cli(['goal', 'patrol', '--goal', goalId, '--operation-id', lostRequest!])
  expect(result.code, result.stderr + result.stdout).toBe(0)
  expect(fixture.core.writes).toEqual(writes)
})

async function pickSupervisor(sid: string, action: 'advance' | 'inspect') {
  const choose = container.querySelector<HTMLButtonElement>('.goal-handoff-options .goals-detail__current-work')
  expect(choose?.textContent).toBe(`Choose Supervisor to ${action}`)
  await act(async () => choose!.click())
  const dialog = document.querySelector('.goal-agent-picker')!
  await act(async () => dialog.querySelector<HTMLInputElement>(`[data-session-id="${sid}"] input`)!.click())
  const submit = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!
  expect(submit.textContent).toBe(`Assign and ${action}`)
  await act(async () => { submit.click(); await fixture.host.settle() })
}

it('Mote closeout continues a proven unsubmitted input on the same Session and revokes moved scope', async () => {
  const goalId = 'discovery'
  await seedStoredDemand(fixture.host.demands, { id: goalId, title: 'Recover the pending verification', status: 'done' })
  const initial = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  const request = { goalId, mode: 'closeout' as const, operationId: 'exact-handoff', expectedCloseoutBasis: initial.closureBasis! }
  const submit = vi.spyOn(fixture.core.core, 'submitAgentPrompt').mockRejectedValueOnce(new Error('Stopped before entering Core.'))
  await expect(fixture.host.rpc.call('goal.discuss', request)).rejects.toThrow(/Stopped before entering Core/)
  const prepared = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!.closeoutHandoff!
  expect(prepared.delivery).toBe('unconfirmed')
  const original = (await fixture.host.demands.get(goalId))!.discussionInputs![0]!
  expect(original.operationId).toBe(request.operationId)
  const { agentPromptCondition } = await import('@agentmux/core')
  await fixture.core.core.submitAgentPrompt({ agentSessionId: original.agentSessionId,
    ...agentPromptCondition(fixture.core.core.agentSession(original.agentSessionId)), operationId: 'manual-intervening-input', prompt: 'Keep this independent manual input.' })
  await nativeState('done', original.agentSessionId)
  const condition = agentPromptCondition(fixture.core.core.agentSession(original.agentSessionId))
  expect(condition.afterSubmissionId).not.toBe(original.afterSubmissionId)

  const receipt = await fixture.host.rpc.call('goal.discuss', request)
  expect(receipt.goal.closeoutHandoff).toMatchObject({ operationId: request.operationId, agentSessionId: original.agentSessionId, delivery: 'confirmed' })
  expect(receipt.goal.workRound).toBe(1)
  const continued = (await fixture.host.demands.get(goalId))!.discussionInputs![0]!
  expect(continued.unsubmittedBindings).toMatchObject([{ runId: original.runId, afterSubmissionId: original.afterSubmissionId }])
  expect(continued.afterSubmissionId).toBe(condition.afterSubmissionId)
  expect(continued.agentMuxNote).toBe(original.agentMuxNote)
  const submissions = submit.mock.calls.length
  await fixture.host.rpc.call('goal.discuss', request)
  expect(submit.mock.calls).toHaveLength(submissions)

  await fixture.host.rpc.call('goal.update', { goalId, patch: { alignment: proposal } })
  await fixture.host.rpc.call('goal.confirm', { goalId, expectedRevision: 1 })
  const confirmed = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  await fixture.host.rpc.call('goal.update', { goalId, expectedUpdatedAt: confirmed.updatedAt, patch: { grounding: { alignmentRevision: 1, summary: 'Original outcomes verified.',
    checks: [{ criterionId: 'original', outcome: 'met', note: 'Reproduced.', evidence: ['checks/original.test.mjs'] }] } } })
  const target: DemandSpaceMemberReference = { kind: 'space-member', source: { runtimeId: 'test-source', spaceId: 'space', regionId: 'region',
    admission: { kind: 'creation', operationId: 'independent-member' } }, execution: { runtimeId: 'test-runtime', agentSessionId: fixture.primary.agentSessionId } }
  await fixture.host.demands.update(goalId, { assigneeSessionIds: [target] })
  await fixture.host.demands.requestDispatch(goalId, { operationId: 'independent-start', target })
  const withStart = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  const actor = supervisorCredentials(original.agentSessionId)
  const { connectAgentMuxRpc } = await import('@agentmux/core')
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(fixture.host.directory, 'rpc.sock') },
    credentials: { agentSessionId: actor.id, capability: actor.capability } })
  try {
    await expect(client.call('goal.accept', { goalId, expectedAlignmentRevision: 1, expectedSubmissionId: withStart.grounding!.submissionId,
      acceptGaps: false, finish: true, expectedWorkRound: 1, operationId: 'premature-finish', handoffOperationId: request.operationId }))
      .rejects.toThrow(/completion of the original active work/)
  } finally { await client.dispose() }
  expect((await fixture.host.demands.get(goalId))?.closures).toBeUndefined()

  await fixture.host.demands.update(goalId, { projectId: 'different-scope' })
  await fixture.host.demands.update(goalId, { projectId: null })
  expect((await fixture.host.rpc.call('goal.inspect', { goalId })).goal?.closeoutHandoff).toBeUndefined()
  await expect(fixture.host.rpc.call('goal.discuss', request)).rejects.toThrow(/no longer has current scope/)
  expect(submit.mock.calls).toHaveLength(submissions)
  evidence.push({ phase: 'scope-revoked', before: prepared, confirmed: receipt.goal.closeoutHandoff,
    originalSession: original.agentSessionId, additionalSubmissions: submit.mock.calls.length - submissions })

  await fixture.host.rpc.call('goal.update', { goalId, patch: { status: 'done' } })
  const marked = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  await fixture.host.demands.prepareDiscussionInput(goalId, { ...original, operationId: 'new-handoff', closeout: { ...original.closeout!,
    basis: marked.closureBasis!, workRound: marked.workRound! + 1, confirmedRevision: 1 } })
  await fixture.host.rpc.call('goal.update', { goalId, patch: { status: 'done' } })
  await fixture.host.rpc.call('goal.accept', { goalId, expectedAlignmentRevision: 1, expectedSubmissionId: marked.grounding!.submissionId, acceptGaps: false })
  const accepted = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  await fixture.host.rpc.call('goal.update', { goalId, expectedUpdatedAt: accepted.updatedAt, patch: { grounding: { alignmentRevision: 1, summary: 'A later report in the same round.',
    checks: [{ criterionId: 'original', outcome: 'met', note: 'Reproduced.', evidence: ['checks/original.test.mjs'] }] } } })
  const later = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  expect(later.workRound).toBe(marked.workRound! + 1)
  expect(later.closeoutHandoff).toBeUndefined()
  const pendingStart = await fixture.host.demands.inspectDispatch(goalId, 'independent-start')
  expect(pendingStart?.stage).toBe('requested')
  await expect(fixture.host.demands.prepareDispatch(goalId, { operationId: 'independent-start', target, execution: 'finite',
    prompt: pendingStart!.prompt!, runId: fixture.primary.run.runId })).rejects.toThrow(/Reopen the closed Goal/)
  expect(await fixture.host.demands.inspectDispatch(goalId, 'independent-start')).toEqual(pendingStart)
})

function exitDiscussionRuns() {
  const { kernel } = fixture.core.core as unknown as { kernel: { status(id: string): Promise<Record<string, unknown>> } }
  const status = kernel.status.bind(kernel), ended = new Set<string>()
  vi.spyOn(kernel, 'status').mockImplementation(async id => ended.has(id)
    ? { ...await status(id), state: { type: 'exited', code: 0, signal: null }, acceptedInputBytes: null } : status(id))
  return ended
}

it('Mote closeout reconciles a late Core acknowledgement after exit without starting or sending twice', async () => {
  const goalId = 'discovery', { core, start, writes } = fixture.core
  await seedStoredDemand(fixture.host.demands, { id: goalId, title: 'Reconcile the saved delivery', status: 'in_progress' })
  const initial = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  const request = { goalId, mode: 'closeout' as const, operationId: 'late-receipt', expectedCloseoutBasis: initial.closureBasis! }
  const ended = exitDiscussionRuns(), submit = core.submitAgentPrompt.bind(core)
  const sent = vi.spyOn(core, 'submitAgentPrompt').mockImplementationOnce(async (...args) => {
    await submit(...args)
    ended.add(core.agentSession(args[0].agentSessionId).run.runId)
    throw new Error('Lost the response after Core admission')
  })
  await expect(fixture.host.rpc.call('goal.discuss', request)).rejects.toThrow(/Lost the response/)
  const saved = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  expect(saved.closeoutHandoff?.delivery).toBe('unconfirmed')
  const starts = start.mock.calls.length, written = [...writes], recover = vi.spyOn(core, 'ensureAgentContinuity')
  const inspect = vi.spyOn(core, 'inspectAgentPromptSubmission').mockResolvedValueOnce(null)
  const receipt = await fixture.host.rpc.call('goal.discuss', request)
  expect(receipt.goal.closeoutHandoff).toEqual({ ...saved.closeoutHandoff, delivery: 'confirmed' })
  expect(inspect.mock.calls.slice(0, 2).map(([key]) => key.expectedRun.runId)).toEqual([...ended, ...ended])
  expect(recover).not.toHaveBeenCalled()
  expect(start).toHaveBeenCalledTimes(starts)
  expect(sent).toHaveBeenCalledTimes(1)
  expect(writes).toEqual(written)
  evidence.push({ phase: 'late-receipt', before: saved.closeoutHandoff, after: receipt.goal.closeoutHandoff,
    checkedRuns: inspect.mock.calls.map(([key]) => key.expectedRun.runId), additionalStarts: start.mock.calls.length - starts,
    recoveries: recover.mock.calls.length, totalSubmissions: sent.mock.calls.length, additionalWrites: writes.length - written.length })
})

it('Mote closeout restores the original exited recipient only after proving the exact handoff never entered Core', async () => {
  const goalId = 'discovery', { core, store, start, writes } = fixture.core
  await seedStoredDemand(fixture.host.demands, { id: goalId, title: 'Recover original verification', status: 'in_progress',
    supervisorSessionId: fixture.primary.agentSessionId, assigneeSessionIds: [fixture.primary.agentSessionId] })
  const initial = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  const request = { goalId, mode: 'closeout' as const, operationId: 'recover-original', expectedCloseoutBasis: initial.closureBasis! }
  // Only the private Native process exits. Let the original Core reject the actual input.
  const ended = exitDiscussionRuns()
  const submit = core.submitAgentPrompt.bind(core)
  const sent = vi.spyOn(core, 'submitAgentPrompt').mockImplementationOnce(async (...args) => {
    ended.add(core.agentSession(args[0].agentSessionId).run.runId)
    return submit(...args)
  })
  await expect(fixture.host.rpc.call('goal.discuss', request)).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
  const original = (await fixture.host.demands.get(goalId))!.discussionInputs![0]!
  const row = (await store.readMetadata(original.agentSessionId))!
  expect(row.agentSessionId).not.toBe(fixture.primary.agentSessionId)
  const native = { kind: 'provider' as const, providerId: row.providerId, sessionId: 'original-verification-thread' }
  await store.compareAndSwapMetadata(row, { ...row, nativeHandle: native, nativeBinding: { source: 'user-selected', run: row.run, observedAt: row.updatedAt } })
  await (core as unknown as { registry: { load(host: string): Promise<void> } }).registry.load('local')
  const send = vi.fn(async () => ({ outcome: 'admitted' as const, turnId: 'verification-turn' }))
  const provider = core.providers.get(row.providerId)
  vi.spyOn(provider as Required<Pick<typeof provider, 'prepareNativeInput'>>, 'prepareNativeInput').mockImplementation(async (_context, source) => ({
    plan: { kind: 'native-rpc', protocolId: 'verification-protocol', actorId: 'verification-actor',
      sourceId: JSON.stringify([source.providerId, source.nativeSessionId]), threadId: source.nativeSessionId, operation: 'start-or-steer' },
    assertCurrent: async () => {}, send, dispose: async () => {}
  }))
  const key = { kind: 'prompt' as const, agentSessionId: row.agentSessionId, expectedRun: row.run, submissionId: request.operationId }
  expect(await core.inspectAgentPromptSubmission(key)).toBeNull()
  const starts = start.mock.calls.length, recover = vi.spyOn(core, 'ensureAgentContinuity')
  const inspect = vi.spyOn(core, 'inspectAgentPromptSubmission')
  inspect.mockResolvedValueOnce({ agentSessionId: row.agentSessionId, run: row.run })
  await expect(fixture.host.rpc.call('goal.discuss', request)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  vi.spyOn(core, 'readAgentInputEpoch').mockResolvedValueOnce('another-storage-generation')
  await expect(fixture.host.rpc.call('goal.discuss', request)).rejects.toMatchObject({ code: 'GOAL_DISCUSSION_UNCONFIRMED' })
  expect(recover).not.toHaveBeenCalled()
  expect(sent).toHaveBeenCalledTimes(1)
  expect(writes).toHaveLength(0)
  evidence.push({ phase: 'uncertain-admission-and-changed-journal', key, recoveries: recover.mock.calls.length,
    starts: start.mock.calls.length - starts, nativeSends: send.mock.calls.length, terminalWrites: writes.length })

  await useAppStore.getState().refreshDemand(goalId)
  useAppStore.setState({ selectedDemandId: goalId })
  fixture.host.clear()
  await mount()
  const action = container.querySelector<HTMLButtonElement>('[data-goal-closeout-handoff="unconfirmed"] .primary-button')!
  // The page checks the original recipient before issuing the RPC. Waiting on current requests can finish too early.
  const receipt = fixture.host.once('demand.discuss', { kind: 'hold-receipt' }, item => item.mode === 'closeout')
  try {
    await act(async () => { action.click(); action.click() })
    await receipt.committed
    expect(fixture.host.executed('demand.discuss').filter(item => item.mode === 'closeout')).toHaveLength(1)
    expect(send).toHaveBeenCalledTimes(1)
  } finally {
    receipt.release()
    await act(async () => fixture.host.settle())
  }
  await vi.waitFor(() => expect(useAppStore.getState().demands[goalId]?.closeoutHandoff?.delivery).toBe('confirmed'))
  const requests = fixture.host.executed('demand.discuss').filter(item => item.mode === 'closeout')
  expect(requests.map(item => item.requestId)).toEqual([request.operationId])
  const result = await fixture.host.rpc.call('goal.inspect', { goalId })
  expect(result.goal!.closeoutHandoff).toMatchObject({ delivery: 'confirmed', operationId: request.operationId, agentSessionId: row.agentSessionId })
  const resumed = core.agentSession(row.agentSessionId)
  expect(resumed.run.runId).not.toBe(row.run.runId)
  expect(resumed.nativeHandle).toEqual(native)
  expect(resumed.continuity).toMatchObject({ kind: 'resumed', trigger: 'input', previousRun: row.run, recoveryInputs: { reminder: '', continuation: '' } })
  expect(start).toHaveBeenCalledTimes(starts + 1)
  expect(recover).toHaveBeenCalledTimes(1)
  expect(sent).toHaveBeenCalledTimes(2)
  expect(sent.mock.calls[1]![0]).toMatchObject({ agentSessionId: row.agentSessionId, expectedRun: resumed.run,
    operationId: request.operationId, prompt: original.prompt, agentMuxNote: original.agentMuxNote })
  const admission = (await core.inspectAgentPromptSubmission({ ...key, expectedRun: resumed.run }))?.admission
  expect(admission?.acknowledged).toBe(true)
  expect(send).toHaveBeenCalledTimes(1)
  expect(writes).toHaveLength(0)
  ended.add(resumed.run.runId)
  inspect.mockRejectedValueOnce(new Error('Input journal temporarily unavailable'))
  const checked = await fixture.host.rpc.call('goal.discuss', request)
  expect(checked.goal.closeoutHandoff).toEqual(result.goal!.closeoutHandoff)
  expect(recover).toHaveBeenCalledTimes(1)
  expect(writes).toHaveLength(0)
  expect(send).toHaveBeenCalledTimes(1)
  expect(sent).toHaveBeenCalledTimes(2)
  expect(fixture.core.stop).not.toHaveBeenCalled()
  evidence.push({ phase: 'recovered-original-handoff', key, newRun: resumed.run, native: resumed.nativeHandle,
    original: original.operationId, detailRequests: requests.map(item => item.requestId),
    acknowledged: admission?.acknowledged, recovered: result.goal!.closeoutHandoff, rechecked: checked.goal.closeoutHandoff,
    starts: start.mock.calls.length - starts, recoveries: recover.mock.calls.length, stops: fixture.core.stop.mock.calls.length,
    nativeSends: send.mock.calls.length, writes })
})

it.each(['local', 'other device'] as const)('Mote closeout after a lost receipt follows the current authorization from %s', async origin => {
  const goalId = 'discovery'
  await seedStoredDemand(fixture.host.demands, { id: goalId, title: 'Check a new delivery', status: 'done' })
  await useAppStore.getState().refreshDemand(goalId)
  useAppStore.setState({ selectedDemandId: goalId })
  await mount()
  const action = () => container.querySelector<HTMLButtonElement>('.goals-detail [data-goal-closeout-handoff] button')!
  const lost = fixture.host.once('demand.discuss', { kind: 'lose-receipt' }, item => item.mode === 'closeout')
  await act(async () => { action().click(); await lost.committed; await fixture.host.settle() })
  const old = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!.closeoutHandoff!
  expect(old.delivery).toBe('confirmed')
  const key = JSON.stringify([goalId, 'closeout'])
  const original = useAppStore.getState().goalDiscussionRequests[key]
  expect(original?.requestId).toBe(old.operationId)
  await nativeState('done', old.agentSessionId)
  await fixture.host.demands.update(goalId, { projectId: 'different-scope' })
  await fixture.host.demands.update(goalId, { projectId: null, status: 'done' })
  const current = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!
  expect(current.closeoutHandoff).toBeUndefined()
  expect(current.closureBasis).not.toBe(old.basis)
  if (origin === 'other device') {
    vi.spyOn(fixture.core.core, 'submitAgentPrompt').mockRejectedValueOnce(new Error('Stopped before submission'))
    await expect(fixture.host.rpc.call('goal.discuss', { goalId, mode: 'closeout', operationId: 'current-handoff',
      expectedCloseoutBasis: current.closureBasis! })).rejects.toThrow(/Stopped before submission/)
  }
  fixture.host.clear()
  const writes = fixture.core.writes.length
  await act(async () => { await useAppStore.getState().refreshDemand(goalId) })
  expect(action().textContent).toMatch(origin === 'local' ? /Start a new handoff/ : /Check and continue handoff/)
  expect(fixture.host.executed('demand.discuss')).toEqual([])
  expect(fixture.core.writes).toHaveLength(writes)
  await act(async () => { action().click(); action().click() })
  await vi.waitFor(() => expect(fixture.host.executed('demand.discuss')).toHaveLength(1), { timeout: 5000 })
  await act(async () => fixture.host.settle())
  const saved = (await fixture.host.rpc.call('goal.inspect', { goalId })).goal!.closeoutHandoff!
  expect(saved).toMatchObject({ delivery: 'confirmed', basis: current.closureBasis })
  expect(saved.operationId).not.toBe(old.operationId)
  if (origin === 'other device') expect(saved.operationId).toBe('current-handoff')
  expect(fixture.host.executed('demand.discuss').map(item => item.requestId)).toEqual([saved.operationId])
  expect(useAppStore.getState().goalDiscussionRequests[JSON.stringify([goalId, 'closeout', old.operationId])]).toEqual(original)
  expect(fixture.core.stop).not.toHaveBeenCalled()
  evidence.push({ phase: 'current-authorization', origin, old, saved, writesBeforeClick: writes, writesAfter: fixture.core.writes.length })
})
