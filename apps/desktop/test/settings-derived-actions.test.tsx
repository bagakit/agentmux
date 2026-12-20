// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { getAmuxProtocolTemplate } from '@agentmux/core/amux-protocol'
import { AGENT_MATERIAL_PRESETS, AGENT_TASK_PRESETS } from '@agentmux/core/agent-derived-actions'
import { agentTaskPresetPrompt } from '../src/renderer/src/lib/agent-task-presets'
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

it('Focus presets expose original task instructions and save only the chosen multiple-source copy', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  for (const { id, label } of AGENT_TASK_PRESETS) {
    const item = row(`preset:${id}`)
    expect(item?.textContent).toContain(label)
    await act(async () => item.click())
    expect(pane().querySelector('.derived-actions__preset-text')?.textContent).toBe(agentTaskPresetPrompt(id, 'new-agent'))
    expect(pane().querySelector('[data-derived-editor] input')).toBeNull()
  }
  await act(async () => button('Mote').click())
  const instruction = agentTaskPresetPrompt('learn', 'mote')
  expect(pane().querySelector('.derived-actions__preset-text')?.textContent).toBe(instruction)
  await act(async () => button('Customize a copy').click())
  expect((await f.disk()).agentDerivedActions).toBeUndefined()
  expect(pane().querySelector<HTMLInputElement>('input[value="multiple"]')?.checked).toBe(true)
  await fill(pane().querySelector<HTMLInputElement>('.derived-actions__name input')!, 'My review')
  await save()
  expect((await f.disk()).agentDerivedActions).toEqual({ actions: [
    { id: expect.any(String), label: 'My review', instruction, base: 'new-agent', sourceCount: 'multiple' }
  ] })
  await act(async () => row('preset:learn').click())
  expect(pane().querySelector('.derived-actions__preset-text')?.textContent).toBe(agentTaskPresetPrompt('learn', 'new-agent'))
})

const selectionStates = () => [...pane().querySelectorAll<HTMLElement>('[aria-label="Example selections"] [data-eligible]')]
  .map(item => [item.textContent?.replace(/^–/, ''), item.dataset.eligible])
const input = (label: string) => pane().querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
const citations = () => pane().querySelector<HTMLInputElement>('.derive-inputs__citations input')!

it('copies an excerpt preset with its original instruction, distinguishes same-author versions and validates before saving', async () => {
  const open = vi.spyOn(api.spatial, 'openAgent').mockRejectedValue(new Error('Unexpected creation'))
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  for (const preset of AGENT_MATERIAL_PRESETS) {
    await act(async () => row(`material:${preset.id}`).click())
    expect(pane().querySelector('.derived-actions__preset-text')?.textContent).toBe(getAmuxProtocolTemplate('focus-task', preset.id))
    expect(pane().querySelector('[data-derived-editor] input')).toBeNull()
  }
  await act(async () => row('material:compare-versions').click())
  const examples = [['1 item · 1 Agent', 'false'], ['2 items · 1 Agent', 'true'], ['2 items · 2 Agents', 'false']]
  expect(selectionStates()).toEqual(examples)
  await act(async () => button('Customize a copy').click())
  expect(selectionStates()).toEqual(examples)
  expect(citations().checked).toBe(true)
  expect(pane().querySelector('button[aria-label="Default Executor"]')).toBeNull()
  expect(pane().querySelector('fieldset.derived-actions__agent')?.textContent).toContain('existing Agent')
  expect(pane().querySelector('[aria-label="Single Agent menu preview"]')).toBeNull()
  await fill(input('Maximum items'), '1')
  expect(button('Save actions').disabled).toBe(true)
  expect(pane().querySelector('.settings-inline-error')?.textContent).toBeTruthy()
  expect((await f.disk()).agentDerivedActions).toBeUndefined()
  await fill(input('Maximum items'), '3')
  await dom.click('[data-derived-editor] input[value="multiple"]')
  expect(selectionStates().map(([, available]) => available)).toEqual(['false', 'false', 'true'])
  await dom.click('[data-derived-editor] input[value="fork"]')
  expect(pane().querySelector('.derive-inputs')).toBeNull()
  await dom.click('[data-derived-editor] input[value="new-agent"]')
  expect(input('Maximum items').value).toBe('3')
  expect(citations().checked).toBe(true)
  await save()
  expect((await f.disk()).agentDerivedActions?.actions).toEqual([{
    id: expect.any(String), label: 'Compare versions · Copy', base: 'new-agent', sourceCount: 'multiple',
    instruction: getAmuxProtocolTemplate('focus-task', 'compare-versions'),
    inputConditions: { scope: 'excerpts', minItems: 2, maxItems: 3, citations: true }
  }])
  await act(async () => row('material:compare-versions').click())
  expect(selectionStates()).toEqual(examples)
  expect(open).not.toHaveBeenCalled()
})

