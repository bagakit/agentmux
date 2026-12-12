// @vitest-environment happy-dom
import { mkdir, mkdtemp, rm, writeFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ScratchTopics } from '@agentmux/host/mote-resources'
import { SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName } from '@agentmux/host/mote-model'
import type { WorkspaceRecord } from '../src/shared/contracts'
import { directoryIdentity } from '../src/shared/space-addresses'
import { SpaceTopicsTree } from '../src/renderer/src/components/SpaceTopicsTree'
import { TopicFilesTool } from '../src/renderer/src/components/TopicFilesTool'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

let parent: string
let workspace: WorkspaceRecord
beforeEach(async () => {
  parent = await realpath(await mkdtemp(join(tmpdir(), 'agentmux-space-tree-')))
  const path = join(parent, 'scratch')
  await mkdir(path)
  workspace = { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', kind: 'folder', path }
})
afterEach(async () => { await rm(parent, { recursive: true, force: true }) })
const dom = composerDOM()

function Directory() {
  const selected = useAppStore(state => state.activeWorkspaceId === workspace.id && state.toolsOpen)
  return <>
    <SpaceTopicsTree workspace={workspace} icons={{}} onChangeIcon={() => {}} />
    {selected && <TopicFilesTool workspace={workspace} isScratch visible actions={null} />}
  </>
}

async function openDirectory(service: ScratchTopics) {
  const open = vi.fn(async () => true)
  const list = vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(await service.list(workspace))
  useAppStore.setState({ config: { ...composerConfig, workspaces: [workspace] }, sessions: [], layouts: {}, tabs: {},
    scratchTopicSnapshots: {}, toolsOpen: false, openScratchTopic: open })
  await dom.render(<Directory />)
  await dom.click('[aria-label="All Topics overview"]')
  expect(list).toHaveBeenCalledExactlyOnceWith(workspace.id)
  expect(dom.container.querySelectorAll('.workspace-topic-entry')).toHaveLength(2)
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({
    workspaceId: workspace.id, spaceId: directoryIdentity(workspace.hostId, workspace.path), topicId: null, zoneId: null
  })
  expect(useAppStore.getState().layouts).toEqual({})
  return open
}

it('discovers filesystem Topics without Sessions or Tab bindings and opens their actual identities', async () => {
  const service = new ScratchTopics()
  const alpha = await service.ensure(workspace, 'launcher:alpha')
  const beta = await service.ensure(workspace, 'view:beta')
  await writeFile(join(alpha.physicalDirectoryPath!, 'topic.md'), '# Alpha\n\nAlpha summary.\n')
  await writeFile(join(beta.physicalDirectoryPath!, 'topic.md'), '# Beta\n\nBeta summary.\n')
  const open = await openDirectory(service)
  expect(dom.container.querySelector('[data-topic-id="launcher:alpha"]')?.textContent).toContain('Alpha summary.')
  expect(dom.container.querySelector('[data-topic-id="view:beta"]')?.textContent).toContain('Beta summary.')
  await dom.click('[data-topic-id="view:beta"]')
  expect(open).toHaveBeenCalledExactlyOnceWith('view:beta', workspace.id)
})

it('keeps unreadable Topic entries and reveals their failure while other Topics remain usable', async () => {
  const service = new ScratchTopics()
  await service.ensure(workspace, 'launcher:healthy')
  await mkdir(join(workspace.path, scratchTopicDirectoryName('view:broken')))
  const open = await openDirectory(service)
  expect(dom.container.querySelector('[data-topic-id="view:broken"]')).not.toBeNull()
  const message = dom.container.querySelector('[role="alert"]')?.textContent
  expect(message).toContain('ENOENT')
  expect(message).toContain('Its work surface is retained')
  await dom.click('[data-topic-id="launcher:healthy"]')
  expect(open).toHaveBeenCalledExactlyOnceWith('launcher:healthy', workspace.id)
})
