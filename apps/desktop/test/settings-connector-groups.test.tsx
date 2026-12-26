// @vitest-environment happy-dom
import type { ConnectionRecord } from '@agentmux/core/connections'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))

import { ConnectorTypeGrid } from '../src/renderer/src/components/settings/ConnectorDirectory'
import { SettingsNavigation, type SettingsNavigationRequest } from '../src/renderer/src/components/SettingsNavigation'
import { ExternalConnectionsSettings } from '../src/renderer/src/components/settings/ExternalConnectionsSettings'
import { useAppStore } from '../src/renderer/src/store'
import { moteConfig, seedMoteWorkface } from './fixtures/mote-workface'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { larkSettingsModule } from '../src/renderer/src/components/settings/modules/lark'
import { humanAdapterSettingsModules } from '../src/renderer/src/components/settings/modules/context'
import { createSettingsCatalog } from '../src/renderer/src/components/settings/settings-catalog'
import { settingsCatalog, settingsNavGroups } from '../src/renderer/src/components/settings/settings-modules'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const directories = ['agent-connectors', 'human-connectors']

function expectConnectorSections(root: ParentNode) {
  const rows = [...root.querySelectorAll<HTMLElement>('[data-settings-target]')].filter(item =>
    ['agent-connectors','human-connectors','lark','discord','telegram','slack','human-lark-cli','human-lark','human-slack'].includes(item.dataset.settingsTarget!))
  expect(rows.map(row => row.dataset.settingsTarget)).toEqual(directories)
  expect(rows.map(row => row.querySelector('strong')?.textContent ?? row.textContent)).toEqual(['Agent Connectors', 'Human Connectors'])
  expect(rows.map(row => row.querySelector('[data-semantic-icon]')?.getAttribute('data-semantic-icon'))).toEqual(['object.agent', 'object.human'])
}

async function searchFor(label: string, value: string) {
  const search = dom.container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
  expect(search).not.toBeNull()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value)
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('keeps connector identity independent of the platform, the original conversation routes and both contexts', () => {
  const groups = settingsNavGroups('')
  const ids = (groupId: string) => groups.find(group => group.id === groupId)!.items.map(item => item.id)
  expect(ids('messages')).toEqual(['message-tool', 'inapp-conversation', 'prompts'])
  expect(ids('agents')).toContain('a2a')
  expect(groups.filter(group => group.domain === 'Organization').map(group => group.title)).toEqual(['Human', 'Mote', 'Connectors'])
  expect(ids('connectors')).toEqual(directories)
  expect(groups.find(item => item.id === 'human-context')?.icon).toBe('object.human')
  expect(ids('human-context')).toEqual(['profile', 'context-sources', 'context-sharing'])
  expect(ids('agents')).toContain('context-access')
  expect(settingsCatalog.visibleSections('共享').map(item => item.id)).toContain('context-sharing')
  expect(ids('mote')).toEqual(['mote', 'mote-threads', 'mote-promotion', 'context-subscriptions'])
  expect(settingsCatalog.channelEntries.map(entry => entry.section)).toEqual(['lark', 'discord', 'telegram', 'slack'])
  for (const domain of ['open.feishu.cn', 'open.larksuite.com']) {
    const application = { domain, appId: 'cli_example' }
    expect(settingsCatalog.channelPresentation(application, 'feishu')?.section).toBe('lark')
    expect(settingsCatalog.channelPresentation(application, 'human-lark')).toBeNull()
  }
  expect(settingsCatalog.visibleSections('Human Connectors').map(item => item.id)).toEqual(['human-connectors'])
  expect(settingsCatalog.visibleSections('Agent Connectors').map(item => item.id)).toEqual(['agent-connectors'])
})

it('reopens the original profile editor from My Profile and its new About Me name', async () => {
  const save = vi.spyOn(api.config, 'save')
  await dom.render(<SettingsPanel onClose={() => {}} />)
  await searchFor('Search settings', 'My Profile')
  await dom.click('[data-settings-search-section="profile"]')
  expect(dom.container.querySelector('.settings-content__breadcrumb')?.textContent).toBe('Organization / Human')
  expect(dom.container.querySelector('.settings-content__title')?.textContent).toBe('About Me')
  const field = '[data-settings-pane="profile"] [aria-label="About Me"] input[aria-label="Display name"]'
  const original = dom.container.querySelector<HTMLInputElement>(field)
  expect(original).not.toBeNull()
  await searchFor('Display name', 'Draft name')
  await searchFor('Search settings', 'About Me')
  await dom.click('[data-settings-search-result="profile:display-name"]')
  expect(dom.container.querySelector(field)).toBe(original)
  expect(original?.value).toBe('Draft name')
  expect(save).not.toHaveBeenCalled()
})