it('saves Browser support explicitly and preserves it across input choices', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  await act(async () => button('Review this work').click())
  const browser = () => pane().querySelector<HTMLInputElement>('.derive-inputs__browser input')!
  expect(browser().checked).toBe(false)
  await act(async () => browser().click())
  await dom.click('[data-derived-editor] input[value="excerpts"]')
  expect(browser().checked).toBe(true)
  await save()
  expect((await f.disk()).agentDerivedActions!.actions![0]!.inputConditions).toEqual({ scope: 'excerpts', browser: true })
})

it('edits mixed inputs, removes inactive citations and clears the range without overwriting the legacy shape', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  await act(async () => button('Review this work').click())
  await dom.click('[data-derived-editor] input[value="excerpts"]')
  await act(async () => citations().click())
  await fill(input('Minimum items'), '3')
  await dom.click('[data-derived-editor] input[value="mixed"]')
  expect(citations()).toBeNull()
  expect(selectionStates().map(([, available]) => available)).toEqual(['false', 'true', 'false'])
  await dom.click('[data-derived-editor] input[value="excerpts"]')
  expect(citations().checked).toBe(true)
  await dom.click('[data-derived-editor] input[value="references"]')
  await dom.click('[data-derived-editor] input[value="excerpts"]')
  expect(citations().checked).toBe(true)
  await dom.click('[data-derived-editor] input[value="mixed"]')
  await save()
  const { inputConditions, ...original } = (await f.disk()).agentDerivedActions!.actions![0]!
  expect(inputConditions).toEqual({ scope: 'mixed', minItems: 3 })
  await openMatrix()
  const row = matrixRow('custom:review-this-work')
  expect(row.cells[0]!.textContent).toContain('3+ items')
  expect(row.cells[1]!.textContent).toMatch(/With excerpts.*Existing Agent.*Send task/)
  expect(row.cells[1]!.textContent).not.toContain('New Agent')
  expect(row.cells[2]!.textContent).toContain('Not supported')
  await backToActions()
  await fill(input('Minimum items'), '')
  await dom.click('[data-derived-editor] input[value="references"]')
  expect(pane().querySelector('[aria-label="Single Agent menu preview"]')).toBeTruthy()
  await save()
  expect((await f.disk()).agentDerivedActions?.actions).toEqual([original])
})

it('previews the actual menu for a minimum of three references and refuses impossible single-Agent limits', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  await act(async () => button('Review this work').click())
  await fill(input('Minimum items'), '3')
  expect(button('Save actions').disabled).toBe(true)
  expect(pane().querySelector('.settings-inline-error')?.textContent).toContain('only one conversation reference')
  await dom.click('[data-derived-editor] input[value="both"]')
  expect(button('Save actions').disabled).toBe(false)
  expect(selectionStates()).toEqual([['1 item · 1 Agent', 'false'], ['3 items · 3 Agents', 'true']])
  expect(pane().querySelector('[aria-label="Single Agent menu preview"]')).toBeNull()
  expect(pane().querySelector('[aria-label="Multiple Agent menu preview"] [data-derive-previewing]')?.textContent).toContain('Review this work')
  await save()
  expect((await f.disk()).agentDerivedActions?.actions?.[0]).toMatchObject({ sourceCount: 'both', inputConditions: { scope: 'references', minItems: 3 } })
})

