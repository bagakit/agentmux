// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
import { SettingsPanel, visibleSettingsSections } from '../src/renderer/src/components/SettingsPanel'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
beforeEach(() => useAppStore.setState({ config: composerConfig, loading: false,
  detectExecutors: vi.fn(async () => {}), checkHost: vi.fn(async () => {}) }))
function node<T extends HTMLElement = HTMLElement>(selector: string): T {
  const found = dom.container.querySelector<T>(selector)
  expect(found, selector).not.toBeNull()
  expect(found!.isConnected).toBe(true)
  return found!
}
async function query(value: string) {
  const input = node<HTMLInputElement>('[aria-label="Search settings"]')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const group = (id: string) => node<HTMLButtonElement>(`[data-settings-group-toggle="${id}"]`)

it('priority entries reach the same original editor and never write configuration', async () => {
  const save = vi.spyOn(api.config, 'save').mockResolvedValue(undefined)
  await dom.render(<SettingsPanel onClose={() => {}} />)
  const shortcuts = [...dom.container.querySelectorAll<HTMLElement>('[data-settings-shortcut]')]
  expect(shortcuts.map(item => item.dataset.settingsShortcut)).toEqual(['appearance', 'agents', 'prompts'])
  const directory = node('[data-settings-directory]')
  expect([...directory.querySelectorAll<HTMLElement>('[data-settings-section]')].map(item => item.dataset.settingsSection))
    .toEqual(visibleSettingsSections('').map(item => item.id))
  expect(dom.container.querySelectorAll('[data-settings-pane]')).toHaveLength(0)
  for (const shortcut of shortcuts) {
    const id = shortcut.dataset.settingsShortcut!
    await dom.click(`[data-settings-shortcut="${id}"]`)
    const editor = node(`[data-settings-pane="${id}"]`)
    expect(editor.hidden).toBe(false)
    expect(editor.inert).toBe(false)
    await dom.click('[data-settings-overview-nav]')
    await dom.click(`[data-settings-directory] [data-settings-section="${id}"]`)
    expect(node(`[data-settings-pane="${id}"]`)).toBe(editor)
    await dom.click('[data-settings-overview-nav]')
  }
  expect(save).not.toHaveBeenCalled()
})

it('search temporarily reveals matching groups without replacing the chosen expansion state', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} />)
  expect(group('preferences').getAttribute('aria-expanded')).toBe('true')
  expect(group('messages').getAttribute('aria-expanded')).toBe('true')
  await act(async () => group('messages').click())
  await act(async () => group('preferences').click())
  expect(group('preferences').getAttribute('aria-expanded')).toBe('false')
  await query('font')
  expect(node('nav [data-settings-target="appearance"]').closest('[hidden], [inert]')).toBeNull()
  await dom.click('[aria-label="Clear settings search"]')
  expect(group('preferences').getAttribute('aria-expanded')).toBe('false')
  expect(group('messages').getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(node('[aria-label="Search settings"]'))
})

it('explicit navigation reveals a collapsed destination while keeping the existing draft', async () => {
  const onClose = vi.fn()
  await dom.render(<SettingsPanel onClose={onClose} initialSection="general" />)
  const toggle = node<HTMLInputElement>('[data-settings-pane="general"] input[type="checkbox"]')
  await act(async () => toggle.click())
  const draft = toggle.checked
  await act(async () => group('cluster').click())
  expect(group('cluster').getAttribute('aria-expanded')).toBe('false')
  await dom.render(<SettingsPanel onClose={onClose} initialSection="hosts" />)
  expect(group('cluster').getAttribute('aria-expanded')).toBe('true')
  expect(node('nav [data-settings-target="hosts"]').getAttribute('aria-current')).toBe('page')
  await dom.render(<SettingsPanel onClose={onClose} initialSection="general" />)
  expect(node('[data-settings-pane="general"] input[type="checkbox"]')).toBe(toggle)
  expect(toggle.checked).toBe(draft)
  expect(onClose).not.toHaveBeenCalled()
})

