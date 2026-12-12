vi.mock('electron', () => ({ WebContentsView: class {}, app: { getPath: () => '' } }))
import { BrowserViewManager } from '../src/main/browser-view-manager.js'
import { importTaskRecording } from './helpers/import-task-recording.js'
import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { BrowserTaskAssets, BrowserTaskAssetFileStore, runBrowserTaskAsset, type BrowserTaskAssetStore, type BrowserTaskAssetHost } from '../src/main/browser-task-assets'
import { runBrowserTaskBatch, validateBrowserTaskBatchValues } from '../src/main/browser-task-batch'
import type { BrowserTaskBatchHost, BrowserTaskRunBudget } from '../src/main/browser-task-batch'
import type { BrowserTaskAssetDocument, BrowserTaskAssetRunInput, BrowserTaskContent, BrowserTaskBatchInput, BrowserTaskStepExecution } from '../src/shared/browser-task-assets'

class MemoryStore implements BrowserTaskAssetStore {
  document: BrowserTaskAssetDocument | null = null
  async load() { return structuredClone(this.document) }
  async save(value: BrowserTaskAssetDocument) { this.document = structuredClone(value) }
}
const browserId = 'batch-original-browser', url = 'https://fixture.invalid/form'
async function fixture(options: { checkpoint?: boolean; branch?: boolean; steps?: number } = {}) {
  const store = new MemoryStore(); let id = 0, time = 1, operation = 0, control: 'agent' | 'human' = 'agent'
  const assets = new BrowserTaskAssets(store, { id: () => `actual-task-${++id}`, now: () => time++ })
  const imported = await importTaskRecording(assets, { id: 'original-recording', browserId, navigationId: 'actual-nav', url, revision: 1, status: 'stopped', startedAt: 1, updatedAt: 2, steps: [] })
  const content: BrowserTaskContent = { ...imported.draft, name: 'Bounded original items', parameters: [{ key: 'value', label: 'Item value', secret: false }], steps: [
    ...(options.checkpoint ? [{ id: 'person', kind: 'checkpoint' as const, url, reviewed: true }] : []),
    ...(options.branch ? [{ id: 'condition', kind: 'branch' as const, url, reviewed: true, branch: { condition: { kind: 'page-url-is' as const, url }, onTrue: 'fill-0', onFalse: null } }] : []),
    ...Array.from({ length: options.steps ?? 1 }, (_, index) => ({ id: `fill-${index}`, kind: 'fill' as const, url, reviewed: true, parameterKey: 'value', target: { role: 'text input', name: 'Item value', ordinal: 1, count: 1 } }))
  ] }
  const draft = await assets.edit(imported.id, imported.revision, content), asset = await assets.saveVersion(draft.id, draft.revision)
  const writes: unknown[][] = [], executions: BrowserTaskStepExecution[] = []; let boundAssets = assets
  let observerKnown = true, throwAfterDispatch = false
  const host: BrowserTaskAssetHost = { onRunPrepared: vi.fn(), control: () => control, yieldControl: () => { control = 'human' }, navigationId: () => 'actual-nav',
    runScript: vi.fn(async (id, code, execution) => {
      executions.push({ ...execution }); const operationId = `original-op-${++operation}`
      expect(await boundAssets.bindOperation(execution, operationId)).toBe(true)
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
      const result = await new AsyncFunction('pageInfo', 'snapshot', 'fillInput', code)(
        async () => ({ url, navigationId: observerKnown ? 'actual-nav' : undefined }),
        async () => ({ observation: { scope: { kind: 'page', document: null }, fullObserved: 1, truncated: false, omittedFrames: [] }, missingFrames: [], nodes: [{ ref: '@e1', role: 'text input', name: 'Item value' }] }),
        async (...args: unknown[]) => { writes.push(args); if (throwAfterDispatch) throw Error('Result unknown after dispatch') })
      return { result, logs: [], outcome: { kind: 'completed' }, runOperation: { id: operationId, browserId: id } } as never
    }) }
  const input: BrowserTaskBatchInput = { browserId, assetId: asset.id, version: 1, parameters: {}, items: [{ id: 'first', parameters: { value: 'value-one' } }, { id: 'second', parameters: { value: 'value-two' } }] }
  const runTask = vi.fn((item: BrowserTaskAssetRunInput, budget: BrowserTaskRunBudget) => runBrowserTaskAsset(assets, item, host, budget))
  const batchHost = { runTask }
  return { assets, asset, store, input, host, batchHost, writes, executions, runTask, bindTo: (owner: BrowserTaskAssets) => { boundAssets = owner }, known: (value: boolean) => { observerKnown = value }, returnControl: () => { control = 'agent' }, uncertain: () => { throwAfterDispatch = true } }
}

