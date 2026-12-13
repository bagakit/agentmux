// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { promptLibrary, promptReference } from '@agentmux/core/prompt-library'
import { promptReactionDefinitions } from '@agentmux/core/prompt-reaction'
import { composerCommandCandidates, nestedPromptCandidates } from '@agentmux/client-ui/composer-command-candidates'
import { expandComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { createGoalsCommonActionResolver } from '../src/renderer/src/lib/goals-common-actions'
import { ConfigStore } from '../src/main/config-store'
import { configOwnerFixture } from './helpers/config-owner-fixture'
import { composerDOM } from './helpers/composer-dom-fixture'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const dom = composerDOM()
const parent = { id: 'parent', label: 'Plan', keyword: 'plan', body: 'Before', reactionIcon: 'check' as const }
const child = { id: 'a/:% 中', label: 'Review', keyword: 'review', body: 'Original' }
const other = { id: 'other', label: 'Other', keyword: 'other', body: 'Only here', providerId: 'codex' }
const link = '{{amux:prompt:a%2F%3A%25%20%E4%B8%AD}}'
const mount = () => dom.render(<SettingsPanel initialSection="prompts" onClose={() => {}} />)
let f: Awaited<ReturnType<typeof configOwnerFixture>>
beforeEach(async () => {
  f = await configOwnerFixture({ composerShortcuts: [parent, child, other] })
  f.owner.subscribe(config => useAppStore.setState({ config }))
  useAppStore.setState({ config: f.owner.current, providerCatalog: [] })
  vi.spyOn(api.config, 'save').mockImplementation((next, expected) => f.owner.edit(expected!, next))
})
const body = () => dom.container.querySelector<HTMLTextAreaElement>('[data-prompt-editor] textarea')!
const options = () => [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Prompt commands"] [role="option"]')]
async function type(value: string, at = value.length) {
  await act(async () => {
    const field = body()
    field.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
    field.setSelectionRange(at, at)
    field.dispatchEvent(new InputEvent('input', { bubbles: true }))
  })
}
async function save() {
  await dom.click('[data-settings-save-bar] button')
  await act(async () => { await vi.mocked(api.config.save).mock.results.at(-1)!.value })
}

it('chooses from the retained editor, persists ID only and expands current saved text after rename and keyword reuse', async () => {
  await mount()
  const original = body()
  await type('Before /re after', 10)
  expect(options().map(item => item.textContent)).toEqual([expect.stringContaining('Review')])
  await act(async () => options()[0]!.click())
  expect(body()).toBe(original)
  expect(body().value).toBe('Before ⟦Review⟧ after')
  expect(body().selectionStart).toBe('Before ⟦Review⟧ '.length)
  expect(api.config.save).not.toHaveBeenCalled()
  expect(dom.draft()).toBe('Keep my draft')
  await type(body().value + ' /review')
  await save()
  const authored = 'Before ' + link + ' after /review'
  expect((await f.disk()).composerShortcuts![0]!.body).toBe(authored)
  await act(async () => {
    await f.owner.update(current => ({ ...current, composerShortcuts: [
      current.composerShortcuts![0]!, { ...child, label: 'Inspect', keyword: 'inspect', body: '  New\ntext ' },
      { ...child, id: 'decoy', body: 'Wrong target' }
    ] }))
  })
  expect(body().value).toBe('Before ⟦Inspect⟧ after /review')
  const saved = await new ConfigStore(f.store.filePath).get()
  const prompts = saved.composerShortcuts!
  expect(prompts[0]!.body).toBe(authored)
  const commands = composerCommandCandidates(prompts, 'codex', [])
  const expanded = 'Before   New\ntext  after /review'
  expect(expandComposerInput(commands.commands[0]!.insertText!).text).toBe(expanded)
  expect(commands.shortcuts[0]!.body).toBe(expanded)
  expect(promptReactionDefinitions(prompts)[0]!.body).toBe(expanded)
  expect(createGoalsCommonActionResolver(saved, null)({ kind: 'prompt', id: 'parent' }).body).toBe(expanded)
})

it('honors the saved prefix, keyword Tab, Escape and IME, and excludes self, ancestors and incompatible scopes', async () => {
  await f.owner.update(current => ({ ...current, messageToolCompletion: { command: '!', skill: '$', reference: '@', keywords: true } }))
  await mount()
  await type('/')
  expect(options()).toHaveLength(0)
  await type('!')
  expect(options()).toHaveLength(1)
  await dom.press('Escape', {}, body())
  expect(options()).toHaveLength(0)
  await type('review')
  await dom.press('Tab', { isComposing: true }, body())
  expect(body().value).toBe('review')
  expect((await dom.press('Tab', {}, body())).defaultPrevented).toBe(true)
  expect(body().value).toBe('⟦Review⟧ ')
  await save()
  await dom.click('[data-prompt-id="' + child.id + '"]')
  await type('!')
  expect(options()).toHaveLength(0)
  await dom.click('[data-prompt-id="parent"]')
  expect(body().value).toBe('⟦Review⟧ ')
})

it('rejects dangling, cyclic and cross-provider edits at the original commit owner, then allows repair', async () => {
  const nested = { ...parent, body: link }
  await f.owner.update(current => ({ ...current, composerShortcuts: [nested, child] }))
  const before = await f.bytes()
  for (const [target, reason] of [[[], /Missing prompt/], [[{ ...child, body: promptReference(parent.id) }], /Circular/],
    [[{ ...child, providerId: 'codex' }], /only available/]] as const) {
    await expect(f.owner.update(current => ({ ...current, composerShortcuts: [nested, ...target] }))).rejects.toThrow(reason)
    expect(await f.bytes()).toBe(before)
  }
  await f.owner.update(current => ({ ...current, composerShortcuts: [parent] }))
  expect((await f.disk()).composerShortcuts).toEqual([parent])
})

it('resolves ordered repetitions without recursive descent, isolates exponential expansion and keeps native commands literal', () => {
  const chain = Array.from({ length: 12000 }, (_, i) => ({ ...parent, id: String(i), body: i ? promptReference(String(i - 1)) : 'x' }))
  const doubled = Array.from({ length: 40 }, (_, i) => ({ ...parent, id: 'd' + i, body: i ? promptReference('d' + (i - 1)).repeat(2) : 'x' }))
  const links = promptLibrary([...chain, ...doubled, child, { ...parent, body: link + '\n' + promptReference('11999') + link }])
  expect(links.resolved.get('parent')!.body).toBe('Original\nxOriginal')
  expect(links.problems.get('d27')).toMatch(/exceeds/)
  expect(links.resolved.has('d39')).toBe(false)
  expect(nestedPromptCandidates([parent, other, child], other, [{ text: '/review', description: 'native' }]).commands.map(item => item.insertText))
    .toEqual([promptReference('parent'), link, '/review'])
})

it('keeps two equal display labels distinct and restores the removed identity on native Undo', async () => {
  const same = { ...child, id: 'same', keyword: 'second', body: 'Second' }
  const original = { ...parent, body: link + ' ' + promptReference(same.id) }
  await f.owner.update(current => ({ ...current, composerShortcuts: [original, child, same] }))
  await mount()
  expect(body().value).toBe('⟦Review⟧ ⟦Review⟧')
  await type(' ⟦Review⟧', 0)
  await save()
  expect((await f.disk()).composerShortcuts![0]!.body).toBe(' ' + promptReference(same.id))
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(body(), '⟦Review⟧ ⟦Review⟧')
    body().setSelectionRange(0, 8)
    body().dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'historyUndo' }))
  })
  await save()
  expect((await f.disk()).composerShortcuts![0]!.body).toBe(original.body)
})

it('inserts at the selection from Commands even when both typing shortcuts are disabled', async () => {
  await f.owner.update(current => ({ ...current, messageToolCompletion: { command: null, skill: '$', reference: '@', keywords: false } }))
  await mount()
  await type('Intro /review next', 13)
  expect(options()).toHaveLength(0)
  await act(async () => body().setSelectionRange(6, 13))
  await dom.click('[data-prompt-editor] [aria-label="Choose a command"]')
  const option = [...document.querySelectorAll<HTMLButtonElement>('button[data-choice]')].find(item => item.textContent?.includes('Review'))
  expect(option).toBeDefined()
  await act(async () => option!.click())
  expect(body().value).toBe('Intro ⟦Review⟧ next')
  await save()
  expect((await f.disk()).composerShortcuts![0]!.body).toBe('Intro ' + link + ' next')
})
