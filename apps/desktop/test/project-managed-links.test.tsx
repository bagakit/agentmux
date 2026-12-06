// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import type { ProjectLinkChange } from '@agentmux/core/control'
import { createWorkspaceLayout } from '@agentmux/layout'
import { ProjectViewLinks } from '../src/renderer/src/components/ProjectViewLinks'
import { api } from '../src/renderer/src/lib/api'
import { desktopBindingsFromSpatial, desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { useWorkspaceZoneContext } from '../src/renderer/src/lib/workspace-zone-context'
import { useAppStore } from '../src/renderer/src/store'
import { directoryIdentity, originalTopicAddress, workspaceZoneId } from '../src/shared/space-addresses'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { qualityTopics, seedTopicNavigation, topicCategory, topicConfig, topicWorkspace } from './fixtures/topics-navigation-quality'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const scratch = { ...topicWorkspace, path: fixturePath('private/scratch') }
const folder = { ...topicWorkspace, id: 'index', name: 'Indexing', path: fixturePath('project/index') }
const spaceId = directoryIdentity(folder.hostId, folder.path)
const topicId = '23456789ABCD', zoneId = projectTopicZoneId(topicId)
const original = qualityTopics[0]!
const topic = { ...original, kind: 'topic' as const, confirmedDirectoryPaths: [original.physicalDirectoryPath!] }
const home = originalTopicAddress(scratch, topic, {})!
const category = topicCategory.spaceId
const state = useAppStore.getState

function Panel({ workspace }: { workspace: typeof folder }) {
  const context = useWorkspaceZoneContext(workspace)
  const source = context.zones.find(zone => zone.zoneId === context.selectedZoneId)
  return source && <ProjectViewLinks key={source.zoneId} workspace={workspace} context={context} source={source} observedRepoPath={null}/>
}

beforeEach(() => {
  const { selection } = seedTopicNavigation()
  const before = state()
  const config = { ...topicConfig, workspaces: [scratch, folder] }
  const layouts = { ...before.layouts, [folder.id]: createWorkspaceLayout('index-group') }
  const bindings = { [home.zoneId]: { ...before.spaceZoneBindings[home.zoneId]!, spaceId: home.spaceId } }
  const graph = addProjectTopic(desktopSpatialGraph({ ...before, config, layouts, spaceZoneBindings: bindings }, [topic]),
    { spaceId, sourceZoneId: workspaceZoneId(spaceId, folder.id), topicId, title: 'Retrieval', expectedRevision: 1 })
  useAppStore.setState({ config, layouts, spaceZoneBindings: desktopBindingsFromSpatial(graph, config),
    workbenchSpaceSelection: { ...selection, zoneId: home.zoneId }, projectViewTrail: [],
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), topics: [topic], revision: 1, error: null, reading: false } } })
})

function links(spaceId: string, topicZoneId: string) {
  return vi.spyOn(api.topics, 'call').mockImplementation(async (method, params) => method === 'topic.project.links'
    ? { spaceId, topicZoneId, links: [], revision: 0 }
    : { spaceId, topicZoneId, links: [(params as ProjectLinkChange).link], revision: 1, diskDurability: 'confirmed' as const })
}

function selectDirectory() {
  useAppStore.setState({ activeWorkspaceId: folder.id, workbenchSpaceSelection: {
    spaceId, zoneId, workspaceId: folder.id, tabId: null, topicId: null, groupId: null, regionId: null
  } })
}
async function choose(name: string, action: string) {
  const row = [...dom.container.querySelectorAll('.project-linked-view')].find(element => element.textContent?.includes(name))
  expect(row, 'Missing linked target ' + name).toBeDefined()
  const button = [...row!.querySelectorAll('button')].find(item => item.textContent === action)!
  expect(button, 'Missing action ' + action).toBeDefined()
  await act(async () => button.click())
}

const show = '[aria-label="Linked views"]'

