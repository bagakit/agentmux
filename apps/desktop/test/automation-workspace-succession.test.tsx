// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { AgentMuxRpcService, type AgentMuxRpcCallContext } from '@agentmux/core'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner'
import { createAutomationAgentOwner } from '../../host/src/automation-owner'
import { createAutomationPort } from '../../host/src/automation-workspace'
import { arrangement, workspaceFixture } from '../../host/test/automation-workspace-fixture'
import { callAutomationWorkspace } from '../src/main/automation-workspace-ipc'
import { AutomationOverview } from '../src/renderer/src/components/automation/AutomationOverview'
import { api } from '../src/renderer/src/lib/api'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const user: AgentMuxRpcCallContext = { transport: 'unix', principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } }
const query = { scope: { kind: 'authorized' }, view: 'all' } as const
beforeEach(() => {
  useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
})

it.each(['check', 'revision conflict'])('keeps a transferred schedule out of the original controls after %s', async mode => {
  const core = await rpcOwnerFixture(['source', 'recipient'])
  onTestFinished(core.close)
  const source = await core.client.retainAgentIdentity('source')
  const recipient = await core.client.retainAgentIdentity('recipient')
  const { futureIntentId: _intent, ...schedule } = arrangement('transfer', {
    agentSessionId: 'source', targetAgentId: source.agentId, providerId: 'codex', workspacePath: core.root,
    threadSpace: { spaceId: 'space', zoneId: 'zone', expectedResource: { hostId: 'local', workspaceId: 'project', workspacePath: core.root } }
  })
  const fixture = await workspaceFixture(core.root, [schedule])
  onTestFinished(fixture.stop)
  fixture.progress.setAutomationAgentOwner(createAutomationAgentOwner(() => core.client))
  const service = new AgentMuxRpcService({ coreClients: core.coreClients, automation: fixture.automation, schedules: fixture.progress })
  onTestFinished(() => service.dispose())
  const list = vi.spyOn(api.automation, 'workspace').mockImplementation((() => service.call('automation.list', query, user)) as typeof api.automation.workspace)
  const inspect = vi.spyOn(api.schedule, 'inspect').mockImplementation(input => service.call('schedule.inspect', input, user))
  const pause = vi.spyOn(api.schedule, 'pause').mockImplementation(input => service.call('schedule.pause', input, user))
  const toggle = () => document.querySelector<HTMLButtonElement>('.schedule-arrangement__toggle')
  async function manage() {
    await dom.click('.aw-rule')
    await dom.click('.aw-detail section button.small-button')
    await act(async () => { await inspect.mock.results.at(-1)!.value })
    expect(toggle()?.disabled).toBe(false)
  }
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  await dom.click('.aw-tabs [data-view=all]')
  await act(async () => { await list.mock.results[0]!.value })
  await manage()
  await fixture.progress.takeoverAutomation({ sourceSessionId: 'source', recipientSessionId: 'recipient', operationId: 'transfer' },
    { assertCurrent: async () => {} })
  const transferred = (await fixture.store.load())[0]!
  expect(transferred).toMatchObject({ targetAgentId: recipient.agentId, revision: 2, status: 'active' })
  await act(async () => {
    if (mode === 'check') document.querySelector<HTMLButtonElement>('.schedule-arrangement__details .calendar-schedules__actions button')!.click()
    else toggle()!.click()
    await vi.waitFor(() => expect(inspect).toHaveBeenCalledTimes(2))
    await inspect.mock.results[1]!.value
  })
  expect(document.querySelector('.automation-origin')?.textContent).toContain(source.agentId)
  const stale = toggle()
  if (stale && !stale.disabled) await act(async () => {
    stale.click()
    await vi.waitFor(() => expect(pause.mock.calls.at(-1)?.[0].expectedRevision).toBe(2))
    await pause.mock.results.at(-1)!.value
  })
  expect((await fixture.store.load())[0]?.status).toBe('active')
  expect(toggle()).toBeNull()
  expect(document.querySelector('.automation-window__body')?.textContent).toContain('Refresh')
  expect(pause.mock.calls.map(([request]) => request.expectedRevision)).toEqual(mode === 'check' ? [] : [1])
  expect(await fixture.store.load()).toEqual([transferred])
  await act(async () => document.querySelector<HTMLButtonElement>('.automation-window__target header button')!.click())
  await dom.click('[aria-label="Refresh"]')
  await act(async () => { await list.mock.results.at(-1)!.value })
  await manage()
  expect(document.querySelector('.automation-origin')?.textContent).toContain(recipient.agentId)
  await act(async () => {
    toggle()!.click()
    await vi.waitFor(() => expect(pause.mock.calls.at(-1)?.[0].expectedRevision).toBe(2))
    await pause.mock.results.at(-1)!.value
  })
  expect(await fixture.store.load()).toMatchObject([{ targetAgentId: recipient.agentId, status: 'paused', revision: 3 }])
  expect(fixture.probes).toEqual([])
})

