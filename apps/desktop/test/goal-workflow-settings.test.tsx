// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentMuxRpcParams } from '../../../packages/core/src/public-rpc'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service'
import { settingsCliCommand as parseSettingsCommand } from '../../../packages/core/test/helpers/settings-command'
import { ConfigStore } from '../src/main/config-store'
import { executeSettingsControl } from '../src/main/settings-control'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { configOwnerFixture, deferred } from './helpers/config-owner-fixture'

vi.mock('electron', () => ({ app: { getPath: () => 'unused-native-path' } }))
vi.mock('../src/renderer/src/components/settings/ToolkitScriptEditor', () => ({ default: () => <textarea /> }))

const dom = composerDOM()
const reviewer = { hostId: 'local', runtimeId: 'review-runtime', sessionId: 'review-session' }
const field = <Element extends HTMLElement>(label: string) => dom.container.querySelector<Element>(`[aria-label="${label}"]`)!
const clickSettings = (target: string) => dom.click(`.settings-sidebar [data-settings-target="${target}"]`)
const saveSelector = '[data-settings-field="goal-workflows"] [data-settings-save-bar] button'
async function fill(label: string, value: string) {
  const input = field<HTMLInputElement>(label)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => useAppStore.setState({ loading: false, error: null, detectExecutors: async () => {}, checkHost: async () => {} }))

it('Goal freshness Preferences saves fixed and complexity-aware days together', async () => {
  const f = await configOwnerFixture()
  await act(async () => useAppStore.setState({ config: f.owner.current }))
  let pending: ReturnType<typeof api.config.save> | undefined
  vi.spyOn(api.config, 'save').mockImplementation((value, expected) => pending = f.owner.edit(expected!, value))
  await dom.render(<SettingsPanel initialSection="goals" onClose={() => {}} />)
  const save = '[data-settings-field="goal-freshness"] [data-settings-save-bar] button'
  await fill('Aging after', '31')
  expect(dom.container.querySelector<HTMLButtonElement>(save)?.disabled).toBe(true)
  await fill('Aging after', '5')
  await fill('Extra days per doubling of Tickets', '2')
  await dom.click(save)
  await act(async () => { await pending })
  expect((await f.disk()).goals?.freshness).toEqual({ agingDays: 5, staleDays: 30, historyDays: 30, daysPerDoubling: 2 })
})

