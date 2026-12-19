// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { executorDetectionKey } from '../src/renderer/src/lib/executor-detection'
import { defaultExecutorChoice, executorNeedsAvailabilityRetry, executorsForHost, hostExecutorChoice } from '../src/renderer/src/lib/executors'
import { launcherCanLaunch } from '../src/renderer/src/lib/launcher-submit'
import { AgentExecutorPicker } from '../src/renderer/src/components/AgentExecutorPicker'
import { AgentSettingsPane } from '../src/renderer/src/components/settings/AgentSettingsPane'
import { agentsSettingsModule } from '../src/renderer/src/components/settings/modules/agents'
import { HostExecutorSettings } from '../src/renderer/src/components/settings/HostExecutorSettings'
import { composerDOM } from './helpers/composer-dom-fixture'
import type { AppConfig } from '../src/shared/contracts'

const dom = composerDOM()
let config: AppConfig
let stop: () => void
beforeEach(async () => {
  const before = await api.config.get()
  const catalog = await api.providers.templateCatalog()
  const { rotation: _previous, ...template } = Object.values(before.executors)[0]!
  config = await api.config.save({ ...before, executors: {
    review: { ...template, label: 'Review', args: ['--model', 'a b'], env: {} },
    writer: { ...template, label: 'Writer', args: [], env: {} }
  } }, before)
  useAppStore.setState({ config, sessions: [], providerCatalogsByHost: { local: catalog }, executorDetections: {},
    hostExecutorInventories: {}, detectExecutors: vi.fn(async () => {}), discoverHostExecutors: vi.fn(async () => {}) })
  stop = api.config.onChange(next => useAppStore.setState({ config: next }))
})
afterEach(() => stop?.())

function Templates() {
  const current = useAppStore(state => state.config)!
  return <agentsSettingsModule.Pane config={current} active onClose={() => {}} onNavigate={() => {}} />
}