it('visiting a search result and returning preserves both destination and origin group disclosure choices', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="general" />)
  const original = node('[data-settings-pane="general"]')
  await act(async () => group('preferences').click())
  expect(group('preferences').getAttribute('aria-expanded')).toBe('false')
  await act(async () => group('messages').click())
  expect(group('messages').getAttribute('aria-expanded')).toBe('false')
  await query('prompt')
  await dom.click('[data-settings-search-section="prompts"]')
  expect(node('[data-settings-pane="prompts"]').hidden).toBe(false)
  await dom.click('[aria-label="Clear settings search"]')
  expect(node('[data-settings-pane="general"]')).toBe(original)
  expect(original.hidden).toBe(false)
  expect(group('preferences').getAttribute('aria-expanded')).toBe('false')
  expect(group('messages').getAttribute('aria-expanded')).toBe('false')
})

it('an external exact route during a search visit reveals the new destination group', async () => {
  const onClose = vi.fn()
  await dom.render(<SettingsPanel onClose={onClose} />)
  await query('prompt')
  await dom.click('[data-settings-search-section="prompts"]')
  expect(node('[data-settings-pane="prompts"]').hidden).toBe(false)
  await dom.render(<SettingsPanel onClose={onClose} initialSection="hosts" />)
  expect(node<HTMLInputElement>('[aria-label="Search settings"]').value).toBe('')
  expect(node('[data-settings-pane="hosts"]').hidden).toBe(false)
  expect(group('cluster').getAttribute('aria-expanded')).toBe('true')
  expect(node('nav [data-settings-target="hosts"]').getAttribute('aria-current')).toBe('page')
})

it('keeps one context label with its own destinations, including a single filtered child', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} />)
  const destinations = (name: string) => {
    const branch = node(`nav [role="group"][aria-label="${name}"]`)
    expect(node('nav').textContent?.match(new RegExp(name, 'g'))).toEqual([name])
    return [...branch.querySelectorAll('button')].map(button => button.textContent)
  }
  expect(destinations('Communication')).toEqual(['A2A'])
  expect(destinations('Human Context')).toEqual(['Sources', 'Sharing Overview'])
  expect(destinations('Agent Context')).toEqual(['Subscriptions'])
  await dom.click('nav [data-settings-target="context-sharing"]')
  expect(node('nav [aria-current="page"]').dataset.settingsTarget).toBe('context-sharing')
  expect(node('[data-settings-pane="context-sharing"]').hidden).toBe(false)
  await query('Sharing Overview')
  expect(destinations('Human Context')).toEqual(['Sharing Overview'])
  await query('')
  expect(destinations('Human Context')).toEqual(['Sources', 'Sharing Overview'])
})

it('every sidebar group starts expanded with Runtime, Derived actions and Session recovery together', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} />)
  const toggles = [...dom.container.querySelectorAll('[data-settings-group-toggle]')]
  expect(toggles.length).toBeGreaterThan(0)
  expect(toggles.every(toggle => toggle.getAttribute('aria-expanded') === 'true')).toBe(true)
  const entries = [...dom.container.querySelectorAll<HTMLElement>('nav [data-settings-target]')]
  const targets = visibleSettingsSections('').flatMap(item => [item.id, ...('subpages' in item ? item.subpages.map(child => `${item.id}:${child.field}`) : [])])
  expect(entries.map(entry => entry.dataset.settingsTarget)).toEqual(['overview', ...targets])
  expect(entries.every(entry => !entry.closest('[hidden]'))).toBe(true)
  expect(group('agents').getAttribute('aria-expanded')).toBe('true')
  expect([...node('#settings-nav-agents').querySelectorAll<HTMLElement>('[data-settings-target]')].map(item => item.dataset.settingsTarget)).toEqual(['agents', 'agents:providers', 'agents:executors', 'continuity', 'a2a', 'derived-actions'])
  expect([...node('[data-settings-directory] [data-settings-group="agents"]').querySelectorAll('[data-settings-section]')].map(item => item.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Runtime'), expect.stringContaining('Derived actions'), expect.stringContaining('Session recovery')]))
  expect([...dom.container.querySelectorAll('[data-settings-group-toggle]')].slice(0,3).map(item => item.getAttribute('aria-label') ?? item.textContent)).toEqual(['Preferences','Messages','Extensions'])
  expect(node('nav [data-settings-target="hosts"]').textContent).toBe('Mesh')
  expect(node('nav [data-settings-target="agents"]').textContent).toBe('Runtime')
  expect(node('nav [data-settings-target="continuity"]').textContent).toBe('Session recovery')
  expect(dom.container.querySelector('[data-standalone]')).toBeNull()
  for (const obsolete of ['Resources', 'Environments']) expect(toggles.map(toggle => toggle.textContent)).not.toContain(obsolete)
})

