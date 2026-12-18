// @vitest-environment happy-dom
import { act } from 'react'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Editor } from '@tiptap/core'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { fixturePath } from '../../../test/fixture-values.mjs'
import { fileUploadRevision } from '@agentmux/core/files'
import { expandSemanticReferences } from '@agentmux/client-ui/composer-semantic-reference'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { renderScheduleCopy } from '../src/renderer/src/components/automation/AutomationEntry'
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { useAppStore } from '../src/renderer/src/store'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { api } from '../src/renderer/src/lib/api'
import { createSessionProjectFileContextSelector } from '../src/renderer/src/lib/session-project-file-context'
import { createWorkspaceLayout } from '@agentmux/layout'
import { sessionResourceContext } from '../src/renderer/src/lib/session-resource-context'
import { composerDOM, composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { scratchTopicDirectoryName, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { ScratchTopics } from '@agentmux/host/mote-resources'
import { OrdinaryWorkspaceFiles } from '@agentmux/host/ordinary-files'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { registerLauncherSkillsIpc } from '../src/main/launcher-skills'
import { AgentMuxRpcService, type AgentMuxRpcCoreClient } from '../../../packages/core/src/public-rpc-service'

vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
const dom = composerDOM()
const resourcePath = fixturePath('resource-project'), runtimePath = fixturePath('agent-runtime')
const editor = () => dom.container.querySelector<HTMLElement & { editor: Editor }>('[role="textbox"]')!.editor
async function text(value: string) {
  await act(async () => { editor().commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] }); editor().commands.setTextSelection(value.length + 1) })
}
async function wait(check: () => void) { await vi.waitFor(async () => { await act(async () => {}); check() }) }
function seed(resourceHost: string, runtimeHost: 'local' | 'remote') {
  const runtime = { ...composerConfig.workspaces[0]!, hostId: runtimeHost, path: runtimePath }
  const resource = { ...runtime, id: 'resource', name: 'Project files', hostId: resourceHost, path: resourcePath }
  const session = { ...composerSession(), hostId: runtimeHost, workspacePath: runtime.path,
    control: { ...composerSession().control, hostId: runtimeHost },
    workPlacement: { agentHostId: runtimeHost, resourceHostId: resourceHost },
    toolExecution: { bindingId: 'original-binding', resourceHostId: resourceHost, resourceRuntimeId: 'original-resource-runtime', workspacePath: resource.path } }
  useAppStore.setState({ config: { ...composerConfig,
    hosts: [...composerConfig.hosts, { id: 'remote', kind: 'ssh', label: 'Remote host', hostname: 'resource-proof' }], workspaces: [runtime, resource] }, sessions: [session],
    agentComposerDrafts: { 'agent-1': 'Keep my draft' }, lastActiveFileByWorkspace: { workspace: 'wrong-runtime.txt', resource: 'correct-project.txt' } })
  return { session, resource, runtime }
}
beforeEach(() => {
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue()
  vi.spyOn(api.files, 'list').mockResolvedValue({ status: 'listed', files: [], complete: true, partialReason: null, omitted: 'none' })
  vi.spyOn(api.browser, 'listTargets').mockResolvedValue({ targets: [], coverage: 'complete' })
  vi.spyOn(api.browser, 'onTargetsChanged').mockReturnValue(() => {})
  vi.spyOn(api.notebooks, 'readLibrary').mockRejectedValue(new Error('Notes offline'))
  vi.spyOn(api.notebooks, 'onChange').mockReturnValue(() => {})
  vi.spyOn(api.capsules, 'call').mockResolvedValue({ capsules: [], issues: [] })
  vi.spyOn(api.files, 'readDirectory').mockResolvedValue([{ path: 'correct-project.txt', name: 'correct-project.txt', isDirectory: false, isSymlink: false }])
  vi.spyOn(api.ui, 'listAgentSkills').mockResolvedValue([{ name: 'review', path: runtimePath + '/SKILL.md', source: 'project', description: 'Runtime skill' }])
  vi.spyOn(api.ui, 'listWorkspaceSkills').mockResolvedValue([{ name: 'review', path: runtimePath + '/SKILL.md', source: 'project', description: 'Runtime skill' }])
  vi.spyOn(useAppStore.getState(), 'prewarmTerminal').mockResolvedValue()
  vi.spyOn(useAppStore.getState(), 'releaseWarmTerminal').mockResolvedValue()
  vi.spyOn(useAppStore.getState(), 'detectExecutors').mockResolvedValue()
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
})

