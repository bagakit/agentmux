// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/src/components/settings/ToolkitScriptEditor', () => ({ default: () => <textarea /> }))
import { configOwnerFixture } from './helpers/config-owner-fixture'
import { SettingsPanel, visibleSettingsSections } from '../src/renderer/src/components/SettingsPanel'
import { settingsCatalog, settingsNavGroups } from '../src/renderer/src/components/settings/settings-modules'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar'
import { GoalsCommonActions } from '../src/renderer/src/components/GoalsCommonActions'
import { api } from '../src/renderer/src/lib/api'
import { readPmoTeamsTopicFloatingState, requestPmoTeamsTopicFloatingClose } from '../src/renderer/src/lib/pmo-teams-topic-floating'
import { useAppStore } from '../src/renderer/src/store'
import { applyConfigEdit } from '../src/shared/config-edit'
import type { AppConfig } from '../src/shared/contracts'
import { configureGoalsCommonActions } from '../src/main/settings-preferences-control'
import { openSettingsDestination } from './helpers/settings-destination'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
beforeEach(() => useAppStore.setState({ config: structuredClone(composerConfig), sessions: [composerSession()], tabs: {}, layouts: {}, loading: false,
  mainSurface: 'workbench', detectExecutors: async () => {}, checkHost: async () => {} }))
async function section(id: string) { await dom.click(`nav [data-settings-target="${id}"]`) }
const pane = (id: string) => dom.container.querySelector<HTMLElement>(`[data-settings-pane="${id}"]`)!
const checkbox = () => pane('goals').querySelector<HTMLInputElement>('[aria-label="Collapse common actions"]')!
async function save(id: 'space' | 'goals') {
  const label = id === 'space' ? 'Save project display' : 'Save common actions'
  const action = [...pane(id).querySelectorAll<HTMLButtonElement>('[data-settings-save-bar] button')].find(button => button.textContent === label)
  expect(action, label).toBeDefined()
  await act(async () => action!.click())
}
function commonActionsTransaction() {
  return vi.spyOn(api.config, 'configureGoalsCommonActions').mockImplementation(async input => {
    const { owner } = await configOwnerFixture(useAppStore.getState().config!)
    return configureGoalsCommonActions(owner, input)
  })
}

function transaction() {
  return vi.spyOn(api.config, 'save').mockImplementation(async (next, expected) => {
    const saved = applyConfigEdit(useAppStore.getState().config!, expected!, next)
    useAppStore.setState({ config: saved }); return saved
  })
}

it('Project and Topic share Infra / Space while keeping their own routes and editors', async () => {
  const group = settingsNavGroups('').find(group => group.id === 'space')
  expect(group?.domain).toBe('Infra')
  expect(group?.items.map(module => [module.id, module.title])).toEqual([['space', 'Project'], ['topic', 'Topic']])
  for (const word of ['work', 'topic', 'project']) expect(visibleSettingsSections(word).some(module => module.id === 'space')).toBe(true)
  await dom.render(<SettingsPanel onClose={() => {}} />)
  expect(dom.container.querySelectorAll('#settings-overview-space')).toHaveLength(1)
  expect(dom.container.querySelectorAll('[data-settings-pane]')).toHaveLength(0)
  await section('space')
  expect(pane('space').querySelectorAll('[data-workflows-manage]')).toHaveLength(2)
  expect(pane('space').querySelectorAll('[data-workflows-manage] [data-semantic-icon="action.open-external"]')).toHaveLength(0)
  expect(pane('space').querySelectorAll('input[name=space-rail-density]')).toHaveLength(3)
  expect(pane('space').textContent).toContain('Saved: Comfortable')
  expect(dom.container.querySelector('[data-settings-pane="goals"]')).toBeNull()
})