it.each([
  ['个人数据源', 'context-sources', 'Sources', 'Organization / Human / Human Context'],
  ['共享总览', 'context-sharing', 'Sharing Overview', 'Organization / Human / Human Context'],
  ['读取权限', 'context-access', 'Access & Permissions', 'Agent'],
  ['伙伴名册', 'mote', 'Motes', 'Organization / Mote'],
  ['伙伴会话', 'mote-threads', 'Threads', 'Organization / Mote'],
  ['Mote Context', 'context-subscriptions', 'Subscriptions', 'Organization / Mote / Agent Context'],
  ['暂停接收', 'context-subscriptions', 'Subscriptions', 'Organization / Mote / Agent Context'],
])('distinguishes the settings destination for %s without loading accounts', async (query, id, title, category) => {
  const account = vi.spyOn(api.userContext, 'call')
  await dom.render(<SettingsPanel onClose={() => {}} />)
  await searchFor('Search settings', query)
  const row = dom.container.querySelector(`[data-settings-search-section="${id}"]`)
  expect(row?.querySelector('strong')?.textContent).toBe(title)
  expect(row?.querySelector('small')?.textContent).toBe(category)
  expect(account).not.toHaveBeenCalled()
})

it.each([
  ['飞书个人账号', 'human-lark'], ['Lark CLI', 'human-lark-cli'], ['Lark OpenAPI', 'human-lark'], ['飞书机器人', 'lark'], ['Slack account', 'human-slack'],
  ['Slack bot', 'slack'], ['Discord bot', 'discord'], ['Telegram bot', 'telegram']
])('resolves %s to the requested connector identity alone', (query, target) => {
  expect(settingsCatalog.searchResults(query).map(({ module }) => module.id)).toEqual([target])
})

it('does not register a human account as an Agent route even when it shares platform metadata', () => {
  const shared = { ...humanAdapterSettingsModules.find(adapter => adapter.id === 'human-lark')!, channel: larkSettingsModule.channel }
  const catalog = createSettingsCatalog([shared, larkSettingsModule])
  expect(catalog.channelEntries.map(entry => entry.section)).toEqual(['lark'])
  expect(catalog.channelPresentation({ domain: 'open.feishu.cn', appId: 'cli_example' })?.section).toBe('lark')
})