it.each([['local', 'remote'], ['remote', 'local'], ['local', 'local']] as const)('mounted Composer reads project files on %s while Skills stay with the original %s Session', async (resourceHost, runtimeHost) => {
  const { session } = seed(resourceHost, runtimeHost)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('&correct')
  await wait(() => expect(document.querySelector('.composer__suggestions')?.textContent).toContain('correct-project.txt'))
  expect(api.files.readDirectory).toHaveBeenCalledExactlyOnceWith('resource', '')
  await text('$rev')
  await wait(() => expect(document.querySelector('.composer__suggestions')?.textContent).toContain('Runtime skill'))
  expect(api.ui.listAgentSkills).toHaveBeenCalledExactlyOnceWith(session.control.hostId, session.control.agentSessionId)
  expect(api.ui.listWorkspaceSkills).not.toHaveBeenCalled()
  expect(useAppStore.getState().sessions[0]).toBe(session)
})

it('local project picker remains local with a remote Agent and inserts project-relative references', async () => {
  const { session } = seed('local', 'remote')
  const choose = vi.spyOn(api.ui, 'chooseFiles').mockResolvedValue([resourcePath + '/chosen.txt'])
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Reference files for the Agent to read"]')
  expect(choose.mock.calls).toEqual([[{ defaultPath: resourcePath }, undefined]])
  expect(expandSemanticReferences(dom.draft()!)).toContain('@chosen.txt')
  expect(dom.draft()).not.toContain(runtimePath)
  expect(useAppStore.getState().sessions[0]).toBe(session)
})

it('remote project picker uses its file API with a local Agent and never opens the local chooser', async () => {
  const { session } = seed('remote', 'local')
  const choose = vi.spyOn(api.ui, 'chooseFiles')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Reference files for the Agent to read"]')
  await wait(() => expect(document.querySelector('[data-reference-path="correct-project.txt"]')).not.toBeNull())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-reference-path="correct-project.txt"]')!.click())
  expect(api.files.readDirectory).toHaveBeenCalledExactlyOnceWith('resource', '')
  expect(choose).not.toHaveBeenCalled()
  expect(expandSemanticReferences(dom.draft()!)).toContain('@correct-project.txt')
  expect(useAppStore.getState().sessions[0]).toBe(session)
})

it('unregistered bound resource keeps its address and healthy input without borrowing the runtime project', async () => {
  const { session, runtime } = seed('local', 'remote')
  useAppStore.setState(state => ({ config: { ...state.config!, workspaces: [runtime] } }))
  const choose = vi.spyOn(api.ui, 'chooseFiles')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('&')
  await wait(() => expect(document.body.textContent).toContain('original project file Workspace is unconfirmed'))
  expect(api.files.readDirectory).not.toHaveBeenCalled()
  expect(api.files.list).not.toHaveBeenCalled()
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Reference files for the Agent to read"]')
  expect(choose).not.toHaveBeenCalled()
  expect(dom.draft()).toBe('&')
  expect(editor().isEditable).toBe(true)
  expect(useAppStore.getState().sessions[0]).toBe(session)
})

it('image selection still uploads to the original local Session when its project lives remotely', async () => {
  const { session } = seed('remote', 'local'), bytes = new Uint8Array([1, 2, 3])
  const upload = { hostId: session.hostId, agentSessionId: session.id, expectedRun: session.control.run, operationId: 'original-image', name: 'paste.png', mimeType: 'image/png', byteLength: bytes.length, revision: fileUploadRevision(bytes) }
  vi.spyOn(api.ui, 'savePastedImage').mockResolvedValue(runtimePath + '/paste.png')
  const retain = vi.spyOn(api.ui, 'retainInputImage').mockResolvedValue({ upload, observation: 'confirmed' })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const file = new File([bytes], 'paste.png', { type: 'image/png' }), event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { items: [{ kind: 'file', type: file.type, getAsFile: () => file }], getData: () => '' } })
  await act(async () => editor().view.dom.dispatchEvent(event))
  await wait(() => expect(retain).toHaveBeenCalledOnce())
  expect(retain.mock.calls[0]![0]).toMatchObject({ session: session.control, bytes, mimeType: 'image/png' })
  expect(dom.draft()).toContain('agentmux-image:')
  expect(dom.draft()).toContain('Keep my draft')
})

