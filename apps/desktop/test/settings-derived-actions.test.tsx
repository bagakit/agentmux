// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { configOwnerFixture } from './helpers/config-owner-fixture'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
let f: Awaited<ReturnType<typeof configOwnerFixture>>
beforeEach(async () => {
  f = await configOwnerFixture()
  const publish = f.publish.getMockImplementation()!
  f.publish.mockImplementation(saved => { publish(saved); useAppStore.setState({ config: saved }) })
  useAppStore.setState({ config: f.owner.current, detectExecutors: vi.fn(async () => {}), providerCatalog: await api.providers.list() })
  vi.spyOn(api.config, 'save').mockImplementation(async (next, expected) => await f.owner.edit(expected!, next))
})
const pane = () => dom.container.querySelector<HTMLElement>('[data-settings-pane="derived-actions"]')!
const row = (id: string) => pane().querySelector<HTMLButtonElement>(`[data-derived-action-id="${id}"]`)!
const button = (label: string) => [...pane().querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === label)!
async function fill(node: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(node, value); node.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function save() {
  await act(async () => pane().querySelector<HTMLButtonElement>('.settings-pane-actions button')!.click())
  for (let tries = 0; tries < 300 && pane().querySelector('.settings-pane-actions [role="status"]')?.textContent?.includes('Saving'); tries++) await act(async () => { await new Promise(done => setTimeout(done, 10)) })
}

it('lists the official actions read only and saves a hidden one without touching other settings', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  expect([...pane().querySelectorAll<HTMLElement>('[data-derived-action-id]')].map(item => item.dataset.derivedActionId)).toEqual(['take-over', 'fork', 'pass-on-experience'])
  await act(async () => row('pass-on-experience').click())
  expect(pane().querySelector('[data-derived-editor="pass-on-experience"] textarea')).toBeNull()
  const before = await f.disk()
  await act(async () => pane().querySelector<HTMLInputElement>('[data-derived-editor="pass-on-experience"] input[type="checkbox"]')!.click())
  await save()
  const after = await f.disk()
  expect(after.agentDerivedActions).toEqual({ hidden: ['pass-on-experience'] })
  expect({ ...after, agentDerivedActions: undefined }).toEqual({ ...before, agentDerivedActions: undefined })
  // Showing it again returns to the default, which is not written to disk at all.
  await act(async () => pane().querySelector<HTMLInputElement>('[data-derived-editor="pass-on-experience"] input[type="checkbox"]')!.click())
  await save()
  expect(Object.hasOwn(await f.disk(), 'agentDerivedActions')).toBe(false)
})

it('saves separate defaults for Take over and clears them without writing an empty preference', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  const switches = () => [...pane().querySelectorAll<HTMLInputElement>('[aria-label="Default handoff choices"] input')]
  const values = () => switches().map(input => input.checked)
  expect(values()).toEqual([false, false])
  await act(async () => switches()[0]!.click())
  expect((await f.disk()).agentDerivedActions).toBeUndefined()
  await save()
  expect((await f.disk()).agentDerivedActions).toEqual({ handoffDefaults: { 'take-over': ['transfer-automation'] } })
  await act(async () => switches()[1]!.click())
  await save()
  expect((await f.disk()).agentDerivedActions?.handoffDefaults?.['take-over']).toEqual(['transfer-automation', 'close-original'])
  await act(async () => row('fork').click())
  expect(switches()).toHaveLength(0)
  await act(async () => row('take-over').click())
  expect(values()).toEqual([true, true])
  await act(async () => { switches()[0]!.click(); switches()[1]!.click() })
  await save()
  expect((await f.disk()).agentDerivedActions).toBeUndefined()
})

