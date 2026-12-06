// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName, type ScratchTopicSnapshot } from '@agentmux/host/mote-model'
import type { AppConfig, SessionSnapshot, WorkspaceRecord } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { ComposerFileReferences } from '../src/renderer/src/components/ComposerFileReferences'
import { LauncherSecondarySurfaces } from '../src/renderer/src/components/LauncherSecondarySurfaces'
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
  executors: {
    codex: { label: 'Codex', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true }
  },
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

function mountTopicLauncher() {
  const tab = { ...createWorkbenchTab('topic-launcher', { regionId: 'topic-region', kind: 'launcher', workspaceId: scratch.id }), topicId }
  useAppStore.setState({
    tabs: { [tab.id]: tab },
    layouts: { [scratch.id]: createWorkspaceLayout('work-context-group', [tab.id]) },
    agentComposerDrafts: { 'topic-region': 'Keep the complete Topic draft' }
  })
  return tab
}

it.each([
  ['read error', { ...topic, readError: 'Topic directory unavailable' }],
  ['missing physical path', { ...topic, physicalDirectoryPath: undefined }]
] as const)('Store launchAgent rejects a Topic with %s without touching Scratch root', async (_label, invalidTopic) => {
  const tab = mountTopicLauncher()
  useAppStore.setState({
    scratchTopicSnapshots: { [scratch.id]: { ...snapshot, topics: [invalidTopic] } }
  })
  const launch = vi.spyOn(api.sessions, 'launchAgent')

  await expect(useAppStore.getState().launchAgent('codex', 'Keep the complete Topic draft', 'work-context-group', {
    tabId: tab.id, regionId: 'topic-region'
  })).rejects.toThrow(/Topic directory is unconfirmed/i)

  expect(launch).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs[tab.id]?.regions['topic-region']).toMatchObject({ kind: 'launcher' })
  expect(useAppStore.getState().agentComposerDrafts['topic-region']).toBe('Keep the complete Topic draft')
  expect(useAppStore.getState().warmTerminals[warmTerminalKey(scratch.hostId, scratch.path)]).toBeUndefined()
})

it('Store launchAgent freezes the confirmed Topic physical cwd for Runtime', async () => {
  const tab = mountTopicLauncher()
  vi.spyOn(api.sessions, 'readInputEpoch').mockResolvedValue(null)
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockRejectedValue(new Error('stop after request capture'))

  await expect(useAppStore.getState().launchAgent('codex', 'Keep the complete Topic draft', 'work-context-group', {
    tabId: tab.id, regionId: 'topic-region'
  })).rejects.toThrow('stop after request capture')

  expect(launch).toHaveBeenCalledWith(expect.objectContaining({
    workspacePath: scratch.path,
    scratchTopicId: topicId,
    expectedTopicPath: topicPath
  }), undefined)
})

it('Store launchAgent rejects a Topic moved while its launch facts are being read', async () => {
  const tab = mountTopicLauncher()
  let resolveEpoch!: (value: string | null) => void
  const epoch = new Promise<string | null>(resolve => { resolveEpoch = resolve })
  const readEpoch = vi.spyOn(api.sessions, 'readInputEpoch').mockReturnValue(epoch)
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  const operation = useAppStore.getState().launchAgent('codex', 'Keep the complete Topic draft', 'work-context-group', {
    tabId: tab.id, regionId: 'topic-region'
  })

  await vi.waitFor(() => expect(readEpoch).toHaveBeenCalledOnce())
  useAppStore.setState({
    scratchTopicSnapshots: {
      [scratch.id]: { ...snapshot, revision: snapshot.revision + 1, topics: [{ ...topic, physicalDirectoryPath: topicPath + '-moved' }] }
    }
  })
  resolveEpoch(null)

  await expect(operation).rejects.toThrow(/Topic directory changed/i)
  expect(launch).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs[tab.id]?.regions['topic-region']).toMatchObject({ kind: 'launcher' })
  expect(useAppStore.getState().agentComposerDrafts['topic-region']).toBe('Keep the complete Topic draft')
})