it('lists the official actions read only and saves a hidden one without touching other settings', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  expect([...pane().querySelectorAll<HTMLElement>('[data-derived-action-id]')].map(item => item.dataset.derivedActionId)).toEqual(['take-over', 'fork', 'pass-on-experience', 'preset:organize', 'preset:analyze', 'preset:learn',
    'material:reply-summary', 'material:compare-versions', 'material:cross-review'])
  const count = () => pane().querySelector('.settings-resource-count')?.textContent
  expect(count()).toBe('9 actions')
  await act(async () => row('pass-on-experience').click())
  expect(pane().querySelector('[data-derived-editor="pass-on-experience"] textarea')).toBeNull()
  const before = await f.disk()
  await act(async () => pane().querySelector<HTMLInputElement>('[data-derived-editor="pass-on-experience"] input[type="checkbox"]')!.click())
  await save()
  const after = await f.disk()
  expect(after.agentDerivedActions).toEqual({ hidden: ['pass-on-experience'] })
  expect(count()).toBe('9 actions')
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

const matrixRow = (key: string) => pane().querySelector<HTMLTableRowElement>(`[data-derive-definition="${key}"]`)!
async function openMatrix() {
  await act(async () => button('Support matrix').click())
  expect(pane().querySelector('table[aria-label="Support matrix"]')).toBeTruthy()
}
async function backToActions() {
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[aria-label="Back to Derived actions"]')!.click())
  expect(document.activeElement).toBe(button('Support matrix'))
}

it('compares the complete catalog and separates hidden, changed and default handoff choices without dispatching', async () => {
  const open = vi.spyOn(api.spatial, 'openAgent').mockRejectedValue(new Error('Unexpected creation'))
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  expect(pane().querySelectorAll('[aria-label="Default handoff choices"] input')).toHaveLength(2)
  await act(async () => pane().querySelector<HTMLInputElement>('[aria-label="Default handoff choices"] input')!.click())
  await act(async () => row('fork').click())
  await act(async () => pane().querySelector<HTMLInputElement>('[data-derived-editor="fork"] input[type="checkbox"]')!.click())
  await openMatrix()
  expect([...pane().querySelectorAll<HTMLElement>('[data-derive-definition]')].map(tr => tr.dataset.deriveDefinition)).toEqual([
    'built-in:take-over', 'built-in:fork', 'built-in:pass-on-experience', 'preset:organize', 'preset:analyze', 'preset:learn',
    'material:reply-summary', 'material:compare-versions', 'material:cross-review'
  ])
  expect(matrixRow('material:compare-versions').cells[1]!.textContent).toMatch(/Existing Agent.*Send task/)
  expect(matrixRow('material:compare-versions').cells[2]!.textContent).toContain('Not supported')
  expect(matrixRow('material:cross-review').cells[1]!.textContent).toContain('Not supported')
  expect(matrixRow('material:cross-review').cells[2]!.textContent).toMatch(/Existing Agent.*Send task/)
  expect(matrixRow('material:reply-summary').textContent).not.toMatch(/Mote|New Agent|Launcher/)
  const takeover = matrixRow('built-in:take-over')
  expect(takeover.cells[0]!.textContent).toContain('Transfer Automation (default)')
  expect(takeover.cells[0]!.textContent).toContain('Close original session after handoff')
  expect(takeover.cells[0]!.textContent).toContain('Unsaved')
  expect(takeover.cells[1]!.textContent).toMatch(/New Agent.*Choose an Executor.*Existing Agent.*Confirm handoff/)
  expect(takeover.cells[1]!.textContent).not.toContain('Mote')
  expect(takeover.cells[2]!.textContent).toContain('Not supported')
  const fork = matrixRow('built-in:fork')
  expect(fork.cells[0]!.textContent).toMatch(/Hidden.*Unsaved/)
  expect(fork.cells[1]!.textContent).toMatch(/Native fork.*original Provider/)
  const learning = matrixRow('built-in:pass-on-experience')
  expect(learning.cells[1]!.textContent).toMatch(/Mote or Topic.*Review the proposal/)
  expect(learning.cells[0]!.textContent).not.toMatch(/Unsaved|Hidden|handoff/)
  for (const id of ['organize', 'analyze', 'learn']) {
    for (const i of [1, 2]) expect(matrixRow(`preset:${id}`).cells[i]!.textContent).toMatch(/New Agent.*Confirm in Launcher.*Existing Agent or Mote Main.*Send task/)
  }
  await backToActions()
  await act(async () => row('take-over').click())
  expect(pane().querySelector('[aria-label="Single Agent menu preview"]')?.textContent).not.toContain('Fork current conversation')
  expect((await f.disk()).agentDerivedActions).toBeUndefined()
  expect(open).not.toHaveBeenCalled()
})

it('recomputes the draft routes independently of a preset with the same id and retains the original saved action', async () => {
  const action = { id: 'learn', label: 'My review', base: 'new-agent' as const, instruction: 'Review the work.', executorId: 'codex' }
  await f.owner.update(current => ({ ...current, agentDerivedActions: { actions: [action] } }))
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  await act(async () => row('learn').click())
  await act(async () => pane().querySelector<HTMLInputElement>('.derived-actions__scope-choices input[value="both"]')!.click())
  await openMatrix()
  const contextOnly = 'Confirm in Launcher when only context is available.'
  const manual = matrixRow('custom:learn').cells[1]!.querySelector('.derive-matrix__route')!
  expect(manual.textContent).toContain('Choose an Executor')
  expect(manual.textContent).toContain(contextOnly)
  await backToActions()
  await act(async () => pane().querySelectorAll<HTMLInputElement>('fieldset.derived-actions__agent input[role="switch"]')[1]!.click())
  const preview = (count: string) => pane().querySelector(`[aria-label="${count} Agent menu preview"] [data-derive-previewing]`)!
  expect(preview('Single').querySelector('[data-derive-trigger] > span')?.textContent).toBe('My review')
  expect(preview('Single').querySelector('small')?.textContent).toBe('Run if ready')
  expect(preview('Multiple').textContent).toBe('My review')
  await openMatrix()
  const draft = matrixRow('custom:learn')
  expect(draft.cells[0]!.textContent).toMatch(/My review.*Unsaved/)
  expect(draft.cells[1]!.textContent).toMatch(/New Agent.*default Executor.*confirmed.*Existing Agent or Mote Main.*Send task/)
  const conditional = [...pane().querySelectorAll('.derive-matrix__route')].filter(route => route.textContent?.includes(contextOnly))
  expect(conditional).toEqual([draft.cells[1]!.querySelector('.derive-matrix__route')])
  expect(draft.cells[2]!.textContent).toMatch(/New Agent.*Confirm in Launcher/)
  expect(matrixRow('preset:learn').textContent).not.toMatch(/Unsaved|My review|default Executor/)
  await backToActions()
  await act(async () => pane().querySelector<HTMLInputElement>('[data-derived-editor] input[value="fork"]')!.click())
  expect(pane().querySelector('fieldset.derived-actions__agent')).toBeNull()
  expect(pane().querySelector('[aria-label="Multiple Agent menu preview"]')).toBeNull()
  await openMatrix()
  expect(matrixRow('custom:learn').cells[1]!.textContent).toMatch(/Native fork.*original Provider/)
  expect(matrixRow('custom:learn').textContent).not.toContain(contextOnly)
  expect(matrixRow('custom:learn').cells[2]!.textContent).toContain('Not supported')
  expect((await f.disk()).agentDerivedActions).toEqual({ actions: [action] })
})

it('keeps the matrix and editor usable with an unfinished action and an empty Executor range', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  await act(async () => button('Add action').click())
  await act(async () => pane().querySelector<HTMLInputElement>('fieldset.derived-actions__agent input[role="switch"]')!.click())
  await act(async () => pane().querySelector<HTMLInputElement>('.derived-actions__scope-choices input[value="multiple"]')!.click())
  await openMatrix()
  const draft = matrixRow('custom:action')
  expect(draft.cells[0]!.textContent).toMatch(/Untitled action.*Unsaved.*Check/)
  expect(draft.cells[0]!.textContent).toContain('one-line name')
  expect(draft.cells[1]!.textContent).toContain('Not supported')
  expect(draft.cells[2]!.textContent).toContain('Confirm in Launcher')
  await backToActions()
  expect(pane().querySelector('[aria-label="Allowed Executors"]')).toBeTruthy()
  expect(pane().querySelector<HTMLButtonElement>('.settings-pane-actions button')!.disabled).toBe(true)
  expect((await f.disk()).agentDerivedActions).toBeUndefined()
})

