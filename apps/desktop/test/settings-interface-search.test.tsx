// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { settingsCatalog } from '../src/renderer/src/components/settings/settings-modules'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
beforeEach(() => useAppStore.setState({ config: composerConfig, loading: false }))

async function search(value: string) {
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Search settings"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('projects catalog matches into the sidebar and result actions without filtering them again', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} />)
  for (const term of ['kimi', '  Providers  ', 'Slack', '发送快捷键', 'Profile', 'zzzznotakeyword']) {
    await search(term)
    const sidebar = Array.from(dom.container.querySelectorAll<HTMLElement>('nav [data-settings-target]'), node => node.dataset.settingsTarget)
    expect(sidebar, 'Sidebar follows catalog for ' + term).toEqual(settingsCatalog.visibleSections(term).map(item => item.id))

    const actions = Array.from(dom.container.querySelectorAll<HTMLElement>('[data-settings-search-results] button'),
      node => node.dataset.settingsSearchResult ?? node.dataset.settingsSearchSection)
    const expected = settingsCatalog.searchResults(term).flatMap(({ module, subpage, targets }) => [
      subpage ? module.id + ':' + subpage.field : module.id,
      ...targets.map(target => module.id + ':' + target.id)
    ])
    expect(actions, 'Search actions follow catalog for ' + term).toEqual(expected)
  }
})

it('finds UI preferences and libraries through the rendered search without opening editors', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} />)
  for (const [query, id] of [
    ['发送快捷键', 'message-tool:message-shortcuts'], ['发送回执', 'inapp-conversation:send-receipts'],
    ['提示词库', 'prompts'], ['浏览器配置文件', 'browser-profiles:browser-profiles'],
    ['接管反馈', 'browser-agent-control'], ['状态栏', 'toolkit-performance'], ['TPS', 'toolkit-observation'], ['local packages', 'toolkit-custom'], ['Phone shortcut', 'toolkit-mobile'], ['手机连接', 'mobile'],
    ['Page Hosting', 'capsule:capsule-service'], ['Runtime & Isolation', 'capsule:capsule-runtime'],
    ['页面库', 'capsule:capsule-pages'], ['默认浏览器', 'browser:default-browser']
  ] as const) {
    await search(query)
    const kind = id.includes(':') ? 'result' : 'section'
    expect(dom.container.querySelector(`[data-settings-search-${kind}="${id}"]`), query).not.toBeNull()
  }
  expect(dom.container.querySelector('[data-settings-pane]')).toBeNull()
})

