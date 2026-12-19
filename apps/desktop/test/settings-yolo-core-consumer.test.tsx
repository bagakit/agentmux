// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core/control'
import { configOwnerFixture } from './helpers/config-owner-fixture'
import { executeSettingsResourcesControl } from '../src/main/settings-resources-control'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const original = { label: 'Primary', providerId: 'codex', command: 'codex',
  args: ['--model', 'literal model', '--sandbox', 'read-only'], env: { LITERAL: '$HOME' }, injectAgentMuxGuide: true }
const unrestricted = ['--model', 'literal model', '--sandbox', 'danger-full-access', '--ask-for-approval', 'never']

async function settings() {
  const executors = {
    primary: original,
    neighbor: { ...original, label: 'Neighbor', args: ['--model', 'alternate'] },
    spare: { ...original, label: 'Spare', args: ['--model', 'backup'] },
  }
  const fixture = await configOwnerFixture({ executors })
  useAppStore.setState({ config: fixture.owner.current, providerCatalog: await api.providers.list(),
    executorDetections: {}, detectExecutors: vi.fn(async () => {}) })
  const save = vi.spyOn(api.config, 'save').mockImplementation(async (next, expected) => fixture.owner.edit(expected!, next))
  await dom.render(<SettingsPanel initialSection="agents" executorId="primary" onClose={() => {}} />)
  const update = (id: string, changes: { args?: string[]; env?: Record<string, string>; label?: string }, expected: typeof changes) =>
    executeSettingsResourcesControl({ operation: 'settings.resource.update', resource: 'executors', id, changes, expected,
      requestId: id, schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION }, fixture.owner)
  const replaceProvider = async () => {
    const replacement = { ...fixture.owner.current.executors.primary!, providerId: 'claude', command: 'claude' }
    const identity = { resource: 'executors', id: 'primary', schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION } as const
    await executeSettingsResourcesControl({ ...identity, operation: 'settings.resource.remove', requestId: 'remove-codex' }, fixture.owner)
    await executeSettingsResourcesControl({ ...identity, operation: 'settings.resource.add', requestId: 'add-claude', value: replacement }, fixture.owner)
    return replacement
  }
  return { ...fixture, save, executors, update, replaceProvider }
}

function field(selector: string) {
  const node = dom.container.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)
  expect(node).not.toBeNull()
  return node!
}