it('preserves all executor restrictions across a temporary switch to Fork', async () => {
  const action = { id: 'review', label: 'Review', base: 'new-agent' as const, instruction: 'Read the work.',
    sourceCount: 'both' as const, allowedExecutorIds: ['codex'], executorId: 'codex', skipDerivePage: true }
  await act(async () => { await f.owner.update(current => ({ ...current, agentDerivedActions: { actions: [action] } })) })
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  await act(async () => row('review').click())
  await dom.click('[data-derived-editor="review"] input[value="fork"]')
  await dom.click('[data-derived-editor="review"] input[value="new-agent"]')
  expect(button('Save actions').disabled).toBe(true)
  await fill(pane().querySelector('.derived-actions__name input')!, 'Review amended')
  await save()
  expect((await f.disk()).agentDerivedActions?.actions).toEqual([{ ...action, label: 'Review amended' }])
  await dom.click('[data-derived-editor="review"] input[value="fork"]')
  await save()
  const fork = { id: action.id, label: 'Review amended', base: 'fork', instruction: action.instruction }
  expect(vi.mocked(api.config.save).mock.calls.at(-1)?.[0].agentDerivedActions?.actions).toEqual([fork])
  expect((await f.disk()).agentDerivedActions?.actions).toEqual([fork])
})

it('applies the same action count limit to cloning an official action', async () => {
  const actions = Array.from({ length: 32 }, (_, n) => ({ id: 'test-' + n, label: 'Test ' + n, base: 'new-agent' as const, instruction: 'Read.' }))
  await act(async () => { await f.owner.update(current => ({ ...current, agentDerivedActions: { actions } })) })
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  expect(button('Add action').disabled).toBe(true)
  expect(button('Start your own from this').disabled).toBe(true)
})

it('hides impossible input routes while retaining a concrete explanation in the matrix', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="derived-actions" />)
  await act(async () => button('Review this work').click())
  await dom.click('[data-derived-editor] input[value="multiple"]')
  await fill(input('Minimum items'), '3')
  await fill(input('Maximum items'), '2')
  await openMatrix()
  const draft = matrixRow('custom:review-this-work')
  expect(draft.cells[0]!.textContent).toContain('Check')
  expect(draft.cells[2]!.textContent).toContain('Not supported')
  expect(draft.textContent).not.toContain('Confirm in Launcher')
})