it('adds a custom action from an example, edits it and saves it as the user\'s own', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  await act(async () => button('Review this work').click())
  const editor = pane().querySelector<HTMLElement>('[data-derived-editor]')!
  expect(editor.dataset.derivedEditor).toBe('review-this-work')
  await fill(editor.querySelector<HTMLTextAreaElement>('textarea')!, 'Review the changes. Do not edit files.')
  // The placement preview is the real derived group in miniature, with this action marked current.
  const preview = pane().querySelector('[aria-label="Single Agent menu preview"]')!
  expect(preview.previousElementSibling?.textContent).toBe('Derive')
  expect(preview.previousElementSibling?.querySelector('svg[data-semantic-icon="object.derived-actions"][aria-hidden="true"]')).toBeTruthy()
  expect(preview.querySelector('[data-derive-previewing]')!.textContent).toBe('Review this work…')
  expect([...preview.querySelectorAll('.derive-panel__actions [data-derive-trigger]')].map(item => item.textContent)).toEqual(['Take over', 'Fork current conversation…', 'Pass on experience', 'Review this work…'])
  expect(preview.querySelector('.derive-panel__instruction')?.textContent).toBe('Review the changes. Do not edit files.')
  await act(async () => preview.querySelector<HTMLButtonElement>('.derive-panel__actions [data-derive-trigger]')!.focus())
  expect(preview.querySelector('.derive-panel__instruction')?.textContent).toBe('Choose a new or existing Agent to read the original work and continue it.')
  expect((await f.disk()).agentDerivedActions).toBeUndefined()
  await save()
  expect((await f.disk()).agentDerivedActions).toEqual({ actions: [{ id: 'review-this-work', label: 'Review this work', base: 'new-agent', instruction: 'Review the changes. Do not edit files.' }] })
  await act(async () => button('Delete action').click()); await save()
  // Deleting the last action keeps the explicit empty list; it never brings examples back.
  expect((await f.disk()).agentDerivedActions).toEqual({ actions: [] })
})

it('blocks saving an action without an instruction and names the problem', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  await act(async () => button('Add action').click())
  await fill(pane().querySelector<HTMLInputElement>('[data-derived-editor] .prompt-editor__name input')!, 'Explain')
  expect(pane().querySelector<HTMLButtonElement>('.settings-pane-actions button')!.disabled).toBe(true)
  expect(pane().querySelector('.settings-inline-error')!.textContent).toMatch(/instruction/i)
  expect((await f.disk()).agentDerivedActions).toBeUndefined()
})

it('saves a selected Executor range and opt-in bypass on the original action', async () => {
  const complete = { id: 'review', label: 'Review', base: 'new-agent' as const, instruction: 'Review the selected work.', executorId: 'codex' }
  await act(async () => { await f.owner.update(current => ({ ...current, agentDerivedActions: { actions: [complete] } })) })
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  await act(async () => row('review').click())
  expect(pane().querySelector('[aria-label="Default Executor"]')).toBeTruthy()
  const switches = () => [...pane().querySelectorAll<HTMLInputElement>('fieldset.derived-actions__agent input[role="switch"]')]
  expect(switches().map(input => input.checked)).toEqual([true, false])
  await act(async () => switches()[0]!.click())
  const scope = pane().querySelector<HTMLButtonElement>('button[aria-label="Allowed Executors"]')!
  await act(async () => scope.click())
  const options = () => document.querySelector('[role="listbox"][aria-label="Allowed Executors"]')!
  expect(options().getAttribute('aria-multiselectable')).toBe('true')
  expect(options().querySelectorAll('[role="option"][aria-selected="true"]')).toHaveLength(1)
  const second = options().querySelector<HTMLButtonElement>('[role="option"][aria-selected="false"]')!
  await act(async () => second.click())
  expect(options().querySelectorAll('[role="option"][aria-selected="true"]')).toHaveLength(2)
  expect(scope.textContent).toContain('+1')
  await act(async () => second.click())
  await act(async () => scope.click())
  await act(async () => switches()[1]!.click())
  await save()
  expect((await f.disk()).agentDerivedActions?.actions).toEqual([{ ...complete, allowedExecutorIds: ['codex'], skipDerivePage: true }])
  await act(async () => switches()[0]!.click())
  await save()
  expect((await f.disk()).agentDerivedActions?.actions).toEqual([{ ...complete, skipDerivePage: true }])
})