it.each([
  ['launchTerminal', 'read error'],
  ['launchTerminal', 'moved'],
  ['promoteWarmTerminal', 'read error'],
  ['promoteWarmTerminal', 'moved']
] as const)('rejects a stale Topic Launcher render path before %s after %s', async (operation, mutation) => {
  const tab = mountTopicLauncher()
  const renderPath = launcherWorkspacePath(useAppStore.getState(), scratch, topicId)
  expect(renderPath).toBe(topicPath)
  const changedTopic = mutation === 'read error'
    ? { ...topic, readError: 'Topic directory unavailable' }
    : { ...topic, physicalDirectoryPath: topicPath + '-moved' }
  useAppStore.setState({
    scratchTopicSnapshots: { [scratch.id]: { ...snapshot, revision: snapshot.revision + 1, topics: [changedTopic] } }
  })
  const launch = vi.spyOn(api.sessions, 'launchTerminal')

  const opening = operation === 'launchTerminal'
    ? useAppStore.getState().launchTerminal('work-context-group', { tabId: tab.id, regionId: 'topic-region' }, renderPath!)
    : useAppStore.getState().promoteWarmTerminal('work-context-group', { tabId: tab.id, regionId: 'topic-region' }, renderPath!)

  await expect(opening).rejects.toThrow(/Topic directory is unconfirmed/i)
  expect(launch).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs[tab.id]?.regions['topic-region']).toMatchObject({ kind: 'launcher' })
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

it('work-context keeps an existing warm slot on its Topic path after Topic confirmation is lost', async () => {
  const tab = mountTopicLauncher()
  const owner = 'region:topic-region'
  const launch = vi.spyOn(api.sessions, 'launchTerminal')
    .mockRejectedValueOnce(new Error('temporary host failure'))
    .mockResolvedValueOnce(shell('retried'))

  useAppStore.getState().prewarmTerminal(scratch.id, owner)
  const key = warmTerminalKey(scratch.hostId, topicPath)
  const candidate = useAppStore.getState().warmTerminals[key]?.[0]
  expect(candidate?.creation?.request.workspacePath).toBe(topicPath)
  await candidate?.ready

  useAppStore.setState({
    scratchTopicSnapshots: { [scratch.id]: { ...snapshot, revision: snapshot.revision + 1, topics: [{ ...topic, readError: 'Topic directory unavailable' }] } }
  })
  await useAppStore.getState().retryWarmTerminal(scratch.id, owner)
  useAppStore.getState().releaseWarmTerminal(scratch.id, owner)

  expect(launch).toHaveBeenCalledTimes(2)
  expect(launch.mock.calls.every(([input]) => input.workspacePath === topicPath)).toBe(true)
  expect(useAppStore.getState().warmTerminals[key]?.[0]?.ownerLauncherId).toBeNull()
  expect(useAppStore.getState().warmTerminals[warmTerminalKey(scratch.hostId, scratch.path)]).toBeUndefined()
  expect(useAppStore.getState().tabs[tab.id]?.regions['topic-region']).toMatchObject({ kind: 'launcher' })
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

it('real LauncherSecondarySurfaces sends the confirmed Topic cwd through the Store Terminal owner', async () => {
  const tab = mountTopicLauncher()
  const launch = vi.spyOn(api.sessions, 'launchTerminal').mockResolvedValue(shell('real-consumer') as never)
  await dom.render(<LauncherSecondarySurfaces workspace={scratch} workspacePath={topicPath} tabGroupId="work-context-group"
    launcherRef={{ tabId: tab.id, regionId: 'topic-region' }} launcherId="region:topic-region"
    sections={{ agents: 'expanded', terminal: 'expanded', browser: 'collapsed', note: 'collapsed' }}
    onSectionChange={vi.fn()} warmPreview={{ session: null, pending: false, slotHeld: false, state: 'idle' }}
    terminalThemeId={undefined} terminalFontSize={12} visible busy={null}
    projectTools={{ warmTerminal: true, mote: true, browser: true, note: true }}
    onRun={async (_kind, action) => { await action() }} />)
  const open = dom.container.querySelector<HTMLButtonElement>('[data-agentmux-action="claim-reusable-terminal"]')
  expect(open).toBeDefined()
  await act(async () => open!.click())
  expect(launch).toHaveBeenCalledWith(expect.objectContaining({ workspacePath: topicPath }))
})

it('real LauncherSecondarySurfaces keeps its Launcher and draft when the Topic cwd becomes stale before Terminal click', async () => {
  const tab = mountTopicLauncher()
  const launch = vi.spyOn(api.sessions, 'launchTerminal')
  await dom.render(<LauncherSecondarySurfaces workspace={scratch} workspacePath={topicPath} tabGroupId="work-context-group"
    launcherRef={{ tabId: tab.id, regionId: 'topic-region' }} launcherId="region:topic-region"
    sections={{ agents: 'expanded', terminal: 'expanded', browser: 'collapsed', note: 'collapsed' }}
    onSectionChange={vi.fn()} warmPreview={{ session: null, pending: false, slotHeld: false, state: 'idle' }}
    terminalThemeId={undefined} terminalFontSize={12} visible busy={null}
    projectTools={{ warmTerminal: true, mote: true, browser: true, note: true }}
    onRun={async (_kind, action) => { try { await action() } catch {} }} />)
  const open = dom.container.querySelector<HTMLButtonElement>('[data-agentmux-action="claim-reusable-terminal"]')
  expect(open).toBeDefined()
  useAppStore.setState({
    scratchTopicSnapshots: { [scratch.id]: { ...snapshot, revision: snapshot.revision + 1, topics: [{ ...topic, physicalDirectoryPath: topicPath + '-moved' }] } }
  })
  await act(async () => open!.click())
  expect(launch).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs[tab.id]?.regions['topic-region']).toMatchObject({ kind: 'launcher' })
  expect(useAppStore.getState().agentComposerDrafts['topic-region']).toBe('Keep the complete Topic draft')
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