it('opens the real Goals submenu, keeps its draft, and saves exact reviewer and budget through the original owner', async () => {
  const f = await configOwnerFixture()
  await act(async () => useAppStore.setState({ config: f.owner.current }))
  let pending: ReturnType<typeof api.config.save> | undefined
  const write = vi.spyOn(api.config, 'save').mockImplementation((value, expected) => pending = f.owner.edit(expected!, value))
  const rpc = new AgentMuxRpcService({ execute: async request => {
    if (request.operation !== 'settings.get' && request.operation !== 'settings.set') throw new Error('Unexpected settings owner')
    return executeSettingsControl(request, f.owner)
  } })
  const call = async (args: string[]) => {
    const command = await parseSettingsCommand(args)
    if (command.method !== 'settings.inspect' && command.method !== 'settings.set') throw new Error('Unexpected settings command')
    return rpc.call(command.method, command.params as AgentMuxRpcParams<typeof command.method>, { transport: 'unix', principal: { kind: 'user', id: 'goal-workflow-proof' } })
  }

  await dom.render(<SettingsPanel initialSection="goals" onClose={() => {}} />)
  expect(dom.container.querySelector('[data-settings-field="goal-workflows"]')).toBeNull()
  await clickSettings('goals:goal-workflows')
  const surface = dom.container.querySelector<HTMLElement>('[data-settings-field="goal-workflows"]')!
  expect(surface.closest('[hidden]')).toBeNull()
  const template = field<HTMLSelectElement>('Default workflow template')
  await act(async () => { template.value = 'evidence-synthesis'; template.dispatchEvent(new Event('change', { bubbles: true })) })
  await dom.click('.goal-workflow-details summary')
  await fill('Reviewer Runtime ID', reviewer.runtimeId)
  expect(dom.container.querySelector<HTMLButtonElement>(saveSelector)?.disabled).toBe(true)
  await fill('Reviewer Session ID', reviewer.sessionId)
  await fill('Concurrent dispatches', '2')
  await fill('New attempts', '5')
  await clickSettings('goals')
  expect(surface.closest('[hidden]')).not.toBeNull()
  await clickSettings('goals:goal-workflows')
  expect(field<HTMLInputElement>('New attempts').value).toBe('5')
  expect(f.owner.current.goals).toBeUndefined()

  await dom.click(saveSelector)
  await act(async () => { await pending })
  expect(write).toHaveBeenCalledTimes(1)
  expect((await new ConfigStore(f.store.filePath).readSaved()).goals?.workflow).toEqual({
    template: 'evidence-synthesis', reviewerHostId: 'local', reviewerRuntimeId: reviewer.runtimeId,
    reviewerSessionId: reviewer.sessionId, maxConcurrent: 2, maxAttempts: 5
  })
  expect(await call(['inspect', 'goals.workflow'])).toMatchObject({ entries: [
    { key: 'goals.workflow.template', value: 'evidence-synthesis' },
    { key: 'goals.workflow.reviewer', value: JSON.stringify(reviewer) },
    { key: 'goals.workflow.maxConcurrent', value: 2 },
    { key: 'goals.workflow.maxAttempts', value: 5 }
  ] })
  await expect(call(['set', 'goals.workflow.reviewer', '{"sessionId":"incomplete"}'])).rejects.toMatchObject({ code: 'INVALID_SETTING_VALUE' })
  await expect(call(['set', 'goals.workflow.maxConcurrent', '2.5'])).rejects.toMatchObject({ code: 'INVALID_SETTING_VALUE' })
  await call(['set', 'goals.workflow.reviewer', ''])
  await act(async () => useAppStore.setState({ config: f.owner.current }))
  expect(field<HTMLInputElement>('Reviewer Session ID').value).toBe('')
  expect(field<HTMLInputElement>('Concurrent dispatches').value).toBe('2')
})

it('opens the exact workflow destination without materializing settings, and fences a concurrent reviewer edit as one value', async () => {
  const f = await configOwnerFixture()
  await act(async () => useAppStore.setState({ config: f.owner.current }))
  let pending: ReturnType<typeof api.config.save> | undefined
  const write = vi.spyOn(api.config, 'save').mockImplementation((value, expected) => pending = f.owner.edit(expected!, value))
  await dom.render(<SettingsPanel initialSection="goals" navigationRequest={{ section: 'goals', field: 'goal-workflow-budget' }} onClose={() => {}} />)
  expect(dom.container.querySelector('[data-settings-field="goal-workflow-budget"]')?.closest('[hidden]')).toBeNull()
  await clickSettings('goals')
  expect(field<HTMLInputElement>('Use the requesting Agent as Supervisor')?.closest('[hidden]')).toBeNull()
  await clickSettings('goals:goal-workflows')
  expect(write).not.toHaveBeenCalled()
  await dom.click('.goal-workflow-details summary')
  await fill('Reviewer Runtime ID', 'draft-runtime')
  await fill('Reviewer Session ID', 'draft-session')
  await f.owner.update(config => ({ ...config, goals: { ...config.goals, workflow: {
    reviewerHostId: 'remote-review', reviewerRuntimeId: 'updated-runtime', reviewerSessionId: 'updated-session'
  } } }))
  await act(async () => useAppStore.setState({ config: f.owner.current }))
  await dom.click(saveSelector)
  await act(async () => { await pending?.catch(() => undefined) })
  expect((await f.disk()).goals?.workflow).toEqual({
    reviewerHostId: 'remote-review', reviewerRuntimeId: 'updated-runtime', reviewerSessionId: 'updated-session'
  })
  expect(dom.container.querySelector('[data-settings-field="goal-workflows"] [role="alert"]')?.textContent ?? '').toContain('goals.workflow')
  expect(field<HTMLInputElement>('Reviewer Session ID').value).toBe('draft-session')
})