it('links a managed home to a directory workface without offering a Git trial or changing the draft', async () => {
  const call = links(category, home.zoneId)
  const before = state()
  await dom.render(<Panel workspace={scratch} />)
  expect(dom.container.querySelector(show)?.textContent ?? '').toContain(original.title)
  expect(call).not.toHaveBeenCalled()
  await dom.click(show)
  expect(dom.container.textContent).not.toContain('Worktree trial')
  await choose('Retrieval', 'Reuse workface')
  expect(call).toHaveBeenCalledWith('topic.project.link', {
    spaceId: category, topicZoneId: home.zoneId, action: 'add', expectedRevision: 0,
    link: { kind: 'workface', share: 'workface', targetSpaceId: spaceId, target: {
      hostId: folder.hostId, zoneId, zonePath: folder.path, workspaceId: folder.id, workspacePath: folder.path
    } }
  })
  expect(state().workbenchSpaceSelection).toEqual(before.workbenchSpaceSelection)
  expect(state().agentComposerDrafts).toEqual(before.agentComposerDrafts)
})

it('keeps the original managed home as a file target and retains unlink after losing its directory observation', async () => {
  selectDirectory()
  const call = links(spaceId, zoneId)
  await dom.render(<Panel workspace={folder}/>)
  await dom.click(show)
  await choose(original.title, 'Share files')
  expect(call).toHaveBeenCalledWith('topic.project.link', {
    spaceId, topicZoneId: zoneId, action: 'add', expectedRevision: 0,
    link: { kind: 'workface', share: 'files', targetSpaceId: category, target: {
      hostId: scratch.hostId, zoneId: home.zoneId, zonePath: original.physicalDirectoryPath, workspaceId: scratch.id, workspacePath: scratch.path
    } }
  })
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: {} }))
  expect(dom.container.textContent).toContain('Original view unavailable')
  await choose('Original view unavailable', 'Unlink')
  expect(call).toHaveBeenLastCalledWith('topic.project.link', expect.objectContaining({ action: 'remove', expectedRevision: 1 }))
})

it.each([true, false])('shares the exact managed Session with or without an explicit Tab address (%s)', async explicit => {
  selectDirectory()
  const session = composerSession('research')
  const tab = createWorkbenchTab('agent-tab', { kind: 'agent', phase: 'attached', workspaceId: scratch.id, regionId: 'agent-region', sessionId: session.id })
  if (explicit) tab.space = { spaceId: home.spaceId, zoneId: home.zoneId }
  tab.topicId = topic.id
  useAppStore.setState({ sessions: [session], tabs: { [tab.id]: tab },
    layouts: { ...state().layouts, [scratch.id]: createWorkspaceLayout('managed-group', [tab.id]) } })
  const call = links(spaceId, zoneId)
  await dom.render(<Panel workspace={folder}/>)
  await dom.click(show)
  await choose(session.label, 'Share Session')
  expect(call).toHaveBeenCalledWith('topic.project.link', { spaceId, topicZoneId: zoneId, action: 'add', expectedRevision: 0,
    link: { kind: 'session', share: 'session', targetSpaceId: category, target: {
      hostId: session.control.hostId, agentSessionId: session.control.agentSessionId, runId: session.control.run.runId, zoneId: home.zoneId,
      tabId: tab.id, regionId: 'agent-region', displayWorkspaceId: scratch.id, groupId: 'managed-group'
    } }
  })
})

it('does not expose link edits through a secondary display binding', async () => {
  const bindings = state().spaceZoneBindings
  useAppStore.setState({ spaceZoneBindings: { ...bindings, [home.zoneId]: { ...bindings[home.zoneId]!,
    relations: { [category]: true, [spaceId]: true } } }, workbenchSpaceSelection: { ...state().workbenchSpaceSelection!, spaceId } })
  await dom.render(<Panel workspace={scratch}/>)
  expect(dom.container.querySelector(show)).toBeNull()
})

it('opens shared files in a new launcher at the exact managed Topic and keeps a breadcrumb to the directory', async () => {
  selectDirectory()
  const before = state()
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  links(spaceId, zoneId)
  await dom.render(<Panel workspace={folder}/>)
  await dom.click(show)
  await choose(original.title, 'Share files')
  await dom.click('button.project-link-target')
  const current = state()
  expect(current.workbenchSpaceSelection).toMatchObject({
    spaceId: category, zoneId: home.zoneId, workspaceId: scratch.id, topicId: topic.id
  })
  expect(current.projectViewTrail.at(-1)).toMatchObject({ spaceId: category, to: home.zoneId, from: before.workbenchSpaceSelection })
  expect(current.agentComposerDrafts).toEqual(before.agentComposerDrafts)
  expect(launch).not.toHaveBeenCalled()
})
