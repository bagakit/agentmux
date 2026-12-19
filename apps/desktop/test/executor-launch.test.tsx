import { fixturePath as _historyFixturePath } from "../../../test/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { split } from 'shlex'
import { AgentSettingsPane } from '../src/renderer/src/components/settings/AgentSettingsPane'
import { HostExecutorSettings } from '../src/renderer/src/components/settings/HostExecutorSettings'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { executorDetectionLabel } from '../src/renderer/src/lib/executor-detection'
import { composerDOM } from './helpers/composer-dom-fixture'
import type { AgentExecutorConfig, AppConfig } from '../src/shared/contracts'

const dom = composerDOM()
let config: AppConfig
beforeEach(async () => {
  config = await api.config.get()
  const providers = await api.providers.list()
  config = { ...config, executors: { wrapper: { label: 'Review wrapper', providerId: providers[0]!.id,
    command: _historyFixturePath("opt/Agent Tools/wrapper"), args: ['--model', 'literal model', '', 'quote"value', '$HOME'], env: {}, injectAgentMuxGuide: true } } }
  useAppStore.setState({ config, providerCatalog: providers, providerCatalogsByHost: { local: providers }, executorDetections: {}, hostExecutorInventories: {},
    detectExecutors: vi.fn(async () => {}), discoverHostExecutors: vi.fn(async () => {}) })
})
async function fill(selector: string, value: string) {
  const node = dom.container.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!
  expect(node).not.toBeNull()
  await act(async () => {
    const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(node, value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function preview() { return dom.container.querySelector('[aria-label="Configured launch preview"]')! }
it('registration offers only the selected Host declaration for the same Provider ID', async () => {
  const provider = useAppStore.getState().providerCatalog[0]!
  const remote = { id: 'remote-project-host', label: 'Remote project', kind: 'ssh' as const, hostname: 'project.example' }
  const localProvider = { ...provider, label: 'Local provider declaration' }
  const remoteProvider = { ...provider, label: 'Remote provider declaration' }
  config = { ...config, hosts: [...config.hosts, remote] }
  useAppStore.setState({ config, providerCatalog: [localProvider], providerCatalogsByHost: { local: [localProvider], [remote.id]: [remoteProvider] } })
  await dom.render(<HostExecutorSettings config={config} active destination={{ hostId: remote.id }} />)
  const button = [...dom.container.querySelectorAll('button')].find(node => node.textContent?.trim() === 'Register command')!
  await act(async () => button.click())
  const options = dom.container.querySelectorAll('select[aria-label="Host Executor Provider"] option')
  expect(Array.from(options, node => node.textContent)).toEqual([remoteProvider.label])
})
it('preview: editable executable and argv are adjacent and round-trip draft boundaries through save', async () => {
  const save = vi.fn(async (_next: Record<string, AgentExecutorConfig>) => {})
  await dom.render(<AgentSettingsPane config={config} onSave={save} />)
  const args = dom.container.querySelector('[aria-label="Executor arguments"]')!
  expect(args.closest('details'), 'Arguments must remain visible beside the executable').toBeNull()
  expect(args.hasAttribute('hidden'), 'Arguments must be visible').toBe(false)
  const argv = [_historyFixturePath("opt/Agent Tools/wrapper"), '--model', 'literal model', '', 'quote"value', '$HOME']
  expect(split(preview().querySelector('code')!.textContent!)).toEqual(argv)
  await fill('[aria-label="Executor arguments"]', '--model "next model" "" "back\\\\slash"')
  expect(split(preview().querySelector('code')!.textContent!)).toEqual([argv[0], '--model', 'next model', '', 'back\\slash'])
  // A whole command in executable remains visibly ONE file name, not an inferred shell line.
  await fill('[aria-label="Executor executable"]', _historyFixturePath("opt/Agent Tools/wrapper --flag"))
  expect(split(preview().querySelector('code')!.textContent!)[0]).toBe(_historyFixturePath("opt/Agent Tools/wrapper --flag"))
  const button = [...dom.container.querySelectorAll('button')].find(node => node.textContent?.trim() === 'Save all executors')!
  await act(async () => button.click())
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ wrapper: expect.objectContaining({
    command: _historyFixturePath("opt/Agent Tools/wrapper --flag"), args: ['--model', 'next model', '', 'back\\slash']
  }) }), config.executors)
})
it('unfinished: preserves incomplete arguments, recovers its preview and never saves on edit', async () => {
  const save = vi.fn(async () => {})
  await dom.render(<AgentSettingsPane config={config} onSave={save} />)
  await fill('[aria-label="Executor arguments"]', '--model "unfinished')
  expect(preview().textContent).toContain('Complete the argument quoting')
  expect(preview().querySelector('code')).toBeNull()
  expect(dom.container.querySelector<HTMLTextAreaElement>('[aria-label="Executor arguments"]')!.value).toBe('--model "unfinished')
  expect(save).not.toHaveBeenCalled()
  await fill('[aria-label="Executor arguments"]', '--model "finished"')
  expect(split(preview().querySelector('code')!.textContent!)).toEqual([_historyFixturePath("opt/Agent Tools/wrapper"), '--model', 'finished'])
})
it('host: registration uses the same literal program and visible arguments in the original API', async () => {
  const register = vi.spyOn(api.executors, 'register').mockImplementation(async (hostId, input) => ({ routeHostId: hostId, runtimeId: 'controlled-runtime', executor: { executorId: input.executorId, label: input.config.label, providerId: input.config.providerId, command: input.config.command, source: 'registered', configRevision: 'captured-revision', availability: 'unknown' } }))
  await dom.render(<HostExecutorSettings config={config} active />)
  const button = [...dom.container.querySelectorAll('button')].find(node => node.textContent?.trim() === 'Register command')!
  await act(async () => button.click())
  await fill('[aria-label="Host Executor ID"]', 'literal-wrapper')
  await fill('[aria-label="Host Executor name"]', 'Literal')
  await fill('[aria-label="Host Executor command"]', _historyFixturePath("opt/Other Tools/runner"))
  await fill('[aria-label="Host Executor arguments"]', '--name "two words" ""')
  expect(split(preview().querySelector('code')!.textContent!)).toEqual([_historyFixturePath("opt/Other Tools/runner"), '--name', 'two words', ''])
  const commit = dom.container.querySelector<HTMLButtonElement>('.agent-settings-card .primary-button')!
  await act(async () => commit.click())
  expect(register).toHaveBeenCalledWith('local', expect.objectContaining({ executorId: 'literal-wrapper', config: expect.objectContaining({
    command: _historyFixturePath("opt/Other Tools/runner"), args: ['--name', 'two words', '']
  }) }))
})
it('label: missing reports lookup rather than installation, retaining distinct check and file-type failures', () => {
  expect(executorDetectionLabel({ state: 'missing' })).toBe('Not found')
  expect(executorDetectionLabel({ state: 'missing', result: { availability: 'missing', executable: 'wrapper',
    cause: { code: 'EXECUTABLE_NOT_FOUND', message: 'Exact lookup failed' } } } as never)).toBe('Not found')
  expect(executorDetectionLabel({ state: 'missing', result: { availability: 'missing', executable: 'directory',
    cause: { code: 'EXECUTABLE_NOT_FILE', message: 'Directory' } } } as never)).toBe('Not available')
  expect(executorDetectionLabel({ state: 'error', detail: 'EIO' })).toBe('Check failed')
})

it('reviews the whole saved template and stages only its deletion until Save all executors', async () => {
  const executor = { ...config.executors.wrapper!, rotation: {
    strategy: 'priority' as const, fallback: true, profiles: [
      { id: 'first', label: 'Office', env: { VALUE: 'private-value' } },
      { id: 'second', label: 'Office', disabled: true as const }
    ]
  } }
  const executors = { wrapper: executor, alternate: { ...executor, label: 'Alternate' } }
  const save = vi.fn(async (_next: AppConfig['executors'], _expected: AppConfig['executors']) => {})
  await dom.render(<AgentSettingsPane config={{ ...config, executors }} onSave={save} />)
  const trigger = dom.container.querySelector<HTMLButtonElement>('.settings-executor-remove button')!
  const review = () => document.querySelector('.confirmation-dialog')
  const cancel = () => document.querySelector<HTMLButtonElement>('.confirmation-dialog__cancel')!
  await fill('[data-executor-name]', 'Unsaved name')
  await act(async () => { trigger.focus(); trigger.click() })
  expect(review()?.textContent).toContain('Review wrapper')
  expect(review()?.textContent).toContain('wrapper')
  expect(review()?.textContent).toContain('2 profiles')
  expect(review()?.textContent).toContain('Save all executors')
  expect(review()?.textContent).toContain('Unsaved name')
  expect(review()?.textContent).not.toContain('private-value')
  expect(document.activeElement).toBe(cancel())
  await act(async () => cancel().click())
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger))
  expect(dom.container.querySelector<HTMLInputElement>('[data-executor-name]')!.value).toBe('Unsaved name')
  expect(save).not.toHaveBeenCalled()
  await act(async () => trigger.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Delete executor"]')!.click())
  expect(dom.container.querySelector('[data-resource-row="wrapper"]')).toBeNull()
  expect(dom.container.querySelector('[data-resource-editor="alternate"]')).toBeTruthy()
  await dom.click('.settings-agent-save .launch-profiles__removed button')
  expect(dom.container.querySelector<HTMLInputElement>('[data-executor-name]')!.value).toBe('Unsaved name')
  await dom.click('.settings-executor-remove button')
  await act(async () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Delete executor"]')!.click())
  expect(save).not.toHaveBeenCalled()
  await dom.click('[data-settings-save-bar] button')
  expect(save).toHaveBeenCalledExactlyOnceWith({ alternate: executors.alternate }, executors)
})

it('requires a new deletion decision after a conflict even when keeping other edits', async () => {
  const save = vi.fn().mockRejectedValueOnce(Object.assign(new Error('Changed'), { code: 'CONFIG_CONFLICT' })).mockResolvedValue(undefined)
  const alternate = { ...config.executors.wrapper!, label: 'Alternate' }
  const executors = { ...config.executors, alternate }
  await dom.render(<AgentSettingsPane config={{ ...config, executors }} onSave={save} />)
  await dom.click('.settings-executor-remove button')
  await act(async () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Delete executor"]')!.click())
  await dom.click('[data-resource-row="alternate"]')
  await fill('[data-executor-name]', 'My edit')
  const updated = { ...executors, wrapper: { ...config.executors.wrapper!, label: 'Remote update' } }
  await dom.render(<AgentSettingsPane config={{ ...config, executors: updated }} onSave={save} />)
  await dom.click('[data-settings-save-bar] button')
  await dom.click('[data-settings-conflict-action="keep-mine"]')
  expect(dom.container.querySelector<HTMLInputElement>('[data-executor-name]')!.value).toBe('Remote update')
  await dom.click('[data-settings-save-bar] button')
  expect(save).toHaveBeenLastCalledWith({ ...updated, alternate: { ...alternate, label: 'My edit' } }, updated)
})

it('closes an obsolete deletion request when the same template ID gets different saved profiles', async () => {
  const save = vi.fn(async () => {})
  await dom.render(<AgentSettingsPane config={config} onSave={save} />)
  await dom.click('.settings-executor-remove button')
  expect(document.querySelector('[data-confirm-label="Delete executor"]')).toBeTruthy()
  const wrapper = { ...config.executors.wrapper!, rotation: {
    strategy: 'priority' as const, fallback: false, profiles: [{ id: 'other', label: 'Changed' }]
  } }
  await dom.render(<AgentSettingsPane config={{ ...config, executors: { wrapper } }} onSave={save} />)
  expect(document.querySelector('[data-confirm-label="Delete executor"]')).toBeNull()
  expect(dom.container.querySelector('[data-profile-id="other"]')).toBeTruthy()
  expect(save).not.toHaveBeenCalled()
})

it('host: Remove uses the selected registration generation, refreshes current facts and never offers deletion of defaults', async () => {
  const host = config.hosts[0]!
  const base = { executorId: 'original-registered', label: 'Original registered command', providerId: 'codex', command: '/private/command', configRevision: 'original-content-digest', availability: 'unknown' as const }
  const registered = { ...base, source: 'registered' as const, registrationRevision: 'original-publication',
    rotation: { strategy: 'priority' as const, fallback: false, profiles: [{ id: 'registered', label: 'Remote' }] } }
  const defaults = { ...base, executorId: 'provider-default', label: 'Provider default', source: 'provider-default' as const }
  useAppStore.setState({ hostExecutorInventories: { [host.id]: { state: 'ready', input: host, result: { routeHostId: host.id, runtimeId: 'original-runtime', executors: [registered, defaults] } } } })
  const remove = vi.spyOn(api.executors, 'unregister').mockRejectedValueOnce(new Error('Original Session still depends on this registration'))
    .mockResolvedValue({ routeHostId: host.id, runtimeId: 'original-runtime', executorId: registered.executorId, removedRegistration: true, registrationRevision: registered.registrationRevision, effectiveExecutor: null })
  await dom.render(<HostExecutorSettings config={config} active />)
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-resource-row="original-registered"]')!.click())
  const button = () => [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === 'Remove registration')!
  expect(button()).toBeTruthy()
  await act(async () => button().click())
  const confirm = () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Remove registration"]')!
  const dialog = document.querySelector('.confirmation-dialog')!
  expect(dialog.textContent).toContain(registered.executorId)
  expect(dialog.textContent).toContain(host.label)
  expect(dialog.textContent).toContain('immediately')
  expect(dialog.textContent).toContain('1 profile')
  expect(dialog.textContent).not.toContain(base.command)
  expect(document.activeElement).toBe(dialog.querySelector('.confirmation-dialog__cancel'))
  await act(async () => dialog.querySelector<HTMLButtonElement>('.confirmation-dialog__cancel')!.click())
  expect(remove).not.toHaveBeenCalled()
  await act(async () => button().click())
  await act(async () => confirm().click())
  expect(dom.container.querySelector('[role="alert"]')!.textContent).toContain('Original Session still depends')
  expect(useAppStore.getState().discoverHostExecutors).not.toHaveBeenCalled()
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-resource-row="provider-default"]')!.click())
  expect(button()).toBeUndefined(); expect(dom.container.querySelector('[role="alert"]')).toBeNull()
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-resource-row="original-registered"]')!.click())
  expect(dom.container.querySelector('[role="alert"]')!.textContent).toContain('Original Session still depends')
  await act(async () => button().click())
  await act(async () => confirm().click())
  expect(remove).toHaveBeenCalledTimes(2)
  expect(remove).toHaveBeenCalledWith({ hostId: host.id, executorId: registered.executorId, expectedRegistrationRevision: registered.registrationRevision })
  expect(useAppStore.getState().discoverHostExecutors).toHaveBeenCalledWith(host.id)
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-resource-row="provider-default"]')!.click())
  expect(button()).toBeUndefined()
  expect(dom.container.querySelector('[role="alert"]')).toBeNull()
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-resource-row="original-registered"]')!.click())
  expect(dom.container.querySelector('[role="alert"]')).toBeNull() // A confirmed later removal superseded the original refusal.
})

