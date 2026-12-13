import { parseAgentMuxMessagePrefix } from '@agentmux/core/agent-message-render'
import { mkdtemp, readFile, realpath, rename, rm, unlink, mkdir, lstat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  AgentMuxClient,
  AgentMuxMemoryAgentSessionStore,
  AgentProviderRegistry,
  defineAgentProvider
} from '@agentmux/core'
import type { AgentMuxAgentSessionRegistry } from '../../../packages/core/src/agent-session-registry'
import type { CtxmuxAdapterRun, CtxmuxRunAdapter } from '../../../packages/core/src/ctxmux-run-adapter'
import { ScratchTopics } from '../src/main/scratch-topics'
import { RuntimeController } from '../src/main/runtime-controller'
import { migrateTopicDirectories } from '../scripts/migrate-topic-directories.mjs'
import type { AppConfig, WorkspaceRecord } from '../src/shared/contracts'
import { DEFAULT_MOTE_SOUL, DEFAULT_PMO_TEAMS_TOPIC_WIKI, MOTE_COORDINATION_ROLE, MOTE_SOUL_PATH, PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName } from '@agentmux/host/mote-model'

// Keep the real Desktop controller, Core lifecycle, provider planning, outbound envelope,
// Session store and filesystem. Only transport/host selection is isolated from user Runs.
vi.mock('../src/main/host-factory.js', () => ({
  createExecutionHost: () => ({ kind: 'local', dispose: async () => {} })
}))

type StartInput = Parameters<CtxmuxRunAdapter['start']>[0]

type Internals = {
  connected: boolean
  registry: AgentMuxAgentSessionRegistry
  kernel: {
    isConnected(): boolean
    identity(): { daemonInstanceId: string; buildIdentity: string; protocolVersion: number }
    start(input: StartInput): Promise<CtxmuxAdapterRun>
    list(): Promise<CtxmuxAdapterRun[]>
    status(runId: string): Promise<CtxmuxAdapterRun>
    prepareStop(runId: string): Promise<{ daemonInstance: string; operationKey: string; runId: string }>
    stop(input: { runId: string }): Promise<{ disposition: 'graceful'; run: CtxmuxAdapterRun }>
  }
}