it.each(['healthy', 'nextCheckAt', 'lastTickAt'])('manages the same Agent through its only open successor with %s timing', async timing => {
  const core = await rpcOwnerFixture(['worker', 'successor', 'namesake'])
  onTestFinished(core.close)
  const { agentId } = await core.client.retainAgentIdentity('worker')
  const other = await core.client.retainAgentIdentity('namesake')
  const { everyMs: _every, ...loop } = arrangement('progress', {
    agentSessionId: 'worker', targetAgentId: agentId, workspacePath: core.root, providerId: 'codex', lastTickAt: 1,
    ...(timing === 'healthy' ? {} : { [timing]: 8_700_000_000_000_000 })
  })
  const fixture = await workspaceFixture(core.root, [loop])
  onTestFinished(fixture.stop)
  fixture.progress.setAutomationAgentOwner(createAutomationAgentOwner(() => core.client))
  const readAgentIdentity = vi.fn((id: string) => core.client.readAgentIdentity(id))
  const automation = createAutomationPort({ ...fixture, readAgentIdentity })
  const service = new AgentMuxRpcService({ coreClients: core.coreClients, automation,
    progress: { call: fixture.progress.callProgress.bind(fixture.progress) } })
  onTestFinished(() => service.dispose())
  const before = await service.call('automation.list', query, user)
  const successor = (await core.store.readMetadata('successor'))!
  const creationOperationId = 'next-session'
  await core.store.compareAndSwap(successor, { ...successor, creation: { createOperationId: creationOperationId, initialPrompt: 'not-requested' } })
  await core.client.adoptAgentIdentitySession({ agentId, previousSessionId: 'worker', successorSessionId: 'successor', creationOperationId })
  const current = await service.call('automation.list', query, user)
  expect(current.rows[0]).toMatchObject({ agentSessionId: 'worker', currentAgentSessionId: 'successor',
    basis: before.rows[0]!.basis, ref: before.rows[0]!.ref })
  const list = () => callAutomationWorkspace((_host, method, input) => service.call(method, input, user), 'local', 'automation.list', query)
  const inventory = vi.spyOn(api.automation, 'workspace').mockImplementation(list as typeof api.automation.workspace)
  const progress = vi.spyOn(api.continuousProgress, 'list').mockImplementation(target => service.call('agent.progress.list', { target }, user))
  const action = vi.spyOn(api.continuousProgress, 'action').mockImplementation((target, loopId, action, expectedLoop, operationId) =>
    service.call('agent.progress.action', { target, loopId, action, expectedLoop, operationId }, user))
  const session = (id: string) => ({ ...composerSession(id), workspacePath: core.root, label: 'Reviewer' })
  useAppStore.setState({ sessions: [session('namesake'), session('successor')] })
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  await dom.click('.aw-tabs [data-view=all]')
  await act(async () => { await inventory.mock.results[0]?.value })
  await dom.click('.aw-rule')
  await dom.click('.aw-detail section button.small-button')
  const pause = () => document.querySelector<HTMLButtonElement>('[aria-label="Pause continuous progress"]')
  await act(async () => { await progress.mock.results[0]?.value })
  expect(pause()).toBeTruthy()
  const summary = document.querySelector('.continuous-progress-panel__summary')!
  expect(summary.querySelectorAll('time')).toHaveLength(timing === 'healthy' ? 2 : 1)
  if (timing !== 'healthy') {
    expect(summary.textContent).toContain('Time unavailable')
    const valid = timing === 'nextCheckAt' ? loop.lastTickAt! : loop.nextCheckAt
    expect(summary.querySelector('time')?.dateTime).toBe(new Date(valid).toISOString())
  }
  expect(progress.mock.calls[0]?.[0].agentSessionId).toBe('successor')
  await act(async () => {
    pause()!.click()
    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce())
    await action.mock.results[0]!.value
    await inventory.mock.results.at(-1)!.value
  })
  await vi.waitFor(async () => expect(await fixture.store.load()).toMatchObject([{ loopId: loop.loopId, status: 'paused', targetAgentId: agentId }]))
  expect(action.mock.calls[0]?.[0].agentSessionId).toBe('successor')
  readAgentIdentity.mockResolvedValueOnce(other)
  const unconfirmed = await service.call('automation.list', query, user)
  expect(unconfirmed.rows[0]?.agentSessionId).toBe('worker')
  expect(unconfirmed.rows[0]?.currentAgentSessionId).toBeUndefined()
  expect(fixture.probes).toEqual([])
})
