// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName, type ScratchTopicSnapshot } from '@agentmux/host/mote-model'
import type { AppConfig, SessionSnapshot, WorkspaceRecord } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { ComposerFileReferences } from '../src/renderer/src/components/ComposerFileReferences'
import { launcherWorkspacePath, useAppStore, warmTerminalKey } from '../src/renderer/src/store'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const root = fixturePath('tmp/agentmux-work-context-scratch')
const topicId = 'launcher:work-context'
const topicPath = `${root}/topic-physical`
const scratch: WorkspaceRecord = { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', path: root, kind: 'folder' }
const topic: ScratchTopicSnapshot = {
  id: topicId,
  title: 'Work context',
  directoryPath: scratchTopicDirectoryName(topicId),
  physicalDirectoryPath: topicPath,
  identityDirectoryPath: topicPath,
  topicPath: `${scratchTopicDirectoryName(topicId)}/topic.md`,
  summary: '',
  collaborators: []
}
const config: AppConfig = {
  version: 9,
  hosts: [{ id: 'local', kind: 'local', label: 'Local' }],
  executors: {},
  workspaces: [scratch],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
}
const snapshot = { scope: scratchTopicsScope(scratch), revision: 1, topics: [topic], reading: false, error: null }

function shell(id: string, workspacePath = topicPath): SessionSnapshot {
  return {
    id, kind: 'terminal', providerId: null, hostId: 'local', workspacePath, label: 'Terminal',
    createdAt: 1, updatedAt: 1, processState: 'running', latestOutputBytes: 0,
    status: { state: 'running', source: 'run-process', observedAt: 1 },
    control: { kind: 'terminal', hostId: 'local', runId: id, run: { runId: id } }
  }
}

beforeEach(() => {
  useAppStore.setState({
    config,
    activeWorkspaceId: scratch.id,
    scratchTopicSnapshots: { [scratch.id]: snapshot },
    warmTerminals: {},
    unclaimedTerminalSessionIds: [],
    sessions: [],
    tabs: {},
    layouts: { [scratch.id]: createWorkspaceLayout('work-context-group') },
    closingWorkbenchViews: {}
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

it('work-context resolves a confirmed Topic to its physical directory', () => {
  expect(launcherWorkspacePath(useAppStore.getState(), scratch, topicId)).toBe(topicPath)
  expect(launcherWorkspacePath(useAppStore.getState(), scratch, 'missing-topic')).toBeNull()
  useAppStore.setState({ scratchTopicSnapshots: { [scratch.id]: { ...useAppStore.getState().scratchTopicSnapshots[scratch.id]!, topics: [{ ...topic, readError: 'Topic directory unavailable' }] } } })
  expect(launcherWorkspacePath(useAppStore.getState(), scratch, topicId)).toBeNull()
})

it('work-context keeps prewarm, retry and release on the same physical cwd', async () => {
  const launch = vi.spyOn(api.sessions, 'launchTerminal')
    .mockRejectedValueOnce(new Error('temporary host failure'))
    .mockResolvedValueOnce(shell('retried'))
  const owner = 'region:work-context'
  useAppStore.getState().prewarmTerminal(scratch.id, owner, topicPath)
  const key = warmTerminalKey(scratch.hostId, topicPath)
  const candidate = useAppStore.getState().warmTerminals[key]?.[0]
  expect(candidate?.creation?.request.workspacePath).toBe(topicPath)
  await candidate?.ready
  await useAppStore.getState().retryWarmTerminal(scratch.id, owner, false, topicPath)
  expect(launch).toHaveBeenCalledTimes(2)
  expect(launch.mock.calls[0]![0].workspacePath).toBe(topicPath)
  expect(launch.mock.calls[1]![0].workspacePath).toBe(topicPath)
  useAppStore.getState().releaseWarmTerminal(scratch.id, owner, topicPath)
  expect(useAppStore.getState().warmTerminals[key]?.[0]?.ownerLauncherId).toBeNull()
  expect(useAppStore.getState().warmTerminals[warmTerminalKey(scratch.hostId, scratch.path)]).toBeUndefined()
})

it('work-context promotes a Topic Launcher without falling back to Scratch root', async () => {
  const tab = { ...createWorkbenchTab('topic-launcher', { regionId: 'topic-region', kind: 'launcher', workspaceId: scratch.id }), topicId }
  useAppStore.setState({
    tabs: { [tab.id]: tab },
    layouts: { [scratch.id]: createWorkspaceLayout('work-context-group', [tab.id]) }
  })
  const launch = vi.spyOn(api.sessions, 'launchTerminal').mockResolvedValue(shell('promoted'))
  vi.spyOn(api.sessions, 'refresh').mockResolvedValue(shell('promoted'))
  await useAppStore.getState().promoteWarmTerminal('work-context-group', { tabId: tab.id, regionId: 'topic-region' })
  expect(launch).toHaveBeenCalledOnce()
  expect(launch.mock.calls[0]![0].workspacePath).toBe(topicPath)
})

it('work-context keeps the file picker inside the Topic logical directory', async () => {
  const read = vi.spyOn(api.files, 'readDirectory').mockResolvedValue([
    { name: 'result.md', path: `${scratchTopicDirectoryName(topicId)}/result.md`, isDirectory: false, isSymlink: false }
  ])
  await dom.render(<ComposerFileReferences workspace={scratch} initialDirectory={scratchTopicDirectoryName(topicId)}
    onSelect={vi.fn()} onClose={vi.fn()} />)
  await vi.waitFor(() => expect(read).toHaveBeenCalledWith(scratch.id, scratchTopicDirectoryName(topicId)))
  expect(document.body.querySelector('.launcher-file-references__directory')?.textContent).toContain(scratchTopicDirectoryName(topicId))
})
