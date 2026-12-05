// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_NOTEBOOK_ID, emptyNotebookState } from '@agentmux/core/notebook-catalog'
vi.mock('../src/renderer/src/components/settings/ToolkitScriptEditor', () => ({ default: () => <textarea /> }))
import { SettingsPanel, visibleSettingsSections } from '../src/renderer/src/components/SettingsPanel'
import { settingsCatalog, settingsNavGroups } from '../src/renderer/src/components/settings/settings-modules'
import { GlobalRecallSurface } from '../src/renderer/src/components/GlobalRecallSurface'
import { useNotebookLibrary } from '../src/renderer/src/lib/notebook-library'
import { readPmoTeamsTopicFloatingState, requestPmoTeamsTopicFloatingClose } from '../src/renderer/src/lib/pmo-teams-topic-floating'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { openSettingsDestination } from './helpers/settings-destination'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
beforeEach(() => {
  requestPmoTeamsTopicFloatingClose()
  useAppStore.setState({ config: structuredClone(composerConfig), sessions: [composerSession()], tabs: {}, layouts: {}, loading: false,
    mainSurface: 'workbench', recallNotebookId: 'research', recallNoteId: 'research-page',
    surveyZoneSelection: { zoneId: 'retained-webpage', selection: [], active: null },
    detectExecutors: async () => {}, checkHost: async () => {} })
  const library = emptyNotebookState()
  library.notebooks.research = { notebookId: 'research', name: 'Research journal', createdAt: 1 }
  library.pages.kept = { noteId: 'kept', notebookId: DEFAULT_NOTEBOOK_ID, parentNoteId: null, title: 'Saved from research',
    resource: { hostId: 'local', workspaceId: composerConfig.workspaces[0]!.id, workspacePath: composerConfig.workspaces[0]!.path, path: 'saved.note.json' },
    createdAt: 1, updatedAt: 1, sources: [], topics: [] }
  useNotebookLibrary.setState({ state: library, issue: null })
})
const section = (id: string) => dom.click(`nav [data-settings-target="${id}"]`)
it('the catalog and Overview separate Attention Operations from Infra and Organization', async () => {
  const groups = settingsNavGroups('')
  expect(groups.map(group => group.id)).toEqual([
    'preferences', 'messages', 'capsule', 'toolkit', 'mobile', 'agents',
    'human-context', 'mote', 'connectors', 'work', 'space', 'browser-use', 'automation', 'cluster'
  ])
  expect(groups.find(group => group.id === 'mote')?.items.map(module => module.id)).toEqual(['mote', 'mote-threads', 'mote-promotion', 'context-subscriptions'])
  expect(groups.find(group => group.id === 'work')?.items.map(module => module.id)).toEqual(['focus', 'survey', 'goals', 'notes'])
  expect(groups.find(group => group.id === 'space')?.items.map(module => module.id)).toEqual(['space', 'topic'])
  for (const [query, id] of [['SOUL', 'mote'], ['research', 'survey'], ['notebook', 'notes']])
    expect(visibleSettingsSections(query!).some(module => module.id === id)).toBe(true)
  await dom.render(<SettingsPanel onClose={() => {}} />)
  const headings = [...dom.container.querySelectorAll('[data-settings-directory] .settings-overview__group > header h3')].map(node => node.textContent)
  expect(headings).toEqual(groups.map(group => group.title))
  expect(headings).not.toContain('Workflows')
  expect(headings).not.toContain('Saved configuration')
  const recall = dom.container.querySelectorAll('[data-settings-directory] [data-settings-section="notes"]')
  expect(recall).toHaveLength(1)
  expect(recall[0]?.textContent).toContain('Recall')
  await section('space')
  expect([...dom.container.querySelectorAll('[data-workflows-manage]')].map(node => node.getAttribute('data-workflows-manage'))).toEqual(['topics', 'projects'])
})