it('an exact field search reveals its original advanced disclosure and keeps the draft', async () => {
  const save = vi.spyOn(api.config, 'save').mockResolvedValue(undefined)
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="continuity" />)
  const details = node<HTMLDetailsElement>('[data-continuity-retry-settings]')
  const field = node<HTMLElement>('[data-settings-field="retryMaxAttempts"]')
  const input = node<HTMLInputElement>('[aria-label="Additional retries"]')
  expect(details.open).toBe(false)
  await query('Additional retries')
  await dom.click('[data-settings-search-result="continuity:retryMaxAttempts"]')
  expect(node('[data-settings-field="retryMaxAttempts"]')).toBe(field)
  expect(details.open).toBe(true)
  expect(document.activeElement).toBe(field)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '7')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await dom.click('[aria-label="Clear settings search"]')
  expect(node('[aria-label="Additional retries"]')).toBe(input)
  expect(input.value).toBe('7')
  expect(details.open).toBe(true)
  await query('execution')
  expect(node('[data-settings-search-section="continuity"] strong').textContent).toBe('Session recovery')
  await dom.click('[data-settings-search-section="continuity"]')
  await dom.click('[aria-label="Clear settings search"]')
  expect(node('[aria-label="Additional retries"]')).toBe(input)
  expect(input.value).toBe('7')
  await query('agents')
  expect(node('[data-settings-search-section="agents"] strong').textContent).toBe('Runtime')
  await dom.click('[data-settings-search-section="agents"]')
  expect(node('.settings-content__header h2').textContent).toBe('Executors')
  expect(node('.settings-content__breadcrumb').textContent).toBe('Agent / Runtime')
  await dom.click('[aria-label="Clear settings search"]')
  expect(node('[aria-label="Additional retries"]')).toBe(input)
  expect(input.value).toBe('7')
  expect(group('agents').getAttribute('aria-expanded')).toBe('true')
  expect(save).not.toHaveBeenCalled()
})

