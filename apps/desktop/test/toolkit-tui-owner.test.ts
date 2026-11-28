import { describe, expect, it, vi } from 'vitest'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { randomUUID } from 'node:crypto'
import type { AgentMuxClientEvent, AgentMuxRun, AgentMuxTerminalCreateInput, AgentMuxPreparedTerminal, TerminalCreationInspection } from '@agentmux/core'
import { parseToolkitSnapshot, type ToolkitRunInput, type ToolkitScriptSnapshot, type ToolkitInlineToolConfiguration } from '@agentmux/core/control'
import { DEFAULT_CONFIG } from '../src/main/config-store.js'
import { ConfigOwner } from '../src/main/config-owner.js'
import { CustomToolkitOwner } from '../src/main/toolkit-custom-owner.js'
import { prepareToolkitConfig } from '../src/main/toolkit-config.js'
import type { ToolkitCreationTarget, ToolkitRunPort } from '../src/main/toolkit-run-port.js'

vi.mock('electron', () => ({ app: { getPath: () => process.cwd(), getAppPath: () => process.cwd() } }))
vi.mock('@agentmux/core/toolkit-result-channel', () => ({ openToolkitResultChannel: vi.fn(() => { throw new Error('TUI must not open a machine result channel') }) }))

const definition: ToolkitInlineToolConfiguration = { id: 'interactive-tool', revision: 'initial', mode: 'tui', name: 'Interactive tool',
  icon: 'terminal', enabled: true, statusBar: 'icon', workspacePath: fixturePath('tmp'),
  script: 'printf "%s\\n" "$1"; read answer; printf "%s\\n" "$answer"', args: ['ready'], actions: [] }
const flush = async () => { for (let index = 0; index < 8; index++) await new Promise(resolve => setImmediate(resolve)) }
const runtime = { runtimeId: 'fixture-runtime', instanceId: 'fixture-daemon', buildIdentity: 'fixture-build', protocolVersion: 1 }
const launchReceipt = (prepared: ToolkitCreationTarget, run: AgentMuxRun | null, phase: 'dispatched' | 'published' = 'published'): TerminalCreationInspection => ({
  hostId: 'local', operationId: prepared.createOperationId, known: !!run || phase === 'dispatched',
  admission: run || phase === 'dispatched' ? { phase, runtime, workspacePath: prepared.workspacePath, run,
    observation: { availability: run ? 'retained' : 'not-observed', runtime }, diskDurability: 'confirmed' } : null
})
function fixture(tools: ToolkitInlineToolConfiguration[] = [definition], env: Record<string, string> = {}, bundled: ToolkitInlineToolConfiguration[] = []) {
  let config = { ...structuredClone(DEFAULT_CONFIG), toolkit: { tools: structuredClone(tools) } }
  const receipts = new Map<string, unknown>(), runs = new Map<string, AgentMuxRun>(), creates = new Map<string, string>()
  const listeners = new Map<string, Set<(event: AgentMuxClientEvent) => void>>()
  const storage = { read: vi.fn(async (id: string) => receipts.get(id) ?? null), save: vi.fn(async (id: string, value: unknown) => { receipts.set(id, structuredClone(value)) }) }
  function emit(event: AgentMuxClientEvent) {
    if ('run' in event) for (const listener of [...listeners.get(event.run.runId) ?? []]) listener(event)
    else for (const group of listeners.values()) for (const listener of [...group]) listener(event)
  }
  const create = vi.fn(async (input: AgentMuxTerminalCreateInput, _listener: (event: AgentMuxClientEvent) => void, _output?: 'raw' | 'terminal') => {
    const runId = creates.get(input.createOperationId!) ?? randomUUID()
    creates.set(input.createOperationId!, runId)
    const run = runs.get(runId) ?? { runId, kind: 'terminal', providerId: null, executorId: null, agentSessionId: null,
      workspacePath: input.workspacePath, state: 'running', pid: null, cols: input.cols!, rows: input.rows!,
      observedAt: fixtureEpoch(0, 0, 1), latestOutputBytes: 0, acceptedInputBytes: 0 } as AgentMuxRun
    runs.set(runId, run)
    return structuredClone(run)
  })
  const shell = { command: '/bin/sh' }
  const prepare = vi.fn(async (input: AgentMuxTerminalCreateInput): Promise<AgentMuxPreparedTerminal> => ({
    createOperationId: input.createOperationId!, workspacePath: input.workspacePath, launch: JSON.stringify({ createOperationId: input.createOperationId, request: { program: input.command ?? shell.command,
      args: [...input.args ?? []], cwd: input.workspacePath, env: { ...input.env, AGENTMUX_LIFECYCLE_OPERATION_ID: input.createOperationId },
      initial_size: { cols: input.cols ?? 80, rows: input.rows ?? 24 }, declared_inputs: [] } })
  }))
  const createPrepared = vi.fn(async (input: AgentMuxPreparedTerminal) => {
    const request = JSON.parse(input.launch).request
    return create({ createOperationId: input.createOperationId,
      command: request.program, args: request.args, workspacePath: input.workspacePath, env: request.env,
      cols: request.initial_size.cols, rows: request.initial_size.rows }, () => {}, 'terminal')
  })
  const port: ToolkitRunPort = { create, prepare, createPrepared,
    observe: vi.fn((ref, listener) => {
      const group = listeners.get(ref.runId) ?? new Set(); group.add(listener); listeners.set(ref.runId, group)
      return () => { group.delete(listener); if (!group.size) listeners.delete(ref.runId) }
    }),
    status: vi.fn(async ref => structuredClone(runs.get(ref.runId) ?? null)),
    attach: vi.fn(async () => { throw new Error('TUI must not acquire a raw Attachment') }),
    replay: vi.fn(async () => { throw new Error('TUI must not collect raw replay') }),
    release: vi.fn(async () => {}), remove: vi.fn(async () => {}),
    stop: vi.fn(async ref => {
      const run = runs.get(ref.runId)!
      runs.set(ref.runId, { ...run, state: 'exited', exitCode: 0 })
      emit({ type: 'process-state', run: ref, state: 'exited', exitCode: 0 } as AgentMuxClientEvent)
    }) }
  let custom!: CustomToolkitOwner
  const owner = new ConfigOwner({ read: () => config,
    prepare: (current, next) => prepareToolkitConfig(current, next, id => custom.guardDelete(id)),
    save: async next => structuredClone(next), publish: saved => { config = saved as typeof config; custom.configurationChanged() } })
  const openRunPort = vi.fn(async () => port)
  const inspectCreation = vi.fn(async (prepared: ToolkitCreationTarget) => launchReceipt(prepared, null))
  const retireTuiCreation = vi.fn(async (prepared: AgentMuxPreparedTerminal, _runtimeId: string): Promise<TerminalCreationInspection> => launchReceipt(prepared, null, 'dispatched'))
  const makeOwner = () => new CustomToolkitOwner({ config: owner, receipts: storage, openRunPort, inspectCreation, retireTuiCreation,
    runner: process.execPath, env, bundled: { ids: bundled.map(tool => tool.id), get: (_current, id) => bundled.find(tool => tool.id === id) }, now: () => fixtureEpoch(0, 0, 2) })
  custom = makeOwner()
  async function snapshot(id = definition.id): Promise<ToolkitScriptSnapshot> {
    const value = await custom.get(id)
    expect(value.kind).toBe('script')
    expect(parseToolkitSnapshot(value)).toEqual(value)
    return value as ToolkitScriptSnapshot
  }
  function input(snapshot: ToolkitScriptSnapshot): ToolkitRunInput {
    return { invocationId: randomUUID(), expectedRevision: snapshot.definition.revision,
      expectedLatestExecutionId: snapshot.admission?.executionId ?? snapshot.latestConfirmed?.executionId ?? null }
  }
  return { owner, storage, receipts, runs, listeners, port, openRunPort, inspectCreation, retireTuiCreation, create, prepare, createPrepared, shell, snapshot, input, emit,
    get custom() { return custom }, get config() { return config },
    reopen: async () => { await custom.dispose(); custom = makeOwner(); return custom },
    edit: async (change: Partial<ToolkitInlineToolConfiguration>) => {
      await owner.update(current => ({ ...current, toolkit: { ...current.toolkit, tools: current.toolkit!.tools!.map(tool => tool.id === definition.id && !('kind' in tool) ? { ...tool, ...change } : tool) } }))
      await custom.loadConfigured()
    },
    exit: (runId: string, code = 0) => {
      runs.set(runId, { ...runs.get(runId)!, state: 'exited', exitCode: code })
      emit({ type: 'process-state', run: { runId }, state: 'exited', exitCode: code } as AgentMuxClientEvent)
    } }
}