it('host: a refreshed registration with the same ID and config needs its own confirmation', async () => {
  const host = config.hosts[0]!
  const remove = vi.spyOn(api.executors, 'unregister').mockRejectedValue(new Error('Registration retained'))
  const publish = (registrationRevision: string) => useAppStore.setState({ hostExecutorInventories: { [host.id]: {
    state: 'ready', input: host, result: { routeHostId: host.id, runtimeId: 'runtime', executors: [{
      executorId: 'registered', label: 'Same name', providerId: 'codex', command: 'same', configRevision: 'same',
      availability: 'unknown', source: 'registered', registrationRevision
    }] }
  } } })
  publish('before')
  await dom.render(<HostExecutorSettings config={config} active destination={{ hostId: host.id, executorId: 'registered' }} />)
  await dom.click('.settings-registration-remove button')
  const confirm = () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Remove registration"]')
  expect(confirm()).toBeTruthy()
  await act(async () => publish('after'))
  expect(confirm()).toBeNull()
  expect(remove).not.toHaveBeenCalled()
  await dom.click('.settings-registration-remove button')
  await act(async () => confirm()!.click())
  expect(remove).toHaveBeenCalledExactlyOnceWith({ hostId: host.id, executorId: 'registered', expectedRegistrationRevision: 'after' })
})

it('Save all returns to the invalid executor and opens its environment field without losing other edits', async () => {
  const save = vi.fn(async () => {})
  const executors = { ...config.executors, other: { ...config.executors.wrapper!, label: 'Other' } }
  await dom.render(<AgentSettingsPane config={{ ...config, executors }} onSave={save} />)
  await dom.click('.settings-launch-config summary')
  await fill('.settings-launch-config textarea', '{')
  await dom.click('.settings-launch-config summary')
  await dom.click('[data-resource-row="other"]')
  await fill('[aria-label="Executor executable"]', 'keep-this')
  await dom.click('.settings-agent-save button')
  expect(save).not.toHaveBeenCalled()
  expect(dom.container.querySelector('.settings-agent-save')!.textContent).toContain('wrapper')
  expect(document.activeElement).toBe(dom.container.querySelector('#executor-settings-wrapper .settings-launch-config[open] textarea'))
  await dom.click('[data-resource-row="other"]')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Executor executable"]')!.value).toBe('keep-this')
})
