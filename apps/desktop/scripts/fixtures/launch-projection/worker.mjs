import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { it, vi } from 'vitest'
import { AgentMuxFileAgentSessionStore, connectLocalAgentMux, defineAgentProvider } from '@agentmux/core'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { attachLauncherAgentPosition, captureGoalDiscussionLauncherLaunch, launcherCreationSpatialIntent } from '../../../src/main/goal-discussion-handoff'
import { RuntimeController } from '../../../src/main/runtime-controller'

vi.mock('electron', () => ({ app: { getAppMetrics: () => [] }, nativeImage: {} }))

it('keeps the original launched Agent writable across an unavailable timeline and a client restart', async () => {
  const { PROJECTION_ROOT: root, PROJECTION_PHASE: mode } = process.env
  assert.ok(root && (mode === 'first' || mode === 'second'))
  assert.equal(process.env.HOME, join(root, 'home'))
  const previous = mode === 'second' ? JSON.parse(await readFile(join(root, 'first.json'), 'utf8')) : null
  const storage = join(root, 'workbench.json')
  const storageKey = 'agentmux-workbench-v1'
  if (previous) localStorage.setItem(storageKey, await readFile(storage, 'utf8'))
  const { api } = await import('../../../src/renderer/src/lib/api')
  const { useAppStore } = await import('../../../src/renderer/src/store')
  const { terminalExecutionKey } = await import('../../../src/renderer/src/lib/session-state')
  const state = useAppStore.getState
  const provider = defineAgentProvider({
    catalog: {
      id: 'projection-native', label: 'Private generic PTY', executable: process.execPath, expectedProcess: 'node',
      promptDelivery: 'positional-argv', readySignal: { kind: 'foreground-process', expectedProcess: 'node' },
      hookStrategy: { kind: 'none' }, resumeStrategy: { kind: 'none' }, acpStrategy: { kind: 'none' },
      capabilities: { terminal: true, timeline: 'unavailable', permission: 'none', providerResume: false, replyCorrelation: 'none' }
    },
    hook: { rules: [] }, buildArgs: (prompt, args) => [...args, prompt]
  })
  const config = {
    version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private' }],
    executors: { fixture: { label: provider.catalog.label, providerId: provider.id, command: process.execPath,
      args: [join(root, 'pty.mjs')], env: {}, injectAgentMuxGuide: false } },
    workspaces: [{ id: 'private', name: 'Private', hostId: 'local', path: root, kind: 'folder' }],
    appearance: { terminalTheme: 'graphite' },
    browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
  }
  const spatial = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const store = new AgentMuxFileAgentSessionStore(process.env.AGENTMUX_AGENT_SESSION_STORE)
  const runtime = new RuntimeController(store, async () => { throw new Error('Unexpected replacement Host') })
  const listeners = new Set()
  const sender = Object.assign(new EventEmitter(), { id: previous ? 2 : 1, isDestroyed: () => false,
    send: (_channel, event) => { for (const listener of listeners) listener(event) } })
  const detach = runtime.attach(sender)
  let dispose, launches = 0
  try {
    const core = await connectLocalAgentMux({ store, providers: [provider] })
    runtime.commit({ hosts: [{ id: 'local', client: core, config: config.hosts[0], executionHost: { kind: 'local', dispose: async () => {} } }],
      removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
    api.spatial.read = () => spatial.readForLayout()
    api.spatial.commit = input => spatial.commit(input)
    api.spatial.onChange = listener => spatial.subscribe(listener)
    api.spatial.retainLabels = values => spatial.retainDisplayLabels(values)
    api.config.get = async () => config
    api.sessions.snapshot = async () => ({ ...await runtime.snapshot(config), localHome: process.env.HOME })
    api.providers.list = options => runtime.providerCatalog(options)
    api.sessions.onEvent = listener => { listeners.add(listener); return () => listeners.delete(listener) }
    api.sessions.launchAgent = async input => {
      launches++
      assert.equal(mode, 'first')
      const captured = await captureGoalDiscussionLauncherLaunch(input, { spatial, workspaces: config.workspaces })
      assert.equal(captured, null)
      const position = launcherCreationSpatialIntent(input, config.workspaces)
      assert.deepEqual(position, { tabId, regionId, executionWorkspaceId: 'private' })
      const result = await runtime.launchAgent(input, config, position)
      assert.equal(await attachLauncherAgentPosition(input, result, captured, config.workspaces, spatial), undefined)
      return result
    }
    api.sessions.refresh = control => runtime.refresh(control, config)
    api.sessions.timeline = control => runtime.sessionTimeline(control)
    const recoveryRequests = []
    api.sessions.recover = (control, path, operation, request) => {
      recoveryRequests.push({ control, trigger: request?.trigger })
      return runtime.recoverSession(control, config, path, operation, request)
    }
    let id, tabId, regionId, unclaimed
    dispose = await state().initialize()
    if (!previous) {
      await state().selectWorkspace('private')
      state().openLauncher({ workspaceId: 'private', reveal: true })
      const layout = state().layouts.private
      tabId = layout.groups.find(group => group.id === layout.activeGroupId).activeTabId
      regionId = state().tabs[tabId].layout.activeRegionId
      const fault = new Error('Private Timeline observation unavailable')
      const timeline = vi.spyOn(core, 'sessionTimeline').mockRejectedValue(fault)
      await state().launchAgent('fixture', '', layout.activeGroupId, { tabId, regionId })
      const session = state().sessions.find(value => value.kind === 'agent')
      assert.ok(session, JSON.stringify(state().pendingAgentLaunches))
      id = session.id
      assert.equal(session.processState, 'running')
      assert.deepEqual(state().pendingAgentLaunches[id].projectionFailures, [{ step: 'timeline', message: fault.message }])
      timeline.mockRestore()
      await state().refreshSession(id)
      assert.equal(state().pendingAgentLaunches[id], undefined)
      const terminal = await core.createTerminal({ workspacePath: root, command: process.execPath, args: [join(root, 'pty.mjs')] })
      unclaimed = { runId: terminal.runId, pid: terminal.pid }
      useAppStore.setState({ unclaimedTerminalSessionIds: [terminalExecutionKey('local', unclaimed.runId)] })
      state().setAgentComposerDraft(id, 'Unsent original draft')
      await state().retryWorkbenchSave()
      const saved = localStorage.getItem(storageKey)
      assert.ok(saved)
      await writeFile(storage, saved)
    } else {
      id = previous.id
      tabId = previous.tabId
      regionId = previous.regionId
      unclaimed = previous.unclaimed
      assert.deepEqual(state().tabs, previous.tabs)
      assert.deepEqual(state().layouts, previous.layouts)
    }
    const session = await vi.waitUntil(() => state().sessions.find(value => value.id === id), { timeout: 10_000 })
    assert.equal(session?.kind, 'agent')
    assert.equal(session.processState, 'running')
    const region = (await spatial.read()).graph.regions.find(value => value.tabId === tabId && value.regionId === regionId)
    assert.equal(region.agentSessionId, session.control.agentSessionId)
    assert.equal(region.runId, session.control.run.runId)
    const draft = state().agentComposerDrafts[session.id]
    assert.equal(draft, 'Unsent original draft')
    const status = () => core.statusAgent(session.control.agentSessionId)
    const initial = await vi.waitUntil(async () => {
      const value = await status()
      return value.run.latestOutputBytes > 0 && value
    }, { timeout: 10_000 })
    await runtime.write(session.control, previous ? 'b' : 'a', 'user')
    const current = await vi.waitUntil(async () => {
      const value = await status()
      return value.run.acceptedInputBytes > initial.run.acceptedInputBytes && value.run.latestOutputBytes > initial.run.latestOutputBytes && value
    }, { timeout: 10_000 })
    assert.equal(launches, previous ? 0 : 1)
    assert.equal(current.run.acceptedInputBytes, initial.run.acceptedInputBytes + 1)
    const result = { mode, clientPid: process.pid, id, tabId, regionId, draft, unclaimed, run: current.session.run, childPid: current.run.pid,
      daemon: core.runtimeIdentity().instanceId, creation: current.session.creation.createOperationId,
      accepted: current.run.acceptedInputBytes, output: current.run.latestOutputBytes, tabs: state().tabs, layouts: state().layouts }
    assert.ok(result.childPid && result.daemon && result.creation)
    if (previous) {
      const terminal = await vi.waitUntil(() => state().sessions.find(value => value.id === unclaimed.runId), { timeout: 10_000 })
      assert.equal(terminal.kind, 'terminal')
      assert.equal(terminal.processState, 'running')
      assert.deepEqual(state().tabs, previous.tabs)
      assert.deepEqual(state().unclaimedTerminalSessionIds, [terminalExecutionKey('local', unclaimed.runId)])
      assert.ok(recoveryRequests.every(entry => entry.control.kind === 'agent' && entry.trigger === 'startup'))
      assert.equal(state().selectSession(terminal.id), true)
      const reattached = await state().recoverSession(terminal.id)
      assert.deepEqual(reattached.control, terminal.control)
      assert.deepEqual(recoveryRequests.at(-1), { control: terminal.control, trigger: 'manual' })
      await state().retryWorkbenchSave()
      const claimed = (await spatial.read()).graph.regions.find(value => value.kind === 'terminal')
      assert.equal(claimed.runId, unclaimed.runId)
      assert.deepEqual(state().unclaimedTerminalSessionIds, [])
      const run = (await core.listRuns()).find(value => value.runId === claimed.runId)
      assert.equal(run.pid, unclaimed.pid)
      result.claimed = { runId: claimed.runId, pid: run.pid, regionId: claimed.regionId }
    }
    await writeFile(join(root, `${mode}.json`), JSON.stringify(result))
  } finally {
    dispose?.()
    detach()
    await runtime.dispose()
  }
})