function connectLauncherSkills(preview: Parameters<typeof registerLauncherSkillsIpc>[0]['preview'], topics = new ScratchTopics()) {
  registerLauncherSkillsIpc({ workspaces: () => useAppStore.getState().config!.workspaces, preview,
    topicForDirectory: (workspace, path) => topics.readForDirectory(workspace, path),
    handle: (channel, run) => {
      expect(channel).toBe('ui:listWorkspaceSkills')
      vi.mocked(api.ui.listWorkspaceSkills).mockImplementation((id, selection) => run({} as never, id, selection))
    } })
}

it.each(['current', 'child', 'search', 'active'])('keeps the Scratch Topic execution root for the %s file through preview, copy and Send', async source => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'am-topic-reference-')))
  vi.stubEnv('GIT_CEILING_DIRECTORIES', root)
  onTestFinished(() => { vi.unstubAllEnvs() })
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const workspace = { ...composerConfig.workspaces[0]!, id: SCRATCH_WORKSPACE_ID, path: join(root, 'scratch') }
  const id = 'view:original', directoryPath = scratchTopicDirectoryName(id)
  const topic = await new ScratchTopics().ensure(workspace, id)
  const session = { ...composerSession(), workspacePath: topic.physicalDirectoryPath! }
  await mkdir(join(session.workspacePath, directoryPath))
  await writeFile(join(session.workspacePath, 'notes.md'), 'original')
  await writeFile(join(session.workspacePath, directoryPath, 'notes.md'), 'nested')
  const nested = source === 'child' || source === 'search'
  const relative = nested ? directoryPath + '/notes.md' : 'notes.md'
  const path = directoryPath + '/' + relative
  useAppStore.setState({ sessions: [session], config: { ...composerConfig, workspaces: [workspace] },
    lastActiveFileByWorkspace: { [workspace.id]: path }, agentComposerDrafts: { [session.id]: 'Read' },
    scratchTopicSnapshots: { [workspace.id]: { scope: scratchTopicsScope(workspace), revision: 1, reading: false, error: null, topics: [topic] } } })
  const files = new OrdinaryWorkspaceFiles()
  vi.mocked(api.files.readDirectory).mockImplementation((_id, folder) => files.readDirectory(workspace, folder))
  vi.mocked(api.files.list).mockImplementation((_id, folder) => files.listFiles(workspace, folder))
  const select = vi.spyOn(useAppStore.getState(), 'selectWorkspace').mockResolvedValue(undefined)
  const open = vi.spyOn(useAppStore.getState(), 'openFile').mockResolvedValue(true)
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ executionScope: 'connected-host', schedules: [] })
  await dom.render(<AgentSessionComposer sessionId={session.id} renderDraftAction={renderScheduleCopy} />)
  if (source === 'active') {
    await dom.click('.composer-tool--mode')
    await dom.click(`[aria-label="Reference ${path}"]`)
  } else {
    await text(source === 'child' ? `Read &${directoryPath}/notes` : 'Read &notes')
    await wait(() => expect(api.files.readDirectory).toHaveBeenCalledWith(workspace.id, source === 'child' ? directoryPath + '/' + directoryPath : directoryPath))
    if (source !== 'child') expect(api.files.list).toHaveBeenCalledExactlyOnceWith(workspace.id, directoryPath)
    await act(async () => { await Promise.all([...vi.mocked(api.files.list).mock.results, ...vi.mocked(api.files.readDirectory).mock.results].map(result => result.value)) })
    const option = () => [...document.querySelectorAll<HTMLButtonElement>('.composer__suggestions [role="option"]')].find(button => button.querySelector('small')?.textContent === path)
    await wait(() => expect(option()).toBeDefined())
    await act(async () => option()!.click())
  }
  const expanded = expandSemanticReferences(dom.draft()!)
  expect(expanded.trim()).toBe('Read @' + relative)
  expect(await readFile(join(session.workspacePath, expanded.trim().slice('Read @'.length)), 'utf8')).toBe(nested ? 'nested' : 'original')
  await dom.click('button.composer-file__name')
  await act(async () => [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Open file')!.click())
  expect(select).toHaveBeenCalledWith(workspace.id)
  expect(open).toHaveBeenCalledWith(path, undefined, undefined, workspace.id)
  await dom.click('.composer-delivery-action')
  await act(async () => { await vi.dynamicImportSettled() })
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')?.value).toBe(expanded)
  expect(send).not.toHaveBeenCalled()
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close Automation"]')!.click())
  await dom.click('.composer-send')
  expect(send.mock.calls[0]![1]).toBe(expanded)
})