it('distinguishes personal accounts in Overview, sidebar and compact menu with local discovery only', async () => {
  const human = vi.spyOn(api.userContext, 'call')
    .mockResolvedValueOnce({ adapterId: 'feishu-cli', accountIds: [], custom: false, hasDefault: false })
    .mockResolvedValueOnce({ adapterId: 'feishu', accountIds: [], custom: false, hasDefault: false })
    .mockResolvedValueOnce({ adapterId: 'slack', accountIds: [], custom: false, hasDefault: false })
  const agent = vi.spyOn(api.connections, 'call')
  await dom.render(<SettingsPanel onClose={() => {}} />)
  expectConnectorSections(dom.container.querySelector('[data-settings-directory]')!)
  expectConnectorSections(dom.container.querySelector('nav[aria-label="Settings sections"]')!)
  const picker = dom.container.querySelector<HTMLButtonElement>('[aria-label="Settings section"]')!
  await act(async () => picker.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!
  expectConnectorSections(menu)
  expect(human).not.toHaveBeenCalled()
  await act(async () => menu.querySelector<HTMLButtonElement>('[data-settings-target="human-connectors"]')!.click())
  expect(dom.container.querySelector('.settings-content__title')?.textContent).toBe('Human Connectors')
  expect(dom.container.querySelector('[data-settings-pane="human-connectors"]:not([hidden])')).not.toBeNull()
  expect(dom.container.querySelector('[data-settings-pane="human-lark"]')).toBeNull()
  expect(dom.container.querySelector('[data-settings-pane="lark"]')).toBeNull()
  expect(human.mock.calls).toEqual([['context.accounts', { adapterId: 'feishu-cli' }], ['context.accounts', { adapterId: 'feishu' }], ['context.accounts', { adapterId: 'slack' }]])
  expect([...dom.container.querySelectorAll('[data-connector-type]')].map(item => item.getAttribute('data-connector-type')))
    .toEqual(['human-lark-cli', 'human-lark', 'human-slack'])
  expect(agent).not.toHaveBeenCalled()
})

it.each(['Lark', 'Slack'])('keeps %s identity labels after filtering and opens the matching user leaf from search', async title => {
  const key = title.toLowerCase()
  const target = 'human-' + key
  vi.spyOn(api.userContext, 'call').mockRejectedValue(new Error('Controlled offline account inventory'))
  await dom.render(<SettingsPanel onClose={() => {}} />)
  await searchFor('Search settings', key)
  expectConnectorSections(dom.container.querySelector('nav[aria-label="Settings sections"]')!)
  const rows = [...dom.container.querySelectorAll<HTMLElement>('[data-settings-search-section]')]
  expect(rows.map(row => [row.dataset.settingsSearchSection, row.querySelector('small')?.textContent]))
    .toEqual([[key, 'Organization / Connectors / Agent Connectors'], ...(key === 'lark' ?
      [['human-lark-cli', 'Organization / Connectors / Human Connectors']] : []),
      [target, 'Organization / Connectors / Human Connectors']])
  await dom.click(`[data-settings-search-section="${target}"]`)
  expect(dom.container.querySelector('.settings-content__back')?.textContent).toBe('Human Connectors')
  expect(dom.container.querySelector('nav [aria-current="page"]')?.getAttribute('data-settings-target')).toBe('human-connectors')
  expect(dom.container.querySelector(`[data-settings-pane="${target}"] [data-human-connector]`)).not.toBeNull()
  expect(dom.container.querySelector(`[data-settings-pane="${key}"]`)).toBeNull()
  await dom.click('[aria-label="Back to Human Connectors"]')
  expect(dom.container.querySelector('[data-settings-pane="human-connectors"]:not([hidden])')).not.toBeNull()
})

it('returns to the exact personal account after a temporary settings search', async () => {
  const accounts = { adapterId: 'feishu', accountIds: ['ou_first', 'ou_second'], custom: false, hasDefault: false }
  const human = vi.spyOn(api.userContext, 'call').mockImplementation(async method => method === 'context.connectors' ? { connectors: [] } : accounts)
    .mockResolvedValueOnce({ ...accounts, adapterId: 'feishu-cli', accountIds: [] })
    .mockResolvedValueOnce(accounts)
    .mockResolvedValueOnce({ ...accounts, adapterId: 'slack', accountIds: [] })
  await dom.render(<SettingsPanel initialSection="human-connectors" onClose={() => {}} />)
  await dom.click('[data-connector-instance="feishu:ou_second"]')
  const editor = () => dom.container.querySelector('[data-account-editor="feishu"]')
  expect(editor()?.textContent).toContain('ou_second')
  await searchFor('Search settings', 'telegram')
  await dom.click('[aria-label="Clear settings search"]')
  expect(editor()?.textContent).toContain('ou_second')
  expect(editor()?.querySelector('input[type="password"]')).toBeNull()
  expect(human.mock.calls.every(([method]) => method === 'context.accounts' || method === 'context.connectors')).toBe(true)
})

it('adds a platform to discovery and search without another navigation entry or a human channel', async () => {
  const extra = { ...larkSettingsModule, id: 'preview-chat', title: 'Preview Chat', keywords: 'another platform',
    channel: { ...larkSettingsModule.channel, adapterId: 'preview', domains: [{ domain: 'preview.example', title: 'Preview' }] } } as const
  const { settingsModules } = await import('../src/renderer/src/components/settings/settings-modules')
  const catalog = createSettingsCatalog([...settingsModules, extra])
  expect(catalog.navGroups('').find(group => group.id === 'connectors')!.items.map(item => item.id)).toEqual(directories)
  expect(catalog.searchResults('another platform').map(row => row.module.id)).toEqual(['preview-chat'])
  const open = vi.fn()
  await dom.render(<ConnectorTypeGrid items={catalog.agentPlatforms.map(item => ({ ...item, onOpen: () => open(item.id) }))} />)
  await searchFor('Find a platform', 'another platform')
  expect([...dom.container.querySelectorAll('[data-connector-type]')].map(item => item.getAttribute('data-connector-type'))).toEqual(['preview-chat'])
  await dom.click('[data-connector-type="preview-chat"]')
  expect(open).toHaveBeenCalledExactlyOnceWith('preview-chat')
})

const bot = (id: string): ConnectionRecord => ({
  config: { connectionId: id, adapterId: 'feishu', application: { domain: 'open.feishu.cn', appId: 'cli_' + id },
    label: 'Research bot', enabled: false, credentialRef: 'private-reference' },
  revision: 1, initialSetup: { state: 'incomplete' },
  observation: { authentication: { state: 'ready' }, transport: { state: 'disabled' },
    intake: { state: 'unknown', reason: 'not-tested' }, delivery: { state: 'unknown', reason: 'not-tested' } }
})

it('routes a saved legacy Lark identity from its Host without registering it as a live platform', async () => {
  const target = { hostId: 'local', runtimeId: 'original-host' }
  const legacy = bot('legacy')
  legacy.config.adapterId = 'lark'
  const unrelated = bot('other')
  unrelated.config = { ...unrelated.config, adapterId: 'lark', application: { domain: 'other.example', appId: 'cli_other' } }
  expect(settingsCatalog.channelPresentation(legacy.config.application, 'lark')).toBeNull()
  vi.spyOn(api.connections, 'hostingTarget').mockResolvedValue(target)
  const call = vi.spyOn(api.connections, 'call').mockImplementation(async method => {
    if (method === 'connection.ls') return { connections: [bot('current'), legacy, unrelated] }
    throw new Error('No platform setup for this identity')
  })
  await dom.render(<SettingsPanel initialSection="agent-connectors" onClose={() => {}} />)
  expect(dom.container.querySelector('[data-connector-instance="other"]')?.tagName).toBe('DIV')
  await dom.click('[data-connector-instance="legacy"]')
  expect(dom.container.querySelector('[data-legacy-connection]')?.textContent).toContain('cli_legacy')
  expect(call.mock.calls.filter(([method]) => method === 'connection.ls')).toEqual([['connection.ls', {}, target], ['connection.ls', {}, target]])
  expect(call.mock.calls.some(([method]) => method.startsWith('connection.setup.'))).toBe(false)
  await dom.click('[data-connection-editor] .connector-editor-actions .small-button')
  await searchFor('Connection name', 'Original draft')
  const field = dom.container.querySelector<HTMLInputElement>('[aria-label="Connection name"]')
  await dom.click('[aria-label="Back to Agent Connectors"]')
  await dom.click('[data-connector-instance="current"]')
  expect(dom.container.querySelector('[data-channel-target-issue]')).not.toBeNull()
  await dom.click('[aria-label="Back to Agent Connectors"]')
  await dom.click('[data-connector-instance="legacy"]')
  expect(dom.container.querySelector('[data-channel-target-issue]')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Connection name"]')).toBe(field)
  expect(field?.value).toBe('Original draft')
  expect(call.mock.calls.some(([method]) => method === 'connection.configure')).toBe(false)
})

it('opens one exact bot on its own Host and keeps a local filter when returning to the library', async () => {
  const target = { hostId: 'local', runtimeId: 'original-host' }
  const human = vi.spyOn(api.userContext, 'call')
  const identity = vi.spyOn(api.connections, 'hostingTarget').mockResolvedValueOnce(target)
    .mockResolvedValue({ hostId: 'local', runtimeId: 'changed-host' })
  const list = { connections: [bot('first'), bot('second')] }
  const call = vi.spyOn(api.connections, 'call').mockImplementation(async method => {
    if (method === 'connection.ls') return list
    throw new Error('Details unavailable for this preview')
  })
  await dom.render(<SettingsPanel initialSection="agent-connectors" onClose={() => {}} />)
  expect(call.mock.calls).toEqual([['connection.ls', {}, target]])
  expect([...dom.container.querySelectorAll('[data-connector-type]')].map(node => node.getAttribute('data-connector-type')))
    .toEqual(['lark', 'discord', 'telegram', 'slack'])
  await searchFor('Find a connection', 'cli_second')
  expect(dom.container.querySelector('[data-connector-instance="first"]')).toBeNull()
  await dom.click('[data-connector-instance="second"]')
  expect(dom.container.querySelector('[data-settings-pane="lark"]:not([hidden]) [data-connection-editor]')?.textContent).toContain('cli_second')
  expect(identity).toHaveBeenNthCalledWith(1, 'local')
  expect(call.mock.calls.filter(([method]) => method === 'connection.ls')).toEqual([['connection.ls', {}, target], ['connection.ls', {}, target]])
  expect(dom.container.querySelector('.settings-section-picker')?.textContent).toBe('Agent Connectors')
  await dom.click('[aria-label="Back to Agent Connectors"]')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Find a connection"]')?.value).toBe('cli_second')
  expect(dom.container.querySelector('[data-connector-instance="first"]')).toBeNull()
  expect(human).not.toHaveBeenCalled()
})

it('retains saved rows and platform discovery when a Host refresh fails', async () => {
  vi.spyOn(api.connections, 'hostingTarget').mockResolvedValue({ hostId: 'local', runtimeId: 'original-host' })
  vi.spyOn(api.connections, 'call').mockResolvedValueOnce({ connections: [bot('first')] }).mockRejectedValueOnce(new Error('Host unavailable'))
  await dom.render(<SettingsPanel initialSection="agent-connectors" onClose={() => {}} />)
  await dom.click('[aria-label="Saved bots"] button')
  expect(dom.container.querySelector('[role="status"]')?.textContent).toContain('Could not refresh')
  expect(dom.container.querySelector('[data-connector-instance="first"]')).not.toBeNull()
  expect(dom.container.querySelector('[data-connector-type="discord"]')).not.toBeNull()
})

it('locates directory controls, the profile workface and both promotion paths without launching an action', async () => {
  const save = vi.spyOn(api.config, 'save')
  const close = vi.fn()
  await dom.render(<SettingsPanel onClose={close} />)
  for (const [query, page, field, control] of [
    ['目录视图', 'mote', 'mote-directory-view', 'input[name=mote-directory-view]'],
    ['伙伴头像尺寸', 'mote', 'mote-avatar-size', 'input[type=range]'],
    ['SOUL', 'mote', 'mote-profiles', 'button'],
    ['主题晋升', 'mote-promotion', 'topic-directory', '.promotion-path'],
    ['Agent → Mote', 'mote-promotion', 'agent-promotion', '.promotion-path']
  ] as const) {
    await searchFor('Search settings', query)
    await dom.click(`[data-settings-search-result="${page}:${field}"]`)
    const target = dom.container.querySelector(`[data-settings-pane="${page}"]:not([hidden]) [data-settings-field="${field}"]`)
    expect(target?.querySelector(control)).toBeTruthy()
    expect(document.activeElement).toBe(target)
    await dom.click('[aria-label="Clear settings search"]')
  }
  expect(close).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('locates personal title previews under Lark without starting bot setup or reading a personal account', async () => {
  const accounts = vi.spyOn(api.userContext, 'call')
  const connections = vi.spyOn(api.connections, 'call')
  await dom.render(<SettingsPanel onClose={() => {}} />)
  await searchFor('Search settings', '文档标题预览')
  await dom.click('[data-settings-search-result="lark:document-title-previews"]')
  const pane = dom.container.querySelector('[data-settings-pane="lark"]:not([hidden])')!
  const preview = pane.querySelector('[data-settings-field="document-title-previews"]')
  expect(document.activeElement).toBe(preview)
  expect(preview?.textContent).toContain('personal account')
  expect(preview?.closest('.channel-settings')).toBeNull()
  expect(pane.querySelector('[data-connection-hosting]')).not.toBeNull()
  expect(dom.container.querySelector('.settings-content__back')?.textContent).toBe('Agent Connectors')
  expect(accounts).not.toHaveBeenCalled()
  for (const [method, input] of connections.mock.calls) {
    if (method === 'connection.link-preview') expect(input).toMatchObject({ action: 'status' })
  }
})

it('separates collection from grant review without starting collection or granting access', async () => {
  const calls = vi.spyOn(api.userContext, 'call')
    .mockResolvedValueOnce({ sources: [], next: null })
    .mockResolvedValueOnce({ items: [], next: null })
  await dom.render(<SettingsPanel initialSection="context-sources" onClose={() => {}} />)
  const pane = dom.container.querySelector('[data-settings-pane="context-sources"]')!
  const review = [...pane.querySelectorAll('button')].find(button => button.textContent === 'Sharing Overview')
  expect(review).toBeDefined()
  await act(async () => review!.click())
  expect(dom.container.querySelector('[data-settings-pane="context-sharing"]:not([hidden])')).not.toBeNull()
  expect(calls.mock.calls.map(([method]) => method)).toEqual(['context.sources', 'context.sharing'])
})

it('keeps the chosen directory Host when opening a platform, and stops offering records of a removed Host', async () => {
  const remote = { kind: 'ssh' as const, id: 'remote', hostname: 'remote.invalid', label: 'Remote' }
  const config = { ...moteConfig, hosts: [...moteConfig.hosts, remote] }
  useAppStore.setState({ config })
  const identity = vi.spyOn(api.connections, 'hostingTarget').mockImplementation(async (id = 'local') => {
    if (typeof id !== 'string') throw new Error('Expected the selected Host')
    return { hostId: id, runtimeId: id + '-runtime' }
  })
  vi.spyOn(api.connections, 'call').mockImplementation(async (method, _, target) => {
    if (method === 'connection.ls') return { connections: [bot(target!.hostId)] }
    throw new Error('Unconfirmed')
  })
  await dom.render(<SettingsPanel initialSection="agent-connectors" onClose={() => {}} />)
  const select = dom.container.querySelector<HTMLSelectElement>('[aria-label="Bot hosting Host"]')!
  await act(async () => { select.value = 'remote'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(dom.container.querySelector('[data-connector-instance="remote"]')).not.toBeNull()
  await dom.click('[data-connector-type="slack"]')
  expect(identity).toHaveBeenLastCalledWith('remote')
  expect(dom.container.querySelector('[data-connection-hosting]')?.textContent).toContain('remote-runtime')
  const hosting = dom.container.querySelector<HTMLSelectElement>('[aria-label="Connector hosting Host"]')!
  identity.mockRejectedValueOnce(new Error('Target unavailable'))
  await act(async () => { hosting.value = 'local'; hosting.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(dom.container.querySelector('[data-connection-hosting]')?.textContent).toContain('Target unavailable')
  await dom.click('[data-connection-hosting] button')
  expect(identity).toHaveBeenLastCalledWith('local')
  expect(dom.container.querySelector('[data-connection-hosting]')?.textContent).toContain('local-runtime')
  await dom.click('[aria-label="Back to Agent Connectors"]')
  await act(async () => { useAppStore.setState({ config: moteConfig }) })
  expect(select.value).toBe('remote')
  expect(dom.container.querySelector('[data-connector-instance="remote"]')).toBeNull()
  expect(dom.container.textContent).toContain('Host remote is unavailable')
})

it.each(['slack', 'lark'] as const)('opens the saved Mote bot from %s in its own platform editor', async start => {
  const end = start === 'slack' ? 'lark' : 'slack'
  const hostingTarget = { hostId: 'local', runtimeId: 'original' }
  const original = bot('original')
  if (end === 'slack') original.config = { ...original.config, adapterId: 'slack', application: { appId: 'T123:A123:B123', domain: 'slack.com' } }
  const { connectionId, adapterId, application } = original.config
  seedMoteWorkface()
  useAppStore.setState({ manualConnectionIntents: {}, refreshScratchTopics: vi.fn(async () => {}) })
  vi.spyOn(api.connections, 'call').mockImplementation(async method => {
    if (method === 'connection.ls') return { connections: [original] }
    throw new Error('Unavailable')
  })
  vi.spyOn(api.motePreferences, 'read').mockImplementation(async input => ({
    kind: 'connection', target: input.target, status: 'unconfirmed', source: null,
    values: { connection: { connectionId, application } }, issue: 'Previous file snapshot'
  }))
  const openMoteConnection = vi.fn()
  const navigation = { openMoteConnection, open: vi.fn(), openToolkit: vi.fn(), openHost: vi.fn(), openChannel: vi.fn(),
    channelPresentation: settingsCatalog.channelPresentation, channelEntries: settingsCatalog.channelEntries, chooseAgent: vi.fn() }
  const render = (channel: string, navigationRequest?: SettingsNavigationRequest) => dom.render(<SettingsNavigation.Provider value={navigation}>
    <ExternalConnectionsSettings key={channel} channel={channel} active hostingTarget={hostingTarget} navigationRequest={navigationRequest} />
  </SettingsNavigation.Provider>)
  const click = async (label: string) => act(async () => [...dom.container.querySelectorAll('button')].find(button => button.textContent === label)!.click())
  await render(start)
  await dom.click('[data-mote-directory]')
  await dom.click('.connector-mote-card__identity')
  await click('Manage bot application')
  expect(openMoteConnection).toHaveBeenCalledWith(expect.objectContaining({ hostingTarget, connection: { connectionId, adapterId, application } }))
  expect(dom.container.querySelector('[data-connection-editor]')).toBeNull()
  await render(end, { section: end, moteConnectionOrigin: openMoteConnection.mock.calls[0]![0] })
  expect(dom.container.querySelector('[data-identity-remove]')).not.toBeNull()
  await click('Edit connection')
  expect(dom.container.querySelectorAll('input[type=password]')).toHaveLength(end === 'slack' ? 2 : 1)
  expect(dom.container.querySelector('[data-connection-editor]')?.textContent).toContain(application.appId)
  await click('Back to Mote bot')
  expect(dom.container.querySelector('[data-mote-identity-panel]')).not.toBeNull()
})

function agentChannelRequest(record: ConnectionRecord): SettingsNavigationRequest {
  const { connectionId, adapterId, application } = record.config
  return { section: 'lark', channelOrigin: { sessionId: 'agent-1', agentSessionId: 'agent-1', hostId: 'local',
    hostingTarget: { hostId: 'remote', runtimeId: 'original-runtime' }, connection: { connectionId, adapterId, application } } }
}

it.each(['local', 'remote'])('does not reopen an Agent application on a replacement hosting target %s', async hostId => {
  const remote = { kind: 'ssh' as const, id: 'remote', hostname: 'remote.invalid', label: 'Remote' }
  const config = { ...moteConfig, hosts: [...moteConfig.hosts, remote] }
  useAppStore.setState({ config, manualConnectionIntents: {} })
  const record = bot('shared-id')
  const route = agentChannelRequest(record)
  const replacement = { hostId, runtimeId: hostId === 'local' ? 'original-runtime' : 'replacement-runtime' }
  vi.spyOn(api.connections, 'hostingTarget').mockResolvedValue(replacement)
  const calls = vi.spyOn(api.connections, 'call').mockImplementation(async (method, _, target) => {
    if (method === 'connection.ls') return { connections: [{ ...record, config: { ...record.config, label: target!.hostId + ' / ' + target!.runtimeId } }] }
    throw new Error('Details unavailable')
  })
  const Pane = larkSettingsModule.Pane
  await dom.render(<Pane active config={config} navigationRequest={route} onClose={() => {}} onNavigate={() => {}} />)
  expect(dom.container.querySelector('[data-connection-editor]')?.textContent).toContain('original-runtime')
  const select = dom.container.querySelector<HTMLSelectElement>('[aria-label="Connector hosting Host"]')!
  await act(async () => { select.value = hostId === 'local' ? 'local' : 'host:remote'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(dom.container.querySelector('[data-connection-editor]')).toBeNull()
  const label = replacement.hostId + ' / ' + replacement.runtimeId
  expect(dom.container.querySelector('[data-connection="shared-id"]')?.textContent).toContain(label)
  await dom.click('[data-connection="shared-id"] button')
  expect(dom.container.querySelector('[data-connection-editor]')?.textContent).toContain(label)
  expect(calls.mock.calls.some(([method]) => method === 'connection.configure')).toBe(false)
})

it.each(['new', 'edit', 'Mote'])('keeps the %s draft when another application is requested on the same Host', async mode => {
  const record = bot('requested')
  const route = agentChannelRequest(record)
  const target = route.channelOrigin!.hostingTarget!
  useAppStore.setState({ manualConnectionIntents: {} })
  vi.spyOn(api.connections, 'call').mockImplementation(async method => {
    if (method === 'connection.ls') return { connections: [record, bot('other')] }
    throw new Error('Details unavailable')
  })
  const show = (navigationRequest?: SettingsNavigationRequest) => dom.render(
    <ExternalConnectionsSettings active channel="lark" hostingTarget={target} navigationRequest={navigationRequest} />)
  await show()
  if (mode === 'new') await dom.click('[data-enrollment-existing]')
  else {
    await dom.click('[data-connection="other"] button')
    await dom.click('[data-connection-editor] .connector-editor-actions .small-button')
  }
  await searchFor('Connection name', 'Unsubmitted label')
  await show(mode === 'Mote' ? { section: 'lark', moteConnectionOrigin: { hostingTarget: target, topicId: 'topic', target: null, moteName: 'Workspace', connection: route.channelOrigin!.connection } } : route)
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Connection name"]')?.value).toBe('Unsubmitted label')
  expect(dom.container.querySelector('[data-channel-target-issue]')?.textContent).toContain('Your draft is kept')
  expect(dom.container.querySelector('[data-connection-editor]')?.textContent).not.toContain('cli_requested')
})

it.each([
  ['Sources', 'context-sources'],
  ['Sharing Overview', 'context-sharing'],
  ['Access & Permissions', 'context-access'],
])('opens %s from About Me and returns to the unsaved profile without granting access', async (label, section) => {
  const save = vi.spyOn(api.config, 'save')
  const context = vi.spyOn(api.userContext, 'call')
  await dom.render(<SettingsPanel initialSection="profile" onClose={() => {}} />)
  await searchFor('Display name', 'Draft name')
  expect(context).not.toHaveBeenCalled()
  const link = [...dom.container.querySelectorAll<HTMLButtonElement>('[data-settings-pane="profile"] button')].find(button => button.textContent === label)
  expect(link).toBeDefined()
  await act(async () => link!.click())
  expect(dom.container.querySelector('[data-settings-pane="' + section + '"]:not([hidden])')).not.toBeNull()
  await dom.click('nav [data-settings-target="profile"]')
  expect(dom.container.querySelector<HTMLInputElement>('[data-settings-pane="profile"]:not([hidden]) [aria-label="Display name"]')?.value).toBe('Draft name')
  expect(save).not.toHaveBeenCalled()
  expect(context.mock.calls.some(([method]) => ['context.collect', 'context.source', 'context.discover', 'context.subscribe'].includes(method))).toBe(false)
})

function liveBot(id: string): ConnectionRecord {
  const record = bot(id)
  return { ...record, config: { ...record.config, enabled: true, label: 'Local ' + id },
    observation: { ...record.observation, transport: { state: 'ready' }, intake: { state: 'ready' } } }
}

function online(record: ConnectionRecord, name?: string, avatarUrl?: string) {
  return { connectionId: record.config.connectionId, application: record.config.application, connectionRevision: record.revision,
    state: 'observed' as const, profile: { ...(name && { name }), ...(avatarUrl && { avatarUrl }) },
    language: null, botId: 'native-' + record.config.connectionId, version: null, metadata: null, onlineVersionId: null, reviewingVersionId: null }
}

it('refreshes identity independently of the saved alias, connection status and failed avatar decodes', async () => {
  const target = { hostId: 'local', runtimeId: 'original' }, record = liveBot('primary'), url = 'https://cdn.example.invalid/new.png'
  const row = () => dom.container.querySelector<HTMLElement>('[data-connector-instance="primary"]')!
  const refresh = () => dom.click('[aria-label="Saved bots"] header button')
  let result = online(record, 'Earlier bot', 'https://cdn.example.invalid/earlier.png')
  const human = vi.spyOn(api.userContext, 'call')
  vi.spyOn(api.connections, 'hostingTarget').mockResolvedValue(target)
  const calls = vi.spyOn(api.connections, 'call').mockImplementation(async method => {
    if (method === 'connection.ls') return { connections: [structuredClone(record), bot('paused')] }
    if (method === 'connection.profile.get') return result
    throw Error('Unexpected write or lookup')
  })
  await dom.render(<SettingsPanel initialSection="agent-connectors" onClose={() => {}} />)
  expect(row().querySelector('strong')?.textContent).toBe('Earlier bot')
  result = online(record, 'Updated bot', url)
  await refresh()
  expect(row().querySelector('strong')?.textContent).toBe('Updated bot')
  expect(row().querySelector('img')?.src).toBe(url)
  expect(row().textContent).toContain('Saved as Local primary')
  expect(row().textContent).toContain('Connected · messages received')
  await act(async () => { row().querySelector('img')!.dispatchEvent(new Event('error')) })
  expect(row().querySelector('img[src="' + url + '"]')).toBeNull()
  expect(row().firstElementChild).toBeTruthy()
  expect(row().querySelector('strong')?.textContent).toBe('Updated bot')
  await refresh()
  expect(row().querySelector('img')?.src).toBe(url)
  for (const term of ['updated BOT', 'local PRIMARY']) {
    await searchFor('Find a connection', term)
    expect(row()).toBeTruthy()
    expect(dom.container.querySelector('[data-connector-instance="paused"]')).toBeNull()
  }
  expect(calls.mock.calls).toEqual(Array(3).fill([
    ['connection.ls', {}, target], ['connection.profile.get', { connectionId: 'primary', expectedConnectionRevision: 1, view: 'identity' }, target]
  ]).flat())
  result = online(record, 'Latest bot')
  await refresh()
  expect(row().textContent).toContain('Earlier avatar')
  expect(row().querySelector('img')?.src).toBe(url)
  result = online(record, 'Wrong app', 'https://cdn.example.invalid/foreign.png')
  result.application = { ...record.config.application, issuer: 'another-issuer' }
  await refresh()
  expect(row().textContent).toContain('Profile refresh failed')
  expect(row().querySelector('strong')?.textContent).toBe('Latest bot')
  expect(row().querySelector('img')?.src).toBe(url)
  record.revision++
  await refresh()
  expect(row().querySelector('strong')?.textContent).toBe('Local primary')
  expect(row().querySelector('img[src="' + url + '"]')).toBeNull()
  result = online(record, 'Recovered bot', url)
  await refresh()
  expect(row().querySelector('strong')?.textContent).toBe('Recovered bot')
  expect(row().textContent).not.toContain('Profile refresh failed')
  expect(human).not.toHaveBeenCalled()
})

it('bounds reads to the active list and discards a late batch after a Host route changes', async () => {
  const records = Array.from({ length: 16 }, (_, i) => liveBot('original-' + i))
  let runtimeId = 'first'
  const pending = Promise.withResolvers<void>()
  vi.spyOn(api.connections, 'hostingTarget').mockImplementation(async () => ({ hostId: 'local', runtimeId }))
  const calls = vi.spyOn(api.connections, 'call').mockImplementation(async (method, params, target) => {
    if (method === 'connection.ls') return { connections: runtimeId === 'first' ? records : records.slice(0, 1) }
    if (method !== 'connection.profile.get') throw Error('Unexpected operation')
    const record = records.find(item => item.config.connectionId === (params as { connectionId: string }).connectionId)!
    if (target?.runtimeId === 'first') await pending.promise
    return online(record, 'Bot on ' + target?.runtimeId)
  })
  await dom.render(<SettingsPanel initialSection="agent-connectors" onClose={() => {}} />)
  const rows = () => dom.container.querySelectorAll('[data-connector-instance]')
  expect(rows()).toHaveLength(16)
  expect(calls.mock.calls.filter(([method]) => method === 'connection.profile.get')).toHaveLength(4)
  runtimeId = 'second'
  await dom.click('[aria-label="Saved bots"] header button')
  expect(rows()).toHaveLength(1)
  expect(rows()[0]?.textContent).toContain('Bot on second')
  await act(async () => pending.resolve())
  expect(rows()[0]?.textContent).toContain('Bot on second')
  expect(calls.mock.calls.filter(([method]) => method === 'connection.profile.get')).toHaveLength(5)
})

it('checks only the current saved bots when returning to a platform, and filters titles and aliases locally', async () => {
  const hostingTarget = { hostId: 'remote', runtimeId: 'original' }
  const records = [liveBot('primary'), liveBot('other')]
  const render = (active: boolean) => dom.render(<ExternalConnectionsSettings active={active} hostingTarget={hostingTarget} />)
  const calls = vi.spyOn(api.connections, 'call').mockImplementation(async (method, params) => {
    if (method === 'connection.ls') return { connections: structuredClone(records) }
    if (method !== 'connection.profile.get') throw Error('Unexpected operation')
    const record = records.find(item => item.config.connectionId === (params as { connectionId: string }).connectionId)!
    return online(record, 'Public ' + record.config.connectionId, 'https://cdn.example.invalid/current.png')
  })
  const observed = () => calls.mock.calls.filter(([method]) => method === 'connection.profile.get').map(([, input]) => input)
  await render(true)
  for (const term of ['public PRIMARY', 'Local primary', '']) {
    await searchFor('Find saved bots', term)
    expect(dom.container.querySelector('[data-connection="primary"] strong')?.textContent).toBe('Public primary')
    expect(!!dom.container.querySelector('[data-connection="other"]')).toBe(!term)
  }
  await render(false)
  expect(observed()).toHaveLength(2)
  records.pop()
  await render(true)
  expect(observed().slice(2)).toEqual([{ connectionId: 'primary', expectedConnectionRevision: 1, view: 'identity' }])
  await dom.click('[data-connection="primary"] button')
  const heading = dom.container.querySelector('[data-connection-editor] .connector-setup__heading')
  expect(heading?.querySelector('h3')?.textContent).toBe('Public primary')
  expect(heading?.textContent).toContain('Saved as Local primary')
  expect(heading?.querySelector('img')?.getAttribute('src')).toBe('https://cdn.example.invalid/current.png')
})

it('opens the exact application without reading unrelated profiles behind the editor', async () => {
  const hostingTarget = { hostId: 'remote', runtimeId: 'original' }
  const original = liveBot('primary'), { connectionId, adapterId, application } = original.config
  useAppStore.setState({ manualConnectionIntents: {} })
  const calls = vi.spyOn(api.connections, 'call').mockImplementation(async method => {
    if (method === 'connection.ls') return { connections: [original, liveBot('unrelated')] }
    throw Error('Unavailable')
  })
  await dom.render(<ExternalConnectionsSettings active hostingTarget={hostingTarget} navigationRequest={{
    section: 'lark', botOrigin: { hostingTarget, connection: { connectionId, adapterId, application } }
  }} />)
  expect(dom.container.querySelector('[data-connection-editor]')?.textContent).toContain(application.appId)
  expect(calls.mock.calls.some(([method, params]) => method === 'connection.profile.get' &&
    (params as { connectionId: string }).connectionId === 'unrelated')).toBe(false)
})