it('Chinese search terms find the matching Attention Operations and Infra settings', () => {
  for (const [query, id] of [
    ['聚焦', 'focus'], ['网页调研', 'survey'], ['工作流模板', 'goals'], ['话题知识', 'topic'],
    ['定时任务', 'automation'], ['消息触发', 'automation-hooks'], ['承诺', 'automation-matters'], ['持续推进', 'automation-progress'],
    ['恢复后继续', 'automation-continuation'], ['自动跟进', 'automation-check-in'],
    ['跨设备工作', 'remote-execution'], ['网络拓扑', 'hosts'], ['远程视图', 'devices'], ['节点配置', 'network-node']
  ] as const) {
    expect(visibleSettingsSections(query).map(module => module.id), query).toContain(id)
  }
})

it('View Mesh keeps its original network destination and preserves the Project draft', async () => {
  const close = vi.fn(), write = transaction()
  await dom.render(<SettingsPanel onClose={close} initialSection="space" />)
  await dom.click('input[name=space-rail-density][value=dense]')
  await dom.click('[data-workflows-manage=projects]')
  expect(dom.container.querySelector('[data-settings-page]')?.getAttribute('data-settings-page')).toBe('hosts')
  expect(close).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled()
  expect(pane('space').hidden).toBe(true)
  await section('space')
  expect(pane('space').querySelector<HTMLInputElement>('input[value=dense]')!.checked).toBe(true)
  expect(pane('space').textContent).toContain('Unsaved changes')
})

it('Project guides and search terms point to real fields without performing their actions', async () => {
  const close = vi.fn(), write = transaction()
  await dom.render(<SettingsPanel initialSection="space" onClose={close} />)
  const guide = pane('space').querySelector('[data-settings-field="project-worktrees"]')!.closest('details')!
  expect(guide.open).toBe(false)
  expect(guide.querySelector('[data-settings-save-bar], button')).toBeNull()
  for (const [query, field, kind] of [
    ['项目知识', 'project-knowledge', 'info'],
    ['Worktrees & Branches', 'project-worktrees', 'info'],
    ['主机项目', 'project-hosts', 'action']
  ] as const) {
    const match = settingsCatalog.searchResults(query).find(result => result.module.id === 'space')
    expect(match?.targets).toContainEqual(expect.objectContaining({ id: field, kind }))
    expect(pane('space').querySelector(`[data-settings-field="${field}"]`)?.textContent).toBeTruthy()
    const search = dom.container.querySelector<HTMLInputElement>('[aria-label="Search settings"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, query)
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await dom.click(`[data-settings-search-result="space:${field}"]`)
    const target = pane('space').querySelector(`[data-settings-field="${field}"]`)!
    expect(document.activeElement).toBe(target)
    expect(guide.contains(target)).toBe(kind === 'info')
    if (kind === 'info') {
      expect(guide.open).toBe(true)
      guide.open = false
    }
  }
  expect(close).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('named management buttons consume original surface/floating owner without changing saved config or healthy Runs', async () => {
  const close = vi.fn(), write = transaction(), initial = useAppStore.getState()
  await dom.render(<SettingsPanel onClose={close} initialSection="space" />)
  await section('survey'); await openSettingsDestination(dom.container, 'survey')
  expect(useAppStore.getState().mainSurface).toBe('survey')
  await section('space'); await dom.click('[data-workflows-manage=topics]')
  expect(useAppStore.getState().mainSurface).toBe('workbench')
  await section('mote'); await openSettingsDestination(dom.container, 'mote')
  expect(readPmoTeamsTopicFloatingState()?.open).toBe(true)
  requestPmoTeamsTopicFloatingClose()
  expect(close).toHaveBeenCalledTimes(3)
  expect(write).not.toHaveBeenCalled()
  expect(useAppStore.getState().config).toBe(initial.config)
  expect(useAppStore.getState().sessions).toBe(initial.sessions)
  expect(useAppStore.getState().tabs).toBe(initial.tabs)
})

it('Space save reaches actual project rail and Goals save reaches actual collapsed common actions', async () => {
  transaction()
  const write = commonActionsTransaction()
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="space" />)
  await dom.click('input[name=space-rail-density][value=dense]'); await save('space')
  expect(useAppStore.getState().config!.projectRailDensity).toBe('dense')
  await dom.render(<WorkspaceSidebar />)
  expect(dom.container.querySelector('[data-rail-density=dense]')).not.toBeNull()
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="goals" />)
  await dom.click('[aria-label="Collapse common actions"]'); await save('goals')
  expect(write).toHaveBeenCalledTimes(1)
  await act(async () => { await write.mock.results[0]!.value })
  expect(useAppStore.getState().config!.goalsCommonActions?.collapsed).toBe(true)
  await dom.render(<GoalsCommonActions />)
  expect(dom.container.querySelector('.goals-common')).not.toBeNull()
  expect(dom.container.querySelector('[aria-label="Expand common actions"]')).not.toBeNull()
})

it('Goals saves only authored collapsed field and preserves concurrent empty or reordered items', async () => {
  const write = commonActionsTransaction()
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="goals" />)
  await dom.click('[aria-label="Collapse common actions"]')
  await act(async () => useAppStore.setState({ config: { ...useAppStore.getState().config!, goalsCommonActions: { items: [], collapsed: false }, copyPathsAsAbsolute: true } }))
  expect(checkbox().checked).toBe(true)
  await save('goals')
  expect(write).toHaveBeenCalledTimes(1)
  await act(async () => { await write.mock.results[0]!.value })
  expect(useAppStore.getState().config!.goalsCommonActions).toEqual({ items: [], collapsed: true })
  expect(useAppStore.getState().config!.copyPathsAsAbsolute).toBe(true)
  await section('focus'); await section('goals')
  expect(checkbox().checked).toBe(true)
})

