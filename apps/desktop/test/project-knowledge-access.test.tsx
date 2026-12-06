// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { TopicFilesTool } from '../src/renderer/src/components/TopicFilesTool'
import { api } from '../src/renderer/src/lib/api'
import * as zoneActions from '../src/renderer/src/lib/workspace-zone-file-actions'
import { useAppStore } from '../src/renderer/src/store'
import { originalTopicAddress } from '../src/shared/space-addresses'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { qualityTopics, seedTopicNavigation, topicCategory, topicConfig, topicWorkspace } from './fixtures/topics-navigation-quality'
import { composerDOM } from './helpers/composer-dom-fixture'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'

const dom = composerDOM()

function setup() {
  const { selection } = seedTopicNavigation({ collapsed: true })
  const workspace = { ...topicWorkspace, path: fixturePath('collection') }
  const original = qualityTopics[0]!
  const topic = { ...original, kind: 'topic' as const, confirmedDirectoryPaths: [original.physicalDirectoryPath!] }
  const home = originalTopicAddress(workspace, topic, {})!
  const spaceId = topicCategory.spaceId
  const origin = { workspaceId: workspace.id, topicId: topic.id, contentKind: 'topic' as const,
    spaceId: home.spaceId, relations: { [spaceId]: true } }
  useAppStore.setState({ config: { ...topicConfig, workspaces: [workspace] }, spaceZoneBindings: { [home.zoneId]: origin },
    workbenchSpaceSelection: { ...selection, zoneId: home.zoneId }, projectViewTrail: [],
    scratchTopicSnapshots: { [workspace.id]: { scope: scratchTopicsScope(workspace), topics: [topic], revision: 1, error: null, reading: false } } })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([topic])
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  const resource = { zoneId: home.zoneId, hostId: workspace.hostId, workspacePath: workspace.path,
    workspaceId: workspace.id, zonePath: topic.physicalDirectoryPath! }
  const path = 'notes.md'
  const call = vi.spyOn(api.topics, 'call').mockImplementation(async method => method === 'topic.project.links'
    ? { spaceId, topicZoneId: home.zoneId, links: [], revision: 1 }
    : { spaceId, revision: 1, documents: [{ sourceIndex: 0, path, snippet: 'Evidence' }], unavailable: [],
      sources: [{ resource, kind: 'markdown' as const, path }] })
  const open = vi.spyOn(zoneActions, 'openWorkspaceZoneFile').mockResolvedValue()
  const mapped = topic.directoryPath + '/' + path
  vi.spyOn(api.files, 'readPublic').mockResolvedValue({ resource: { ...resource, path: mapped, logicalDirectory: topic.directoryPath },
    result: { status: 'read', document: { path: mapped, content: 'Evidence', revision: 'rev' } } })
  return { workspace, home, spaceId, origin, call, open, mapped }
}

it('opens the original Markdown of a relocated managed home through the shared project panel', async () => {
  const { workspace, home, spaceId, call, open, mapped } = setup()
  await dom.render(<TopicFilesTool workspace={workspace} isScratch visible actions={null} />)
  const directory = dom.container.querySelector('.topic-navigation-panel')
  expect(directory).toBeTruthy()
  await dom.click('button[aria-label="Project knowledge"]')
  expect(call).toHaveBeenCalledWith('topic.knowledge.project', { spaceId, query: '' })
  expect(call).toHaveBeenCalledWith('topic.project.links', { spaceId, topicZoneId: home.zoneId })
  await dom.click('button.topic-knowledge-row[title$="notes.md"]')
  expect(open).toHaveBeenCalledWith(workspace, mapped)
  await dom.click('[aria-label="Back to project"]')
  expect(dom.container.querySelector('.topic-navigation-panel')).toBe(directory)
  expect(useAppStore.getState().agentComposerDrafts['topic-region-0']).toBe('Original unsent draft')
})

it('removes the managed source action when its precise membership disappears and keeps the original workface', async () => {
  const { workspace, home, origin, call } = setup()
  await dom.render(<TopicFilesTool workspace={workspace} isScratch visible actions={null} />)
  await dom.click('button[aria-label="Project knowledge"]')
  const before = useAppStore.getState()
  await act(async () => useAppStore.setState({ spaceZoneBindings: { [home.zoneId]: { ...origin, relations: {} } } }))
  expect(dom.container.querySelector('button[aria-label="Project knowledge"]')).toBeNull()
  expect(dom.container.querySelector('.project-knowledge')).toBeNull()
  expect(call.mock.calls.some(([method]) => method === 'topic.knowledge.source')).toBe(false)
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(before.workbenchSpaceSelection)
})