it('Survey and Mote use original surface and floating owners; navigation does not write config or guess a content target', async () => {
  const close = vi.fn(), writes = vi.spyOn(api.config, 'save'), initial = useAppStore.getState(), library = useNotebookLibrary.getState().state
  await dom.render(<SettingsPanel onClose={close} initialSection="survey" />)
  await openSettingsDestination(dom.container, 'survey')
  expect(useAppStore.getState().mainSurface).toBe('survey')
  expect(useAppStore.getState().surveyZoneSelection).toBe(initial.surveyZoneSelection)
  expect(useAppStore.getState().recallNotebookId).toBe('research')
  await section('mote'); await openSettingsDestination(dom.container, 'mote')
  expect(readPmoTeamsTopicFloatingState().open).toBe(true)
  requestPmoTeamsTopicFloatingClose()
  expect(close).toHaveBeenCalledTimes(2)
  expect(writes).not.toHaveBeenCalled()
  expect(useAppStore.getState().config).toBe(initial.config)
  expect(useAppStore.getState().sessions).toBe(initial.sessions)
  expect(useAppStore.getState().tabs).toBe(initial.tabs)
  expect(useNotebookLibrary.getState().state).toBe(library)
})

it('Recall guide links reveal the matching text while preserving the Note draft and selection', async () => {
  const close = vi.fn(), save = vi.spyOn(api.config, 'save'), write = vi.spyOn(api.notebooks, 'apply')
  await dom.render(<SettingsPanel onClose={close} />)
  const entry = 'nav [data-settings-target="notes"]'
  expect(dom.container.querySelectorAll(entry)).toHaveLength(1)
  expect(dom.container.querySelector(entry)?.textContent).toBe('Recall')
  expect(dom.container.querySelectorAll('nav [data-settings-target^="notes:"]').length, 'Recall guides stay out of navigation').toBe(0)
  await section('notes')
  expect(dom.container.querySelector(entry)?.getAttribute('aria-current')).toBe('page')
  expect(dom.container.querySelector('[data-settings-field="daily"]')?.closest('details')?.open).toBe(false)
  const selector = 'input[aria-label="Notes body text size"]'
  const editor = dom.container.querySelector<HTMLInputElement>(selector)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(editor, '21')
    editor.dispatchEvent(new Event('input', { bubbles: true }))
  })
  for (const [query, field, title] of [
    ['日记', 'daily', 'Daily'], ['知识卡', 'thought-card', 'ThoughtCard'], ['双向链接', 'bilink', 'BiLink']
  ] as const) {
    const match = settingsCatalog.searchResults(query).find(result => result.module.id === 'notes')
    expect(match?.targets).toContainEqual(expect.objectContaining({ id: field, kind: 'info', title }))
    const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Search settings"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await dom.click(`[data-settings-search-result="notes:${field}"]`)
    const guide = dom.container.querySelector(`[data-settings-field="${field}"]`)
    expect(guide?.textContent).toContain(title)
    expect(guide?.closest('details')?.open).toBe(true)
    expect(document.activeElement).toBe(guide)
    expect(dom.container.querySelector('.settings-content__title')?.textContent).toBe('Recall')
    expect(dom.container.querySelector(selector)).toBe(editor)
    expect(editor.value).toBe('21')
  }
  expect(useAppStore.getState()).toMatchObject({ mainSurface: 'workbench', recallNotebookId: 'research', recallNoteId: 'research-page' })
  expect(close).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('a direct Recall guide request still opens its paragraph in the Recall editor', async () => {
  await dom.render(<SettingsPanel navigationRequest={{ section: 'notes', field: 'thought-card' }} onClose={() => {}} />)
  const guide = dom.container.querySelector('[data-settings-pane="notes"] [data-settings-field="thought-card"]')
  expect(guide?.closest('details')?.open).toBe(true)
  expect(document.activeElement).toBe(guide)
  expect(dom.container.querySelector('.settings-content__title')?.textContent).toBe('Recall')
})