const disposals: Array<() => Promise<void>> = []
const roots: string[] = []
afterEach(async () => {
  await Promise.all(disposals.splice(0).map(dispose => dispose()))
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'agentmux-soul-session-'))); roots.push(root)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', join(root, 'runtime'))
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(root, 'runtime', 'state')); vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'messages.ndjson'))
  const path = join(root, '.agentmux', 'scratch'); await mkdir(path, { recursive: true })
  const workspace: WorkspaceRecord = { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', path, kind: 'folder' }
  const topics = new ScratchTopics()
  const template = new AgentProviderRegistry().get('codex')
  // This fixture delivers launch and resume arguments through the terminal only.
  const { providerFork: _fork, nativeConversationInput: _nativeInput, asyncQuestionReply: _questionReply,
    followUpPrompts: _followUpPrompts, ...capabilities } = template.catalog.capabilities
  const providers = ['soul-fixture-a', 'soul-fixture-b'].map(id => defineAgentProvider({
    catalog: { ...template.catalog, capabilities: { ...capabilities, permission: 'observe' }, id, label: id, executable: id, expectedProcess: id,
      hookStrategy: { kind: 'none' }, readySignal: { kind: 'foreground-process', expectedProcess: id } },
    hook: { rules: [], eventNameSource: { kind: 'payload', payloadKey: 'hook_event_name' } },
    buildArgs: (prompt, args) => [...args, prompt],
    buildResumeArgs: (sessionId, _transcript, prompt, args) => [...args, '--resume', sessionId, ...(prompt ? [prompt] : [])]
  }))
  const store = new AgentMuxMemoryAgentSessionStore()
  const core = new AgentMuxClient({ store, providers })
  const inner = core as unknown as Internals
  inner.connected = true
  await inner.registry.load('local')
  vi.spyOn(core, 'connect').mockResolvedValue()
  vi.spyOn(core as unknown as { probePreparedAgent: typeof core.probeAgent }, 'probePreparedAgent').mockImplementation(async id => ({
    providerId: id, installed: true, executable: id, capabilities: core.providers.get(id).catalog.capabilities
  }))
  const starts: StartInput[] = []
  const runs = new Map<string, CtxmuxAdapterRun>()
  inner.kernel.isConnected = () => true
  inner.kernel.identity = () => ({ daemonInstanceId: 'isolated-soul-adapter', buildIdentity: 'fixture', protocolVersion: 1 })
  inner.kernel.start = async input => {
    starts.push(input)
    const run: CtxmuxAdapterRun = { runId: `soul-run-${starts.length}`, lifecycleOperationId: input.operationKey,
      program: input.program, args: input.args, workspacePath: input.cwd, pid: 10_000 + starts.length,
      state: { type: 'running' }, cols: 80, rows: 24, latestOutputBytes: 0, firstAvailableByte: 0, acceptedInputBytes: 0, nativeService: null }
    runs.set(run.runId, run)
    return run
  }
  Object.assign(inner.kernel, {
    creationRuntimeIdentity: () => ({ runtimeId: 'isolated-soul-runtime', instanceId: 'isolated-soul-adapter', buildIdentity: 'fixture', protocolVersion: 1 }),
    startPrepared: (input: StartInput, operationKey: string) => inner.kernel.start({ ...input, operationKey })
  })
  inner.kernel.list = async () => [...runs.values()]
  inner.kernel.status = async id => {
    const run = runs.get(id)
    if (!run) throw new Error(`Fixture Run absent: ${id}`)
    return run
  }
  inner.kernel.prepareStop = async runId => ({ daemonInstance: 'isolated-soul-adapter', operationKey: `stop-${runId}`, runId })
  inner.kernel.stop = async operation => {
    const run = runs.get(operation.runId)!
    runs.delete(operation.runId)
    return { disposition: 'graceful', run: { ...run, state: { type: 'exited', code: 0, signal: null } } }
  }
  const stop = vi.spyOn(core, 'stopAgent')
  const config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Isolated fixture' }],
    executors: Object.fromEntries(providers.map(provider => [provider.id, { label: provider.label, providerId: provider.id,
      command: provider.executable, args: [], env: {}, injectAgentMuxGuide: false }])),
    workspaces: [workspace, { id: 'project-a', name: 'Project A', hostId: 'local', path: join(root, 'project-a'), kind: 'folder' },
      { id: 'project-b', name: 'Project B', hostId: 'local', path: join(root, 'project-b'), kind: 'folder' }],
    appearance: { terminalTheme: 'graphite' },
    browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
  const controller = new RuntimeController(store, async config => {
    if (config.kind !== 'local') throw new Error('This isolated SOUL fixture only owns its local Core.')
    return core
  }, topics)
  controller.commit(await controller.prepare(config))
  disposals.push(() => controller.dispose())
  const launch = (topicId: string, sessionId: string, prompt: string, executorId = providers[0]!.id) => controller.launchAgent({
    executorId, hostId: 'local', workspacePath: workspace.path, scratchTopicId: topicId, agentSessionId: sessionId, prompt
  }, config)
  return { root, workspace, topics, core, inner, config, controller, starts, runs, stop, launch }
}


it('delivers the new primary knowledge defaults once through RuntimeController and the Core outbound envelope', async () => {
  const h = await fixture()
  const primary = await h.topics.ensure(h.workspace, PMO_TEAMS_TOPIC_ID)
  const launched = await h.launch(primary.id, 'default-primary-session', 'Continue my established delivery decision.')
  expect(launched.session.id).toBe('default-primary-session')
  expect(h.starts).toHaveLength(1)
  const delivered = h.starts[0]!.args.at(-1)!
  expect(delivered.length).toBeGreaterThan(1500)
  expect(h.starts[0]!.cwd).toBe(primary.physicalDirectoryPath!)
  expect(delivered).toContain(DEFAULT_MOTE_SOUL)
  expect(delivered).toContain(DEFAULT_PMO_TEAMS_TOPIC_WIKI)
  expect(delivered).toContain('Use finish receipts for the save')
  expect(delivered.split(MOTE_COORDINATION_ROLE)).toHaveLength(2)
  const boundary = delivered.indexOf('</amux>')
  expect(boundary).toBeGreaterThan(-1)
  expect(delivered.slice(boundary)).toContain('Continue my established delivery decision.')
  expect(h.core.agentSessions().map(session => session.agentSessionId)).toEqual(['default-primary-session'])
})