it('Launcher previews only the confirmed Scratch Topic Skills and matches the prepared Agent directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'am-topic-skills-'))
  const workspace = { ...composerConfig.workspaces[0]!, id: SCRATCH_WORKSPACE_ID, path: join(root, 'scratch') }
  const topicId = 'launcher:preview', directory = join(root, 'topics', scratchTopicDirectoryName(topicId))
  const topics = new ScratchTopics()
  const inventory = vi.fn(async () => ({ runtimeId: 'local-runtime', executors: [{ executorId: 'codex', providerId: 'codex', configRevision: 'local-revision' }] }))
  let sessionPath: string | undefined
  const core = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'local', client: {
    listHostExecutors: inventory, catalog: () => [{ id: 'codex', composer: { skillRoots: ['.fixture-skills'] } }],
    readAgentSession: async (agentSessionId: string) => ({ agentSessionId, hostId: 'local', providerId: 'codex', workspacePath: sessionPath })
  } as unknown as AgentMuxRpcCoreClient['client'] }] })
  const context = { principal: { kind: 'user' as const, id: 'launcher-test' } }
  connectLauncherSkills(input => core.call('skill.preview', input, context), topics)
  try {
    for (const [path, name] of [[workspace.path, 'review-root'], [directory, 'review-topic']] as const) {
      const skill = join(path, '.fixture-skills', name)
      await mkdir(skill, { recursive: true })
      await writeFile(join(skill, 'SKILL.md'), '---\nname: ' + name + '\ndescription: ' + name + '\n---\n')
    }
    const topic = await topics.ensure(workspace, topicId)
    const before = await readdir(join(directory, '.agents'))
    useLauncherState.setState({ sections: { [workspace.id]: { agents: 'expanded', terminal: 'hidden' } } })
    useAppStore.setState({ activeWorkspaceId: workspace.id, config: { ...composerConfig, workspaces: [workspace] },
      tabs: { launcher: { ...createWorkbenchTab('launcher', { kind: 'launcher', regionId: 'region', workspaceId: workspace.id }), topicId } },
      scratchTopicSnapshots: { [workspace.id]: { scope: scratchTopicsScope(workspace), revision: 1, reading: false, error: null, topics: [topic] } } })
    await dom.render(<NewTabSurface tabGroupId="group" tabId="launcher" regionId="region" />)
    await text('$rev')
    await wait(() => expect(document.querySelector('.composer__suggestions')?.textContent).toContain('review-topic'))
    expect(document.querySelector('.composer__suggestions')?.textContent).not.toContain('review-root')
    expect(await readdir(join(directory, '.agents'))).toEqual(before)
    const read = vi.mocked(api.ui.listWorkspaceSkills)
    const preview = await read.mock.results[0]!.value
    const prepared = await topics.prepareAgent(workspace, topicId, { providerId: 'codex', sessionId: 'preview-session', expectedDirectoryPath: directory })
    sessionPath = prepared.absolutePath
    const listed = await core.call('skill.ls', { hostId: 'local', agentSessionId: 'preview-session' }, context)
    expect(preview).toEqual(listed.skills)
    const [, selection] = read.mock.calls[0]!
    await expect(read(workspace.id, { ...selection, topic: { id: topicId, expectedDirectoryPath: workspace.path } }))
      .rejects.toMatchObject({ code: 'EXECUTION_BINDING_MISMATCH' })
    await expect(read(workspace.id, { ...selection, topic: { id: 'launcher:other', expectedDirectoryPath: directory } }))
      .rejects.toMatchObject({ code: 'EXECUTION_BINDING_MISMATCH' })
    expect(inventory).toHaveBeenCalledOnce()
  } finally { await core.dispose(); await rm(root, { recursive: true, force: true }) }
})

