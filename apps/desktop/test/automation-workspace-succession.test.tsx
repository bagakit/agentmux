// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { AgentMuxRpcService, type AgentMuxRpcCallContext } from '@agentmux/core'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner'
import { createAutomationAgentOwner } from '../../host/src/automation-owner'
import { createAutomationPort } from '../../host/src/automation-workspace'
import { arrangement, workspaceFixture } from '../../host/test/automation-workspace-fixture'
import { callAutomationWorkspace } from '../src/main/automation-workspace-ipc'
import { AutomationOverview } from '../src/renderer/src/components/automation/AutomationOverview'
import { api } from '../src/renderer/src/lib/api'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()

it('manages the same Agent through its only open successor without moving the saved address', async ({ onTestFinished }) => {
  const core = await rpcOwnerFixture(['worker', 'successor', 'namesake'])
  onTestFinished(core.close)
  const { agentId } = await core.client.retainAgentIdentity('worker')
  const other = await core.client.retainAgentIdentity('namesake')
  const { everyMs: _every, ...loop } = arrangement('progress', {
    agentSessionId: 'worker', targetAgentId: agentId, workspacePath: core.root, providerId: 'codex'
  })
  const fixture = await workspaceFixture(core.root, [loop])
  onTestFinished(fixture.stop)
  fixture.progress.setAutomationAgentOwner(createAutomationAgentOwner(() => core.client))
  const readAgentIdentity = vi.fn((id: string) => core.client.readAgentIdentity(id))
  const automation = createAutomationPort({ ...fixture, readAgentIdentity })
  const service = new AgentMuxRpcService({ coreClients: core.coreClients, automation,
    progress: { call: fixture.progress.callProgress.bind(fixture.progress) } })
  onTestFinished(() => service.dispose())
  const user: AgentMuxRpcCallContext = { transport: 'unix', principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } }
  const query = { scope: { kind: 'authorized' }, view: 'all' } as const
  const before = await service.call('automation.list', query, user)
  const successor = (await core.store.readMetadata('successor'))!
  const creationOperationId = 'next-session'
  await core.store.compareAndSwap(successor, { ...successor, creation: { createOperationId: creationOperationId, initialPrompt: 'not-requested' } })
  await core.client.adoptAgentIdentitySession({ agentId, previousSessionId: 'worker', successorSessionId: 'successor', creationOperationId })
  const list = () => callAutomationWorkspace((_host, method, input) => service.call(method, input, user), 'local', 'automation.list', query)
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  const inventory = vi.spyOn(api.automation, 'workspace').mockImplementation(list as typeof api.automation.workspace)
  const progress = vi.spyOn(api.continuousProgress, 'list').mockImplementation(target => service.call('agent.progress.list', { target }, user))
  const action = vi.spyOn(api.continuousProgress, 'action').mockImplementation((target, loopId, action, expectedLoop, operationId) =>
    service.call('agent.progress.action', { target, loopId, action, expectedLoop, operationId }, user))
  const session = (id: string) => ({ ...composerSession(id), workspacePath: core.root, label: 'Reviewer' })
  useAppStore.setState({ sessions: [session('namesake'), session('successor')] })
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  await act(async () => { await inventory.mock.results[0]?.value })
  await dom.click('.aw-rule')
  await dom.click('.aw-detail section button')
  const pause = () => document.querySelector<HTMLButtonElement>('[aria-label="Pause continuous progress"]')
  await act(async () => { await progress.mock.results[0]?.value })
  expect(pause()).toBeTruthy()
  expect(progress.mock.calls[0]?.[0].agentSessionId).toBe('successor')
  const current = await service.call('automation.list', query, user)
  expect(current.rows[0]).toMatchObject({ agentSessionId: 'worker', currentAgentSessionId: 'successor',
    basis: before.rows[0]!.basis, ref: before.rows[0]!.ref })
  await act(async () => {
    pause()!.click()
    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce())
    await action.mock.results[0]!.value
  })
  await vi.waitFor(async () => expect(await fixture.store.load()).toMatchObject([{ loopId: loop.loopId, status: 'paused', targetAgentId: agentId }]))
  expect(action.mock.calls[0]?.[0].agentSessionId).toBe('successor')
  readAgentIdentity.mockResolvedValueOnce(other)
  const unconfirmed = await service.call('automation.list', query, user)
  expect(unconfirmed.rows[0]?.agentSessionId).toBe('worker')
  expect(unconfirmed.rows[0]?.currentAgentSessionId).toBeUndefined()
  expect(fixture.probes).toEqual([])
})
