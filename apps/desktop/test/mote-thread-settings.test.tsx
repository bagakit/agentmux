// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { settingsNavGroups, visibleSettingsSections } from '../src/renderer/src/components/settings/settings-modules'
import { api } from '../src/renderer/src/lib/api'
import * as floating from '../src/renderer/src/lib/pmo-teams-topic-floating'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

vi.mock('../src/renderer/src/components/settings/ToolkitScriptEditor', () => ({ default: () => <textarea /> }))

const dom = composerDOM()
const original = composerSession('original-mote-thread-project')

beforeEach(() => {
  useAppStore.setState({ config: composerConfig, loading: false, sessions: [original], agentComposerDrafts: { [original.id]: 'Original project draft' },
    detectExecutors: vi.fn(async () => {}), checkHost: vi.fn(async () => {}) })
})

it('opens the four Threads paths from the actual Mote settings navigation and links to its original workface', async () => {
  const open = vi.spyOn(floating, 'requestPmoTeamsTopicFloatingOpen').mockImplementation(() => {})
  const save = vi.spyOn(api.config, 'save')
  const close = vi.fn()
  await dom.render(<SettingsPanel onClose={close} />)
  expect(settingsNavGroups('').find(group => group.id === 'mote')?.items.map(item => item.title)).toEqual(['Motes', 'Threads', 'Promotion', 'Subscriptions'])
  const navigation = dom.container.querySelector<HTMLButtonElement>('nav[aria-label="Settings sections"] [data-settings-target="mote-threads"]')
  expect(navigation).not.toBeNull()
  await act(async () => navigation!.click())
  const pane = dom.container.querySelector<HTMLElement>('[data-settings-pane="mote-threads"]:not([hidden])')
  expect(pane).not.toBeNull()
  expect([...pane!.querySelectorAll('.mote-thread-settings__kind h3')].map(node => node.textContent)).toEqual(['Internal', 'Club', 'External', 'Handson'])
  expect(pane!.querySelector('[data-settings-field="mote-thread-internal"]')?.textContent).toContain('Main is the default conversation')
  expect(pane!.querySelector('[data-settings-field="mote-thread-club"]')?.textContent).toContain('Mote group chat')
  expect([...pane!.querySelectorAll('[data-settings-field="mote-thread-external"] li')].map(node => node.textContent)).toEqual(['Private chats', 'Group chats'])
  expect(pane!.querySelector('[data-settings-field="mote-thread-handson"]')?.textContent).toContain('the Project and the Mote Thread open the same Session')
  expect(pane!.querySelector('[aria-label="Allow promotion"]')).toBeNull()
  const workface = pane!.querySelector<HTMLButtonElement>('[data-settings-field="mote-thread-workface"] button')
  expect(workface?.textContent).toBe('Open Motes')
  await act(async () => workface!.click())
  for (const [section, threadDestination] of [['internal', 'main-settings'], ['club', 'group'], ['external', 'private'], ['handson', 'handson']] as const) {
    const action = pane!.querySelector<HTMLButtonElement>(`[data-settings-field="mote-thread-${section}"] button`)!
    await act(async () => action.click())
    expect(open).toHaveBeenLastCalledWith({ threadDestination })
  }
  expect(close).toHaveBeenCalledTimes(5)
  expect(open).toHaveBeenCalledTimes(5)
  expect(save).not.toHaveBeenCalled()
  expect(useAppStore.getState().sessions).toEqual([original])
  expect(useAppStore.getState().agentComposerDrafts[original.id]).toBe('Original project draft')
})

it('finds each Thread type through its original settings search target without routing Handson through Promotion', () => {
  for (const query of ['分身', '群内会话', '私聊', 'Handson']) {
    const modules = visibleSettingsSections(query)
    expect(modules.map(item => item.id)).toContain('mote-threads')
    expect(modules.map(item => item.id)).not.toContain('mote-promotion')
  }
})