it('drops a late Skill preview when switching to an unconfirmed Topic and never reads the parent instead', async () => {
  const workspace = { ...composerConfig.workspaces[0]!, id: SCRATCH_WORKSPACE_ID }
  const topicId = 'launcher:confirmed', directoryPath = scratchTopicDirectoryName(topicId)
  const topic = { id: topicId, title: 'Original', directoryPath, topicPath: directoryPath + '/topic.md',
    physicalDirectoryPath: join(workspace.path, directoryPath), summary: '', collaborators: [] }
  const launcher = createWorkbenchTab('launcher', { kind: 'launcher', regionId: 'region', workspaceId: workspace.id })
  useLauncherState.setState({ sections: { [workspace.id]: { agents: 'expanded', terminal: 'hidden' } } })
  useAppStore.setState({ activeWorkspaceId: workspace.id, config: { ...composerConfig, workspaces: [workspace] },
    tabs: { launcher: { ...launcher, topicId } },
    scratchTopicSnapshots: { [workspace.id]: { scope: scratchTopicsScope(workspace), revision: 1, reading: false, error: null, topics: [topic] } } })
  let finish!: () => void
  const read = vi.mocked(api.ui.listWorkspaceSkills).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve([{ name: 'review', path: topic.physicalDirectoryPath, source: 'project', description: 'Late original Skill' }])
  }))
  await dom.render(<NewTabSurface tabGroupId="group" tabId="launcher" regionId="region" />)
  await text('$rev')
  await wait(() => expect(read).toHaveBeenCalledOnce())
  await act(async () => useAppStore.setState({ tabs: { launcher: { ...launcher, topicId: 'launcher:unconfirmed' } } }))
  await text('Keep the draft $rev')
  await act(async () => finish())
  await wait(() => expect(document.querySelector('.composer-completion-popover')?.textContent).toContain('The original project or Topic directory is unconfirmed'))
  expect(document.body.textContent).not.toContain('Late original Skill')
  expect(read).toHaveBeenCalledOnce()
  expect(editor().getText()).toBe('Keep the draft $rev')
})