it('keeps a missing saved Executor in the searchable range until explicitly removed', async () => {
  const action = { id: 'review', label: 'Review', base: 'new-agent' as const, instruction: 'Review the work.', allowedExecutorIds: ['codex', 'old-custom'] }
  await act(async () => { await f.owner.update(current => ({ ...current, agentDerivedActions: { actions: [action] } })) })
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  await act(async () => row('review').click())
  const scope = pane().querySelector<HTMLButtonElement>('button[aria-label="Allowed Executors"]')!
  await act(async () => scope.click())
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Find allowed executors"]')!
  expect(search).toBeTruthy()
  await fill(search, 'old-custom')
  const missing = document.querySelector<HTMLButtonElement>('[role="option"][data-value="old-custom"]')!
  expect(missing.getAttribute('aria-selected')).toBe('true')
  expect(missing.textContent).toContain('Configuration unavailable')
  await act(async () => {
    missing.focus()
    missing.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
  })
  expect(document.querySelector('[role="option"][data-value="old-custom"]')).toBeNull()
  expect(document.activeElement).toBe(search)
  await act(async () => scope.click())
  await save()
  expect((await f.disk()).agentDerivedActions?.actions).toEqual([{ ...action, allowedExecutorIds: ['codex'] }])
})

it('saves the chosen source count and previews the menus where the action is available', async () => {
  const original = { id: 'review', label: 'Review', base: 'new-agent' as const, instruction: 'Read the selected work.' }
  await act(async () => { await f.owner.update(current => ({ ...current, agentDerivedActions: { actions: [original] } })) })
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  await act(async () => row('review').click())
  const sourceCount = (value: string) => pane().querySelector<HTMLInputElement>(`.derived-actions__scope-choices input[value="${value}"]`)!
  const preview = (name: string) => pane().querySelector(`.derive-panel[aria-label="${name}"]`)
  const multiActions = () => [...preview('Multiple Agent menu preview')!.querySelectorAll('.derive-panel__actions [data-derive-trigger]')].map(item => item.textContent)
  expect(sourceCount('single').checked).toBe(true)
  expect(preview('Single Agent menu preview')?.textContent).toContain('Review…')
  expect(preview('Multiple Agent menu preview')).toBeNull()
  await act(async () => sourceCount('multiple').click())
  expect(preview('Single Agent menu preview')).toBeNull()
  expect(multiActions()).toEqual(['找出可合并或收尾的任务', '分析问题原因，给出改进建议', '把可复用的做法写成草稿', 'Review'])
  expect(preview('Multiple Agent menu preview')?.querySelector('.derive-panel__instruction')?.textContent).toBe(original.instruction)
  await save()
  expect((await f.disk()).agentDerivedActions?.actions).toEqual([{ ...original, sourceCount: 'multiple' }])
  await act(async () => sourceCount('both').click())
  expect(preview('Single Agent menu preview')?.textContent).toContain('Review…')
  expect(multiActions().at(-1)).toBe('Review')
  await save()
  expect((await f.disk()).agentDerivedActions?.actions).toEqual([{ ...original, sourceCount: 'both' }])
  await act(async () => pane().querySelector<HTMLInputElement>('[data-derived-editor="review"] input[value="fork"]')!.click())
  expect(sourceCount('multiple')).toBeNull()
  await save()
  expect((await f.disk()).agentDerivedActions?.actions).toEqual([{ ...original, base: 'fork' }])
})

it('keeps an unsaved hidden choice on its edited baseline, so a concurrent visibility change conflicts instead of being overwritten', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  await act(async () => row('pass-on-experience').click())
  await act(async () => pane().querySelector<HTMLInputElement>('[data-derived-editor="pass-on-experience"] input[type="checkbox"]')!.click())
  // The CLI hides another official action while this page holds its own unsaved choice.
  await act(async () => { await f.owner.update(current => ({ ...current, agentDerivedActions: { hidden: ['fork'] } })) })
  await save()
  expect(pane().querySelector('.settings-pane-actions [role="alert"]')?.textContent).toContain('changed since you started editing')
  // The other writer's change is kept, and the person's draft is still there to retry.
  expect((await f.disk()).agentDerivedActions).toEqual({ hidden: ['fork'] })
  expect(pane().querySelector<HTMLInputElement>('[data-derived-editor="pass-on-experience"] input[type="checkbox"]')!.checked).toBe(false)
})

it('adopts a committed visibility change while this page has no unsaved choice', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  await act(async () => row('fork').click())
  await act(async () => { await f.owner.update(current => ({ ...current, agentDerivedActions: { hidden: ['fork'] } })) })
  expect(pane().querySelector<HTMLInputElement>('[data-derived-editor="fork"] input[type="checkbox"]')!.checked).toBe(false)
  expect(pane().querySelector('.settings-pane-actions [role="status"]')?.textContent).toBe('All changes saved')
})