describe('bounded batches consume original item runs and their original durable authority', () => {
  it('runs each explicit item exactly once and stores only original item IDs/run facts', async () => {
    const f = await fixture(), result = await runBrowserTaskBatch(f.assets, f.input, f.batchHost)
    expect(result).toMatchObject({ status: 'completed', nextItem: 2, operationCount: 2, items: [{ id: 'first' }, { id: 'second' }] })
    expect(f.writes).toEqual([['@e1', 'value-one'], ['@e1', 'value-two']]); expect(f.runTask).toHaveBeenCalledTimes(2)
    const state = await f.assets.state(browserId); expect(state.runs.map(run => run.id)).toEqual(result.items.map(item => item.runId))
    expect(state.runs.map(run => run.stepExecutions)).toEqual([[{ stepId: 'fill-0', operationId: 'original-op-1' }], [{ stepId: 'fill-0', operationId: 'original-op-2' }]])
    expect(JSON.stringify(f.store.document)).not.toContain('value-one'); expect(JSON.stringify(result)).not.toContain('value-two')
  })
  it('unknown condition retains the original item cursor and stops before the next item', async () => {
    const f = await fixture({ branch: true }); f.known(false)
    const result = await runBrowserTaskBatch(f.assets, f.input, f.batchHost)
    expect(result).toMatchObject({ status: 'ready', nextItem: 0, items: [{ id: 'first', runId: expect.any(String) }, { id: 'second' }] })
    expect(f.runTask).toHaveBeenCalledOnce(); expect(f.writes).toEqual([])
    f.returnControl(); f.known(true)
    const done = await runBrowserTaskBatch(f.assets, { ...f.input, batchId: result.id }, f.batchHost)
    expect(done.status).toBe('completed'); expect(done.items[0]?.runId).toBe(result.items[0]?.runId)
    expect(f.writes).toEqual([['@e1', 'value-one'], ['@e1', 'value-two']])
  })
  it('pauses before a later item lacking a value and resumes just that item with fresh input', async () => {
    const f = await fixture()
    const items = [f.input.items[0]!, { id: 'second', parameters: {} }]
    const paused = await runBrowserTaskBatch(f.assets, { ...f.input, items }, f.batchHost)
    expect(paused).toMatchObject({ status: 'ready', nextItem: 1, operationCount: 1, warning: expect.stringContaining('Item 2') })
    expect(f.runTask).toHaveBeenCalledTimes(1)
    expect(f.writes).toEqual([['@e1', 'value-one']])
    const restored = new BrowserTaskAssets(f.store)
    f.bindTo(restored)
    const done = await runBrowserTaskBatch(restored, { ...f.input, batchId: paused.id },
      { runTask: (item, budget) => runBrowserTaskAsset(restored, item, f.host, budget) })
    expect(done).toMatchObject({ id: paused.id, status: 'completed', nextItem: 2, operationCount: 2 })
    expect(done.items[0]).toEqual(paused.items[0])
    expect(f.writes).toEqual([['@e1', 'value-one'], ['@e1', 'value-two']])
    expect(JSON.stringify(f.store.document)).not.toMatch(/value-one|value-two/)
  })

  it('keeps human control and the exact second checkpoint pending until fresh values accompany explicit Continue', async () => {
    const f = await fixture({ checkpoint: true })
    const entry = { id: browserId, humanControl: false, activity: { control: 'agent' }, view: { webContents: { isDestroyed: () => false } } }
    const manager = Object.create(BrowserViewManager.prototype) as BrowserViewManager
    Object.assign(manager, { entries: new Map([[browserId, entry]]), taskAssets: f.assets, taskExecutions: new Map(),
      applyAgentControl: vi.fn(() => { entry.humanControl = false; entry.activity.control = 'agent' }),
      yieldControl: () => { entry.humanControl = true; entry.activity.control = 'human' },
      runScript: (id: string, code: string, ...args: unknown[]) => f.host.runScript(id, code, (args[5] as { cursor: BrowserTaskStepExecution }).cursor)
    })
    const first = await manager.runTaskBatch(f.input)
    expect(first).toMatchObject({ status: 'waiting-human', nextItem: 0 })
    const resume = { ...f.input, batchId: first.id }
    const second = await manager.runTaskBatch(resume)
    expect(second).toMatchObject({ status: 'waiting-human', nextItem: 1 })
    expect(f.writes).toEqual([['@e1', 'value-one']])
    const missing = await manager.runTaskBatch({ ...resume, items: resume.items.map(item => ({ id: item.id, parameters: {} })) })
    expect(missing).toMatchObject({ status: 'waiting-human', nextItem: 1, items: second.items, warning: expect.stringContaining('Item value') })
    expect(entry.humanControl).toBe(true)
    expect((await f.assets.state(browserId)).runs[1]).toMatchObject({ pendingCheckpointId: 'person', humanCheckpoints: [], operationIds: [] })
    await expect(manager.runControlledTaskBatch(resume)).rejects.toThrow('person')
    expect(f.writes).toHaveLength(1)
    const done = await manager.runTaskBatch(resume)
    expect(done).toMatchObject({ status: 'completed', nextItem: 2, items: second.items })
    expect(f.writes).toEqual([['@e1', 'value-one'], ['@e1', 'value-two']])
    expect((await f.assets.state(browserId)).runs.map(run => run.humanCheckpoints?.length)).toEqual([1, 1])
  })

  it('does not count or auto-approve a human checkpoint as a completed item', async () => {
    const f = await fixture({ checkpoint: true }), result = await runBrowserTaskBatch(f.assets, f.input, f.batchHost)
    expect(result).toMatchObject({ status: 'waiting-human', nextItem: 0 }); expect(f.writes).toEqual([])
    expect((await f.assets.state(browserId)).runs).toMatchObject([{ status: 'waiting-human', pendingCheckpointId: 'person', humanCheckpoints: [] }])
    expect(f.runTask).toHaveBeenCalledOnce()
  })
  it('an original grouped run cannot be continued outside its declared batch budget', async () => {
    const f = await fixture({ branch: true }); f.known(false)
    const result = await runBrowserTaskBatch(f.assets, f.input, f.batchHost); f.returnControl()
    const before = await f.assets.state(browserId)
    await expect(runBrowserTaskAsset(f.assets, { browserId, assetId: f.asset.id, version: 1, runId: result.items[0]!.runId!, parameters: { value: 'outside-batch' } }, f.host)).rejects.toThrow('original batch')
    expect(await f.assets.state(browserId)).toEqual(before); expect(f.writes).toEqual([]); expect(f.runTask).toHaveBeenCalledOnce()
  })
  it('Stop during preparation cancels the group before any original item action', async () => {
    const f = await fixture(); let release!: () => void, entered!: () => void
    const prepared = new Promise<void>(resolve => { entered = resolve }), waiting = new Promise<void>(resolve => { release = resolve })
    const host = { runTask: vi.fn(async (item: BrowserTaskAssetRunInput, budget: BrowserTaskRunBudget) => { entered(); await waiting; return f.batchHost.runTask(item, budget) }) }
    const promise = runBrowserTaskBatch(f.assets, f.input, host); await prepared
    const preparation = await f.assets.state(browserId), original = preparation.batches![0]!
    expect(preparation.activeBatchId).toBe(original.id); expect(preparation.selectedRunId).toBeNull()
    expect(await f.assets.stopBatch(browserId, original.id)).toMatchObject({ status: 'stopped', nextItem: 0 })
    release(); expect(await promise).toMatchObject({ id: original.id, status: 'stopped', nextItem: 0 })
    expect(f.writes).toEqual([]); expect(f.host.runScript).not.toHaveBeenCalled(); expect(host.runTask).toHaveBeenCalledOnce()
    expect((await f.assets.state(browserId)).runs).toEqual([])
    expect((await f.assets.state(browserId)).activeBatchId).toBeNull()
  })
  it('uncertain action result never starts another item or offers automatic replay', async () => {
    const f = await fixture(); f.uncertain()
    const result = await runBrowserTaskBatch(f.assets, f.input, f.batchHost)
    expect(result).toMatchObject({ status: 'interrupted', nextItem: 0 }); expect(f.writes).toEqual([['@e1', 'value-one']])
    await expect(runBrowserTaskBatch(f.assets, { ...f.input, batchId: result.id }, f.batchHost)).rejects.toThrow('cannot continue automatically')
    expect(f.runTask).toHaveBeenCalledOnce()
  })
  it('binds every returned item report to its original run instead of believing a fabricated completed DTO', async () => {
    const f = await fixture(), host: BrowserTaskBatchHost = { runTask: async (item, budget) => ({ ...await f.runTask(item, budget), id: 'wrong-original-run' }) }
    const result = await runBrowserTaskBatch(f.assets, f.input, host)
    expect(result).toMatchObject({ status: 'interrupted', nextItem: 0, warning: expect.stringContaining('bound') })
    expect(f.writes).toEqual([['@e1', 'value-one']]); expect(f.runTask).toHaveBeenCalledOnce()
  })
  it('holds the existing Browser execution lease across item preparation without affecting another Browser', async () => {
    const f = await fixture(); let release!: () => void, entered!: () => void
    const prepared = new Promise<void>(resolve => { entered = resolve }), waiting = new Promise<void>(resolve => { release = resolve })
    const promise = runBrowserTaskBatch(f.assets, f.input, { runTask: async (item, budget) => { entered(); await waiting; return f.runTask(item, budget) } }); await prepared
    await expect(runBrowserTaskAsset(f.assets, { ...f.input, parameters: { value: 'competing' } }, f.host)).rejects.toThrow('already executing')
    expect(f.assets.isBrowserExecuting('unrelated-browser')).toBe(false); expect(f.writes).toEqual([])
    release(); expect((await promise).status).toBe('completed'); expect(f.assets.isBrowserExecuting(browserId)).toBe(false)
  })
  it('refuses changed item order and per-item secrets before creating an original run', async () => {
    const f = await fixture({ branch: true }); f.known(false)
    const original = await runBrowserTaskBatch(f.assets, f.input, f.batchHost); f.returnControl()
    await expect(runBrowserTaskBatch(f.assets, { ...f.input, batchId: original.id, items: [...f.input.items].reverse() }, f.batchHost)).rejects.toThrow('item order changed')
    expect(f.runTask).toHaveBeenCalledOnce(); expect(f.writes).toEqual([])
    const draft = await f.assets.edit(f.asset.id, f.asset.revision, { ...f.asset.draft, parameters: [{ key: 'value', label: 'Fresh secret', secret: true }] }); await f.assets.saveVersion(f.asset.id, draft.revision)
    await expect(runBrowserTaskBatch(f.assets, { ...f.input, version: 2 }, f.batchHost)).rejects.toThrow('non-secret')
    expect((await f.assets.state(browserId)).batches).toHaveLength(1)
  })
  it('enforces nonempty items, unique identity and the aggregate value budget', async () => {
    const f = await fixture()
    for (const items of [[], Array.from({ length: 17 }, (_, i) => ({ id: String(i), parameters: {} })), [f.input.items[0]!, f.input.items[0]!]])
      expect(() => validateBrowserTaskBatchValues({ ...f.input, items })).toThrow('uniquely identified')
    expect(() => validateBrowserTaskBatchValues({ ...f.input, items: Array.from({ length: 8 }, (_, i) => ({ id: String(i), parameters: { value: 'a'.repeat(10_000) } })) })).toThrow('64 KiB')
    expect(f.runTask).not.toHaveBeenCalled(); expect((await f.assets.state(browserId)).runs).toEqual([])
  })
  it('ordinary owner reload retains all item IDs and progress and never replays running or completed groups', async () => {
    const f = await fixture(), completed = await runBrowserTaskBatch(f.assets, f.input, f.batchHost)
    const restored = new BrowserTaskAssets(f.store); expect((await restored.state(browserId)).batches).toEqual([completed])
    await expect(runBrowserTaskBatch(restored, { ...f.input, batchId: completed.id }, f.batchHost)).rejects.toThrow('cannot continue automatically')
    f.store.document!.batches![0]!.status = 'running'
    const uncertain = new BrowserTaskAssets(f.store); expect((await uncertain.state(browserId)).batches).toMatchObject([{ id: completed.id, status: 'interrupted', nextItem: 2 }])
    expect(f.writes).toEqual([['@e1', 'value-one'], ['@e1', 'value-two']]); expect(f.runTask).toHaveBeenCalledTimes(2)
  })
  it('the real atomic file owner retains item/run mappings and rejects any automatic replay after reload', async () => {
    const f = await fixture(); await mkdir(resolve('.tmp'), { recursive: true })
    const directory = await mkdtemp(resolve('.tmp/browser-task-batch-file-')), path = join(directory, 'original-tasks.json')
    try {
      const store = new BrowserTaskAssetFileStore(path); await store.save(f.store.document!)
      const owner = new BrowserTaskAssets(store); f.bindTo(owner)
      const result = await runBrowserTaskBatch(owner, f.input, { runTask: (item, budget) => runBrowserTaskAsset(owner, item, f.host, budget) })
      expect(result).toMatchObject({ status: 'completed', nextItem: 2, operationCount: 2 })
      const restored = new BrowserTaskAssets(new BrowserTaskAssetFileStore(path)), state = await restored.state(browserId)
      expect(state.batches).toEqual([result]); expect(state.runs.map(run => run.id)).toEqual(result.items.map(item => item.runId))
      await expect(runBrowserTaskBatch(restored, { ...f.input, batchId: result.id }, f.batchHost)).rejects.toThrow('cannot continue automatically')
      expect(f.writes).toEqual([['@e1', 'value-one'], ['@e1', 'value-two']])
      const raw = await readFile(path, 'utf8'); expect(raw).not.toContain('value-one'); expect(raw).not.toContain('value-two')
    } finally { await rm(directory, { recursive: true }) }
  })
  it('aggregate operation budget stops at 256 original actions before preparing another item', async () => {
    const f = await fixture({ steps: 128 })
    const result = await runBrowserTaskBatch(f.assets, { ...f.input, items: [...f.input.items, { id: 'third', parameters: { value: 'third' } }] }, f.batchHost)
    expect(result).toMatchObject({ status: 'interrupted', nextItem: 2, operationCount: 256, items: [{ id: 'first' }, { id: 'second' }, { id: 'third' }] })
    expect(f.writes).toHaveLength(256); expect(f.runTask).toHaveBeenCalledTimes(2)
    expect((await f.assets.state(browserId)).runs).toHaveLength(2)
  })
  it('continues the original run after an elapsed slice and FileStore reopen', async () => {
    const f = await fixture({ steps: 6 }); let clock = 1000
    const observation = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const original = f.host.runScript
    f.host.runScript = async (...args) => { const report = await original(...args); clock += 24_000; return report }
    const directory = await mkdtemp(resolve('.tmp/browser-task-time-file-'))
    try {
      const store = new BrowserTaskAssetFileStore(join(directory, 'tasks.json'))
      await store.save(f.store.document!)
      const owner = new BrowserTaskAssets(store, { id: () => 'elapsed-original-run' })
      f.bindTo(owner)
      const input = { browserId, assetId: f.asset.id, version: 1, parameters: { value: 'first-value' } }
      const held = await runBrowserTaskAsset(owner, input, f.host)
      expect(held).toMatchObject({ status: 'ready', nextStep: 5, executedMillis: 120_000,
        operationIds: ['original-op-1', 'original-op-2', 'original-op-3', 'original-op-4', 'original-op-5'] })
      expect(f.executions.map(operation => operation.stepId)).toEqual(['fill-0', 'fill-1', 'fill-2', 'fill-3', 'fill-4'])
      const recovered = new BrowserTaskAssets(store)
      f.bindTo(recovered)
      expect(await recovered.inspect(browserId, held.id)).toMatchObject({ operationCount: 5, executedMillis: 120_000, runs: [held] })
      f.returnControl()
      const done = await runBrowserTaskAsset(recovered, { ...input, runId: held.id, parameters: { value: 'continued-value' } }, f.host)
      expect(done).toMatchObject({ id: held.id, status: 'completed', nextStep: 6, executedMillis: 144_000,
        operationIds: [...held.operationIds, 'original-op-6'] })
      expect(f.executions.at(-1)).toMatchObject({ runId: held.id, stepId: 'fill-5', deadlineMillis: 241_000 })
      expect(f.writes.map(([, value]) => value)).toEqual([...Array(5).fill('first-value'), 'continued-value'])
    } finally { observation.mockRestore(); await rm(directory, { recursive: true }) }
  })
  it('does not dispatch through a time pause whose original FileStore save is unconfirmed', async () => {
    const f = await fixture({ steps: 6 }); let now = 1_000, blocked = false
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const original = f.host.runScript
    f.host.runScript = async (...args) => { const report = await original(...args); now += 24_000; return report }
    const directory = await mkdtemp(resolve('.tmp/browser-task-time-storage-'))
    const active = join(directory, 'active'), previous = join(directory, 'previous')
    const store = new BrowserTaskAssetFileStore(join(active, 'tasks.json')), save = store.save.bind(store)
    try {
      await store.save(f.store.document!)
      const owner = new BrowserTaskAssets(store, { id: () => 'original-storage-failure-run' })
      f.bindTo(owner)
      const notified: ReturnType<BrowserTaskAssets['state']>[] = []
      owner.subscribe(id => { if (id === browserId) notified.push(owner.state(id)) })
      vi.spyOn(store, 'save').mockImplementation(async document => {
        if (!blocked && document.runs.some(run => run.status === 'ready' && run.nextStep === 5)) {
          await rename(active, previous)
          await writeFile(active, 'block this private directory to make the real FileStore save fail')
          blocked = true
        }
        return await save(document)
      })
      const input = { browserId, assetId: f.asset.id, version: 1, parameters: { value: 'original' } }
      await expect(runBrowserTaskAsset(owner, input, f.host)).rejects.toThrow('Task assets could not be saved')
      const live = await notified.at(-1)!
      expect(live).toMatchObject({ warning: expect.stringContaining('restore storage'), runs: [{ status: 'ready', nextStep: 5 }] })
      const persisted = (await new BrowserTaskAssetFileStore(join(previous, 'tasks.json')).load())!.runs[0]!
      expect(persisted).toMatchObject({ id: live.runs[0]!.id, status: 'running', nextStep: 5, operationIds: live.runs[0]!.operationIds })
      const explicit = { ...input, runId: persisted.id }
      await expect(runBrowserTaskAsset(owner, explicit, f.host)).rejects.toThrow('Task assets could not be saved')
      expect(f.executions).toHaveLength(5); expect(f.writes).toHaveLength(5)
      await rm(active); await rename(previous, active)
      const done = await runBrowserTaskAsset(owner, explicit, f.host)
      expect(done).toMatchObject({ id: persisted.id, status: 'completed', operationIds: [...persisted.operationIds, 'original-op-6'] })
      expect(f.executions.at(-1)).toMatchObject({ runId: persisted.id, stepId: 'fill-5' }); expect(f.writes).toHaveLength(6)
    } finally { clock.mockRestore(); await rm(directory, { recursive: true }) }
  })
  it('remaining aggregate time travels through the original execution deadline and continues the next unsent item', async () => {
    const f = await fixture({ steps: 3 }); let clock = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const original = f.host.runScript
    f.host.runScript = async (...args) => { const report = await original(...args); clock += 20_000; return report }
    try {
      const input = { ...f.input, items: [...f.input.items, { id: 'third', parameters: { value: 'third' } }] }
      const result = await runBrowserTaskBatch(f.assets, input, f.batchHost)
      expect(result).toMatchObject({ status: 'ready', nextItem: 2, executedMillis: 120_000 })
      expect(result.items[2]).toEqual({ id: 'third' })
      expect(f.writes.map(([, value]) => value)).toEqual([...Array(3).fill('value-one'), ...Array(3).fill('value-two')]); expect(f.runTask).toHaveBeenCalledTimes(2)
      expect(f.executions.map(execution => execution.deadlineMillis)).toEqual(Array(6).fill(121_000))
      const done = await runBrowserTaskBatch(f.assets, { ...input, batchId: result.id }, f.batchHost)
      expect(done).toMatchObject({ id: result.id, status: 'completed', nextItem: 3, executedMillis: 180_000, operationCount: 9 })
      expect(done.items.slice(0, 2)).toEqual(result.items.slice(0, 2))
      expect(f.writes.slice(6)).toEqual(Array(3).fill(['@e1', 'third']))
      expect(f.executions.slice(6).map(execution => execution.deadlineMillis)).toEqual(Array(3).fill(241_000))
    } finally { vi.restoreAllMocks() }
  })
  it('continues the same batch item after an elapsed slice without crediting its earlier time twice', async () => {
    const f = await fixture({ steps: 4 }); let clock = 1000
    const observation = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const original = f.host.runScript
    f.host.runScript = async (...args) => { const report = await original(...args); clock += 20_000; return report }
    try {
      const input = { ...f.input, items: [...f.input.items, { id: 'third', parameters: { value: 'third' } }] }
      const held = await runBrowserTaskBatch(f.assets, input, f.batchHost)
      expect(held).toMatchObject({ status: 'ready', nextItem: 1, executedMillis: 120_000, operationCount: 6 })
      const first = held.items[0]!.runId!, second = held.items[1]!.runId!
      expect((await f.assets.inspect(browserId, second))?.runs[0]).toMatchObject({ status: 'ready', nextStep: 2, executedMillis: 40_000 })
      expect(held.items[2]).toEqual({ id: 'third' })
      f.returnControl()
      const done = await runBrowserTaskBatch(f.assets, { ...input, batchId: held.id }, f.batchHost)
      expect(done).toMatchObject({ id: held.id, status: 'completed', nextItem: 3, executedMillis: 240_000, operationCount: 12,
        items: [{ id: 'first', runId: first }, { id: 'second', runId: second }, { id: 'third', runId: expect.any(String) }] })
      expect(f.executions.filter(operation => operation.runId === second).map(operation => [operation.stepId, operation.deadlineMillis])).toEqual([
        ['fill-0', 121_000], ['fill-1', 121_000], ['fill-2', 241_000], ['fill-3', 241_000]])
      expect(f.executions.filter(operation => operation.runId === first)).toHaveLength(4)
    } finally { observation.mockRestore() }
  })
  it('does not continue an elapsed slice with an already attempted current step', async () => {
    const f = await fixture({ steps: 6 }); let clock = 1000
    const observation = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const edited = await f.assets.edit(f.asset.id, f.asset.revision, { ...f.asset.draft,
      steps: f.asset.draft.steps.map(step => step.id === 'fill-5' ? { ...step, retry: 1 } : step) })
    await f.assets.saveVersion(edited.id, edited.revision)
    const original = f.host.runScript
    const attempt = vi.fn<BrowserTaskAssetHost['runScript']>(async (id, code, execution) => {
      clock += 20_000
      if (execution.stepId !== 'fill-5') return await original(id, code, execution)
      const operationId = 'attempted-original-op'
      expect(await f.assets.bindOperation(execution, operationId)).toBe(true)
      return { logs: [], outcome: { kind: 'script-failed' }, runOperation: { id: operationId, browserId: id, steps: [] } } as never
    })
    f.host.runScript = attempt
    try {
      const input = { browserId, assetId: f.asset.id, version: 2, parameters: { value: 'original' } }
      const held = await runBrowserTaskAsset(f.assets, input, f.host)
      expect(held).toMatchObject({ status: 'interrupted', nextStep: 5, executedMillis: 120_000 })
      expect(held.operationIds).toContain('attempted-original-op')
      f.returnControl()
      await expect(runBrowserTaskAsset(f.assets, { ...input, runId: held.id }, f.host)).rejects.toThrow('cannot be continued automatically')
      expect(attempt).toHaveBeenCalledTimes(6); expect(f.writes).toHaveLength(5)
    } finally { observation.mockRestore() }
  })
  it('in-flight original operation and uncertain elapsed time are reflected in the retained group', async () => {
    const f = await fixture(); let clock = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const original = f.host.runScript
    f.host.runScript = async (...args) => {
      const report = await original(...args)
      expect((await f.assets.state(browserId)).batches).toMatchObject([{ status: 'running', operationCount: 1 }])
      clock += 25; throw Error('Unknown after original action')
    }
    try {
      const result = await runBrowserTaskBatch(f.assets, f.input, f.batchHost)
      expect(result).toMatchObject({ status: 'interrupted', operationCount: 1, executedMillis: 25, nextItem: 0 })
      expect(f.writes).toEqual([['@e1', 'value-one']]); expect(f.runTask).toHaveBeenCalledOnce()
    } finally { vi.restoreAllMocks() }
  })
})