it('Launcher files use project A while prestart Skills use independently selected runtime B', async () => {
  const { runtime, resource } = seed('local', 'remote')
  const workspacePath = await mkdtemp(join(tmpdir(), 'am-launch-skills-'))
  const skillPath = join(workspacePath, '.fixture-skills', 'review', 'SKILL.md')
  await mkdir(join(workspacePath, '.fixture-skills', 'review'), { recursive: true })
  await writeFile(skillPath, '---\nname: review\ndescription: Runtime skill from B\n---\n')
  const nativeExecutor = { executorId: 'codex', providerId: 'codex', label: 'Codex', command: 'codex', source: 'registered', configRevision: 'runtime-revision', availability: 'available' } as const
  const readB = vi.fn(async () => ({ runtimeId: 'original-runtime', executors: [nativeExecutor] }))
  const localRead = vi.fn(async () => ({ runtimeId: 'display-runtime', executors: [nativeExecutor] }))
  const coreB = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'local', client: {
    listHostExecutors: readB, catalog: () => [{ id: 'codex', composer: { skillRoots: ['.fixture-skills'] } }]
  } as unknown as AgentMuxRpcCoreClient['client'] }] })
  const clientA = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'local', client: {
    listHostExecutors: localRead, catalog: () => [{ id: 'codex', composer: { skillRoots: ['.fixture-skills'] } }]
  } as unknown as AgentMuxRpcCoreClient['client'] }, { hostId: 'remote', client: {
    forwardRpc: coreB.call.bind(coreB)
  } as unknown as AgentMuxRpcCoreClient['client'] }] })
  const preview: Parameters<typeof registerLauncherSkillsIpc>[0]['preview'] = input => clientA.call('skill.preview', input, { principal: { kind: 'user', id: 'launcher-test' } })
  connectLauncherSkills(preview)
  const launch = vi.spyOn(useAppStore.getState(), 'launchAgent').mockResolvedValue()
  useLauncherState.setState({ sections: { resource: { agents: 'expanded', terminal: 'hidden' } } })
  useAppStore.setState({ activeWorkspaceId: resource.id, config: { ...useAppStore.getState().config!, workspaces: [resource, { ...runtime, path: workspacePath }] },
    tabs: { launcher: createWorkbenchTab('launcher', { kind: 'launcher', regionId: 'region', workspaceId: resource.id, agentWorkspaceId: runtime.id,
      agentExecutor: { hostId: runtime.hostId, executorId: 'codex', executorRevision: 'runtime-revision' } }) },
    hostExecutorInventories: { remote: { state: 'ready', input: useAppStore.getState().config!.hosts.find(host => host.id === runtime.hostId)!, observedAt: 1,
      result: { routeHostId: runtime.hostId, runtimeId: 'original-runtime', executors: [nativeExecutor] } } } })
  try {
    await dom.render(<NewTabSurface tabGroupId="group" tabId="launcher" regionId="region" />)
    await text('&correct')
    await wait(() => expect(api.files.readDirectory).toHaveBeenCalledWith(resource.id, ''))
    await text('$rev')
    await wait(() => expect(document.querySelector('.composer__suggestions')?.textContent).toContain('Runtime skill from B'))
    expect(readB).toHaveBeenCalledExactlyOnceWith({ executorId: 'codex', refresh: false })
    expect(localRead).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
    await expect(preview({ hostId: 'remote', executorId: 'codex', workspacePath, executorRevision: 'old' })).rejects.toMatchObject({ code: 'EXECUTOR_UNKNOWN' })
    await expect(preview({ hostId: 'remote', executorId: 'codex', workspacePath, expectedRuntimeId: 'display-runtime' })).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
    readB.mockRejectedValueOnce(Error('Original execution Host unavailable'))
    await text('Keep original draft')
    await dom.click('[aria-label="Choose a skill"]')
    await wait(() => expect(document.body.textContent).toContain('Original execution Host unavailable'))
    expect(dom.draft('region')).toBe('Keep original draft')
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await dom.click('.launcher-launch-button')
    expect(launch).toHaveBeenCalledOnce()
    expect(launch.mock.calls[0]?.[1]).toBe('Keep original draft')
  } finally {
    await clientA.dispose(); await coreB.dispose(); await rm(workspacePath, { recursive: true, force: true })
  }
})

it('Launcher keeps the open project directory when the original Executor revision changes', async () => {
  const { runtime, resource } = seed('remote', 'remote')
  const listFiles = vi.mocked(api.files.readDirectory).mockImplementation(async (_id, path) => path === '' ?
    [{ path: 'nested', name: 'nested', isDirectory: true, isSymlink: false }] :
    [{ path: 'nested/keep.txt', name: 'keep.txt', isDirectory: false, isSymlink: false }])
  const selection = (revision: string) => {
    const native = { executorId: 'codex', providerId: 'codex', label: 'Codex', command: 'codex',
      source: 'registered' as const, configRevision: revision, availability: 'available' as const }
    return { tabs: { launcher: createWorkbenchTab('launcher', { kind: 'launcher', regionId: 'region', workspaceId: resource.id,
      agentWorkspaceId: runtime.id, agentExecutor: { hostId: runtime.hostId, executorId: native.executorId, executorRevision: revision } }) },
      hostExecutorInventories: { remote: { state: 'ready' as const, input: useAppStore.getState().config!.hosts.find(host => host.id === 'remote')!,
        observedAt: 1, result: { routeHostId: 'remote', runtimeId: 'original-runtime', executors: [native] } } } }
  }
  useLauncherState.setState({ sections: { resource: { agents: 'expanded', terminal: 'hidden' } } })
  useAppStore.setState({ activeWorkspaceId: resource.id, ...selection('old') })
  await dom.render(<NewTabSurface tabGroupId="group" tabId="launcher" regionId="region" />)
  await text('Keep the project draft')
  await dom.click('[aria-label="Reference files for the Agent"]')
  await wait(() => expect(document.querySelector('[data-reference-path="nested"]')).not.toBeNull())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-reference-path="nested"]')!.click())
  await wait(() => expect(document.querySelector('[data-reference-path="nested/keep.txt"]')).not.toBeNull())
  const dialog = document.querySelector('.launcher-file-references')
  await act(async () => useAppStore.setState(selection('new')))
  expect(document.querySelector('.launcher-file-references')).toBe(dialog)
  expect(dialog?.querySelector('[data-reference-path="nested/keep.txt"]')).not.toBeNull()
  expect(listFiles.mock.calls).toEqual([[resource.id, ''], [resource.id, 'nested']])
  expect(dom.draft('region')).toBe('Keep the project draft')
  await act(async () => dialog?.querySelector<HTMLButtonElement>('[data-reference-path="nested/keep.txt"]')!.click())
  expect(expandSemanticReferences(dom.draft('region')!)).toContain('@nested/keep.txt')
})

