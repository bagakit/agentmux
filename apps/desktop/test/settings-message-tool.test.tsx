// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { settingsNavGroups } from '../src/renderer/src/components/settings/settings-modules'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM, composerConfig } from './helpers/composer-dom-fixture'
import { COMPOSER_KEYBOARD_BINDINGS } from '@agentmux/client-ui/composer-keyboard'

const dom = composerDOM()
beforeEach(() => useAppStore.setState({ config: { ...composerConfig,
  composerShortcuts: [{ id: 'original', keyword: 'review', label: 'Review changes', body: 'Review the changes.' }]
} }))
async function fill(selector: string, value: string) {
  const node = dom.container.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!
  expect(node).not.toBeNull()
  await act(async () => {
    Object.getOwnPropertyDescriptor(node.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(node, value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('the mounted local and global manuals expose the same actual Message Tool gestures without a second config editor', async () => {
  const save = vi.spyOn(api.config, 'save')
  await dom.render(<SettingsPanel initialSection="message-tool" onClose={() => {}} />)
  const local = dom.container.querySelector('[data-message-tool-settings]')!
  const ids = COMPOSER_KEYBOARD_BINDINGS.map(binding => binding.id)
  expect(ids.length).toBeGreaterThan(0)
  expect([...local.querySelectorAll<HTMLElement>('[data-binding-id]')].map(row => row.dataset.bindingId)).toEqual(ids)
  expect(local.querySelector('[data-shortcut-group="terminal"]')).toBeNull()
  const direct = COMPOSER_KEYBOARD_BINDINGS.find(binding => binding.id === 'message-tool.send-immediately')!
  expect(local.querySelector('[data-binding-id="message-tool.send-immediately"]')?.textContent).toContain(direct.description)
  await dom.click('[data-settings-target="keyboard-shortcuts"]')
  const global = dom.container.querySelector('[data-settings-pane="keyboard-shortcuts"]')!
  expect([...global.querySelectorAll<HTMLElement>('[data-shortcut-group="message-tool"] [data-binding-id]')].map(row => row.dataset.bindingId)).toEqual(ids)
  expect(global.querySelector('[data-settings-save-bar]')).toBeNull()
  expect(save).not.toHaveBeenCalled()
})

it('separates Messages from Automation across the real catalog, Overview, navigation and search', async () => {
  const groups = settingsNavGroups('')
  const messages = groups.find(group => group.id === 'messages')!
  expect(messages.title).toBe('Messages')
  expect(messages.items.map(item => item.title)).toEqual(['User Input', 'Conversation', 'Prompts'])
  expect(messages.items.map(item => item.id)).toEqual(['message-tool', 'inapp-conversation', 'prompts'])
  expect(messages.domain).toBe('User Interface')
  expect(groups.find(group => group.id === 'agents')?.items.find(item => item.id === 'a2a'))
    .toMatchObject({ title: 'A2A', branch: 'Communication' })
  const automation = groups.find(group => group.id === 'toolkit')!.items.filter(item => 'branch' in item && item.branch === 'Automation')
  expect(automation.map(item => item.title)).toEqual(['Schedules', 'Hooks', 'Follow-ups', 'Continuous Progress', 'Continuation', 'Check-in'])
  const automationIds = ['automation', 'automation-hooks', 'automation-matters', 'automation-progress', 'automation-continuation', 'automation-check-in']
  expect(automation.map(item => item.id)).toEqual(automationIds)
  expect(groups.filter(group => group.id !== 'messages').flatMap(group => group.items).some(item => item.id === 'prompts')).toBe(false)
  expect(groups.find(group => group.id === 'preferences')!.items.some(item => item.id === 'notifications')).toBe(true)
  const save = vi.spyOn(api.config, 'save')
  await dom.render(<SettingsPanel onClose={() => {}} />)
  expect(dom.container.querySelectorAll('[data-settings-section="message-tool"]')).toHaveLength(1)
  expect([...dom.container.querySelectorAll<HTMLElement>('[aria-labelledby="settings-overview-toolkit"] [data-settings-section^="automation"]')].map(item => item.dataset.settingsSection)).toEqual(automationIds)
  await dom.click('[data-settings-section="message-tool"]')
  expect(dom.container.querySelector('.settings-content__header h2')?.textContent).toBe('User Input')
  expect(dom.container.querySelectorAll('[data-message-tool-settings]')).toHaveLength(1)
  await fill('[aria-label="Search settings"]', 'Automation')
  for (const id of automationIds) expect(dom.container.querySelector(`[data-settings-target="${id}"]`)).not.toBeNull()
  for (const query of ['user input', '立即发送', 'initial layout']) {
    await fill('[aria-label="Search settings"]', query)
    expect(dom.container.querySelector('[data-settings-target="message-tool"]')).not.toBeNull()
    await dom.click('[data-settings-target="message-tool"]')
    expect(dom.container.querySelector('.settings-content__header h2')?.textContent).toBe('User Input')
    expect(dom.container.querySelector('[data-message-tool-settings] [aria-label="Mailbox"]')).toBeNull()
  }
  expect(save).not.toHaveBeenCalled()
})

it('moves the sole layout editor out of General and preserves the same dirty Prompt and layout nodes across navigation', async () => {
  const save = vi.spyOn(api.config, 'save')
  await dom.render(<SettingsPanel initialSection="prompts" onClose={() => {}} />)
  await dom.click('[data-prompt-id="original"]')
  await fill('[data-prompt-editor] textarea', 'Unsaved original instruction 中文')
  const prompt = dom.container.querySelector<HTMLTextAreaElement>('[data-prompt-editor] textarea')!
  await act(async () => { prompt.focus(); prompt.setSelectionRange(3, 9) })
  await dom.click('[data-settings-target="message-tool"]')
  const layout = dom.container.querySelector<HTMLInputElement>('[data-message-tool-settings] input[value="two-line"]')!
  await act(async () => layout.click())
  expect(layout.checked).toBe(true)
  await dom.click('[data-settings-target="general"]')
  expect(dom.container.querySelector('[data-settings-pane="general"] input[type="radio"]')).toBeNull()
  await dom.click('[data-settings-target="prompts"]')
  expect(dom.container.querySelector('[data-prompt-editor] textarea')).toBe(prompt)
  expect(prompt.value).toBe('Unsaved original instruction 中文')
  expect([prompt.selectionStart, prompt.selectionEnd]).toEqual([3, 9])
  await dom.click('[data-settings-target="message-tool"]')
  expect(dom.container.querySelector('[data-message-tool-settings] input[value="two-line"]')).toBe(layout)
  expect(layout.checked).toBe(true)
  expect(save).not.toHaveBeenCalled()
})

it('keeps the captured layout baseline while merging current unrelated configuration and retains a failed choice', async () => {
  const save = vi.spyOn(api.config, 'save').mockRejectedValue(new Error('Concurrent edit; keep this choice.'))
  await dom.render(<SettingsPanel initialSection="message-tool" onClose={() => {}} />)
  await dom.click('[data-message-tool-settings] input[value="two-line"]')
  const edited = { ...useAppStore.getState().config!, copyPathsAsAbsolute: true }
  await act(async () => useAppStore.getState().setConfig(edited))
  await dom.click('[data-message-tool-settings] [data-settings-save-bar] button')
  expect(save).toHaveBeenCalledExactlyOnceWith({ ...edited, messageToolInitialLayout: 'two-line' }, { ...edited, messageToolInitialLayout: 'one-line' })
  expect(dom.container.querySelector<HTMLInputElement>('[data-message-tool-settings] input[value="two-line"]')!.checked).toBe(true)
  expect(dom.container.textContent).toContain('Concurrent edit; keep this choice.')
  expect(dom.container.querySelector<HTMLButtonElement>('[data-message-tool-settings] [data-settings-save-bar] button')!.disabled).toBe(false)
})