it('same-field conflict and durable failure retain the edited choice and expose the actual error', async () => {
  let live: AppConfig = { ...composerConfig, projectRailDensity: 'compact' }
  useAppStore.setState({ config: live })
  vi.spyOn(api.config, 'save').mockImplementation(async (next, expected) => applyConfigEdit(live, expected!, next))
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="space" />)
  await dom.click('input[name=space-rail-density][value=dense]')
  live = { ...live, projectRailDensity: 'default' }
  await act(async () => useAppStore.setState({ config: live }))
  await save('space')
  expect(pane('space').querySelector<HTMLInputElement>('input[value=dense]')!.checked).toBe(true)
  expect(pane('space').querySelector('[role=alert]')?.textContent).toContain('changed since')
  expect(live.projectRailDensity).toBe('default')
  vi.spyOn(api.config, 'configureGoalsCommonActions').mockRejectedValue(new Error('Controlled durable save failed'))
  await section('goals'); await dom.click('[aria-label="Collapse common actions"]'); await save('goals')
  expect(checkbox().checked).toBe(true)
  expect(pane('goals').querySelector('[role=alert]')?.textContent).toContain('Controlled durable save failed')
  expect(useAppStore.getState().config!.goalsCommonActions).toBeUndefined()
})

it('pending Save keeps later input dirty and uses the original expected value', async () => {
  let finish!: (saved: AppConfig) => void
  const write = vi.spyOn(api.config, 'configureGoalsCommonActions').mockImplementation(() => new Promise(resolve => { finish = resolve }))
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="goals" />)
  await dom.click('[aria-label="Collapse common actions"]'); await save('goals')
  expect(pane('goals').querySelector('.settings-goals-actions__save')?.textContent).toContain('Saving Common actions')
  await dom.click('[aria-label="Collapse common actions"]')
  const [request] = write.mock.calls[0]!
  expect(request.directory?.collapsed).toBe(true)
  expect(request.expected).toBeNull()
  const { owner } = await configOwnerFixture(useAppStore.getState().config!)
  const saved = await configureGoalsCommonActions(owner, request)
  await act(async () => finish(saved))
  expect(checkbox().checked).toBe(false)
  expect(pane('goals').querySelector('.settings-goals-actions__save')?.textContent).toContain('Common actions: unsaved changes')
})