it('duplicate exact registrations require the original selected owner instead of an arbitrary first match', () => {
  const { session, resource } = seed('local', 'remote')
  const config = { ...useAppStore.getState().config!, workspaces: [resource, { ...resource, id: 'second' }] }
  expect(sessionResourceContext(config, session)).toMatchObject({ address: { hostId: 'local', path: resourcePath }, issue: expect.any(String) })
  expect(sessionResourceContext(config, session).workspace).toBeUndefined()
  expect(sessionResourceContext(config, session, undefined, 'second').workspace?.id).toBe('second')
})

it('a mixed local file paste keeps the image on its original input channel and reports only the untransferred remote-project file', async () => {
  const { session } = seed('remote', 'local'), bytes = new Uint8Array([1, 2, 3])
  const upload = { hostId: session.hostId, agentSessionId: session.id, expectedRun: session.control.run, operationId: 'mixed-image', name: 'paste.png', mimeType: 'image/png', byteLength: bytes.length, revision: fileUploadRevision(bytes) }
  vi.spyOn(api.ui, 'savePastedImage').mockResolvedValue(runtimePath + '/mixed.png')
  const retain = vi.spyOn(api.ui, 'retainInputImage').mockResolvedValue({ upload, observation: 'confirmed' })
  const localPath = vi.spyOn(api.ui, 'pathForFile')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const event = new Event('paste', { bubbles: true, cancelable: true })
  const files = [new File([bytes], 'image.png', { type: 'image/png' }), new File(['local bytes'], 'local.txt', { type: 'text/plain' })]
  Object.defineProperty(event, 'clipboardData', { value: { items: files.map(file => ({ kind: 'file', type: file.type, getAsFile: () => file })), getData: () => '' } })
  await act(async () => editor().view.dom.dispatchEvent(event))
  await wait(() => expect(dom.draft()).toContain('agentmux-image:'))
  await wait(() => expect(document.body.textContent).toContain('local.txt: This local file has not been transferred to the project machine'))
  expect(retain).toHaveBeenCalledOnce()
  expect(retain.mock.calls[0]![0].session).toBe(session.control)
  expect(localPath).not.toHaveBeenCalled()
  expect(dom.draft()).not.toContain('@local.txt')
  expect(dom.draft()).toContain('Keep my draft')
})


it('observer reversal reads current local project from Runtime projection, preserving the original coordinator alias', async () => {
  const { session } = seed('local', 'remote')
  session.toolExecution.resourceHostId = 'the-other-desktop-called-this-B'
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('&correct')
  await wait(() => expect(document.querySelector('.composer__suggestions')?.textContent).toContain('correct-project.txt'))
  expect(api.files.readDirectory).toHaveBeenCalledExactlyOnceWith('resource', '')
  expect(session.toolExecution.resourceHostId).toBe('the-other-desktop-called-this-B')
  expect(editor().isEditable).toBe(true)
})

