// @vitest-environment happy-dom
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { addTabOccurrence, createWorkspaceLayout, moveTabToNewGroup } from '@agentmux/layout'
import { act, Profiler } from 'react'
import { expect, it, vi } from 'vitest'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { ProjectHomeSurface } from '../src/renderer/src/components/ProjectHomeSurface'
import { ProjectOpenTabs, useProjectOpenTabs } from '../src/renderer/src/components/ProjectOpenTabs'
import { api } from '../src/renderer/src/lib/api'
import { desktopProjectCatalog, focusProjectZone } from '../src/renderer/src/lib/project-topic-navigation'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { addWorkbenchRegion, createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../src/renderer/src/store'
import { directoryIdentity } from '../src/shared/space-addresses'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const folder = (id: string) => ({ id, name: id, hostId: 'local', path: fixturePath('projects/' + id), kind: 'folder' as const })
const scratch = folder(SCRATCH_WORKSPACE_ID)
const left = folder('Left')
const right = folder('Right')
const identity = (workspace: typeof scratch) => directoryIdentity(workspace.hostId, workspace.path)
const owner = { spaceId: identity(left), hostId: left.hostId, directoryPath: left.path, title: left.name }
const zoneId = 'shared-zone'
const agent = (regionId: string) => ({ regionId, kind: 'agent' as const, phase: 'attached' as const,
  sessionId: regionId, workspaceId: scratch.id })
const tab = { ...createWorkbenchTab('notes', agent('thread'), 'Planning notes'), space: { spaceId: identity(scratch), zoneId } }
const binding = { spaceId: identity(scratch), workspaceId: scratch.id, relations: { [owner.spaceId]: true } }
const card = '[aria-label="Open tabs"]'
const displays = { [left.id]: createWorkspaceLayout('first', [tab.id]), [right.id]: createWorkspaceLayout('second', [tab.id]) }
const original = { displayWorkspaceId: scratch.id, groupId: 'home', tabId: tab.id, regionId: 'thread' }

function seed(layouts: typeof displays, applyFocus = false) {
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: left.hostId, workspacePath: left.path })
  const execute = vi.spyOn(useAppStore.getState(), 'executeControl')
  if (!applyFocus) execute.mockRejectedValue(new Error('Controlled focus rejection'))
  const reportError = vi.fn()
  useAppStore.setState({ config: { ...composerConfig, workspaces: [scratch, left, right] }, topicCategories: [],
    layouts, tabs: { [tab.id]: tab }, spaceZoneBindings: { [zoneId]: binding }, reportError,
    sessions: [{ ...composerSession('thread'), workspacePath: scratch.path }], recoveryCandidates: [], scratchTopicSnapshots: { [scratch.id]: {
      scope: scratchTopicsScope(scratch), revision: 1, topics: [], error: null, reading: false } } })
  return { execute, reportError }
}

async function renderHome() {
  await dom.render(<ProjectHomeSurface category={owner} scratchWorkspace={scratch} />)
  expect(dom.container.querySelector(card)?.textContent).toContain(tab.name)
}

it.each([false, true])('chooses the exact second display with two original groups %s', async sameWorkspace => {
  const other = createWorkbenchTab('other', { kind: 'launcher', regionId: 'new', workspaceId: scratch.id })
  const split = moveTabToNewGroup(createWorkspaceLayout('first', [other.id, tab.id]), tab.id, 'first', 'first', 'right', 'second')
  const layouts = sameWorkspace ? { [scratch.id]: { ...addTabOccurrence(split, 'first', tab.id)!, activeGroupId: 'first' } } : displays
  const { execute } = seed(layouts, true)
  useAppStore.setState({ tabs: { [tab.id]: tab, [other.id]: other } })
  const before = useAppStore.getState()
  await renderHome()
  const trigger = dom.container.querySelector<HTMLButtonElement>(card + ' button')!
  await act(async () => trigger.focus())
  const enter = await dom.press('Enter', {}, trigger)
  if (!enter.defaultPrevented) await act(async () => trigger.click())
  expect(execute).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(document.querySelectorAll('[data-survey-panel-reference]')).toHaveLength(2))
  const choices = [...document.querySelectorAll<HTMLElement>('[data-survey-panel-reference]')]
  const target = { ...original, groupId: 'second', displayWorkspaceId: sameWorkspace ? scratch.id : right.id }
  const second = choices.find(item => JSON.parse(item.dataset.surveyPanelReference!).groupId === target.groupId)!
  expect(second.textContent).toContain(sameWorkspace ? 'Group 2' : right.name)
  await act(async () => second.click())
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ operation: 'focus', inputPolicy: 'preserve',
    target: { kind: 'space', spaceId: owner.spaceId, zoneId, ...target } }))
  await act(async () => { await execute.mock.results[0]!.value })
  const after = useAppStore.getState()
  expect(after.workbenchSpaceSelection).toMatchObject({ spaceId: owner.spaceId, zoneId,
    workspaceId: target.displayWorkspaceId, groupId: target.groupId, tabId: tab.id, regionId: target.regionId })
  expect(after.activeWorkspaceId).toBe(target.displayWorkspaceId)
  expect(after.layouts[target.displayWorkspaceId]?.activeGroupId).toBe(target.groupId)
  expect(after.agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(after.sessions).toBe(before.sessions)
})