it('opens the system default browser action in Pages & Resources without changing the browser or saving preferences', async () => {
  const inspect = vi.spyOn(api.ui, 'inspectDefaultBrowser').mockResolvedValue({ platform: 'linux', outcome: 'unsupported', protocols: null })
  const open = vi.spyOn(api.ui, 'openDefaultBrowserSettings')
  const save = vi.spyOn(api.config, 'save')
  await dom.render(<SettingsPanel initialSection="survey" onClose={() => {}} />)
  expect(dom.container.querySelector('[data-settings-field="default-browser"]')).toBeNull()
  expect(inspect).not.toHaveBeenCalled()
  await search('默认浏览器')
  await dom.click('[data-settings-search-result="browser:default-browser"]')
  expect(dom.container.querySelector('.settings-content__header h2')?.textContent).toBe('Pages & Resources')
  const field = dom.container.querySelector('[data-settings-pane="browser"] [data-settings-field="default-browser"]')
  expect(field).not.toBeNull()
  expect(document.activeElement?.closest('[data-settings-field]')).toBe(field)
  expect(inspect).toHaveBeenCalledOnce()
  expect(open).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('Browser Use finds the existing access toggle and keeps its draft separate from takeover feedback', async () => {
  const save = vi.spyOn(api.config, 'save').mockResolvedValue(undefined)
  const operate = vi.spyOn(api.browser, 'runScript')
  await dom.render(<SettingsPanel onClose={() => {}} />)
  const result = '[data-settings-search-result="context-access:agent-automation"]'
  const toggle = '[data-settings-pane="context-access"] [data-settings-field="agent-automation"] input'
  await search('浏览器操作权限')
  expect(dom.container.querySelector(result + ' strong')?.textContent).toBe('Browser Use')
  await dom.click(result)
  const original = dom.container.querySelector<HTMLInputElement>(toggle)!
  expect(document.activeElement?.closest('[data-settings-field]')).toBe(original.closest('[data-settings-field]'))
  const before = original.checked
  await dom.click(toggle)
  await dom.click('[aria-label="Clear settings search"]')
  await dom.click('nav [data-settings-target="browser-agent-control"]')
  expect(dom.container.querySelector('[data-settings-pane="browser-agent-control"]:not([hidden])')).not.toBeNull()
  await dom.click('nav [data-settings-target="browser"]')
  expect(dom.container.querySelector('nav [data-settings-target^="browser:"]')).toBeNull()
  await dom.click('[data-open-browser-permissions]')
  await dom.click('[data-settings-jump="agent-automation"]')
  expect(dom.container.querySelector('.settings-content__title')?.textContent).toBe('Access & Permissions')
  expect(dom.container.querySelector(toggle)).toBe(original)
  expect(document.activeElement?.closest('[data-settings-field]')).toBe(original.closest('[data-settings-field]'))
  expect(original.checked).toBe(!before)
  expect(save).not.toHaveBeenCalled()
  expect(operate).not.toHaveBeenCalled()
})

it('Capsule navigation reaches the same service, unavailable defaults and library without starting the service', async () => {
  const runtime = vi.spyOn(api.capsuleRuntime, 'call').mockResolvedValue({
    revision: 1, desired: 'stopped', phase: 'stopped', stateDirectory: 'state', socketPath: 'capsule.sock',
    run: null, runtime: null, operation: null, issue: null
  })
  const pages = vi.spyOn(api.capsules, 'call')
  await dom.render(<SettingsPanel onClose={() => {}} />)
  await dom.click('nav [data-settings-target="capsule"]')
  expect(dom.container.querySelector('nav [data-settings-target^="capsule:"]')).toBeNull()
  for (const [field, title] of [
    ['capsule-service', 'Page Hosting'], ['capsule-runtime', 'Runtime & Isolation'], ['capsule-pages', 'Page Library']
  ]) {
    const jump = `[aria-label="On this page"] [data-settings-jump="${field}"]`
    expect(dom.container.querySelector(jump)?.textContent).toBe(title)
    await dom.click(jump)
    expect(dom.container.querySelector('nav [aria-current="page"]')?.getAttribute('data-settings-target')).toBe('capsule')
    expect(dom.container.querySelector('.settings-content__header h2')?.textContent, 'Section jumps keep the editor title').toBe('Capsule')
    expect(document.activeElement?.getAttribute('data-settings-field'), 'Local jump focuses the requested field').toBe(field)
    expect(dom.container.querySelector(`[data-settings-field="${field}"] header span`)?.textContent).toBe(title)
  }
  expect(dom.container.querySelector('[data-settings-field="capsule-runtime"]')?.textContent).toContain('Start the service')
  expect(runtime.mock.calls.map(([method]) => method)).toEqual(['capsule.runtime.inspect'])
  expect(pages).not.toHaveBeenCalled()
})

it('a Profile opens global Browser Use in place without changing either access policy', async () => {
  vi.spyOn(api.browser, 'readProfiles').mockResolvedValue({ revision: 1, sequence: 1, folders: [], views: [],
    profiles: [{ id: 'personal', revision: 'personal-token', label: 'Personal', createdAt: 1, isDefault: true, source: null }] })
  const save = vi.spyOn(api.config, 'save'), update = vi.spyOn(api.browser, 'updateProfile')
  await dom.render(<SettingsPanel initialSection="browser-profiles" onClose={() => {}} />)
  await dom.click('[data-open-browser-use]')
  expect(dom.container.querySelector('.settings-content__title')?.textContent).toBe('Access & Permissions')
  expect(document.activeElement?.closest('[data-settings-field]')?.getAttribute('data-settings-field')).toBe('agent-automation')
  expect(save).not.toHaveBeenCalled()
  expect(update).not.toHaveBeenCalled()
})

it('edits the selected Profile on the permissions page without saving the global browser draft', async () => {
  const profile = { id: 'p-browser', revision: 'specific-revision', label: 'Work', createdAt: 1, isDefault: true, source: null }
  let blocked = false
  const read = vi.spyOn(api.browser, 'readProfiles').mockImplementation(async () => ({ revision: 12, sequence: 12,
    folders: [], views: [], profiles: [{ ...profile, ...(blocked ? { agentAccess: false as const } : {}) }] }))
  const update = vi.spyOn(api.browser, 'updateProfile').mockImplementation(async () => {
    blocked = true
    return { ...profile, agentAccess: false }
  })
  const save = vi.spyOn(api.config, 'save')
  await dom.render(<SettingsPanel initialSection="context-access" onClose={() => {}} />)
  await dom.click('[data-settings-field="agent-automation"] input')
  expect(read).not.toHaveBeenCalled()
  const details = dom.container.querySelector<HTMLDetailsElement>('.agent-permissions details')!
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  const selector = '[aria-label="Agent access to Work"]'
  await dom.click(selector)
  expect(update).toHaveBeenCalledExactlyOnceWith(profile.id, { agentAccess: false }, profile.revision)
  expect(dom.container.querySelector<HTMLInputElement>(selector)!.checked).toBe(false)
  expect(save).not.toHaveBeenCalled()
})