it('six domains keep their actual landmarks, independent mobile entry and original editors', async () => {
  const save = vi.spyOn(api.config, 'save').mockResolvedValue(undefined)
  await dom.render(<SettingsPanel onClose={() => {}} />)
  const names = ['Preferences', 'User Interface', 'Agent', 'Organization', 'Attention Operations', 'Infra']
  for (const scope of ['nav', '[data-settings-directory]']) {
    const headings = Array.from(node(scope).querySelectorAll<HTMLElement>('[data-settings-domain]'))
    expect(headings.map(item => item.dataset.settingsDomain), 'six domain landmarks').toEqual(names)
    expect(headings.map(item => item.dataset.settingsGroup ?? item.querySelector<HTMLElement>('[data-settings-group]')?.dataset.settingsGroup)).toEqual(['preferences', 'messages', 'agents', 'human-context', 'work', 'space'])
  }
  const jump = [...node('.settings-domain-index').querySelectorAll('button')]
  expect(jump.map(b => b.textContent)).toEqual(names)
  for (const button of jump) {
    await act(async () => button.click())
    expect(document.activeElement?.getAttribute('data-settings-domain')).toBe(button.textContent)
  }
  await query('User Interface')
  expect(node('nav [data-settings-target="mobile"]').closest('[data-settings-group]')?.getAttribute('data-settings-group'), 'Mobile belongs to the interface domain').toBe('mobile')
  expect(dom.container.querySelector('nav [data-settings-target="devices"]')).toBeNull()
  await query('session recovery')
  expect(node('[data-settings-search-section]').dataset.settingsSearchSection).toBe('continuity')
  await query('会话恢复')
  expect(node('[data-settings-search-section]').dataset.settingsSearchSection).toBe('continuity')
  await query('Agent Context')
  expect(node('[data-settings-search-section="context-subscriptions"] small').textContent).toBe('Organization / Mote / Agent Context')
  await query('Human Context')
  expect(node('[data-settings-search-section="context-sources"] small').textContent).toBe('Organization / Human / Human Context')
  expect(dom.container.querySelectorAll('[data-settings-pane]')).toHaveLength(0)
  expect(useAppStore.getState().detectExecutors).not.toHaveBeenCalled()
  expect(useAppStore.getState().checkHost).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('collapses whole domains, keeps subgroup choices and exposes Browser only under Infra', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} />)
  const domain = (name: string) => node<HTMLButtonElement>(`[data-settings-domain-toggle="${name}"]`)
  const entry = (id: string) => node<HTMLElement>(`nav [data-settings-target="${id}"]`)
  expect(entry('browser').closest('[data-settings-domain]')?.getAttribute('data-settings-domain'), 'Browser belongs to Infra').toBe('Infra')
  expect(entry('capsule').closest('[data-settings-domain]')?.getAttribute('data-settings-domain')).toBe('User Interface')
  expect(node('nav [data-settings-group="capsule"]').textContent?.match(/Capsule/g)).toHaveLength(1)
  await act(async () => domain('Attention Operations').click())
  for (const id of ['focus', 'survey', 'goals', 'notes']) expect(entry(id).closest('[hidden]')).not.toBeNull()
  expect(entry('topic').closest('[hidden]')).toBeNull()
  await act(async () => group('browser-use').click())
  await act(async () => domain('Infra').click())
  await query('browser')
  expect(entry('browser').closest('[hidden]')).toBeNull()
  await dom.click('[aria-label="Clear settings search"]')
  expect(domain('Infra').getAttribute('aria-expanded')).toBe('false')
  await act(async () => domain('Infra').click())
  expect(group('browser-use').getAttribute('aria-expanded')).toBe('false')
  await dom.click('[data-settings-section="browser"]')
  expect(entry('browser').closest('[hidden]')).toBeNull()
  expect(node('.settings-content__breadcrumb').textContent).toBe('Infra / Browser')
})

it('routes the original Survey system setting to the single Browser action', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} navigationRequest={{ section: 'survey', field: 'default-browser' }} />)
  expect(node('[data-settings-field="default-browser"]').closest('[data-settings-pane]')?.getAttribute('data-settings-pane')).toBe('browser')
  expect(dom.container.querySelector('[data-settings-pane="survey"]')).toBeNull()
  expect(node('nav [data-settings-target="browser"]').getAttribute('aria-current')).toBe('page')
})

it('keeps the compact overview bound to the saved mode and the full original destinations', async () => {
  useAppStore.setState({ config: { ...composerConfig, appearance: { ...composerConfig.appearance, appAppearance: 'dark', terminalFontSize: 16 } } })
  await dom.render(<SettingsPanel onClose={() => {}} />)
  const shortcut = node('[data-settings-shortcut="appearance"] .settings-overview__fact')
  expect(shortcut.querySelector('[aria-hidden]')?.textContent, 'compact saved mode').toBe('Dark')
  expect(shortcut.title).toContain('Terminal 16px')
  expect(node('[data-settings-section="appearance"] .settings-overview__fact').title).toBe(shortcut.title)
  const ui = node('[data-settings-directory] [data-settings-domain="User Interface"]').parentElement!
  expect([...ui.querySelectorAll<HTMLElement>('[data-single]')].map(group => group.dataset.settingsGroup)).toEqual(['capsule', 'toolkit', 'mobile'])
  expect(ui.querySelector('[data-settings-section="notes"]')).toBeNull()
  await dom.click('[data-settings-section="toolkit"]')
  expect(node('.settings-content__title').textContent).toBe('Toolkit Library')
})

