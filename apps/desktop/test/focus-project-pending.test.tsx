import { act } from 'react'
import type { Editor } from '@tiptap/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { useAppStore } from '../src/renderer/src/store'
import { hasProjectDraft, useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { api } from '../src/renderer/src/lib/api'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
afterEach(() => vi.unstubAllGlobals())
const dom = composerDOM()
const initial = useLauncherState.getState()
const source = { draftId: 'pending:alpha', name: 'Alpha', hostId: 'local', choice: 'topic' as const }
const destination = 'chosen-zone'

beforeEach(() => {
  useLauncherState.setState({ drafts: {}, sections: {}, executors: {} })
  useAppStore.setState({
    config: { ...composerConfig, executors: { ...composerConfig.executors,
      alternate: { ...composerConfig.executors.codex!, label: 'Alternative', providerId: 'alternate' } } },
    activeWorkspaceId: composerConfig.workspaces[0]!.id, loading: false, detectExecutors: vi.fn(),
    prewarmTerminal: vi.fn(), openLauncher: vi.fn(), launchAgent: vi.fn()
  })
})

afterEach(async () => {
  await act(async () => useLauncherState.setState(initial, true))
})

async function enterTask(text: string) {
  const { editor } = dom.editor() as HTMLElement & { editor: Editor }
  await act(async () => { editor.commands.insertContent(text) })
  expect(dom.editorText()).toBe(text)
}

it('edits a shared Launcher without resolving the unrelated active workspace or creating a Tab', async () => {
  const files = vi.spyOn(api.ui, 'chooseFiles').mockResolvedValue([])
  const state = useAppStore.getState()
  await dom.render(<NewTabSurface key={source.draftId} pendingProject={source} />)
  const environment = dom.container.querySelector('.launcher-environment')!
  expect(environment.querySelector('h2')?.textContent).toBe('Alpha')
  expect(environment.textContent).toContain('This Mac')
  expect(environment.textContent).toContain('Choose a Topic')
  expect(environment.textContent).not.toContain(composerConfig.workspaces[0]!.path)
  expect(state.detectExecutors).toHaveBeenCalledWith('local', {})
  expect(dom.container.textContent).not.toContain('Launch remains available')
  await enterTask('First task')
  await dom.click('[data-executor-id="alternate"]')
  expect(dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')?.disabled).toBe(true)
  await dom.click('.launcher-launch-button')
  await dom.press('Enter', { ctrlKey: true, metaKey: true })
  await dom.click('[aria-label="Reference files for the Agent"]')
  expect(files).not.toHaveBeenCalled()
  expect(state.prewarmTerminal).not.toHaveBeenCalled()
  expect(state.openLauncher).not.toHaveBeenCalled()
  expect(state.launchAgent).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts).toBe(state.agentComposerDrafts)
  expect(useLauncherState.getState().drafts[source.draftId]).toMatchObject({ prompt: 'First task', focusProject: { executorId: 'alternate' } })
  vi.mocked(state.detectExecutors).mockClear()
  const other = { ...source, name: 'Beta', draftId: 'pending:beta', hostId: undefined }
  await dom.render(<NewTabSurface key={other.draftId} pendingProject={other} />)
  expect(dom.editorText()).toBe('')
  expect(dom.container.querySelector('[data-executor-id="alternate"]')).toBeNull()
  expect(state.detectExecutors).not.toHaveBeenCalled()
  await enterTask('Second task')
  await dom.render(<NewTabSurface key={source.draftId} pendingProject={source} />)
  expect(dom.editorText()).toBe('First task')
  expect(dom.container.querySelector('[data-executor-id="alternate"]')?.getAttribute('aria-pressed')).toBe('true')
})

it('places a project draft once, keeping the unrelated utility drafts and the target options together', () => {
  const state = useLauncherState.getState()
  expect(state.placeProjectDraft(source.draftId, destination)).toBe('empty')
  state.setDraft(source.draftId, 'prompt', 'Write a plan')
  state.setAgentName(source.draftId, 'agentName', 'Author')
  state.setAgentOption(source.draftId, 'codex', 'mode', 'plan')
  state.setFocusProject(source.draftId, { executorId: 'codex' })
  state.setDraft(destination, 'note', 'Keep this note')
  expect(state.placeProjectDraft(source.draftId, destination)).toBe('placed')
  const drafts = useLauncherState.getState().drafts
  expect(drafts[source.draftId]).toBeUndefined()
  expect(drafts[destination]).toMatchObject({ prompt: 'Write a plan', names: { agentName: 'Author' },
    optionsByProvider: { codex: { mode: 'plan' } }, note: 'Keep this note', focusProject: { executorId: 'codex' } })
  expect(state.placeProjectDraft(source.draftId, 'another-zone')).toBe('empty')
  expect(useLauncherState.getState().drafts['another-zone']).toBeUndefined()
})

it('preserves both drafts when the selected location has work or a retained placement', () => {
  const state = useLauncherState.getState()
  state.setAgentName(source.draftId, 'tabName', 'Untitled plan')
  state.setDraft(destination, 'prompt', 'Original task')
  state.setFocusProject('placed', { placement: { displayWorkspaceId: 'project', groupId: 'group', tabId: 'tab', regionId: 'region' } })
  const before = useLauncherState.getState().drafts
  expect(hasProjectDraft(before[source.draftId])).toBe(true)
  for (const target of [destination, 'placed']) {
    expect(state.placeProjectDraft(source.draftId, target)).toBe('occupied')
    expect(useLauncherState.getState().drafts).toBe(before)
  }
})

it('keeps an apparently empty project from editing an unread destination until its saved task is restored', async () => {
  const state = useLauncherState.getState()
  const saved = { prompt: 'Saved task', names: { agentName: 'Writer' }, note: '', browser: '' }
  desktopUserFragments.write('launcher', JSON.stringify({ state: { drafts: { [destination]: saved } }, version: 0 }))
  vi.spyOn(desktopUserFragments, 'read').mockImplementationOnce(() => { throw Error('Storage unavailable') })
  await useLauncherState.persist.rehydrate()
  try {
    await dom.render(<NewTabSurface pendingProject={source} />)
    expect(dom.editor().getAttribute('contenteditable')).toBe('false')
    expect(state.placeProjectDraft(source.draftId, destination)).toBe('unread')
    const retry = [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Retry saved input')
    expect(retry).toBeDefined()
    await act(async () => retry!.click())
    expect(dom.editor().getAttribute('contenteditable')).toBe('true')
    await enterTask('New task')
    expect(state.placeProjectDraft(source.draftId, destination)).toBe('occupied')
    expect(useLauncherState.getState().drafts[destination]).toEqual(saved)
    expect(dom.editorText()).toBe('New task')
  } finally {
    if (!useLauncherState.persist.hasHydrated()) await act(async () => useLauncherState.persist.rehydrate())
  }
})

it('retires only a confirmed original placement and preserves newer task and execution choices', () => {
  const state = useLauncherState.getState()
  const placement = { displayWorkspaceId: 'project', groupId: 'group', tabId: 'original', regionId: 'input' }
  const newer = { ...placement, tabId: 'new' }
  state.setFocusProject(destination, { placement: newer, executorId: 'alternate' })
  state.setDraft(destination, 'prompt', 'Next task')
  const before = useLauncherState.getState().drafts
  state.releaseProjectPlacement(destination, placement)
  expect(useLauncherState.getState().drafts).toBe(before)
  state.releaseProjectPlacement(destination, newer)
  expect(useLauncherState.getState().drafts[destination]).toEqual({ browser: '', note: '',
    prompt: 'Next task', focusProject: { executorId: 'alternate' } })
  state.setDraft(source.draftId, 'prompt', 'Project task')
  state.setFocusProject('held', { placement })
  expect(state.placeProjectDraft(source.draftId, 'held', newer)).toBe('occupied')
  expect(state.placeProjectDraft(source.draftId, 'held', placement)).toBe('placed')
  expect(useLauncherState.getState().drafts.held).toEqual({ browser: '', note: '', prompt: 'Project task' })
})