const openReviewer = () => dom.press('Enter', {}, field('Independent reviewer'))
const options = () => [...document.querySelectorAll<HTMLButtonElement>('[role=option]')]
const chooseReviewer = async (device: string) => {
  const choice = options().find(item => item.textContent?.includes(device))
  expect(choice).toBeDefined()
  await act(async () => choice!.click())
}
const identity = (runtimeId = reviewer.runtimeId) => ({ owner: { runtimeId, ownerInstanceId: 'instance' } } as Awaited<ReturnType<typeof api.sessions.owner>>)
const sessionReceipt = (session: ReturnType<typeof composerSession>): Awaited<ReturnType<typeof api.sessions.creation>> =>
  ({ ...session.control, providerId: session.providerId, executorId: session.executorId, workspacePath: session.workspacePath,
    createdAt: session.createdAt, updatedAt: session.updatedAt, retiredRuns: [] })

it('chooses the original Agent by name and device, preserves exact IDs across list loss and explicitly returns to manual review', async () => {
  const f = await configOwnerFixture({ hosts: [{ id: 'local', kind: 'local', label: 'This Mac' },
    { id: 'studio', kind: 'ssh', label: 'Studio', hostname: 'studio.invalid', runtimeId: reviewer.runtimeId }] })
  const local = composerSession(reviewer.sessionId)
  const remote = { ...local, id: 'presentation-on-studio', hostId: 'studio', control: { ...local.control, hostId: 'studio' } }
  useAppStore.setState({ config: f.owner.current, sessions: [local, remote], agentNames: { [local.id]: 'Peer', [remote.id]: 'Peer' } })
  const owner = vi.spyOn(api.sessions, 'owner').mockResolvedValue(identity())
  const creation = vi.spyOn(api.sessions, 'creation').mockResolvedValue(sessionReceipt(remote))
  let pending: ReturnType<typeof api.config.save> | undefined
  const save = vi.spyOn(api.config, 'save').mockImplementation((value, expected) => pending = f.owner.edit(expected!, value))
  await dom.render(<SettingsPanel initialSection="goals" navigationRequest={{ section: 'goals', field: 'goal-workflow-reviewer' }} onClose={() => {}} />)
  await openReviewer()
  expect(options().filter(item => item.textContent?.includes('Peer'))).toHaveLength(2)
  expect(owner).not.toHaveBeenCalled()
  await chooseReviewer('Studio')
  expect(owner.mock.calls).toEqual([['studio', reviewer.runtimeId], ['studio', reviewer.runtimeId]])
  expect(creation.mock.calls).toEqual([['studio', reviewer.sessionId]])
  expect(field('Independent reviewer').textContent).toContain('Peer · Studio')
  expect(save).not.toHaveBeenCalled()
  await dom.click(saveSelector)
  await act(async () => { await pending })
  expect((await f.disk()).goals?.workflow).toMatchObject({
    reviewerHostId: 'studio', reviewerRuntimeId: reviewer.runtimeId, reviewerSessionId: reviewer.sessionId
  })
  await act(async () => useAppStore.setState({ config: f.owner.current, sessions: [local] }))
  await openReviewer()
  expect(field('Independent reviewer').textContent).toContain(reviewer.sessionId)
  expect(field('Independent reviewer').textContent).not.toContain('Peer')
  expect(field<HTMLInputElement>('Reviewer Runtime ID').value).toBe(reviewer.runtimeId)
  expect(save).toHaveBeenCalledTimes(1)
  await chooseReviewer('Manual review')
  expect(field<HTMLInputElement>('Reviewer Session ID').value).toBe('')
  expect(field<HTMLInputElement>('Reviewer Runtime ID').value).toBe('')
  await dom.click(saveSelector)
  await act(async () => { await pending })
  expect((await f.disk()).goals?.workflow?.reviewerSessionId || '').toBe('')
})

