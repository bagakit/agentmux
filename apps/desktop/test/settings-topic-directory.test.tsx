// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { TopicFilesTool } from '../src/renderer/src/components/TopicFilesTool'
import { settingsNavGroups } from '../src/renderer/src/components/settings/settings-modules'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { directoryIdentity } from '../src/shared/space-addresses'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

vi.mock('../src/renderer/src/components/settings/ToolkitScriptEditor', () => ({ default: () => <textarea /> }))

const dom = composerDOM()
const project = composerConfig.workspaces[0]!
const scratch = { ...project, id: SCRATCH_WORKSPACE_ID, name: 'Topics' }

it('both Work settings routes open the exact existing Topic directory', async () => {
  const groups = settingsNavGroups('')
  expect(groups.find(group => group.id === 'work')?.items.map(item => item.id)).toContain('topic')
  expect(groups.find(group => group.id === 'know')?.items.map(item => item.id)).not.toContain('topic')
  const close = vi.fn(), writes = vi.spyOn(api.config, 'save')
  useAppStore.setState({ config: { ...composerConfig, workspaces: [project, scratch] }, activeWorkspaceId: project.id, mainSurface: 'workbench', loading: false })
  await dom.render(<SettingsPanel initialSection="space" onClose={close} />)
  for (const section of ['space', 'topic']) {
    await dom.click(`nav [data-settings-target="${section}"]`)
    const action = `[data-settings-pane="${section}"] [data-open-topic-directory]`
    expect(dom.container.querySelector(action)?.textContent).toContain('Open Topic directory')
    await dom.click(action)
    expect(useAppStore.getState()).toMatchObject({ activeWorkspaceId: scratch.id, workspaceTool: 'files-branches', toolsOpen: true,
      workbenchSpaceSelection: { spaceId: directoryIdentity(scratch.hostId, scratch.path), workspaceId: scratch.id, topicId: null } })
  }
  expect(writes).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledTimes(2)
})

it('offers Open Space with the original workspace and draft when the Topic directory is unconfirmed', async () => {
  useAppStore.setState({ activeWorkspaceId: project.id, mainSurface: 'workbench', loading: false })
  const initial = useAppStore.getState(), close = vi.fn()
  await dom.render(<SettingsPanel initialSection="space" onClose={close} />)
  expect(dom.container.querySelector('[data-open-topic-directory]')).toBeNull()
  const action = '[data-settings-pane="space"] [data-workflows-manage="topics"]'
  expect(dom.container.querySelector(action)?.textContent).toContain('Open Space')
  expect(dom.container.querySelector(action)?.textContent).toContain('The Topic directory is unavailable')
  await dom.click(action)
  const current = useAppStore.getState()
  expect(current.activeWorkspaceId).toBe(project.id)
  expect(current.sessions).toBe(initial.sessions)
  expect(current.agentComposerDrafts).toBe(initial.agentComposerDrafts)
  expect(close).toHaveBeenCalledOnce()
})

it('applies the saved preference to the next Topic Files panel and preserves the current view', async () => {
  useAppStore.setState({ config: { ...composerConfig, workspaces: [project, scratch] }, loading: false })
  const write = vi.spyOn(api.config, 'save').mockImplementation(async next => next)
  const files = (key: string) => <TopicFilesTool key={key} workspace={scratch} visible={false} isScratch actions={null} />
  await dom.render(<><SettingsPanel initialSection="topic" onClose={() => {}} />{files('current')}</>)
  const tab = (view: string) => dom.container.querySelector(`[data-surface-mode="${view}"]`)!
  expect(tab('topics').getAttribute('aria-selected')).toBe('true')
  expect(dom.container.querySelector('.topic-navigation-panel__knowledge')).toBeNull()
  await dom.click('input[name="topic-directory-initial-view"][value="knowledge"]')
  await dom.click('[data-settings-pane="topic"] [data-settings-save-bar] button')
  expect(write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ topicDirectoryInitialView: 'knowledge' }), expect.objectContaining({ topicDirectoryInitialView: 'topics' }))
  expect(tab('topics').getAttribute('aria-selected')).toBe('true')
  await dom.render(files('next'))
  expect(tab('knowledge').getAttribute('aria-selected')).toBe('true')
  expect(dom.container.querySelector('.topic-navigation-panel__knowledge')?.hasAttribute('hidden')).toBe(false)
})