function field(name: string) {
  return dom.container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${name}"]`)!
}
async function fill(name: string, value: string) {
  const node = field(name)
  expect(node).not.toBeNull()
  await act(async () => {
    const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(node, value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const add = () => dom.click('.launch-profiles__header button')
const save = () => dom.click('[data-settings-save-bar] button')
const toggle = (name: string) => dom.click(`[aria-label="${name}"]`)
const order = () => [...dom.container.querySelectorAll<HTMLElement>('[data-profile-id]')].map(row => row.dataset.profileId)
const commit = () => dom.click('.settings-host-executors .agent-settings-card .primary-button')

async function profileAction(index: number, action: string) {
  const trigger = dom.container.querySelectorAll<HTMLButtonElement>('.launch-profiles__actions')[index]!
  await act(async () => {
    trigger.focus()
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(row => row.textContent === action)
  expect(item, action).toBeTruthy()
  await act(async () => item!.click())
  return trigger
}

// FocusScope restores focus in the next task, after the menu unmounts.
async function flushMenuClose() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function confirmRemoval(cancel = false) {
  const selector = cancel ? '.confirmation-dialog__cancel' : '[data-confirm-label="Remove profile"]'
  await act(async () => document.querySelector<HTMLButtonElement>(selector)!.click())
}

it('saves authored overrides in list order, with stable identities, through the real Settings module and config owner', async () => {
  await dom.render(<Templates />)
  expect(order()).toEqual([])
  const write = vi.spyOn(api.config, 'save')
  await add()
  expect(document.activeElement).toBe(field('Profile name'))
  const profiles = dom.container.querySelector('.launch-profiles')!
  const icon = (name: string) => `[data-semantic-icon="${name}"][aria-hidden="true"]`
  expect(profiles.querySelectorAll(icon('object.executor-profiles'))).toHaveLength(1)
  expect(profiles.querySelector(icon('object.executor-fallback'))?.closest('label')?.querySelector('[role="switch"]')).toBeTruthy()
  expect(profiles.querySelector(icon('status.executor-profile-bound'))?.closest('p')?.textContent).toContain('Existing sessions keep their profile')
  expect(profiles.querySelector('button ' + icon('object.executor-round-robin'))).toBeTruthy()
  const [base, custom] = order()
  expect(base).toBeTruthy()
  expect(custom).not.toBe(base)
  await fill('Profile name', 'West')
  await fill('Profile executable', 'private wrapper')
  await fill('Profile arguments', '--model "two words" ""')
  await fill('Profile environment', '{"PROFILE":"work"}')
  await toggle('Pause West')
  for (const strategy of ['least-active', 'priority']) {
    await dom.click('.launch-profiles__controls button')
    for (const id of ['round-robin', 'least-active', 'priority']) {
      expect(document.querySelector(`[role="option"][data-value="${id}"] ${icon('object.executor-' + id)}`)).toBeTruthy()
    }
    await act(async () => document.querySelector<HTMLButtonElement>(`[role="option"][data-value="${strategy}"]`)!.click())
    expect(profiles.querySelector('button ' + icon('object.executor-' + strategy))).toBeTruthy()
    expect(dom.container.querySelector('.launch-profiles__controls')?.textContent).toContain(strategy === 'least-active' ? 'Fewest active sessions' : 'In order')
  }
  const moved = await profileAction(1, 'Move up')
  await flushMenuClose()
  expect(document.activeElement).toBe(moved)
  expect(order()).toEqual([custom, base])
  await toggle('Edit West')
  expect(dom.container.querySelector('.launch-profiles')?.outerHTML).not.toContain('private wrapper')
  expect(dom.container.querySelector('.launch-profiles')?.outerHTML).not.toContain('PROFILE')
  expect(field('Profile environment')).toBeNull()
  await dom.click('.launch-profiles__controls [role="switch"]')
  await dom.click('[data-resource-row="writer"]')
  await dom.click('[data-resource-row="review"]')
  expect(write).not.toHaveBeenCalled()
  await save()
  expect(write).toHaveBeenCalledTimes(1)
  const saved = (await api.config.get()).executors
  expect(saved.review).toEqual({ ...config.executors.review, rotation: { strategy: 'priority', fallback: false, profiles: [
    { id: custom, label: 'West', disabled: true, command: 'private wrapper', args: ['--model', 'two words', ''], env: { PROFILE: 'work' } },
    { id: base, label: 'Base' }
  ] } })
  expect(saved.writer).toEqual(config.executors.writer)
  await dom.render(<Templates key="reopen" />)
  expect(order()).toEqual([custom, base])
  await toggle('Enable West')
  await toggle('Edit West')
  expect(field('Profile executable').value).toBe('private wrapper')
  expect(JSON.parse(field('Profile environment').value)).toEqual({ PROFILE: 'work' })
  await toggle('Replace base arguments')
  await toggle('Replace base arguments')
  await save()
  expect((await api.config.get()).executors.review!.rotation!.profiles[0]).toEqual({
    id: custom, label: 'West', command: 'private wrapper', args: [], env: { PROFILE: 'work' }
  })
  await toggle('Replace base arguments')
  await save()
  expect((await api.config.get()).executors.review!.rotation!.profiles[0]).not.toHaveProperty('args')
})

it('returns to the exact invalid profile, preserves the draft and permits pausing all, then removing the rotation', async () => {
  const write = vi.spyOn(api.config, 'save')
  await dom.render(<Templates />)
  await add()
  await fill('Profile environment', '{"PROFILE":')
  await toggle('Pause Base')
  await toggle('Pause Profile 2')
  expect(dom.container.querySelector('.launch-profiles [role="status"]')?.textContent).toContain('All profiles are paused')
  await dom.click('[data-resource-row="writer"]')
  await save()
  expect(write).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(field('Profile environment'))
  expect(field('Profile environment').value).toBe('{"PROFILE":')
  await fill('Profile environment', '{}')
  await save()
  expect((await api.config.get()).executors.review!.rotation!.profiles.map(item => item.disabled)).toEqual([true, true])
  await profileAction(1, 'Remove profile…')
  expect(document.querySelector('.confirmation-dialog')?.textContent).toContain('All remaining profiles are paused')
  await confirmRemoval()
  await profileAction(0, 'Remove profile…')
  expect(document.querySelector('.confirmation-dialog')?.textContent).toContain('use the base settings only')
  await confirmRemoval()
  expect(order()).toEqual([])
  await dom.click('.launch-profiles__removed button')
  await dom.click('.launch-profiles__removed button')
  expect(order()).toEqual((await api.config.get()).executors.review!.rotation!.profiles.map(item => item.id))
  await profileAction(0, 'Remove profile…')
  await confirmRemoval()
  await profileAction(0, 'Remove profile…')
  await confirmRemoval()
  await save()
  expect((await api.config.get()).executors.review).toEqual(config.executors.review)
})

it('confirms the exact row among equal labels, supports isolated undo and saves only the intended removal', async () => {
  const first = { id: 'a', label: 'Team', command: 'first' }
  const second = { id: 'b', label: 'Team', args: [], env: { PROFILE: 'private' }, disabled: true as const }
  const last = { id: 'c', label: 'Last', args: ['a b'] }
  const rotation = { strategy: 'priority' as const, fallback: false, profiles: [first, second, last] }
  const review = { ...config.executors.review!, rotation }
  const saved = await api.config.save({ ...config, executors: { ...config.executors, review } }, config)
  useAppStore.setState({ config: saved })
  const write = vi.spyOn(api.config, 'save')
  await dom.render(<Templates />)
  await profileAction(0, 'Remove profile…')
  expect(document.querySelector('.confirmation-dialog__subject')?.textContent).toContain('01 · Team')
  await confirmRemoval(true)
  expect(order()).toEqual(['a', 'b', 'c'])
  await profileAction(1, 'Edit profile')
  await fill('Profile environment', '{"PROFILE":"edited"}')
  await profileAction(1, 'Remove profile…')
  expect(document.querySelector('.confirmation-dialog__subject')?.textContent).toContain('02 · Team')
  await confirmRemoval()
  expect(order()).toEqual(['a', 'c'])
  expect(document.querySelector('.launch-profiles')?.outerHTML).not.toContain('PROFILE')
  await toggle('Edit Last')
  await fill('Profile name', 'Updated')
  await dom.click('[data-resource-row="writer"]')
  expect(dom.container.querySelector('.launch-profiles__removed')).toBeNull()
  await dom.click('[data-resource-row="review"]')
  await dom.click('.launch-profiles__removed button')
  expect(order()).toEqual(['a', 'b', 'c'])
  expect(field('Profile environment').value).toBe('{"PROFILE":"edited"}')
  expect(field('Profile arguments').value).toBe('')
  expect(field('Enable Team')).toBeTruthy()
  // Reopen a different row before the previous menu restores focus.
  await profileAction(2, 'Move up')
  await profileAction(0, 'Remove profile…')
  await flushMenuClose()
  expect(document.activeElement).toBe(document.querySelector('.confirmation-dialog__cancel'))
  await confirmRemoval()
  expect(write).not.toHaveBeenCalled()
  expect(order()).toEqual(['c', 'b'])
  await save()
  expect(write).toHaveBeenCalledOnce()
  expect(dom.container.querySelector('.launch-profiles__removed')).toBeNull()
  expect((await api.config.get()).executors).toEqual({ ...config.executors, review: { ...review, rotation: {
    ...rotation, profiles: [{ ...last, label: 'Updated' }, { ...second, env: { PROFILE: 'edited' } }]
  } } })
})

it('closes hidden actions and never transfers private undo history to a recreated executor', async () => {
  const rotation = { strategy: 'priority' as const, fallback: false, profiles: [{ id: 'a', label: 'Base' }] }
  const review = { ...config.executors.review!, rotation }
  const original = { ...config, executors: { review } }
  const persist = vi.fn()
  await dom.render(<AgentSettingsPane config={original} onSave={persist} />)
  await add()
  await fill('Profile environment', '{"PROFILE":"local-only"}')
  await profileAction(1, 'Remove profile…')
  await dom.render(<AgentSettingsPane config={original} onSave={persist} active={false} />)
  expect(document.querySelector('.confirmation-dialog')).toBeNull()
  await dom.render(<AgentSettingsPane config={original} onSave={persist} />)
  expect(document.querySelector('.confirmation-dialog')).toBeNull()
  await profileAction(1, 'Remove profile…')
  await confirmRemoval()
  expect(dom.container.querySelector('.launch-profiles__removed')).toBeTruthy()
  await dom.render(<AgentSettingsPane config={{ ...config, executors: {} }} onSave={persist} />)
  await dom.render(<AgentSettingsPane config={original} onSave={persist} />)
  expect(order()).toEqual(['a'])
  expect(dom.container.querySelector('.launch-profiles__removed')).toBeNull()
  expect(persist).not.toHaveBeenCalled()
})

it('keeps the authored Provider until a reused executor ID is explicitly reviewed', async () => {
  const rotation = { strategy: 'priority' as const, fallback: false, profiles: [{ id: 'a', label: 'Base' }, { id: 'b', label: 'Work' }] }
  const review = { ...config.executors.review!, rotation }
  const original = { ...config, executors: { review } }
  const persist = vi.fn().mockRejectedValue(Object.assign(new Error('Provider changed'), { code: 'CONFIG_CONFLICT' }))
  await dom.render(<AgentSettingsPane config={original} onSave={persist} />)
  await profileAction(1, 'Remove profile…')
  await confirmRemoval()
  const replacement = { ...config, executors: { review: { ...review, providerId: 'other-provider' } } }
  await dom.render(<AgentSettingsPane config={replacement} onSave={persist} />)
  await save()
  expect(persist).toHaveBeenCalledWith(expect.objectContaining({
    review: expect.objectContaining({ providerId: review.providerId })
  }), original.executors)
  await dom.click('[data-settings-conflict-action="keep-mine"]')
  expect(order()).toEqual(['a', 'b'])
  expect(dom.container.querySelector('.launch-profiles__removed')).toBeNull()
  expect(dom.container.querySelector<HTMLButtonElement>('[data-settings-save-bar] button')!.disabled).toBe(true)
})

it('retires only the submitted removals, keeping later undo and failed saves in the draft', async () => {
  let release!: () => void
  const receipt = new Promise<void>(resolve => { release = resolve })
  const persist = vi.fn().mockImplementationOnce(() => receipt).mockRejectedValue(new Error('Save failed'))
  await dom.render(<AgentSettingsPane config={config} onSave={persist} />)
  await add()
  await add()
  const [base, second] = order()
  await profileAction(2, 'Remove profile…')
  await confirmRemoval()
  await save()
  await profileAction(1, 'Remove profile…')
  await confirmRemoval()
  // Publish the actual submitted snapshot, as the configuration owner does
  // before acknowledging a write. Keep later changes in the mounted editor.
  const committed = { ...config, executors: persist.mock.calls[0]![0] }
  await dom.render(<AgentSettingsPane config={committed} onSave={persist} />)
  await act(async () => { release(); await receipt })
  expect(order()).toEqual([base])
  await save()
  expect(dom.container.querySelector('[data-settings-save-bar]')?.textContent).toContain('Save failed')
  await dom.click('.launch-profiles__removed button')
  expect(order()).toEqual([base, second])
  expect(dom.container.querySelector('.launch-profiles__removed')).toBeNull()
})

it('keeps later edits to the same profile when a save finishes', async () => {
  let release!: () => void
  const saved = new Promise<void>(resolve => { release = resolve })
  await dom.render(<AgentSettingsPane config={config} onSave={() => saved} />)
  await add()
  await save()
  await fill('Profile name', 'Later edit')
  await act(async () => { release(); await saved })
  expect(field('Profile name').value).toBe('Later edit')
  expect(dom.container.querySelector('[data-settings-save-bar]')?.textContent).toContain('Unsaved changes')
})

it('registers explicit profiles only on the selected Host and keeps private overrides out of its summary', async () => {
  const register = vi.spyOn(api.executors, 'register').mockImplementation(async (routeHostId, input) => ({
    routeHostId, runtimeId: 'controlled', executor: { executorId: input.executorId, label: input.config.label, providerId: input.config.providerId,
      command: input.config.command, source: 'registered', configRevision: 'r1', availability: 'unknown' }
  }))
  await dom.render(<HostExecutorSettings config={config} active destination={{ hostId: 'local' }} />)
  await dom.click('.settings-host-executors .settings-pane-toolbar .small-button')
  await fill('Host Executor ID', 'agent')
  await fill('Host Executor name', 'Agent')
  await fill('Host Executor command', 'agent')
  await add()
  await fill('Profile environment', '{"PROFILE":"private-name"}')
  await toggle('Pause Base')
  await profileAction(1, 'Remove profile…')
  expect(document.querySelector('.confirmation-dialog')?.textContent).toContain('on registration')
  await confirmRemoval()
  expect(register).not.toHaveBeenCalled()
  await dom.click('.launch-profiles__removed button')
  await commit()
  expect(register).toHaveBeenCalledWith('local', expect.objectContaining({ executorId: 'agent', config: expect.objectContaining({
    rotation: { strategy: 'round-robin', fallback: true, profiles: [
      { id: expect.any(String), label: 'Base', disabled: true },
      { id: expect.any(String), label: 'Profile 2', env: { PROFILE: 'private-name' } }
    ] }
  }) }))
  const { routeHostId, runtimeId, executor } = await register.mock.results[0]!.value
  const host = config.hosts.find(host => host.id === routeHostId)!
  const rotation = register.mock.calls[0]![1].config.rotation!
  await act(async () => useAppStore.setState({ hostExecutorInventories: { [host.id]: {
    input: host, state: 'ready', result: { routeHostId, runtimeId, executors: [{ ...executor, rotation }] }
  } } }))
  const summary = dom.container.querySelector('[aria-label="Host launch profiles"]')
  expect(summary?.querySelectorAll('[data-semantic-icon="object.executor-profiles"]')).toHaveLength(1)
  expect(summary?.querySelector('[data-semantic-icon="status.executor-profile-bound"]')).toBeTruthy()
  expect(summary?.textContent).toContain('Paused')
  expect(summary?.outerHTML).not.toContain('private-name')
  expect(summary?.querySelector('input')).toBeNull()
})

it('keeps a profile launch selectable when only the base executable is missing', async () => {
  const base = config.executors.review!
  const host = config.hosts.find(host => host.kind === 'local')!
  const rotation = { strategy: 'priority' as const, fallback: true, profiles: [{ id: 'x', label: 'West', command: 'private wrapper' }] }
  const checks = { [executorDetectionKey(host.id, 'review')]: { state: 'missing' as const, input: {
    executorId: 'review', host, providerId: base.providerId, command: base.command
  } } }
  const choices = (profiles: boolean) => executorsForHost({ ...config, executors: { review: profiles ? { ...base, rotation } : base } }, host.id, checks, undefined)
  const canLaunch = (selectedExecutor: ReturnType<typeof defaultExecutorChoice>) => launcherCanLaunch({ hasWorkspace: true, busy: false, selectedExecutor })
  expect(canLaunch(choices(false)[0])).toBe(false)
  expect(canLaunch(defaultExecutorChoice(choices(true)))).toBe(true)
  const remote = hostExecutorChoice({ executorId: 'other', label: 'Other', providerId: base.providerId, command: 'base', configRevision: 'r',
    source: 'registered', availability: 'missing', rotation })
  expect(canLaunch(remote)).toBe(true)
  const target = { executorId: 'other', label: 'Other', providerId: base.providerId, command: 'base', configRevision: 'r',
    source: 'registered' as const, availability: 'unknown' as const }
  expect(executorNeedsAvailabilityRetry(hostExecutorChoice({ ...target, rotation }))).toBe(false)
  expect(executorNeedsAvailabilityRetry(hostExecutorChoice(target))).toBe(true)
  expect(executorNeedsAvailabilityRetry(hostExecutorChoice({ ...target, rotation, availability: 'check-failed' }))).toBe(true)
  await dom.render(<AgentExecutorPicker executors={[...choices(true), remote]} selected={null} onSelect={() => {}} />)
  expect(dom.container.querySelectorAll('button[data-executor-id]')).toHaveLength(2)
  expect(dom.container.textContent).not.toContain('private wrapper')
})

it('reads the last assignment and measured load only for the matching, unchanged Host template', async () => {
  const rotation = { strategy: 'least-active' as const, fallback: true,
    profiles: [{ id: 'a', label: 'Office' }, { id: 'b', label: 'Home' }] }
  const review = { ...config.executors.review!, rotation }
  const saved = { ...config, executors: { review } }
  const host = config.hosts.find(item => item.kind === 'local')!
  const summary = { ...rotation, profiles: [{ ...rotation.profiles[0]!, active: 7 }, { ...rotation.profiles[1]!, active: 2 }],
    nextId: 'b', last: { id: 'b', attempted: ['a', 'b'] } }
  const inventory = (source: 'configured' | 'registered') => ({ [host.id]: {
    input: host, state: 'ready' as const, result: { routeHostId: host.id, runtimeId: 'runtime',
      executors: [{ executorId: 'review', providerId: review.providerId, label: review.label, command: review.command,
        configRevision: 'r1', availability: 'unknown' as const, rotation: summary, source }] }
  } })
  const discover = vi.fn(async () => {})
  useAppStore.setState({ config: saved, discoverHostExecutors: discover, hostExecutorInventories: inventory('registered') })
  await dom.render(<Templates />)
  const section = () => dom.container.querySelector('[aria-label="Launch profiles"]')!
  expect(section().textContent).not.toContain('Office → Home')
  expect(discover).toHaveBeenCalledOnce()
  await act(async () => useAppStore.setState({ hostExecutorInventories: inventory('configured') }))
  expect(section().textContent).toContain('Office → Home')
  expect(section().querySelector('[data-profile-id="a"]')?.textContent).toContain('7 active')
  expect(section().querySelector('[data-profile-id="b"]')?.textContent).toContain('Next')
  expect(section().querySelector('[data-profile-id="b"]')?.textContent).toContain('2 active')
  await toggle('Edit Office')
  await fill('Profile name', 'New office')
  expect(section().textContent).not.toContain('Office → Home')
  expect(section().textContent).not.toContain('Next')
  expect(discover).toHaveBeenCalledOnce()
})