it('retains the draft across a changing Runtime, changed Run, failed verification or late response', async () => {
  const f = await configOwnerFixture()
  const session = composerSession(reviewer.sessionId)
  useAppStore.setState({ config: f.owner.current, sessions: [session] })
  const owner = vi.spyOn(api.sessions, 'owner').mockResolvedValueOnce(identity()).mockResolvedValueOnce(identity('changed')).mockResolvedValue(identity())
  const creation = vi.spyOn(api.sessions, 'creation').mockResolvedValue(sessionReceipt(session))
  await dom.render(<SettingsPanel initialSection="goals" navigationRequest={{ section: 'goals', field: 'goal-workflow-reviewer' }} onClose={() => {}} />)
  await dom.click('.goal-workflow-details summary')
  await fill('Reviewer Runtime ID', 'draft-runtime')
  await fill('Reviewer Session ID', 'draft-session')
  const select = async () => { await openReviewer(); await chooseReviewer(reviewer.sessionId) }
  await select()
  expect(field<HTMLInputElement>('Reviewer Runtime ID').value).toBe('draft-runtime')
  expect(owner.mock.calls).toEqual([['local', undefined], ['local', reviewer.runtimeId]])
  creation.mockResolvedValueOnce(sessionReceipt({ ...session, control: { ...session.control, run: { runId: 'different' } } }))
  await select()
  expect(field<HTMLInputElement>('Reviewer Session ID').value).toBe('draft-session')
  owner.mockRejectedValueOnce(new Error('offline'))
  await select()
  expect(dom.container.querySelector('[data-settings-field="goal-workflow-reviewer"] [role=status]')?.textContent).toContain('Could not verify')
  const pending = deferred<Awaited<ReturnType<typeof api.sessions.owner>>>()
  owner.mockReturnValueOnce(pending.promise)
  await select()
  await fill('Reviewer Session ID', 'newer-session')
  await act(async () => pending.resolve(identity()))
  expect(field<HTMLInputElement>('Reviewer Session ID').value).toBe('newer-session')
  expect(creation).toHaveBeenCalledTimes(2)
  expect(f.save).not.toHaveBeenCalled()
})

it('keeps budget edits while verifying one local Agent and does not save the previous reviewer in the meantime', async () => {
  const f = await configOwnerFixture()
  const session = composerSession(reviewer.sessionId)
  useAppStore.setState({ config: f.owner.current, sessions: [session], agentNames: { [session.id]: 'Peer' } })
  const pending = deferred<Awaited<ReturnType<typeof api.sessions.owner>>>()
  const owner = vi.spyOn(api.sessions, 'owner').mockReturnValueOnce(pending.promise).mockResolvedValue(identity())
  const creation = vi.spyOn(api.sessions, 'creation').mockResolvedValue(sessionReceipt(session))
  await dom.render(<SettingsPanel initialSection="goals" navigationRequest={{ section: 'goals', field: 'goal-workflow-reviewer' }} onClose={() => {}} />)
  await openReviewer()
  await chooseReviewer('Peer')
  await fill('New attempts', '6')
  expect(dom.container.querySelector<HTMLButtonElement>(saveSelector)?.disabled).toBe(true)
  await act(async () => useAppStore.setState({ sessions: [session, ...Array.from({ length: 500 }, (_, i) => composerSession('other-' + i))] }))
  await act(async () => pending.resolve(identity()))
  expect(field('Independent reviewer').textContent).toContain('Peer')
  expect(field<HTMLInputElement>('New attempts').value).toBe('6')
  expect(dom.container.querySelector<HTMLButtonElement>(saveSelector)?.disabled).toBe(false)
  expect(owner.mock.calls).toEqual([['local', undefined], ['local', reviewer.runtimeId]])
  expect(creation.mock.calls).toEqual([['local', reviewer.sessionId]])
})