it('delivers saved SOUL through the product controller and actual Core envelope to distinct Sessions with one global Mote identity', async () => {
  const h = await fixture()
  const moteId = 'launcher:durable-mote'
  const created = await h.topics.ensureMote(h.workspace, moteId)
  const directory = created.physicalDirectoryPath!
  const soulPath = join(directory, MOTE_SOUL_PATH)
  expect(h.core.agentSessions()).toEqual([])
  expect(created.id).toBe(moteId)
  const soulOne = '# SOUL\n\nSpeak as the patient cartographer.\n'
  await writeFile(soulPath, soulOne)
  const current = (await h.topics.read(h.workspace, moteId))!
  const first = await h.launch(moteId, 'execution-one', 'Coordinate Project A and its delivery Topic.')
  expect(first.session.id).toBe('execution-one')
  expect(h.starts).toHaveLength(1)
  expect(h.starts[0]!.cwd).toBe(directory)
  const delivered = h.starts[0]!.args.at(-1)!
  expect(parseAgentMuxMessagePrefix(delivered)?.body).toContain('Coordinate Project A and its delivery Topic.')
  expect(delivered).toContain(`Mote personality from SOUL.md (version ${current.soul!.version}; loaded for this new Session only)`)
  expect(delivered).toContain(`Your persistent Mote identity is ${moteId}`)
  expect(delivered).toContain('across Projects and Topics through the available AgentMux capabilities')
  expect(delivered).toContain(soulOne)
  expect(delivered).toContain('Current user instructions, authorization, actual capabilities')
  expect(delivered).toContain('Preserve existing files, references, outcomes and collaborator notes')
  expect(delivered.indexOf('</amux>')).toBeGreaterThan(-1)
  expect(delivered.slice(delivered.indexOf('</amux>'))).toContain('Coordinate Project A and its delivery Topic.')

  const soulTwo = '# SOUL\n\nSpeak as the precise navigator.\n'
  await writeFile(soulPath, soulTwo)
  const second = await h.launch(moteId, 'execution-two', 'Coordinate Project B.', 'soul-fixture-b')
  expect(second.session.id).toBe('execution-two')
  expect(h.starts).toHaveLength(2)
  expect(h.starts[1]!.cwd).toBe(directory)
  expect(h.starts[1]!.args.at(-1)).toContain(soulTwo)
  expect(h.starts[1]!.args.at(-1)).not.toContain(soulOne)
  expect(h.starts[1]!.args.at(-1)).toContain(`Your persistent Mote identity is ${moteId}`)
  expect(h.starts[0]!.args.at(-1)).toBe(delivered)
  await h.controller.stopSession(first.session.control)
  await h.controller.stopSession(second.session.control)
  expect(h.core.agentSessions()).toEqual([])
  const remaining = await h.topics.read(h.workspace, moteId)
  expect(remaining).toMatchObject({ id: moteId, directoryPath: created.directoryPath, soul: { content: soulTwo } })
  expect(await readFile(soulPath, 'utf8')).toBe(soulTwo)
  const replacement = await h.launch(moteId, 'execution-three', 'Continue the two Project outcomes.')
  expect(replacement.session.id).toBe('execution-three')
  expect(h.starts).toHaveLength(3)
  expect(h.starts[2]!.cwd).toBe(directory)
  expect(h.starts[2]!.args.at(-1)).toContain(`Your persistent Mote identity is ${moteId}`)
})