it.each([false, true])('unmapped resource never borrows observer local files or stops healthy input (projection present=%s)', async present => {
  const { session } = seed('local', 'remote')
  // This raw local belongs to the original coordinator, not this Desktop.
  session.toolExecution.resourceHostId = 'local'
  Object.assign(session, { workPlacement: present ? { agentHostId: 'remote', resourceHostId: null } : undefined })
  const choose = vi.spyOn(api.ui, 'chooseFiles'), stop = vi.spyOn(api.sessions, 'stop')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('&correct')
  await wait(() => expect(document.body.textContent).toContain('original project Host is unconfirmed'))
  expect(api.files.readDirectory).not.toHaveBeenCalled()
  expect(api.files.list).not.toHaveBeenCalled()
  expect(choose).not.toHaveBeenCalled()
  expect(editor().isEditable).toBe(true)
  expect(dom.draft()).toBe('&correct')
  expect(stop).not.toHaveBeenCalled()
  expect(useAppStore.getState().sessions[0]).toBe(session)
})


it('mounted Composer refreshes its file owner when only current-route projection changes', async () => {
  const { session }=seed('local','remote')
  Object.assign(session,{workPlacement:{agentHostId:'remote',resourceHostId:null}})
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('&correct')
  await wait(()=>expect(document.body.textContent).toContain('original project Host is unconfirmed'))
  expect(api.files.readDirectory).not.toHaveBeenCalled()
  expect(api.files.list).not.toHaveBeenCalled()
  await act(async()=>useAppStore.setState({sessions:[{...session,workPlacement:{agentHostId:'remote',resourceHostId:'local'}}]}))
  await wait(()=>expect(api.files.readDirectory).toHaveBeenCalledExactlyOnceWith('resource',''))
  expect(editor().isEditable).toBe(true)
})

it('Session file-link selector refreshes the same binding on projected Host changes, retaining only confirmed local home', () => {
  const {session,runtime}=seed('local','remote')
  const tab=createWorkbenchTab('source',{kind:'agent',phase:'attached',regionId:'agent-region',workspaceId:runtime.id,sessionId:session.id})
  useAppStore.setState({localHome:'/original-home',tabs:{source:tab},layouts:{[runtime.id]:createWorkspaceLayout('group',[tab.id])}})
  const select=createSessionProjectFileContextSelector(session.id,{workspaceId:runtime.id,tabGroupId:'group',tabId:tab.id,regionId:'agent-region',sessionId:session.id},()=>null)
  const before=select(useAppStore.getState())
  expect(before).toMatchObject({kind:'session',workspaceId:'resource',homeDir:'/original-home'})
  useAppStore.setState({sessions:[{...session,workPlacement:{agentHostId:'remote',resourceHostId:null}}]})
  const unknown=select(useAppStore.getState())
  expect(unknown).toMatchObject({kind:'unconfirmed',homeDir:''})
  expect(unknown).not.toBe(before)
  expect(unknown.workspaceId).toBeUndefined()
  useAppStore.setState({sessions:[{...session,workPlacement:{agentHostId:'remote',resourceHostId:'local'}}]})
  expect(select(useAppStore.getState())).toMatchObject({kind:'session',workspaceId:'resource',homeDir:'/original-home'})
})

it('Host route edits refresh original bound placement while label and local listener edits do not query Sessions', async()=>{
  const {session}=seed('local','remote'),state=useAppStore.getState(),config=state.config!
  const updated = { ...session, workPlacement: { ...session.workPlacement, resourceHostId: null } }
  const snapshot = vi.spyOn(api.sessions, 'snapshot').mockImplementation(async hostId => ({
    sessions: hostId === session.hostId ? [updated] : [], recoveryCandidates: []
  }))
  state.setConfig({...config,hosts:config.hosts.map(host=>({...host,label:host.label+' renamed'}))})
  expect(snapshot).not.toHaveBeenCalled()
  state.setConfig({...config,hosts:config.hosts.map(host=>host.id==='remote'?{...host,hostname:'changed.invalid'}:host)})
  await wait(() => expect(useAppStore.getState().sessions).toMatchObject([{ id: session.id, workPlacement: updated.workPlacement }]))
  expect(snapshot.mock.calls.map(([hostId]) => hostId).sort()).toEqual(['local', 'remote'])
  expect(useAppStore.getState().agentComposerDrafts['agent-1']).toBe('Keep my draft')
})