async function fill(selector: string, value: string) {
  const node = field(selector)
  const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(node, value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const nameField = '[data-executor-name]'
const argsField = '[aria-label="Executor arguments"]'
const select = (id: string) => dom.click(`[data-resource-row="${id}"]`)
const permissionStatus = () => dom.container.querySelector('.settings-launch-config .settings-launch-action [role="status"]')?.textContent

async function stageSpareDeletion() {
  await select('spare')
  await dom.click('[data-resource-editor="spare"] .settings-executor-remove button')
  expect(document.querySelector('.confirmation-dialog__subject')?.textContent).toContain('spare')
  await act(async () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Delete executor"]')!.click())
}

async function press(text: string) {
  const button = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === text)
  expect(button, text).toBeDefined()
  await act(async () => {
    button!.click()
    await vi.mocked(api.config.save).mock.results.at(-1)?.value.catch(() => {})
  })
}

async function enable(label = 'Enable YOLO') {
  await act(async () => {
    const details = dom.container.querySelector<HTMLDetailsElement>('.settings-launch-config')!
    details.open = true
    details.dispatchEvent(new Event('toggle'))
  })
  await press(label)
}

it('saves only the selected executor’s saved launch arguments and preserves every unsaved edit for explicit save', async () => {
  const f = await settings()
  await select('neighbor')
  await fill(nameField, 'Neighbor draft')
  await stageSpareDeletion()
  await select('primary')
  await fill(nameField, 'Primary draft')
  await fill(argsField, '--model "unsaved model"')
  expect(f.save).not.toHaveBeenCalled()
  expect((await f.disk()).executors).toEqual(f.executors)

  await enable()
  expect(f.save).toHaveBeenCalledTimes(1)
  expect((await f.disk()).executors).toEqual({ ...f.executors, primary: { ...original, args: unrestricted } })
  expect(field(nameField).value).toBe('Primary draft')
  expect(field(argsField).value).toBe('--model "unsaved model"')
  expect(permissionStatus()).toBe('Launch permissions saved for this executor.')
  expect(dom.container.querySelector('[data-settings-save-bar] [role="status"]')?.textContent).toContain('Unsaved changes')
  expect(dom.container.querySelector('[data-resource-row="spare"]')).toBeNull()
  await select('neighbor')
  expect(field(nameField).value).toBe('Neighbor draft')

  await press('Save all executors')
  expect((await f.disk()).executors).toEqual({
    primary: { ...original, label: 'Primary draft', args: ['--model', 'unsaved model'] },
    neighbor: { ...f.executors.neighbor, label: 'Neighbor draft' },
  })
})

it('merges a concurrent update of another field through the original settings resource owner', async () => {
  const f = await settings()
  const result = await f.update('primary', { env: { EXTERNAL: 'updated' } }, { env: original.env })
  expect(result).toMatchObject({ changed: true, item: { id: 'primary', value: { env: { EXTERNAL: 'updated' } } } })
  await enable()
  expect((await f.disk()).executors.primary).toEqual({ ...original, env: { EXTERNAL: 'updated' }, args: unrestricted })
})

it.each(['single', 'bulk'] as const)('rejects the old %s permission write in the config owner after a Provider replacement with the same arguments', async (scope) => {
  const f = await settings()
  await select('neighbor')
  await fill(nameField, 'Neighbor draft')
  await select('primary')
  await fill(nameField, 'Primary draft')
  await fill(argsField, '--model "local draft"')
  const replacement = await f.replaceProvider()
  const before = await f.bytes()
  expect(replacement.args).toEqual(original.args)

  if (scope === 'single') await enable()
  else await press('Enable YOLO for supported executors')

  expect(f.save).toHaveBeenCalledTimes(1)
  await expect(f.save.mock.results[0]?.value).rejects.toMatchObject({
    code: 'CONFIG_CONFLICT', message: expect.stringContaining('executors.primary.providerId')
  })
  expect(await f.bytes()).toBe(before)
  expect((await f.disk()).executors.primary).toEqual(replacement)
  expect(dom.container.querySelector('[data-settings-save-bar] [role="alert"]')?.textContent).toContain('executors.primary.providerId')
  expect(permissionStatus()).not.toBe('Launch permissions saved for this executor.')
  expect(field(nameField).value).toBe('Primary draft')
  expect(field(argsField).value).toBe('--model "local draft"')
  await select('neighbor')
  expect(field(nameField).value).toBe('Neighbor draft')
})

it('checks the Provider in the receipt when the old request already looks enabled', async () => {
  const f = await settings()
  await enable()
  const replacement = await f.replaceProvider()
  const before = await f.bytes()
  expect(replacement.args).toEqual(unrestricted)

  await enable()

  expect(dom.container.querySelector('[data-settings-save-bar] [role="alert"]')?.textContent).toContain('executors.primary.providerId')
  expect(permissionStatus()).not.toBe('Launch permissions saved for this executor.')
  expect(await f.bytes()).toBe(before)
})

it('keeps the original expectation for a dirty field that concurrently changed before the permission save', async () => {
  const f = await settings()
  await fill(nameField, 'Primary draft')
  await f.update('primary', { label: 'External name' }, { label: original.label })
  await enable()
  expect((await f.disk()).executors.primary).toEqual({ ...original, label: 'External name', args: unrestricted })
  expect(field(nameField).value).toBe('Primary draft')
  await press('Save all executors')
  expect(dom.container.querySelector('[data-settings-save-bar] [role="alert"]')?.textContent).toContain('executors.primary.label')
  expect((await f.disk()).executors.primary?.label).toBe('External name')
  expect(field(nameField).value).toBe('Primary draft')
})

it('reports a concurrent argument conflict and retries from the newly observed saved arguments', async () => {
  const f = await settings()
  await fill(nameField, 'Primary draft')
  const changed = ['--model', 'external model']
  await f.update('primary', { args: changed }, { args: original.args })
  await enable()
  expect(dom.container.querySelector('[data-settings-save-bar] [role="alert"]')?.textContent).toContain('executors.primary.args')
  expect((await f.disk()).executors.primary).toEqual({ ...original, args: changed })
  expect(field(nameField).value).toBe('Primary draft')
  expect(dom.container.querySelector('[data-settings-conflict-action]')).toBeNull()
  await act(async () => useAppStore.getState().setConfig(f.owner.current))
  await enable()
  expect((await f.disk()).executors.primary).toEqual({ ...original, args: ['--model', 'external model', ...unrestricted.slice(2)] })
  expect(field(nameField).value).toBe('Primary draft')
})

it('keeps the conflict baseline of arguments edited before an external update that the permission action observes', async () => {
  const f = await settings()
  await fill(argsField, '--model "local draft"')
  const changed = ['--model', 'external model']
  await f.update('primary', { args: changed }, { args: original.args })
  await act(async () => useAppStore.getState().setConfig(f.owner.current))
  await enable()
  const committed = ['--model', 'external model', ...unrestricted.slice(2)]
  expect((await f.disk()).executors.primary?.args).toEqual(committed)
  expect(field(argsField).value).toBe('--model "local draft"')
  await press('Save all executors')
  expect(dom.container.querySelector('[data-settings-save-bar] [role="alert"]')?.textContent).toContain('executors.primary.args')
  expect((await f.disk()).executors.primary?.args).toEqual(committed)
})

it('keeps an unsaved deletion on its original baseline when bulk permissions observe an external argument edit', async () => {
  const f = await settings()
  await stageSpareDeletion()
  const changed = ['--model', 'external spare model']
  await f.update('spare', { args: changed }, { args: f.executors.spare.args })
  await act(async () => useAppStore.getState().setConfig(f.owner.current))
  await select('primary')

  await press('Enable YOLO for supported executors')

  const argumentsAfterPermission = [...changed, ...unrestricted.slice(2)]
  expect((await f.disk()).executors.spare?.args).toEqual(argumentsAfterPermission)
  expect(dom.container.querySelector('[data-resource-row="spare"]')).toBeNull()
  await press('Save all executors')
  const alert = dom.container.querySelector('[data-settings-save-bar] [role="alert"]')
  expect(alert?.textContent ?? '').toContain('executors.spare')
  expect((await f.disk()).executors.spare?.args).toEqual(argumentsAfterPermission)
  expect(dom.container.querySelector('[data-resource-row="spare"]')).toBeNull()
})

it.each(['single', 'bulk'] as const)('retires stale %s permission success after observing an external argument edit', async (scope) => {
  const f = await settings()
  const status = () => scope === 'single' ? permissionStatus() :
    dom.container.querySelector('.settings-bulk-actions [role="status"]')?.textContent
  await fill(nameField, 'Primary draft')
  if (scope === 'single') await enable()
  else await press('Enable YOLO for supported executors')
  expect(status()).toContain('Launch permissions saved')

  await f.update('primary', { env: { EXTERNAL: 'updated' } }, { env: original.env })
  await act(async () => useAppStore.getState().setConfig(f.owner.current))
  expect(status()).toContain('Launch permissions saved')

  const changed = ['--model', 'external permissions']
  await f.update('primary', { args: changed }, { args: unrestricted })
  await act(async () => useAppStore.getState().setConfig(f.owner.current))

  expect(status() ?? '').not.toContain('Launch permissions saved')
  expect((await f.disk()).executors.primary?.args).toEqual(changed)
  expect(field(nameField).value).toBe('Primary draft')
})

it.each(['replaced arguments', 'removed executor'])('checks the owner receipt even if the saved arguments look enabled — %s', async (external) => {
  const f = await settings()
  await enable()
  expect(permissionStatus()).toBe('Launch permissions saved for this executor.')
  const changed = ['--model', 'external mode']
  if (external === 'replaced arguments') await f.update('primary', { args: changed }, { args: unrestricted })
  else await executeSettingsResourcesControl({ operation: 'settings.resource.remove', resource: 'executors', id: 'primary',
    requestId: 'removed-primary', schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION }, f.owner)
  const bytes = await f.bytes()
  await enable()
  expect(dom.container.querySelector('[data-settings-save-bar] [role="alert"]')?.textContent).toContain('executors.primary.args')
  expect(permissionStatus()).not.toBe('Launch permissions saved for this executor.')
  expect(await f.bytes()).toBe(bytes)
})

it('applies the bulk action to saved arguments only, including a record with an unsaved deletion', async () => {
  const f = await settings()
  await stageSpareDeletion()
  await select('primary')
  await fill(nameField, 'Primary draft')
  await press('Enable YOLO for supported executors')
  expect(f.save).toHaveBeenCalledTimes(1)
  const saved = (await f.disk()).executors
  expect(Object.keys(saved)).toEqual(Object.keys(f.executors))
  for (const [id, executor] of Object.entries(f.executors)) {
    expect(saved[id]).toEqual({ ...executor, args: [...executor.args.slice(0, 2), ...unrestricted.slice(2)] })
  }
  expect(field(nameField).value).toBe('Primary draft')
  expect(dom.container.querySelector('[data-resource-row="spare"]')).toBeNull()
})

it('reports confirmed bulk changes alongside an already-enabled target that changed concurrently', async () => {
  const f = await settings()
  await enable()
  await fill(nameField, 'Primary draft')
  const changed = ['--model', 'external mode']
  await f.update('primary', { args: changed }, { args: unrestricted })
  await press('Enable YOLO for supported executors')

  const saved = (await f.disk()).executors
  expect(saved.primary?.args).toEqual(changed)
  expect(saved.neighbor?.args).toEqual(['--model', 'alternate', ...unrestricted.slice(2)])
  expect(saved.spare?.args).toEqual(['--model', 'backup', ...unrestricted.slice(2)])
  expect(dom.container.querySelector('.settings-bulk-actions [role="status"]')?.textContent)
    .toBe('Launch permissions confirmed for 2 executors. Conflict for primary. Review saved launch arguments before retrying. Unsaved edits are kept.')
  expect(saved.primary?.label).toBe(original.label)
  expect(field(nameField).value).toBe('Primary draft')
  const actions = dom.container.querySelector<HTMLDetailsElement>('.settings-bulk-actions')!
  const summary = actions.querySelector('summary')
  const conflict = actions.querySelector<HTMLDetailsElement>('.settings-bulk-conflict')!
  const message = conflict.querySelector('p')?.textContent
  expect(summary?.textContent).toContain('Review conflict')
  expect(conflict.querySelector('summary')?.textContent).toBe('Conflict details')
  expect(message).toBe('“executors.primary.args” changed since you started editing. Your draft is kept. Review the current setting before saving again.')
  expect(dom.container.querySelector('[data-settings-save-bar] [role="alert"]')).toBeNull()
  expect(dom.container.querySelector('[data-settings-save-bar] [role="status"]')?.textContent).toBe('Unsaved changes')
  const savesBeforeReview = f.save.mock.calls.length
  await act(async () => {
    actions.open = true
    conflict.open = true
  })
  expect(f.save).toHaveBeenCalledTimes(savesBeforeReview)

  await f.update('neighbor', { args: ['--model', 'external neighbor'] }, { args: saved.neighbor!.args })
  await act(async () => useAppStore.getState().setConfig(f.owner.current))
  expect(dom.container.querySelector('.settings-bulk-actions [role="status"]')?.textContent ?? '')
    .not.toContain('Launch permissions confirmed')
  expect(conflict.querySelector('p')?.textContent).toBe(message)
  expect(field(nameField).value).toBe('Primary draft')
})

it('keeps the permissions of a new executor in its draft until an explicit save', async () => {
  const f = await settings()
  await press('Add executor')
  const id = dom.container.querySelector<HTMLElement>('[data-resource-editor]')?.dataset.resourceEditor
  expect(id).toBeDefined()
  expect(Object.hasOwn(f.executors, id!)).toBe(false)
  await fill(nameField, 'New executor')
  await enable('Add YOLO to draft')
  expect(f.save).not.toHaveBeenCalled()
  expect((await f.disk()).executors).toEqual(f.executors)
  expect(field(argsField).value).toContain('danger-full-access')
  await press('Save all executors')
  expect((await f.disk()).executors[id!]?.args).toEqual(unrestricted.slice(2))
})