describe('Toolkit TUI lifecycle on the existing admission owner', () => {
  it('does not automatically execute an enabled bundled tool', async () => {
    const f = fixture([], {}, [definition])
    await f.custom.loadConfigured()
    expect(f.create).not.toHaveBeenCalled()
    expect(await f.snapshot()).toMatchObject({ state: 'idle' })
    await f.custom.dispose()
  })
  it('honors an unchecked startup choice and starts once when selected', async () => {
    const f = fixture([{ ...definition, autoStart: false }])
    await f.custom.loadConfigured()
    expect(f.create).not.toHaveBeenCalled()
    expect(await f.snapshot()).toMatchObject({ state: 'idle', definition: { autoStart: false } })
    await f.edit({ autoStart: true })
    expect(f.create).toHaveBeenCalledOnce()
    await f.edit({ script: 'printf changed' })
    await f.custom.loadConfigured()
    expect(f.create).toHaveBeenCalledOnce()
    await f.custom.dispose()
  })

  it('starts a new execution at owner startup after the original Run was interrupted', async () => {
    const f = fixture()
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!
    await f.reopen()
    const run = f.runs.get(original.run!.runId)!
    f.runs.set(run.runId, { ...run, state: 'interrupted', exitReason: 'daemon_restart' })
    await f.custom.loadConfigured()
    const restored = await f.snapshot()
    expect(restored.state).toBe('running')
    expect(restored.admission!.executionId).not.toBe(original.executionId)
    expect(restored.admission!.run).not.toEqual(original.run)
    expect(restored.latestConfirmed).toMatchObject({ executionId: original.executionId, run: original.run, state: 'failed' })
    expect(f.create).toHaveBeenCalledTimes(2)
    await f.custom.loadConfigured()
    expect(f.create).toHaveBeenCalledTimes(2)
    await f.custom.dispose()
  })
  it.each([0, 64])('retries only the offline original load beside %i unrelated active tools', async count => {
    const f = fixture([definition, ...Array.from({ length: count }, (_, i) => ({ ...definition, id: 'active-' + i }))])
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!
    await f.reopen()
    f.openRunPort.mockRejectedValueOnce(new Error('Offline during startup'))
    await f.custom.loadConfigured()
    f.storage.read.mockClear()
    f.storage.save.mockClear()
    f.create.mockClear()
    f.openRunPort.mockClear()
    vi.mocked(f.port.status).mockClear()
    await Promise.all(Array.from({ length: 10 }, () => f.custom.runtimeRestored()))
    expect(f.openRunPort).toHaveBeenCalledOnce()
    expect(f.port.status).toHaveBeenCalledExactlyOnceWith({ runId: original.run!.runId })
    expect(f.storage.read).not.toHaveBeenCalled()
    expect(f.storage.save).toHaveBeenCalledExactlyOnceWith(definition.id, expect.objectContaining({
      admission: expect.objectContaining({ executionId: original.executionId, state: 'running', run: original.run }) }))
    expect(f.create).not.toHaveBeenCalled()
    f.exit(original.run!.runId)
    await flush()
    await f.custom.runtimeRestored()
    expect(f.openRunPort).toHaveBeenCalledOnce()
    expect(f.create).not.toHaveBeenCalled()
    expect(await f.snapshot()).toMatchObject({ state: 'succeeded', latestConfirmed: { executionId: original.executionId } })
    await f.custom.dispose()
  })
  it('retains an early restoration while a startup connection is settling and admits the command once', async () => {
    const f = fixture()
    let reject!: (error: Error) => void
    f.openRunPort.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    const loading = f.custom.loadConfigured()
    await flush()
    expect(f.openRunPort).toHaveBeenCalledOnce()
    expect(f.storage.save).not.toHaveBeenCalled()
    const restoration = f.custom.runtimeRestored()
    reject(Error('Startup connection lost'))
    await Promise.all([loading, restoration])
    expect(f.openRunPort).toHaveBeenCalledTimes(2)
    expect(f.create).toHaveBeenCalledOnce()
    expect(await f.snapshot()).toMatchObject({ state: 'running', reason: null })
    await f.custom.dispose()
  })
  it('does not admit a disabled, edited or manually started tool from an earlier offline startup', async () => {
    for (const choice of ['disable', 'edit', 'manual']) {
      const f = fixture()
      f.openRunPort.mockRejectedValueOnce(new Error('Startup offline'))
      await f.custom.loadConfigured()
      const idle = await f.snapshot()
      expect(idle).toMatchObject({ admission: null, reason: expect.stringContaining('Startup offline') })
      if (choice === 'manual') {
        await f.custom.run(definition.id, f.input(idle), new AbortController().signal)
        const run = (await f.snapshot()).admission!.run!
        f.exit(run.runId)
        await flush()
      } else await f.edit(choice === 'disable' ? { enabled: false } : { script: 'printf edited' })
      await f.custom.runtimeRestored()
      expect(f.create).toHaveBeenCalledTimes(choice === 'manual' ? 1 : 0)
      await f.custom.dispose()
    }
  })
  it('rechecks a lost launch on restore without ever replaying or restarting it', async () => {
    const f = fixture(), create = f.create.getMockImplementation()!
    f.create.mockImplementationOnce(async (...args) => { await create(...args); throw Error('Reply lost') })
    await f.custom.loadConfigured()
    const original = [...f.runs.values()][0]!
    await f.custom.runtimeRestored()
    expect(f.inspectCreation).toHaveBeenCalledOnce()
    f.inspectCreation.mockImplementation(async prepared => launchReceipt(prepared, { ...original, state: 'exited', exitCode: 0 }))
    await f.custom.runtimeRestored()
    await f.custom.runtimeRestored()
    expect(f.inspectCreation).toHaveBeenCalledTimes(2)
    expect(f.create).toHaveBeenCalledOnce()
    expect(await f.snapshot()).toMatchObject({ state: 'succeeded', admission: null, latestConfirmed: { run: { runId: original.runId } } })
    await f.custom.dispose()
  })
  it.each(['', ' \n\t '])('captures the Host default shell before creating a blank TUI %j', async script => {
    const args = ['-i', 'literal argument'], command = fixturePath('shell with spaces')
    const f = fixture([{ ...definition, script, args }])
    f.shell.command = command
    let beforeCreate: unknown
    f.create.mockImplementationOnce(async () => {
      beforeCreate = structuredClone(f.receipts.get(definition.id))
      throw new Error('Exact creation receipt is unavailable')
    })
    await f.custom.loadConfigured()
    expect(beforeCreate).toMatchObject({ createIntent: { hostId: 'local', prepared: f.createPrepared.mock.calls[0]![0] } })
    expect(f.create.mock.calls[0]![0]).toMatchObject({ command, args, workspacePath: definition.workspacePath })
    expect(f.prepare.mock.calls[0]![0]).not.toHaveProperty('command')
    expect(f.prepare).toHaveBeenCalledOnce()
    expect(f.create).toHaveBeenCalledOnce()
    expect(await f.snapshot()).toMatchObject({ state: 'unknown', admission: { run: null } })
    await f.custom.dispose()
  })

  it('continues the captured default after a lost receipt despite Host and definition changes', async () => {
    const command = fixturePath('original-shell'), args = ['-i']
    const f = fixture([{ ...definition, script: '', args }]), create = f.create.getMockImplementation()!
    f.shell.command = command
    f.create.mockImplementationOnce(async (...input) => { await create(...input); throw new Error('creation reply lost') })
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!, intent = structuredClone(f.create.mock.calls[0]![0])
    expect(original).toMatchObject({ state: 'unknown', run: null })
    f.shell.command = fixturePath('changed-shell')
    await f.edit({ script: 'printf changed', args: ['changed'], workspacePath: fixturePath('changed-cwd') })
    await f.reopen(); await f.custom.loadConfigured()
    expect(f.create).toHaveBeenCalledOnce()
    await f.custom.run(definition.id, { invocationId: original.invocationId, expectedRevision: original.definition.revision,
      expectedLatestExecutionId: original.expectedLatestExecutionId }, new AbortController().signal)
    expect(f.prepare).toHaveBeenCalledOnce()
    expect(f.create.mock.calls.map(([input]) => input)).toEqual([intent, intent])
    expect(f.runs.size).toBe(1)
    expect(await f.snapshot()).toMatchObject({ state: 'running', admission: { executionId: original.executionId,
      definition: original.definition, target: original.target } })
    await f.custom.dispose()
  })

  it.each(['check', 'subscription', 'owner restart'] as const)('discovers the exact originally applied TUI through %s without another Create', async reader => {
    const f = fixture(), create = f.create.getMockImplementation()!
    f.create.mockImplementationOnce(async (...args) => { await create(...args); throw new Error('Original start receipt was lost') })
    await f.custom.loadConfigured()
    const retained = await f.snapshot(), original = retained.admission!, prepared = f.createPrepared.mock.calls[0]![0]
    expect(retained).toMatchObject({ state: 'unknown', reason: 'Original start receipt was lost', admission: { run: null } })
    expect(f.receipts.get(definition.id)).toMatchObject({ admission: { state: 'unknown', reason: 'Original start receipt was lost' } })
    const originalRun = [...f.runs.values()][0]!
    const snapshot = { state: 'running', admission: { executionId: original.executionId, invocationId: original.invocationId, run: { hostId: 'local', runId: originalRun.runId } } }
    f.inspectCreation.mockImplementation(async prepared => launchReceipt(prepared, originalRun))
    if (reader === 'owner restart') {
      await f.reopen()
      await f.custom.loadConfigured()
    } else if (reader === 'subscription') {
      const publish = vi.fn()
      const lease = await f.custom.subscribe(definition.id, publish, vi.fn(), new AbortController().signal)
      expect(publish.mock.lastCall?.[0]).toMatchObject(snapshot)
      lease.dispose()
    }
    expect(await f.snapshot()).toMatchObject(snapshot)
    expect(f.inspectCreation).toHaveBeenLastCalledWith(prepared)
    expect(f.createPrepared).toHaveBeenCalledOnce()
    expect(f.port.stop).not.toHaveBeenCalled()
    await f.custom.dispose()
  })

  it('retains the first launch failure across missing, foreign and failed receipt checks', async () => {
    const f = fixture(), create = f.create.getMockImplementation()!
    f.create.mockImplementationOnce(async (...args) => { await create(...args); throw new Error('Original launch error') })
    await f.custom.loadConfigured()
    const retained = await f.snapshot(), original = retained.admission!, run = [...f.runs.values()][0]!
    await f.reopen()
    f.inspectCreation.mockRejectedValueOnce(new Error('Storage currently unavailable'))
      .mockImplementationOnce(async prepared => launchReceipt(prepared, { ...run, workspacePath: fixturePath('another-directory') }))
    const unavailable = await f.snapshot()
    expect(unavailable).toMatchObject({ state: 'unknown', reason: 'Original launch error Receipt check: Storage currently unavailable', admission: { executionId: original.executionId, run: null } })
    const foreign = await f.snapshot()
    expect(foreign.reason).toContain('Original launch error Receipt check: The launch observation belongs to another Tool Run.')
    expect(foreign.admission?.run).toBeNull()
    expect((await f.snapshot()).reason).toBe('Original launch error')
    expect(f.openRunPort).toHaveBeenCalledOnce()
    expect(f.createPrepared).toHaveBeenCalledOnce()
    await f.custom.dispose()
  })

  it('records the original ended TUI from its receipt without autorunning it on that observation', async () => {
    const f = fixture(), create = f.create.getMockImplementation()!
    f.create.mockImplementationOnce(async (...args) => { await create(...args); throw new Error('Original start receipt was lost') })
    await f.custom.loadConfigured()
    const retained = (await f.snapshot()).admission!
    const run = [...f.runs.values()][0]!
    await f.reopen()
    f.inspectCreation.mockImplementation(async prepared => launchReceipt(prepared, { ...run, state: 'exited', exitCode: 0 }))
    await f.custom.loadConfigured()
    expect(await f.snapshot()).toMatchObject({ state: 'succeeded', admission: null,
      latestConfirmed: { executionId: retained.executionId, invocationId: retained.invocationId, run: { runId: run.runId }, exitCode: 0 } })
    expect(f.createPrepared).toHaveBeenCalledOnce()
    expect(f.openRunPort).toHaveBeenCalledOnce()
    await f.custom.dispose()
  })

  it('keeps a confirmed cancelled launch manual after the enabled startup owner fully reloads', async () => {
    const f = fixture([{ ...definition, autoStart: true }])
    f.create.mockRejectedValueOnce(new Error('Original no-Run launch is unconfirmed'))
    f.inspectCreation.mockImplementation(async prepared => launchReceipt(prepared, null, 'dispatched'))
    f.retireTuiCreation.mockImplementationOnce(async prepared => {
      const receipt = launchReceipt(prepared, null, 'dispatched')
      return { ...receipt, admission: { ...receipt.admission!, phase: 'retired', retirement: {
        phase: 'observed', request: { operationId: prepared.createOperationId, runtimeId: runtime.runtimeId, dispatchRuntime: runtime },
        native: { outcome: 'retired', runtime }, diskDurability: 'confirmed'
      } } }
    })
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!
    await f.custom.changePendingLaunch(definition.id, original.executionId, 'cancel', new AbortController().signal)
    await f.reopen()
    await f.custom.loadConfigured()
    expect(f.createPrepared).toHaveBeenCalledOnce()
    expect(await f.snapshot()).toMatchObject({ state: 'stopped', admission: null, latestConfirmed: {
      executionId: original.executionId, cancelledPendingLaunch: true, reason: original.reason } })
    await f.custom.dispose()
  })

  it('preserves the first error when its save fails and safely confirms it after storage returns', async () => {
    const f = fixture()
    const idle = await f.snapshot()
    f.create.mockImplementationOnce(async () => {
      f.storage.save.mockRejectedValueOnce(new Error('Private disk pressure'))
      throw new Error('Original launch reply is unavailable')
    })
    const failed = await f.custom.run(definition.id, f.input(idle), new AbortController().signal)
    expect(failed).toMatchObject({ reason: 'Original launch reply is unavailable Saving the original launch failure is unconfirmed: Private disk pressure',
      admission: { reason: 'Original launch reply is unavailable', run: null } })
    expect((await f.snapshot()).reason).toBe('Original launch reply is unavailable')
    expect(f.receipts.get(definition.id)).toMatchObject({ admission: { state: 'unknown', reason: 'Original launch reply is unavailable' } })
    expect(f.createPrepared).toHaveBeenCalledOnce()
    await f.custom.dispose()
  })

  it('shares an in-flight launch observation across get, subscription and exact continuation', async () => {
    const f = fixture(), create = f.create.getMockImplementation()!
    f.create.mockImplementationOnce(async (...args) => { await create(...args); throw new Error('Original launch reply lost') })
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!, run = [...f.runs.values()][0]!
    let found!: (receipt: TerminalCreationInspection) => void
    f.inspectCreation.mockClear().mockReturnValueOnce(new Promise(resolve => { found = resolve }))
    const check = f.snapshot()
    await vi.waitFor(() => expect(f.inspectCreation).toHaveBeenCalledOnce())
    const publish = vi.fn(), reader = f.custom.subscribe(definition.id, publish, vi.fn(), new AbortController().signal)
    const continueOriginal = f.custom.run(definition.id, {
      invocationId: original.invocationId, expectedRevision: original.definition.revision, expectedLatestExecutionId: original.expectedLatestExecutionId
    }, new AbortController().signal)
    await flush()
    expect(f.inspectCreation).toHaveBeenCalledOnce()
    expect(f.createPrepared).toHaveBeenCalledOnce()
    found(launchReceipt(f.createPrepared.mock.calls[0]![0], run))
    const [inspected, lease, continued] = await Promise.all([check, reader, continueOriginal])
    expect(inspected.admission?.run?.runId).toBe(run.runId)
    expect(continued).toMatchObject({ admission: { run: { runId: run.runId } } })
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ state: 'running' }))
    expect(f.createPrepared).toHaveBeenCalledOnce()
    lease.dispose()
    await f.custom.dispose()
  })

  it('does not select a new shell when an unknown retained intent lost its captured choice', async () => {
    const f = fixture([{ ...definition, script: '' }]), create = f.create.getMockImplementation()!
    f.create.mockImplementationOnce(async (...input) => { await create(...input); throw new Error('creation reply lost') })
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!
    const receipt = structuredClone(f.receipts.get(definition.id)) as { createIntent: { prepared: { launch?: string } } }
    delete receipt.createIntent.prepared.launch
    f.receipts.set(definition.id, receipt)
    await f.reopen(); await f.custom.loadConfigured()
    await expect(f.custom.run(definition.id, { invocationId: original.invocationId, expectedRevision: original.definition.revision,
      expectedLatestExecutionId: original.expectedLatestExecutionId }, new AbortController().signal)).resolves.toMatchObject({
        state: 'unknown', reason: expect.stringContaining('original Run preparation is invalid') })
    expect(f.prepare).toHaveBeenCalledOnce()
    expect(f.create).toHaveBeenCalledOnce(); expect(f.port.stop).not.toHaveBeenCalled(); expect(f.port.remove).not.toHaveBeenCalled()
    expect([...f.runs.values()]).toMatchObject([{ state: 'running' }])
    await f.custom.dispose()
  })

  it('loads once, preserves the shell arguments, and never collects terminal bytes', async () => {
    const f = fixture([definition], { ELECTRON_RUN_AS_NODE: '1', HOST_TOOL_CONTEXT: 'captured',
      AGENTMUX_TOOLKIT_RESULT_PATH: fixturePath('tmp'), AGENTMUX_TOOLKIT_RESULT_TOKEN: 'finite-result-token' })
    await Promise.all([f.custom.loadConfigured(), f.custom.loadConfigured()])
    const first = await f.snapshot(), execution = first.admission!
    expect(f.create).toHaveBeenCalledOnce()
    expect(f.create.mock.calls[0]?.[0]).toMatchObject({ createOperationId: execution.executionId, command: '/bin/sh',
      args: ['-lc', definition.script, 'agentmux-toolkit', ...definition.args], workspacePath: definition.workspacePath,
      env: { HOST_TOOL_CONTEXT: 'captured' } })
    expect(f.create.mock.calls[0]?.[0].env).toEqual({
      HOST_TOOL_CONTEXT: 'captured', AGENTMUX_LIFECYCLE_OPERATION_ID: f.createPrepared.mock.calls[0]![0].createOperationId
    })
    expect(f.create.mock.calls[0]?.[2]).toBe('terminal')
    const saved = f.storage.save.mock.calls.length
    await f.snapshot(); await f.snapshot()
    expect(f.storage.save).toHaveBeenCalledTimes(saved)
    f.create.mock.calls[0]![1]({ type: 'terminal-output', run: { runId: execution.run!.runId }, dataBytes: Buffer.alloc(65536), data: '',
      evidence: { source: 'terminal-output', observedAt: fixtureEpoch(0, 0, 3), outputByteRange: { startByte: 0, endByte: 65536 } } })
    const reader = await f.custom.subscribe(definition.id, vi.fn(), vi.fn(), new AbortController().signal)
    reader.dispose()
    await f.owner.update(current => ({ ...current, toolkit: { ...current.toolkit, performance: { enabled: false } } }))
    await f.custom.loadConfigured()
    expect(await f.snapshot()).toMatchObject({ state: 'running', admission: { executionId: execution.executionId, text: '' } })
    expect(f.create).toHaveBeenCalledOnce()
    expect(f.port.attach).not.toHaveBeenCalled(); expect(f.port.replay).not.toHaveBeenCalled()
    expect(f.port.stop).not.toHaveBeenCalled(); expect(f.port.remove).not.toHaveBeenCalled()
    await f.custom.dispose()
    expect(f.port.stop).not.toHaveBeenCalled(); expect(f.port.release).not.toHaveBeenCalled()
    expect(f.listeners.size).toBe(0)
  })

  it('recovers a known healthy Run even when its historical raw intent has no preparation', async () => {
    const f = fixture()
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!
    const receipt = structuredClone(f.receipts.get(definition.id)) as Record<string, unknown>
    receipt.createIntent = { ...f.create.mock.calls[0]![0] }
    f.receipts.set(definition.id, receipt)
    await f.reopen(); await f.custom.loadConfigured()
    expect(await f.snapshot()).toMatchObject({ state: 'running', admission: { run: original.run, executionId: original.executionId } })
    expect(f.prepare).toHaveBeenCalledOnce(); expect(f.create).toHaveBeenCalledOnce()
    await f.custom.stop(definition.id, original.executionId)
    expect(f.port.stop).toHaveBeenCalledExactlyOnceWith({ runId: original.run!.runId })
    await f.custom.dispose()
  })

  it.each(['raw', 'host', 'operation', 'cwd'] as const)('retains unknown creation when its original preparation has a wrong %s binding', async kind => {
    const f = fixture(), create = f.create.getMockImplementation()!
    f.create.mockImplementationOnce(async (...args) => { await create(...args); throw new Error('creation reply lost') })
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!
    const receipt = structuredClone(f.receipts.get(definition.id)) as any
    if (kind === 'raw') receipt.createIntent = f.create.mock.calls[0]![0]
    if (kind === 'host') receipt.createIntent.hostId = 'another-host'
    if (kind === 'operation') receipt.createIntent.prepared.createOperationId = 'another-operation'
    if (kind === 'cwd') receipt.createIntent.prepared.workspacePath = fixturePath('another-directory')
    f.receipts.set(definition.id, receipt)
    await f.reopen(); await f.custom.loadConfigured()
    expect(await f.custom.run(definition.id, { invocationId: original.invocationId, expectedRevision: original.definition.revision,
      expectedLatestExecutionId: original.expectedLatestExecutionId }, new AbortController().signal)).toMatchObject({
        state: 'unknown', admission: { executionId: original.executionId, run: null } })
    expect(f.prepare).toHaveBeenCalledOnce(); expect(f.create).toHaveBeenCalledOnce()
    expect(f.receipts.get(definition.id)).toMatchObject({ createIntent: receipt.createIntent, admission: {
      executionId: original.executionId, invocationId: original.invocationId, target: original.target, run: null } })
    expect(f.port.stop).not.toHaveBeenCalled(); expect(f.port.remove).not.toHaveBeenCalled()
    await f.custom.dispose()
  })

  it('keeps captured cwd and mode while disabled and allows an exact stop', async () => {
    const f = fixture()
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!
    await f.edit({ enabled: false, script: 'printf changed', workspacePath: fixturePath('tmp/changed') })
    expect((await f.snapshot()).admission).toMatchObject({ executionId: original.executionId, definition: original.definition, target: original.target })
    expect(f.create).toHaveBeenCalledOnce(); expect(f.port.stop).not.toHaveBeenCalled()
    const stopped = await f.custom.stop(definition.id, original.executionId)
    expect(stopped).toMatchObject({ admission: null, latestConfirmed: { state: 'stopped', run: original.run, text: '' } })
    expect(f.port.remove).not.toHaveBeenCalled()
    await f.edit({ enabled: true })
    expect(f.create).toHaveBeenCalledTimes(2)
    expect((await f.snapshot()).admission!.target.workspacePath).toBe(fixturePath('tmp/changed'))
    await f.custom.dispose()
  })

  it('reconnects the same running execution after owner disposal without replaying creation', async () => {
    const f = fixture()
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!
    await f.reopen(); await f.custom.loadConfigured()
    expect((await f.snapshot()).admission).toMatchObject({ executionId: original.executionId, invocationId: original.invocationId, run: original.run, state: 'running' })
    expect(f.create).toHaveBeenCalledOnce(); expect(f.port.stop).not.toHaveBeenCalled()
    expect(f.port.attach).not.toHaveBeenCalled(); expect(f.listeners.get(original.run!.runId)?.size).toBe(1)
    await f.custom.dispose()
  })

  it('preserves unknown creation across load and only continues the original explicit invocation', async () => {
    const env = { ELECTRON_RUN_AS_NODE: '1', HOST_TOOL_CONTEXT: 'original' }
    const f = fixture([definition], env), create = f.create.getMockImplementation()!
    f.create.mockImplementationOnce(async (...args) => { await create(...args); throw new Error('creation reply lost') })
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!
    expect(original).toMatchObject({ state: 'unknown', run: null })
    env.HOST_TOOL_CONTEXT = 'changed'
    await f.reopen(); await f.custom.loadConfigured()
    await f.custom.subscribe(definition.id, vi.fn(), vi.fn(), new AbortController().signal).then(reader => reader.dispose())
    expect(f.create).toHaveBeenCalledOnce()
    await f.custom.run(definition.id, { invocationId: original.invocationId, expectedRevision: original.definition.revision,
      expectedLatestExecutionId: original.expectedLatestExecutionId }, new AbortController().signal)
    expect(f.create).toHaveBeenCalledTimes(2)
    expect(f.runs.size).toBe(1)
    expect(f.create.mock.calls.map(([intent]) => intent)).toEqual([f.create.mock.calls[0]![0], f.create.mock.calls[0]![0]])
    expect((await f.snapshot()).admission).toMatchObject({ executionId: original.executionId, state: 'running' })
    await f.custom.dispose()
  })

  it('retains the Runtime-confirmed Stop reason when the previous owner missed the terminal event', async () => {
    const f = fixture()
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!, run = f.runs.get(original.run!.runId)!
    f.runs.set(run.runId, { ...run, state: 'exited', exitCode: 0, exitReason: 'user-stopped' })
    await f.reopen(); await f.custom.loadConfigured()
    expect(await f.snapshot()).toMatchObject({ state: 'running', latestConfirmed: { state: 'stopped', run: original.run } })
    expect(f.create).toHaveBeenCalledTimes(2)
    await f.custom.dispose()
  })

  it('retains an unknown original request instead of rebuilding its missing creation intent', async () => {
    const f = fixture(), create = f.create.getMockImplementation()!
    f.create.mockImplementationOnce(async (...args) => { await create(...args); throw new Error('creation reply lost') })
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!
    const receipt = structuredClone(f.receipts.get(definition.id)) as Record<string, unknown>
    delete receipt.createIntent
    f.receipts.set(definition.id, receipt)
    await f.reopen(); await f.custom.loadConfigured()
    const continued = await f.custom.run(definition.id, { invocationId: original.invocationId, expectedRevision: original.definition.revision,
      expectedLatestExecutionId: original.expectedLatestExecutionId }, new AbortController().signal)
    expect(continued).toMatchObject({ state: 'unknown', admission: { executionId: original.executionId,
      invocationId: original.invocationId, definition: original.definition, run: null, state: 'unknown' } })
    expect(continued.reason).toContain('Original TUI preparation is missing')
    expect(f.create).toHaveBeenCalledOnce(); expect(f.port.stop).not.toHaveBeenCalled()
    expect([...f.runs.values()]).toMatchObject([{ state: 'running' }])
    expect(f.receipts.get(definition.id)).not.toHaveProperty('createIntent')
    await f.custom.dispose()
  })

  it('keeps a confirmed terminal readable until a new host loading cycle admits another execution', async () => {
    const f = fixture()
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!
    const observed = vi.fn()
    const reader = await f.custom.subscribe(definition.id, observed, vi.fn(), new AbortController().signal)
    observed.mockClear()
    f.exit(original.run!.runId); await flush()
    expect(observed).toHaveBeenCalledWith(expect.objectContaining({ state: 'succeeded', admission: null }))
    reader.dispose()
    const finished = await f.snapshot()
    expect(finished).toMatchObject({ state: 'succeeded', admission: null, latestConfirmed: { executionId: original.executionId, run: original.run } })
    await f.custom.loadConfigured()
    expect(f.create).toHaveBeenCalledOnce(); expect(f.port.remove).not.toHaveBeenCalled()
    await f.reopen(); await f.custom.loadConfigured()
    const next = await f.snapshot()
    expect(f.create).toHaveBeenCalledTimes(2)
    expect(next.latestConfirmed).toEqual(finished.latestConfirmed)
    expect(next.admission!.run).not.toEqual(original.run)
    await f.custom.dispose()
  })

  it.each(['check', 'subscribe'] as const)('reacquires a failed recovery port through %s while retaining the original Run', async reader => {
    const f = fixture()
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!
    await f.reopen()
    f.openRunPort.mockRejectedValueOnce(new Error('Runtime temporarily unavailable'))
    const unavailable = await f.snapshot()
    expect(unavailable).toMatchObject({ state: 'unknown', admission: { executionId: original.executionId,
      invocationId: original.invocationId, run: original.run } })
    expect(unavailable.reason).toContain('Runtime temporarily unavailable')
    expect(f.openRunPort).toHaveBeenCalledTimes(2)
    expect(f.listeners.size).toBe(0)
    expect(f.runs.get(original.run!.runId)?.state).toBe('running')
    const expected = { state: 'running', admission: { executionId: original.executionId,
      invocationId: original.invocationId, run: original.run } }
    if (reader === 'check') expect(await f.snapshot()).toMatchObject(expected)
    else {
      const observed = vi.fn()
      const lease = await f.custom.subscribe(definition.id, observed, vi.fn(), new AbortController().signal)
      expect(observed).toHaveBeenCalledOnce()
      expect(observed.mock.calls[0]![0]).toMatchObject(expected)
      lease.dispose()
    }
    expect(f.openRunPort).toHaveBeenCalledTimes(3)
    expect(f.create).toHaveBeenCalledOnce()
    expect(f.port.stop).not.toHaveBeenCalled(); expect(f.port.remove).not.toHaveBeenCalled()
    expect(f.listeners.get(original.run!.runId)?.size).toBe(1)
    await f.custom.stop(definition.id, original.executionId)
    expect(f.port.stop).toHaveBeenCalledExactlyOnceWith({ runId: original.run!.runId })
    expect(await f.snapshot()).toMatchObject({ state: 'stopped', admission: null,
      latestConfirmed: { executionId: original.executionId, run: original.run } })
    await f.custom.dispose()
  })

  it('keeps a healthy Run through observation failure and restores it through an explicit check', async () => {
    const f = fixture()
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!
    vi.mocked(f.port.status).mockRejectedValueOnce(new Error('status unavailable'))
    expect(await f.snapshot()).toMatchObject({ state: 'unknown', admission: { run: original.run } })
    expect(f.port.stop).not.toHaveBeenCalled()
    expect(await f.snapshot()).toMatchObject({ state: 'running', admission: { run: original.run } })
    f.runs.delete(original.run!.runId)
    expect(await f.snapshot()).toMatchObject({ state: 'unknown', admission: { run: original.run } })
    await f.custom.loadConfigured()
    expect(f.create).toHaveBeenCalledOnce(); expect(f.port.remove).not.toHaveBeenCalled()
    await f.custom.dispose()
  })

  it('observes an exit that arrives while the original status read is pending', async () => {
    const f = fixture()
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!, running = structuredClone(f.runs.get(original.run!.runId)!)
    let release!: () => void
    vi.mocked(f.port.status).mockImplementationOnce(async () => { await new Promise<void>(resolve => { release = resolve }); return running })
    const reading = f.snapshot()
    await flush(); f.exit(original.run!.runId); release()
    expect(await reading).toMatchObject({ state: 'succeeded', admission: null, latestConfirmed: { run: original.run } })
    expect(await f.snapshot()).toMatchObject({ state: 'succeeded', admission: null, latestConfirmed: { run: original.run } })
    expect(f.port.remove).not.toHaveBeenCalled()
    await f.custom.dispose()
  })

  it('confirms a short-lived Run that exits before lifecycle observation is installed', async () => {
    const f = fixture(), create = f.create.getMockImplementation()!
    f.create.mockImplementationOnce(async (...args) => {
      const run = await create(...args)
      f.exit(run.runId)
      return structuredClone(f.runs.get(run.runId)!)
    })
    await f.custom.loadConfigured()
    expect(await f.snapshot()).toMatchObject({ state: 'succeeded', admission: null, latestConfirmed: { text: '' } })
    expect(f.port.remove).not.toHaveBeenCalled()
    await f.custom.dispose()
  })

  it('preserves a rejected Stop and its healthy Run without acquiring a raw Attachment', async () => {
    const f = fixture()
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!
    vi.mocked(f.port.stop).mockRejectedValueOnce(new Error('stop rejected'))
    await expect(f.custom.stop(definition.id, original.executionId)).rejects.toThrow('stop rejected')
    expect(f.port.attach).not.toHaveBeenCalled(); expect(f.port.release).not.toHaveBeenCalled()
    expect(f.listeners.get(original.run!.runId)?.size).toBe(1)
    expect(await f.snapshot()).toMatchObject({ state: 'running', admission: { executionId: original.executionId, run: original.run } })
    f.exit(original.run!.runId); await flush()
    expect(await f.snapshot()).toMatchObject({ latestConfirmed: { state: 'succeeded', run: original.run } })
    await f.custom.dispose()
  })

  it('retains an ended Run when its result cannot yet be persisted', async () => {
    const f = fixture()
    await f.custom.loadConfigured()
    const original = (await f.snapshot()).admission!
    const observed = vi.fn(), reader = await f.custom.subscribe(definition.id, observed, vi.fn(), new AbortController().signal)
    f.storage.save.mockRejectedValueOnce(new Error('receipt write failed'))
    f.exit(original.run!.runId); await flush()
    expect(observed).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'unknown',
      admission: expect.objectContaining({ executionId: original.executionId, run: original.run }), latestConfirmed: null }))
    expect(f.port.remove).not.toHaveBeenCalled(); expect(f.port.stop).not.toHaveBeenCalled()
    expect(await f.snapshot()).toMatchObject({ state: 'succeeded', admission: null, latestConfirmed: { run: original.run } })
    reader.dispose(); await f.custom.dispose()
  })

  it('isolates a failed tool load and leaves unchecked ordinary scripts idle', async () => {
    const ordinary = { ...definition, id: 'ordinary', autoStart: false, mode: 'script' as const, script: 'console.log("ordinary")' }
    const another = { ...definition, id: 'another' }
    const f = fixture([definition, ordinary, another])
    f.storage.read.mockImplementation(async id => { if (id === definition.id) throw new Error('receipt unavailable'); return null })
    await f.custom.loadConfigured()
    expect(f.create).toHaveBeenCalledOnce()
    expect(await f.snapshot(definition.id)).toMatchObject({ state: 'unknown', admission: null })
    expect(await f.snapshot(ordinary.id)).toMatchObject({ state: 'idle', admission: null })
    expect(await f.snapshot(another.id)).toMatchObject({ state: 'running' })
    await f.custom.dispose()
  })

  it('preserves every public snapshot when an explicit Run wins admission during loading', async () => {
    const f = fixture(), seen: unknown[] = []
    const reader = await f.custom.subscribe(definition.id, snapshot => { seen.push(snapshot) }, vi.fn(), new AbortController().signal)
    const inspect = f.owner.inspect.bind(f.owner)
    let release!: () => void, entered!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve }), waiting = new Promise<void>(resolve => { entered = resolve })
    vi.spyOn(f.owner, 'inspect').mockImplementationOnce(async read => {
      entered(); await blocked
      return await inspect(read)
    })
    const loading = f.custom.loadConfigured()
    await waiting
    const manual = await f.custom.run(definition.id, { invocationId: randomUUID(), expectedRevision: definition.revision,
      expectedLatestExecutionId: null }, new AbortController().signal)
    expect(manual).toMatchObject({ state: 'running', admission: { state: 'running' } })
    release(); await loading
    expect(seen.length).toBeGreaterThan(1)
    for (const snapshot of seen) expect(parseToolkitSnapshot(snapshot)).toEqual(snapshot)
    expect(await f.snapshot()).toMatchObject({ state: 'running', admission: { state: 'running' } })
    expect(f.create).toHaveBeenCalledOnce()
    reader.dispose(); await f.custom.dispose()
  })

  it('keeps explicit Start available when automatic loading fails before admission', async () => {
    const f = fixture()
    vi.spyOn(f.owner, 'inspect').mockRejectedValueOnce(new Error('configuration read unavailable'))
    await f.custom.loadConfigured()
    const before = await f.snapshot()
    expect(before).toMatchObject({ state: 'idle', admission: null, latestConfirmed: null })
    expect(before.reason).toContain('configuration read unavailable')
    expect(f.create).not.toHaveBeenCalled()
    await f.custom.run(definition.id, f.input(before), new AbortController().signal)
    expect(await f.snapshot()).toMatchObject({ state: 'running', reason: null, admission: { state: 'running' } })
    expect(f.create).toHaveBeenCalledOnce()
    await f.custom.dispose()
  })
})