it('recovers the same native Session and home without pretending the edited SOUL hot-updated its original context', async () => {
  const h = await fixture()
  const moteId = 'launcher:recover-mote'
  const mote = await h.topics.ensureMote(h.workspace, moteId)
  const soulPath = join(mote.physicalDirectoryPath!, MOTE_SOUL_PATH)
  await writeFile(soulPath, '# SOUL\n\nOriginal personality.\n')
  const first = await h.launch(moteId, 'recover-session', 'Coordinate all authorized Projects.')
  const firstStart = structuredClone(h.starts[0]!)
  const stored = h.inner.registry.get(first.session.id)
  // Native Provider identity is an authoritative fixture fact; Core still owns resume planning.
  await h.inner.registry.put({ ...stored, nativeHandle: { kind: 'provider', providerId: stored.providerId, sessionId: 'original-native-session' } }, stored.run)
  await writeFile(soulPath, '# SOUL\n\nEdited personality for future Sessions.\n')
  const read = vi.spyOn(h.topics, 'prepareAgent')
  const attached = await h.controller.recoverSession(first.session.control, h.config, undefined, 'attach-existing')
  expect(attached).toMatchObject({ kind: 'reattachable', session: { id: first.session.id, workspacePath: firstStart.cwd, control: { run: first.session.control.run } } })
  expect(h.starts).toEqual([firstStart])
  h.runs.set(stored.run.runId, { ...h.runs.get(stored.run.runId)!, state: { type: 'exited', code: 0, signal: null } })
  const resumed = await h.controller.recoverSession(first.session.control, h.config, undefined, 'resume-existing')
  expect(resumed).toMatchObject({ kind: 'resumed', session: { id: first.session.id, workspacePath: firstStart.cwd } })
  expect(h.core.agentSession(first.session.id).nativeHandle).toEqual({ kind: 'provider', providerId: stored.providerId, sessionId: 'original-native-session' })
  expect(h.starts).toHaveLength(2)
  expect(h.starts[1]!.cwd).toBe(firstStart.cwd)
  expect(h.starts[1]!.args.slice(-2)).toEqual(['--resume', 'original-native-session'])
  expect(read).not.toHaveBeenCalled()
  expect(h.starts[0]).toEqual(firstStart)
  expect(await h.topics.read(h.workspace, moteId)).toMatchObject({ id: moteId,
    soul: { content: '# SOUL\n\nEdited personality for future Sessions.\n' } })
})

it('migrates the original Mote while actual Core recovery keeps its saved cwd and new Sessions launch in its canonical home', async () => {
  const h = await fixture()
  const moteId = 'launcher:migrate-original'
  const created = await h.topics.ensureMote(h.workspace, moteId)
  const canonical = created.physicalDirectoryPath!
  const original = join(h.workspace.path, created.directoryPath)
  // Moving the working directory must retain its already published identity.
  const identityDirectoryPath = created.identityDirectoryPath!
  expect(identityDirectoryPath).toBe(canonical)
  await rename(canonical, original)
  const soul = await readFile(join(original, MOTE_SOUL_PATH), 'utf8')
  const first = await h.launch(moteId, 'pre-migration-session', 'Keep my original Mote and execution context.')
  expect(h.starts).toHaveLength(1)
  expect(h.starts[0]!.cwd).toBe(original)
  const firstStart = structuredClone(h.starts[0]!)
  const stored = h.inner.registry.get(first.session.id)
  const nativeHandle = { kind: 'provider' as const, providerId: stored.providerId, sessionId: 'pre-migration-native-session' }
  await h.inner.registry.put({ ...stored, nativeHandle }, stored.run)

  const migrated = await migrateTopicDirectories({ home: h.root, execute: true })
  expect(migrated).toMatchObject({ success: true, objects: [{
    id: moteId, state: 'migrated', sourcePath: original, destinationPath: canonical, identityDirectoryPath
  }] })
  expect((await lstat(original)).isSymbolicLink()).toBe(true)
  expect(await readFile(join(original, MOTE_SOUL_PATH), 'utf8')).toBe(soul)
  expect(await h.topics.read(h.workspace, moteId)).toMatchObject({
    id: moteId, physicalDirectoryPath: canonical, identityDirectoryPath
  })
  expect(h.core.agentSession(first.session.id).workspacePath).toBe(original)
  const prepare = vi.spyOn(h.topics, 'prepareAgent')
  const attached = await h.controller.recoverSession(first.session.control, h.config, undefined, 'attach-after-directory-migration')
  expect(attached).toMatchObject({ kind: 'reattachable', session: {
    id: first.session.id, workspacePath: original, control: { run: first.session.control.run }
  } })
  expect(h.starts).toEqual([firstStart])
  expect(prepare).not.toHaveBeenCalled()
  expect(h.stop).not.toHaveBeenCalled()

  // Only the controlled adapter's explicit terminal fact permits this real Core resume path.
  h.runs.set(stored.run.runId, { ...h.runs.get(stored.run.runId)!, state: { type: 'exited', code: 0, signal: null } })
  const recovery = h.controller.recoverSession(first.session.control, h.config, undefined, 'resume-original-directory')
  await expect(recovery).resolves.toMatchObject({ kind: 'resumed', session: { id: first.session.id, workspacePath: original } })
  expect(h.starts).toHaveLength(2)
  expect(h.starts[1]!.cwd).toBe(original)
  expect(h.starts[1]!.args.slice(-2)).toEqual(['--resume', nativeHandle.sessionId])
  expect(h.core.agentSession(first.session.id).nativeHandle).toEqual(nativeHandle)
  expect(prepare).not.toHaveBeenCalled()
  expect(h.stop).not.toHaveBeenCalled()

  const next = await h.launch(moteId, 'post-migration-session', 'Start a separate new discussion in the same Mote.')
  expect(next.session.id).toBe('post-migration-session')
  expect(h.starts).toHaveLength(3)
  expect(h.starts[2]!.cwd).toBe(canonical)
  expect(h.starts[2]!.args.at(-1)).toContain('Your persistent Mote identity is ' + moteId)
  expect(h.core.agentSession(first.session.id).workspacePath).toBe(original)
  expect(h.core.agentSession(next.session.id).workspacePath).toBe(canonical)
  expect(await readFile(join(original, MOTE_SOUL_PATH), 'utf8')).toBe(soul)
  expect(h.stop).not.toHaveBeenCalled()
})