it('cancels a display choice without redirecting the original workface', async () => {
  const { execute } = seed(displays)
  const before = useAppStore.getState()
  await renderHome()
  const trigger = dom.container.querySelector<HTMLButtonElement>(card + ' button')!
  await dom.press('Enter', {}, trigger)
  await vi.waitFor(() => expect(document.querySelectorAll('[data-survey-panel-reference]')).toHaveLength(2))
  await dom.press('Escape', {}, document.querySelector<HTMLElement>('[role="menu"]')!)
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull())
  expect(execute).not.toHaveBeenCalled()
  expect(useAppStore.getState().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
  expect(useAppStore.getState().layouts).toBe(before.layouts)
})

it('prefers the sole original display and never substitutes another display for a vanished choice', async () => {
  const { execute, reportError } = seed({ ...displays, [scratch.id]: createWorkspaceLayout(original.groupId, [tab.id]) })
  await renderHome()
  await dom.click(card + ' button')
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    target: { kind: 'space', spaceId: owner.spaceId, zoneId, ...original } }))
  execute.mockClear()
  reportError.mockClear()
  await act(async () => useAppStore.setState({ layouts: displays }))
  await focusProjectZone(owner.spaceId, zoneId, original)
  expect(execute).not.toHaveBeenCalled()
  expect(reportError).toHaveBeenCalledOnce()
})

it('counts actual project bindings independently of display containers and unrelated activity', async () => {
  seed(displays)
  const project = desktopProjectCatalog(useAppStore.getState()).projectsById.get(owner.spaceId)!
  function OpenTabs() {
    return <ProjectOpenTabs spaceId={owner.spaceId} positions={useProjectOpenTabs(project)} />
  }
  const renders = vi.fn()
  await dom.render(<Profiler id="open-tabs" onRender={renders}><OpenTabs /></Profiler>)
  expect(dom.container.querySelector(card)?.textContent).toContain('Agent tab')
  renders.mockClear()
  await act(async () => useAppStore.setState(state => ({ sessions: [...state.sessions, composerSession('unrelated')] })))
  expect(renders).not.toHaveBeenCalled()
  await act(async () => useAppStore.setState({ spaceZoneBindings: {
    [zoneId]: { ...binding, relations: { ...binding.relations, [identity(right)]: true } }
  } }))
  expect(dom.container.querySelector(card)?.textContent).toContain('Shared across projects')
  await act(async () => useAppStore.setState({ spaceZoneBindings: { [zoneId]: binding } }))
  expect(dom.container.querySelector(card)?.textContent).toContain('Agent tab')
})

it('uses the active Agent region when another Agent also occupies the Tab', async () => {
  const { execute } = seed({ [left.id]: displays[left.id]! })
  const split = addWorkbenchRegion(tab, 'thread', 'right', agent('second-thread'))
  useAppStore.setState({ tabs: { [tab.id]: split } })
  await renderHome()
  await dom.click(card + ' button')
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ target: {
    kind: 'space', spaceId: owner.spaceId, zoneId, displayWorkspaceId: left.id, groupId: 'first',
    tabId: tab.id, regionId: 'second-thread'
  } }))
})
