// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { formatGoalAddress } from '@agentmux/core/sharing'
import type { GoalActivePlanResult, GoalDelegationResult } from '@agentmux/core/goal-delegation'
import type { HostTransportSnapshot } from '../src/shared/contracts'
import { GoalActiveTickets } from '../src/renderer/src/components/GoalActiveTickets'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const local = { runtimeId: 'local-runtime', namespace: 'first' }
const remote = { runtimeId: 'remote-runtime', namespace: 'second' }
const other = { runtimeId: 'remote-runtime', namespace: 'third' }
const goalId = 'shared-goal', nodeId = 'A'.repeat(43)

function pendingRead<T>() {
  let resolve!: (result: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function active(owner: typeof local, title: string): GoalActivePlanResult {
  return { owner, view: 'manage', goals: [{ goalId, goalUpdatedAt: 4, nodes: [{ nodeId, title, state: 'ready', unknown: [], predecessors: [] }] }] }
}
function plan(owner: typeof local): GoalDelegationResult {
  return { address: formatGoalAddress(goalId, owner.runtimeId, owner.namespace), goalId, goalUpdatedAt: 4, diskDurability: 'confirmed', delegations: [],
    plan: { revision: 1, alignmentRevision: 1, reviews: [], history: [], nodes: [{ id: nodeId, title: 'Remote plan', outcome: 'Verify ' + owner.namespace,
      check: 'Read the original work', dependsOn: [], criterionIds: ['criterion'], executor: null }] } }
}
function transport(state: HostTransportSnapshot['state']): HostTransportSnapshot {
  return { state, transport: 'ssh', fallback: false, observedAt: 10, establishedAt: 1, runtimeId: remote.runtimeId }
}
const row = (id: string) => dom.container.querySelector<HTMLButtonElement>(`[data-ticket-host="${id}"]`)
const refresh = (id: string) => dom.container.querySelector<HTMLButtonElement>(`[data-ticket-source="${id}"] button`)!
const detail = () => dom.container.querySelector('[data-ticket-detail]')

async function mount(hosts: string[], handle: (method: string, input: { hostId?: string }) => Promise<GoalActivePlanResult | GoalDelegationResult>) {
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts,
    ...hosts.map(id => ({ id, kind: 'ssh' as const, hostname: id, runtimeId: remote.runtimeId, label: id }))] },
    hostTransports: Object.fromEntries(hosts.map(id => [id, transport('connected')])) })
  const read = vi.spyOn(api.demands, 'delegation').mockImplementation(handle as typeof api.demands.delegation)
  const open = vi.spyOn(api.ui, 'openObjectLink').mockResolvedValue(undefined)
  await dom.render(<GoalActiveTickets demands={{}} query="" project="all" onClearConditions={vi.fn()} onShowGoals={vi.fn()} onOpen={vi.fn()} />)
  return { read, open }
}

it('Ticket discovery keeps a slow source independent and reads namesakes from their exact owner without writes', async () => {
  const slow = pendingRead<GoalActivePlanResult>()
  const old = pendingRead<GoalDelegationResult>()
  const { read, open } = await mount(['build', 'alias', 'studio'], async (method, { hostId }) => {
    if (method === 'goal.plan') return hostId === 'build' ? old.promise : plan(other)
    return !hostId ? active(local, 'Local') : hostId === 'studio' ? slow.promise : active(remote, 'Remote')
  })
  expect(row('local')?.textContent).toContain('Local')
  expect(row('build')?.textContent).toContain('Remote')
  expect(row('alias')).toBeNull()
  expect(dom.container.querySelector('[data-ticket-source="studio"]')?.textContent).toContain('Reading')
  await act(async () => row('local')!.click())
  expect(open).toHaveBeenCalledWith(formatGoalAddress(goalId, local.runtimeId, local.namespace).goalUrl + '#T-' + nodeId)
  await act(async () => slow.resolve(active(other, 'Other')))
  expect(row('studio')?.textContent).toContain('Other')
  const before = useAppStore.getState()
  await act(async () => row('build')!.click())
  expect(read).toHaveBeenCalledWith('goal.plan', { goalId, expectedOwner: remote, hostId: 'build' })
  await act(async () => row('studio')!.click())
  await act(async () => old.resolve(plan(remote)))
  expect(detail()?.textContent).toContain('Verify third')
  expect(detail()?.textContent).not.toContain('Verify second')
  expect(detail()?.textContent).toContain('namespace=third')
  expect(detail()?.querySelector('button, input, textarea')).toBeNull()
  expect(useAppStore.getState().demands).toBe(before.demands)
  expect(useAppStore.getState().goalEditDrafts).toBe(before.goalEditDrafts)
  expect(open).toHaveBeenCalledTimes(1)
  expect(read.mock.calls.map(([method]) => method)).toEqual(['goal.plan.active', 'goal.plan.active', 'goal.plan.active', 'goal.plan.active', 'goal.plan', 'goal.plan'])
})