it('isolates personalities and exposes a new-launch file failure while preserving a healthy Session and its Mote files', async () => {
  const h = await fixture()
  const moteA = await h.topics.ensureMote(h.workspace, 'launcher:mote-a')
  const moteB = await h.topics.ensureMote(h.workspace, 'launcher:mote-b')
  const soulA = '# SOUL\n\nPersonality A only.\n'
  const soulB = '# SOUL\n\nPersonality B only.\n'
  await writeFile(join(moteA.physicalDirectoryPath!, MOTE_SOUL_PATH), soulA)
  await writeFile(join(moteB.physicalDirectoryPath!, MOTE_SOUL_PATH), soulB)
  const healthy = await h.launch(moteA.id, 'healthy-a', 'Help Project A.')
  await h.launch(moteB.id, 'healthy-b', 'Help Project B.')
  expect(h.starts).toHaveLength(2)
  expect(h.starts[0]!.args.at(-1)).toContain(soulA)
  expect(h.starts[0]!.args.at(-1)).not.toContain(soulB)
  expect(h.starts[1]!.args.at(-1)).toContain(soulB)
  expect(h.starts[1]!.args.at(-1)).not.toContain(soulA)
  await h.launch('launcher:ordinary', 'ordinary-session', 'Work inside this Topic.')
  expect(h.starts).toHaveLength(3)
  expect(h.starts[2]!.args.at(-1)).not.toContain('Mote personality')
  expect(h.starts[2]!.args.at(-1)).not.toContain(soulA)
  expect(h.starts[2]!.args.at(-1)).not.toContain(soulB)
  // An unreadable SOUL is reported on launch. Neither persona can be substituted.
  const damagedPath = join(moteA.physicalDirectoryPath!, MOTE_SOUL_PATH)
  await unlink(damagedPath); await mkdir(damagedPath)
  const partial = await h.launch(moteA.id, 'partial-context', 'New launch.')
  expect(h.starts).toHaveLength(4)
  const wire = h.starts[3]!.args.at(-1)!
  expect(wire).toContain('SOUL.md:')
  expect(wire).not.toContain(soulA)
  expect(wire).not.toContain(soulB)
  expect(wire).not.toContain(MOTE_COORDINATION_ROLE)
  expect(partial.session.workspacePath).toBe(moteA.physicalDirectoryPath)
  expect(h.stop).not.toHaveBeenCalled()
  expect((await h.core.statusAgent(healthy.session.id)).run).toMatchObject({ runId: healthy.session.control.run.runId, state: 'running' })
  expect(h.core.agentSessions().map(session => session.agentSessionId)).toEqual(['healthy-a', 'healthy-b', 'ordinary-session', 'partial-context'])
  expect(await h.controller.recoverSession(healthy.session.control, h.config, undefined, 'healthy-despite-soul-load-failure'))
    .toMatchObject({ kind: 'reattachable', session: { id: healthy.session.id, control: healthy.session.control } })
  expect(h.stop).not.toHaveBeenCalled()
  const listed = await h.topics.list(h.workspace)
  expect(listed).toHaveLength(3)
  expect(listed.find(topic => topic.id === moteA.id)).toMatchObject({ id: moteA.id,
    directoryPath: scratchTopicDirectoryName(moteA.id), readError: expect.stringContaining('SOUL.md') })
  expect(listed.find(topic => topic.id === moteB.id)).toMatchObject({ id: moteB.id, soul: { content: soulB } })
  expect(await readFile(join(moteA.physicalDirectoryPath!, 'topic.md'), 'utf8')).toContain('Untitled Mote')
})