it.each([
  ['Providers', 'agents:providers'],
  ['Executors', 'agents:executors'],
  ['Workflows', 'goals:goal-workflows']
])('opens the exact subpage %s first and returns to its result without a missing-field error', async (title, target) => {
  await dom.render(<SettingsPanel onClose={() => {}} />)
  await query(title)
  const first = node('[data-settings-search-results] button')
  expect(first.dataset.settingsSearchResult).toBe(target)
  await act(async () => first.click())
  expect(node('.settings-content__title').textContent).toBe(title)
  expect(node('nav [aria-current="page"]').dataset.settingsTarget).toBe(target.split(':')[0])
  expect(node('.settings-content__header .settings-search-return').querySelector('[role="status"]')).toBeNull()
  await dom.click('.settings-search-return button')
  expect(document.activeElement).toBe(node('[data-settings-search-results] button'))
})

it('restores the Goals view opened from Overview after searching within its Workflows child', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} />)
  await dom.click('[data-settings-directory] [data-settings-section="goals"]')
  const pane = node('[data-settings-pane="goals"]')
  pane.scrollTop = 135
  await query('Workflow dispatch limits')
  await dom.click('[data-settings-search-result="goals:goal-workflow-budget"]')
  expect(node('.settings-content__title').textContent).toBe('Workflows')
  await dom.click('[aria-label="Clear settings search"]')
  expect(node('nav [aria-current="page"]').dataset.settingsTarget).toBe('goals')
  expect(node('.settings-content__title').textContent).toBe('Goals')
  expect(node('[data-settings-pane="goals"]')).toBe(pane)
  expect(pane.scrollTop).toBe(135)
})

it.each(['[data-settings-domain-toggle="Infra"]', '[data-settings-group-toggle="cluster"]'])('reveals a directory destination after reopening %s exactly once', async toggle => {
  await dom.render(<SettingsPanel onClose={() => {}} />)
  const nav = node('nav[aria-label="Settings sections"]')
  const row = node('nav [data-settings-target="hosts"]')
  Object.defineProperty(nav, 'clientHeight', { configurable: true, value: 400 })
  nav.getBoundingClientRect = () => new DOMRect(0, 0, 220, 400)
  row.getBoundingClientRect = () => new DOMRect(0, 1000 - nav.scrollTop, 220, 28)
  await dom.click(toggle)
  await dom.click('[data-settings-directory] [data-settings-section="hosts"]')
  expect(row.closest('[hidden]')).toBeNull()
  expect(row.getBoundingClientRect().bottom).toBe(400)
  nav.scrollTop = 20
  await dom.click('[data-settings-group-toggle="messages"]')
  expect(nav.scrollTop).toBe(20)
})

it('waits for the actual Node identity before locating its monitoring disclosure', async () => {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const owner = { runtimeId: 'local-runtime', ownerInstanceId: 'local-instance', alias: 'local' }
  vi.spyOn(api.nodePublishing, 'call').mockImplementation(async () => {
    await wait
    return { node: owner, policyRevision: 'revision', resourcesShared: false, roots: [], landing: null } as never
  })
  vi.spyOn(api.nodePublishing, 'owner').mockResolvedValue({ node: owner, policyRevision: 'revision', operation: null,
    policy: { alias: 'local', shareResources: false, allowedPaths: [], deniedPaths: [], defaultPath: null } } as never)
  await dom.render(<SettingsPanel onClose={() => {}} />)
  await query('Node')
  await dom.click('[data-settings-search-result="network-node:monitoring"]')
  await vi.waitFor(() => expect(dom.container.querySelector('.network-node-identity')).toBeTruthy())
  const warning = () => dom.container.querySelector('.settings-search-return [role="status"]')
  expect(warning()).toBeNull()
  await act(async () => release())
  const monitor = node<HTMLDetailsElement>('[data-settings-field="monitoring"]')
  expect(monitor.open).toBe(true)
  expect(monitor.hasAttribute('data-settings-search-highlight')).toBe(true)
  expect(warning()).toBeNull()
})