it('Ticket discovery keeps the last confirmed source on disconnect, refreshes only it and rejects the wrong plan owner', async () => {
  let reads = 0
  const { read } = await mount(['build'], async (method, { hostId }) => {
    if (method === 'goal.plan') return plan(other)
    if (!hostId) return active(local, 'Local')
    if (++reads === 2) return active(local, 'Wrong Runtime')
    return active(remote, 'Build ' + reads)
  })
  const connection = async (state: HostTransportSnapshot['state']) => act(async () => {
    useAppStore.setState({ hostTransports: { build: transport(state) } })
  })
  await connection('disconnected')
  expect(row('build')?.textContent).toContain('Build 1')
  expect(dom.container.textContent).toContain('last confirmed list')
  await connection('connected')
  expect(dom.container.textContent).toContain('different Runtime')
  expect(dom.container.textContent).not.toContain('Wrong Runtime')
  await act(async () => refresh('build').click())
  expect(row('build')?.textContent).toContain('Build 3')
  await connection('connected')
  expect(read.mock.calls.filter(([method]) => method === 'goal.plan.active')).toHaveLength(4)
  await act(async () => row('build')!.click())
  expect(detail()?.textContent).toContain('did not confirm')
  expect(detail()?.textContent).not.toContain('Verify third')
  expect(row('local')).not.toBeNull()
})

it('Ticket discovery distinguishes an unavailable source from confirmed empty work and retries on that source', async () => {
  let offline = true
  await mount(['build'], async (_, { hostId }) => {
    if (hostId && offline) throw Error('Original link unavailable')
    return { owner: hostId ? remote : local, view: 'manage', goals: [] }
  })
  expect(dom.container.textContent).toContain('Original link unavailable')
  expect(dom.container.textContent).not.toContain('No active tickets')
  offline = false
  await act(async () => refresh('build').click())
  expect(dom.container.textContent).toContain('No active tickets')
})

it('Ticket discovery reuses unchanged bindings, preserves the last issue during retry and releases removed sources', async () => {
  const late = pendingRead<GoalActivePlanResult>()
  const current = pendingRead<GoalActivePlanResult>()
  let count = 0
  const { read } = await mount(['build'], async (_, { hostId }) => {
    if (!hostId) return active(local, 'Local')
    count++
    if (count === 1) return active(remote, 'First read')
    if (count === 2) throw Error('Active index unavailable')
    return count === 3 ? late.promise : current.promise
  })
  const config = useAppStore.getState().config!
  await act(async () => useAppStore.setState({ config: { ...config, hosts: config.hosts.map(host => ({ ...host, label: 'New label' })) } }))
  expect(read).toHaveBeenCalledTimes(2)
  expect(row('build')?.textContent).toContain('New label')
  await act(async () => refresh('build').click())
  await act(async () => refresh('build').click())
  expect(dom.container.textContent).toContain('Active index unavailable')
  expect(row('build')?.textContent).toContain('First read')
  await act(async () => useAppStore.setState({ config: composerConfig }))
  expect(row('build')).toBeNull()
  await act(async () => useAppStore.setState({ config }))
  await act(async () => late.resolve(active(remote, 'Late read')))
  expect(row('build')).toBeNull()
  await act(async () => current.resolve(active(remote, 'Current read')))
  expect(row('build')?.textContent).toContain('Current read')
  expect(read.mock.calls.filter(([, request]) => !('hostId' in request))).toHaveLength(1)
})

it('Ticket discovery keeps source retry available after an empty failure and preserves confirmed work', async () => {
  let attempts = 0
  const { read } = await mount(['build'], async (_, { hostId }) => {
    if (!hostId) return active(local, 'Local')
    if (++attempts !== 2) throw new Error()
    return active(remote, 'Confirmed')
  })
  expect(row('local')).not.toBeNull()
  expect(refresh('build')).not.toBeNull()
  await act(async () => refresh('build').click())
  expect(row('build')?.textContent).toContain('Confirmed')
  await act(async () => refresh('build').click())
  expect(dom.container.textContent).toContain('last confirmed list')
  expect(row('build')?.textContent).toContain('Confirmed')
  expect(read.mock.calls.filter(([, input]) => !('hostId' in input))).toHaveLength(1)
})

it('Ticket discovery retries the exact remote plan even without a diagnostic', async () => {
  let attempts = 0
  const { read } = await mount(['build'], async (method, { hostId }) => {
    if (method === 'goal.plan') {
      if (++attempts === 1) throw new Error()
      return plan(remote)
    }
    return hostId ? active(remote, 'Build') : active(local, 'Local')
  })
  await act(async () => row('build')!.click())
  const retry = detail()?.querySelector('button')
  expect(retry).toBeTruthy()
  await act(async () => retry!.click())
  expect(detail()?.textContent).toContain('Verify second')
  const requested = ['goal.plan', { hostId: 'build', expectedOwner: remote, goalId }]
  expect(read.mock.calls.filter(([method]) => method === 'goal.plan')).toEqual([requested, requested])
})

it('Ticket discovery reports a failed local jump even without a message and retries the same link', async () => {
  const { open } = await mount([], async () => active(local, 'Local'))
  open.mockRejectedValueOnce(new Error())
  await act(async () => row('local')!.click())
  expect(dom.container.querySelector('[role=status]')?.textContent).toMatch(/\S/u)
  await act(async () => row('local')!.click())
  expect(dom.container.querySelector('[role=status]')).toBeNull()
  expect(open).toHaveBeenCalledTimes(2)
  expect(open.mock.calls[1]).toEqual(open.mock.calls[0])
})