it('Open Recall preserves the selected page and workface even while its saved notebook is unconfirmed', async () => {
  const selection = { zoneId: 'reading-zone', selection: [{ tabId: 'reading-tab', regionId: 'note-region' }], active: { tabId: 'reading-tab', regionId: 'note-region' } }
  useAppStore.setState({ recallZoneSelection: selection })
  const writes = vi.spyOn(api.config, 'save')
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="notes" />)
  await openSettingsDestination(dom.container, 'notes')
  expect(useAppStore.getState()).toMatchObject({ mainSurface: 'recall', recallNotebookId: 'research', recallNoteId: 'research-page' })
  expect(useAppStore.getState().recallZoneSelection).toBe(selection)
  useAppStore.setState({ mainSurface: 'workbench', recallNotebookId: 'unconfirmed' })
  await openSettingsDestination(dom.container, 'notes')
  expect(useAppStore.getState()).toMatchObject({ mainSurface: 'recall', recallNotebookId: 'unconfirmed', recallNoteId: 'research-page' })
  expect(useAppStore.getState().recallZoneSelection).toBe(selection)
  expect(writes).not.toHaveBeenCalled()
})

it('With no selection the Recall surface opens the original 随手记 with existing pages intact', async () => {
  useAppStore.setState({ recallNotebookId: null, recallNoteId: null, recallZoneSelection: null })
  const initial = useAppStore.getState(), library = useNotebookLibrary.getState().state, close = vi.fn()
  const writes = vi.spyOn(api.notebooks, 'apply')
  await dom.render(<SettingsPanel onClose={close} initialSection="notes" />)
  await openSettingsDestination(dom.container, 'notes')
  const current = useAppStore.getState()
  expect(current.mainSurface).toBe('recall')
  expect(current.recallNotebookId).toBeNull()
  expect(current.recallNoteId).toBeNull()
  expect(current.surveyZoneSelection).toBe(initial.surveyZoneSelection)
  expect(current.recallZoneSelection).toBeNull()
  expect(close).toHaveBeenCalledOnce()
  await dom.render(<GlobalRecallSurface catalog={null} projection={null} selection={current.recallZoneSelection} />)
  expect(useAppStore.getState().recallNotebookId).toBe(DEFAULT_NOTEBOOK_ID)
  expect(dom.container.querySelector('.survey-notebook-home')).not.toBeNull()
  expect(dom.container.textContent).toContain('随手记')
  expect(dom.container.textContent).toContain('Saved from research')
  expect(useNotebookLibrary.getState().state?.notebooks.research?.name).toBe('Research journal')
  expect(useNotebookLibrary.getState().state).toBe(library)
  expect(useAppStore.getState().config).toBe(initial.config)
  expect(useAppStore.getState().tabs).toBe(initial.tabs)
  expect(useAppStore.getState().sessions).toBe(initial.sessions)
  expect(writes).not.toHaveBeenCalled()
})

it('visiting the new management modules keeps the original Space draft and causes no incremental Notebook reads or writes', async () => {
  const read = vi.spyOn(api.notebooks, 'read'), write = vi.spyOn(api.notebooks, 'apply'), close = vi.fn()
  await dom.render(<SettingsPanel onClose={close} initialSection="space" />)
  await dom.click('input[name=space-rail-density][value=dense]')
  const originalPane = dom.container.querySelector('[data-settings-pane="space"]')
  for (const id of ['mote', 'survey', 'notes']) await section(id)
  const trigger = dom.container.querySelector('[aria-label="Settings section"]')!
  await act(async () => trigger.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', buttons: 0 })))
  expect(document.querySelector('[role="menu"] [data-settings-target="notes"]')?.textContent).toBe('Recall')
  expect(document.querySelector('[role="menu"] [data-settings-target^="notes:"]')).toBeNull()
  expect(document.querySelector('[role="menu"] [data-settings-target="mote"]')?.textContent).toBe('Motes')
  const project = document.querySelector<HTMLElement>('[role="menuitemradio"][data-settings-target="space"]')!
  expect(project.textContent).toBe('Project')
  await act(async () => project.click())
  expect(dom.container.querySelector('[data-settings-pane="space"]')).toBe(originalPane)
  expect(dom.container.querySelector<HTMLInputElement>('input[value=dense]')!.checked).toBe(true)
  const saveDisplay = originalPane!.querySelector<HTMLButtonElement>('[data-settings-save-bar] button')!
  expect(saveDisplay.textContent).toBe('Save project display')
  expect(saveDisplay.disabled).toBe(false)
  expect(close).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled()
  expect(readPmoTeamsTopicFloatingState().open).toBe(false)
})
