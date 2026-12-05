// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))

import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { larkSettingsModule } from '../src/renderer/src/components/settings/modules/lark'
import { humanLarkSettingsModule } from '../src/renderer/src/components/settings/modules/context'
import { createSettingsCatalog } from '../src/renderer/src/components/settings/settings-catalog'
import { settingsCatalog, settingsNavGroups } from '../src/renderer/src/components/settings/settings-modules'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const identities = ['Agent Connectors', 'Human Connectors']

function expectConnectorSections(root: ParentNode, first = 'Lark') {
  expect([...root.querySelectorAll('.settings-connector-heading')].map(node => node.textContent)).toEqual(identities)
  expect([...root.querySelectorAll('.settings-connector-heading [data-semantic-icon]')].map(node => node.getAttribute('data-semantic-icon')))
    .toEqual(['object.agent', 'object.human'])
  const key = first.toLowerCase()
  for (const [id, group] of [[key, 'Agent Connectors'], ['human-' + key, 'Human Connectors']] as const) {
    const row = root.querySelector<HTMLElement>(`[data-settings-target="${id}"]`)!
    expect(row.getAttribute('aria-label')).toBe(`${first} · ${group}`)
    expect(row.previousElementSibling?.textContent).toBe(group)
  }
}

it('keeps connector identity independent of the platform, the original conversation routes and both contexts', () => {
  const groups = settingsNavGroups('')
  const ids = (groupId: string) => groups.find(group => group.id === groupId)!.items.map(item => item.id)
  expect(ids('messages')).toEqual(['message-tool', 'inapp-conversation', 'a2a', 'prompts'])
  expect(ids('connectors')).toEqual(['lark', 'discord', 'telegram', 'slack', 'human-lark', 'human-slack'])
  expect(groups.find(item => item.id === 'human-context')?.icon).toBe('object.human-context')
  expect(ids('human-context')).toEqual(['profile', 'context-sources', 'context-sharing', 'context-access'])
  expect(settingsCatalog.visibleSections('共享').map(item => item.id)).toContain('context-sharing')
  expect(ids('mote-context')).toEqual(['context-subscriptions'])
  expect(settingsCatalog.channelEntries.map(entry => entry.section)).toEqual(['lark', 'discord', 'telegram', 'slack'])
  for (const domain of ['open.feishu.cn', 'open.larksuite.com']) {
    const application = { domain, appId: 'cli_example' }
    expect(settingsCatalog.channelPresentation(application, 'feishu')?.section).toBe('lark')
    expect(settingsCatalog.channelPresentation(application, 'human-lark')).toBeNull()
  }
  expect(settingsCatalog.visibleSections('Human Connectors').map(item => item.id)).toEqual(['human-lark', 'human-slack'])
  expect(settingsCatalog.visibleSections('Agent Connectors').map(item => item.id)).toEqual(['lark', 'discord', 'telegram', 'slack'])
})

it('does not register a human account as an Agent route even when it shares platform metadata', () => {
  const shared = { ...humanLarkSettingsModule, channel: larkSettingsModule.channel }
  const catalog = createSettingsCatalog([shared, larkSettingsModule])
  expect(catalog.channelEntries.map(entry => entry.section)).toEqual(['lark'])
  expect(catalog.channelPresentation({ domain: 'open.feishu.cn', appId: 'cli_example' })?.section).toBe('lark')
})

it('distinguishes personal accounts in Overview, sidebar and compact menu with local discovery only', async () => {
  const human = vi.spyOn(api.userContext, 'call').mockResolvedValue({ connectors: [] })
  const agent = vi.spyOn(api.connections, 'call')
  await dom.render(<SettingsPanel onClose={() => {}} />)
  expectConnectorSections(dom.container.querySelector('[data-settings-directory]')!)
  expectConnectorSections(dom.container.querySelector('nav[aria-label="Settings sections"]')!)
  const picker = dom.container.querySelector<HTMLButtonElement>('[aria-label="Settings section"]')!
  await act(async () => picker.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!
  expectConnectorSections(menu)
  expect(human).not.toHaveBeenCalled()
  await act(async () => menu.querySelector<HTMLButtonElement>('[data-settings-target="human-lark"]')!.click())
  expect(dom.container.querySelector('.settings-content__breadcrumb')?.textContent).toBe('Human Connectors')
  expect(dom.container.querySelector('[data-settings-pane="human-lark"]:not([hidden])')).not.toBeNull()
  expect(dom.container.querySelector('[data-settings-pane="lark"]')).toBeNull()
  expect(human.mock.calls).toEqual([['context.connectors', {}]])
  expect(agent).not.toHaveBeenCalled()
})

it.each(['Lark', 'Slack'])('keeps %s identity labels after filtering and opens the matching user leaf from search', async title => {
  const key = title.toLowerCase()
  const target = 'human-' + key
  vi.spyOn(api.userContext, 'call').mockResolvedValue({ connectors: [] })
  await dom.render(<SettingsPanel onClose={() => {}} />)
  const search = dom.container.querySelector<HTMLInputElement>('[aria-label="Search settings"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, key)
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expectConnectorSections(dom.container.querySelector('nav[aria-label="Settings sections"]')!, title)
  const rows = [...dom.container.querySelectorAll<HTMLElement>('[data-settings-search-section]')]
  expect(rows.map(row => [row.dataset.settingsSearchSection, row.querySelector('small')?.textContent]))
    .toEqual([[key, 'Agent Connectors'], [target, 'Human Connectors']])
  await dom.click(`[data-settings-search-section="${target}"]`)
  expect(dom.container.querySelector('.settings-content__breadcrumb')?.textContent).toBe('Human Connectors')
  expect(dom.container.querySelector('nav [aria-current="page"]')?.getAttribute('data-settings-target')).toBe(target)
  expect(dom.container.querySelector(`[data-settings-pane="${target}"] [data-human-connector]`)).not.toBeNull()
  expect(dom.container.querySelector(`[data-settings-pane="${key}"]`)).toBeNull()
})
