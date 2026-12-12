// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { ProjectKnowledgePanel } from '../src/renderer/src/components/ProjectKnowledgePanel'
import { TopicFilesTool } from '../src/renderer/src/components/TopicFilesTool'
import { api } from '../src/renderer/src/lib/api'
import * as zoneActions from '../src/renderer/src/lib/workspace-zone-file-actions'
import { useAppStore } from '../src/renderer/src/store'
import { directoryIdentity, originalTopicAddress } from '../src/shared/space-addresses'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { qualityTopics, seedTopicNavigation, topicCategory, topicConfig, topicWorkspace } from './fixtures/topics-navigation-quality'
import { composerDOM } from './helpers/composer-dom-fixture'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'

const dom = composerDOM()

function setup(kind: 'topic' | 'mote' = 'topic') {
  const { selection } = seedTopicNavigation({ collapsed: true })
  const workspace = { ...topicWorkspace, path: fixturePath('collection') }
  const original = qualityTopics[0]!
  const topic = { ...original, kind, confirmedDirectoryPaths: [original.physicalDirectoryPath!] }
  const home = originalTopicAddress(workspace, topic, {})!
  const spaceId = topicCategory.spaceId
  const origin = { workspaceId: workspace.id, topicId: topic.id, contentKind: kind,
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
  return { workspace, home, spaceId, origin, call, open, mapped, topic, resource }
}

it('opens the original Markdown of a relocated managed home through the shared project panel', async () => {
  const { workspace, home, spaceId, call, open, mapped } = setup()
  await dom.render(<TopicFilesTool workspace={workspace} isScratch visible actions={null} />)
  const directory = dom.container.querySelector('.topic-navigation-panel')
  expect(directory).toBeTruthy()
  const entry = dom.container.querySelector('.workspace-topic-files button[aria-label="Project knowledge"]')
  expect(entry?.textContent).toBe('Project knowledge')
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

const materialsPanel = () => dom.container.querySelector<HTMLElement>('[aria-label="Topic materials"]')
async function choose(label: string) {
  const button = [...materialsPanel()!.querySelectorAll('button')].find(element => element.textContent === label)
  expect(button?.disabled, label).toBe(false)
  await act(async () => button!.click())
}

it('uses the original Topic directory and logical overview for a relocated legacy home without templating or duplicating it', async () => {
  const { workspace, home, spaceId, call, open, topic, resource } = setup()
  const before = useAppStore.getState()
  const mapped = topic.topicPath
  const read = vi.mocked(api.files.readPublic).mockResolvedValue({ resource: { ...resource, path: mapped, logicalDirectory: topic.directoryPath },
    result: { status: 'read', document: { path: mapped, content: 'Original', revision: 'rev' } } })
  await dom.render(<TopicFilesTool workspace={workspace} isScratch visible actions={null} />)
  await dom.click('button[aria-label="Project knowledge"]')
  const panel = materialsPanel()!
  expect(panel.textContent).toContain(topic.title)
  expect(panel.querySelector('code')?.title).toBe(resource.zonePath)
  expect(panel.textContent).not.toContain('.amux/')
  expect(dom.container.textContent).not.toContain('Add working directory')
  expect(dom.container.textContent).not.toContain('Preview knowledge template')
  expect(panel.textContent).not.toContain('Preview Topic folder')
  expect(call.mock.calls.some(([method]) => method === 'topic.knowledge.source')).toBe(false)
  await choose('Open topic.md')
  expect(read).toHaveBeenCalledWith({ spaceId, zoneId: home.zoneId, path: 'topic.md',
    expectedResource: { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path } })
  expect(open).toHaveBeenCalledWith(workspace, mapped)
  const source = { resource, path: '.', kind: 'directory' as const }
  const listing = { spaceId, revision: 2, sources: [source] }
  call.mockResolvedValueOnce({ ...listing, diskDurability: 'confirmed' }).mockResolvedValue({ ...listing, documents: [], unavailable: [] })
  await choose('Add folder to knowledge')
  expect(call).toHaveBeenCalledWith('topic.knowledge.source', { spaceId, action: 'add', expectedRevision: 1, source })
  expect(panel.querySelector('button:disabled')?.textContent).toBe('Folder included')
  await dom.click('button[aria-label="Back to project"]')
  await dom.click('button[aria-label="Project knowledge"]')
  expect(materialsPanel()?.querySelector('button:disabled')?.textContent).toBe('Folder included')
  expect(call.mock.calls.filter(([method]) => method === 'topic.knowledge.source')).toHaveLength(1)
  expect(call.mock.calls.some(([method]) => method === 'topic.knowledge.template')).toBe(false)
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(before.workbenchSpaceSelection)
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})

it('keeps shared Home sources in the chosen project and discards late results after switching to read-only knowledge', async () => {
  const { workspace, home, spaceId, origin, call, open, topic, resource } = setup()
  const directoryPath = fixturePath('private/categories/owner')
  const owner = { ...topicCategory, title: 'Topic owner', directoryPath, spaceId: directoryIdentity(workspace.hostId, directoryPath),
    categoryId: '00000000-0000-4000-8000-000000000011' }
  useAppStore.setState({ topicCategories: [topicCategory, owner], spaceZoneBindings: { [home.zoneId]: {
    ...origin, ownerSpaceId: owner.spaceId, relations: { ...origin.relations, [owner.spaceId]: true }
  } } })
  let release!: () => void
  const paused = new Promise<void>(resolve => { release = resolve })
  const source = { resource, path: '.', kind: 'directory' as const }
  call.mockImplementation(async (method, input) => {
    if (method === 'topic.knowledge.source') {
      await paused
      return { spaceId, revision: 2, sources: [source], diskDurability: 'confirmed' as const }
    }
    if (method === 'topic.project.links') return { spaceId, topicZoneId: home.zoneId, links: [], revision: 1 }
    return { spaceId: 'spaceId' in input && input.spaceId === owner.spaceId ? owner.spaceId : spaceId,
      revision: 1, documents: [], unavailable: [], sources: [] }
  })
  vi.mocked(api.files.readPublic).mockImplementation(async () => {
    await paused
    return { resource: { ...resource, path: topic.topicPath, logicalDirectory: topic.directoryPath },
      result: { status: 'read', document: { path: topic.topicPath, content: 'Original', revision: 'rev' } } }
  })
  await dom.render(<TopicFilesTool workspace={workspace} isScratch visible actions={null} />)
  await dom.click('button[aria-label="Project knowledge"]')
  await choose('Open topic.md')
  await choose('Add folder to knowledge')
  expect(call).toHaveBeenCalledWith('topic.knowledge.source', { spaceId, action: 'add', expectedRevision: 1, source })
  await dom.click('button[aria-label="Original project for Markdown"]')
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(item => item.dataset.value === owner.spaceId)
  await act(async () => option!.click())
  expect(materialsPanel()).toBeNull()
  expect(dom.container.textContent).toContain('Read-only knowledge')
  await act(async () => { release(); await paused })
  expect(open).not.toHaveBeenCalled()
  expect(dom.container.textContent).not.toContain('Source added')
  expect(dom.container.textContent).toContain('0 sources')
  expect(call.mock.calls.filter(([method]) => method === 'topic.knowledge.source')).toHaveLength(1)
})

it.each(['.', 'decisions.md'])('preserves the selected Home candidate %s without offering the same folder twice', async path => {
  const { workspace, resource, spaceId, call } = setup()
  const candidate = { resource, path, kind: path === '.' ? 'directory' as const : 'markdown' as const }
  const onClear = vi.fn()
  await dom.render(<ProjectKnowledgePanel {...{ workspace, resource, spaceId, candidate, onClear, onClose: vi.fn() }} />)
  expect(materialsPanel()?.textContent).toContain('Open topic.md')
  expect(materialsPanel()?.textContent?.includes('Add folder to knowledge')).toBe(path !== '.')
  call.mockResolvedValueOnce({ spaceId, revision: 2, sources: [candidate], diskDurability: 'confirmed' })
  await dom.click('button.topic-knowledge-row')
  expect(call).toHaveBeenCalledWith('topic.knowledge.source', { spaceId, action: 'add', expectedRevision: 1, source: candidate })
  expect(onClear).toHaveBeenCalledOnce()
})

it('does not offer a Mote directory as a project Topic even with a project display binding', async () => {
  const { workspace, call } = setup('mote')
  await dom.render(<TopicFilesTool workspace={workspace} isScratch visible actions={null} />)
  expect(dom.container.querySelector('button[aria-label="Project knowledge"]')).toBeNull()
  expect(materialsPanel()).toBeNull()
  expect(call.mock.calls.some(([method]) => method === 'topic.knowledge.template' || method === 'topic.knowledge.source')).toBe(false)
})
