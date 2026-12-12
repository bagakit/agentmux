// @vitest-environment happy-dom
import { readFileSync, appendFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { afterEach, expect, it, vi } from 'vitest'
import ts from 'typescript'
import type { AgentMuxBrowserTargetsResult, AgentMuxControlRequest, AgentMuxControlResult } from '@agentmux/core'
import type { AgentMuxPreloadApi } from '../src/shared/contracts'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'

const native = await vi.hoisted(async () => (await import('./helpers/browser-resource-directory-ports')).directoryNativePorts())
const wire = vi.hoisted(() => ({ api: null as AgentMuxPreloadApi | null, invoke: vi.fn() }))
vi.mock('electron', () => ({ BaseWindow: native.BaseWindow, WebContentsView: native.View,
  app: { getPath: () => process.env.AGENTMUX_DIRECTORY_PRIVATE_ROOT },
  contextBridge: { exposeInMainWorld(_key: string, api: AgentMuxPreloadApi) { wire.api = api } },
  ipcRenderer: { invoke: wire.invoke, on: vi.fn(), off: vi.fn(), removeListener: vi.fn(), send: vi.fn() }, webFrame: {} }))
import '../src/preload/index'
import { api } from '../src/renderer/src/lib/api'
import { projectBrowserControlResult } from '../src/main/browser-completion-control'
import { AgentMuxControlServer } from '../../../packages/core/src/control-host'
import { objectCliReceipt } from '../../../packages/core/test/helpers/object-cli-receipt'
import { registerBrowserResourceIpc } from '../src/main/browser-resource-ipc'
import { BrowserViewManager } from '../src/main/browser-view-manager'
import { BrowserOperationJournal, BrowserOperationFileStore, BrowserRefLedgerStore } from '@agentmux/browser/operations'
import { serveStandaloneBrowser } from '../../../packages/browser/src/standalone'
import { ExternalBrowserBridge } from '../src/main/browser-external-bridge'
import { coldBrowserTargets } from '../src/main/browser-cold-descriptor'
import { browserResourceLocations } from '../src/main/browser-resource-directory'
import { parseBrowserTargetsResult } from '../../../packages/core/src/control-browser-targets'

const fact = (name: string, value: unknown) => { if (process.env.AGENTMUX_DIRECTORY_FACTS) appendFileSync(process.env.AGENTMUX_DIRECTORY_FACTS, JSON.stringify({ name, value }) + '\n') }
const previewListTargets = api.browser.listTargets
const roots: string[] = [], managers: BrowserViewManager[] = [], bridges: ExternalBrowserBridge[] = []
afterEach(async () => { for (const manager of managers.splice(0)) manager.dispose()
  for (const bridge of bridges.splice(0)) await bridge.dispose()
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true }); vi.restoreAllMocks(); wire.invoke.mockReset() })
async function fixture(graph = savedGraph()) {
  const directory = await mkdtemp(join(tmpdir(), 'browser-directory-owner-')); roots.push(directory)
  const views: InstanceType<typeof native.View>[] = []
  const window = { webContents: new native.Contents(), isDestroyed: () => false,
    getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }), contentView: { children: views,
      addChildView(view: InstanceType<typeof native.View>, index = views.length) {
        const before = views.indexOf(view); if (before !== -1) views.splice(before, 1); views.splice(index, 0, view)
      }, removeChildView(view: InstanceType<typeof native.View>) { const index = views.indexOf(view); if (index !== -1) views.splice(index, 1) } } }
  const partition = vi.fn((id: string) => 'persist:' + id)
  const manager = new BrowserViewManager(window as never, { defaultProfileId: () => 'default', resolvePartition: partition,
    listProfiles: () => [{ id: 'saved-profile', label: 'Saved Profile' }] },
    new BrowserRefLedgerStore(directory), { rememberedSchemes: async () => ({}), rememberScheme: async () => {}, openExternal() {} })
  managers.push(manager)
  const bridge = new ExternalBrowserBridge(join(directory, 'external.json')); bridges.push(bridge); await bridge.ready()
  const spatialState = { read: vi.fn<() => Promise<{ graph: AgentMuxSpatialGraph } | null>>(async () => ({ graph })) }
  const browserProfiles = { initialize: vi.fn() }, app = { getAppMetrics: vi.fn(() => views.map(view => ({ pid: view.webContents.id, creationTime: 100 }))) }
  const ports = { browsers: manager, spatialState, browserProfiles, app, externalBridge: bridge, coldBrowserTargets, browserResourceLocations,
    config: {}, workspace: vi.fn((_config, id) => { if (id !== 'workspace') throw new Error('Wrong original workspace') }) }
  return { directory, manager, views, partition, bridge, spatialState, browserProfiles, app, ...mainReaders(ports) }
}
function sourceText(path: string) {
  const overrides = process.env.AGENTMUX_PERFORMANCE_SOURCES ? JSON.parse(readFileSync(process.env.AGENTMUX_PERFORMANCE_SOURCES, 'utf8')) : {}
  const value = overrides[path] ?? readFileSync(new URL('../../../' + path, import.meta.url), 'utf8')
  if (process.env.AGENTMUX_PERFORMANCE_LOADED) appendFileSync(process.env.AGENTMUX_PERFORMANCE_LOADED,
    JSON.stringify({ path, sha256: createHash('sha256').update(value).digest('hex'), consumer: 'actual registered Main callback AST', bytes: Buffer.byteLength(value) }) + '\n')
  return value as string
}
/** Load the original directory and control dispatch together, with a failed Renderer bridge. */
function mainReaders(ports: Record<string, unknown>) {
  const source = sourceText('apps/desktop/src/main/ipc.ts'), file = ts.createSourceFile('ipc.ts', source, ts.ScriptTarget.Latest, true)
  const declarations = new Map<string, ts.Node>()
  const registrations: ts.Expression[] = []
  function walk(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'stopBrowserOperation') declarations.set('stop', node)
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'readBrowserTargets') declarations.set('list', node)
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === 'executeControlOwner' && node.initializer) declarations.set('execute', node.initializer)
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'handle' && node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'browser:listTargets') registrations.push(node.arguments[1]!)
    ts.forEachChild(node, walk)
  }
  walk(file)
  expect(declarations.size).toBe(3)
  expect(registrations.map(node => node.getText(file))).toEqual(['readBrowserTargets'])
  const compiled = ts.transpileModule(`${declarations.get('list')!.getText(file)}
    ${declarations.get('stop')!.getText(file)}
    const execute = ${declarations.get('execute')!.getText(file)};
    return { list: readBrowserTargets, execute };`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const bridge = vi.fn(async () => { throw new Error('Unexpected Renderer read while the Renderer is unavailable') })
  const dependencies = { ...ports, controlBridge: { execute: bridge }, projectBrowserControlResult,
    isSettingsPreferenceMethod: () => false, isBrowserProfileControlRequest: () => false }
  const readers = new Function(...Object.keys(dependencies), compiled)(...Object.values(dependencies)) as {
    list(workspaceId?: string): Promise<AgentMuxBrowserTargetsResult>
    execute(request: AgentMuxControlRequest, signal?: AbortSignal): Promise<AgentMuxControlResult>
  }
  return { ...readers, rendererBridge: bridge }
}
function savedGraph(count = 258): AgentMuxSpatialGraph {
  const ids = [...Array.from({ length: count }, (_, i) => 'cold-' + i), ...Array.from({ length: 257 }, () => 'live')]
  return { spaces: [], zones: [], bindings: [], locations: [], layouts: {}, tabLayouts: {},
    tabs: ids.map((_id, i) => ({ tabId: 'tab-' + i, workspaceId: 'workspace', regionIds: ['region-' + i] })),
    regions: ids.map((id, i) => ({ tabId: 'tab-' + i, regionId: 'region-' + i, kind: 'browser', browserId: id })),
    resources: Object.fromEntries(ids.map((id, i) => ['region:region-' + i, { browserId: id, workspaceId: 'workspace', url: 'https://fixture.invalid/' + id,
      title: 'Original ' + id, profileId: 'saved-profile', viewport: 'mobile' }])) } as unknown as AgentMuxSpatialGraph
}

it('reads each saved Browser occurrence and tab once, preserving ambiguous owners', () => {
  for (const count of [128, 256]) {
    const graph = savedGraph(count)
    const reads = { regions: 0, tabs: 0 }
    for (const key of ['regions', 'tabs'] as const) {
      graph[key] = new Proxy(graph[key], { get(target, property, receiver) {
        if (typeof property === 'string' && /^\d+$/u.test(property)) reads[key]++
        return Reflect.get(target, property, receiver)
      } }) as never
    }
    const targets = coldBrowserTargets(graph, [])
    expect(targets).toHaveLength(count + 1)
    expect(targets.at(-1)).toMatchObject({ id: 'live', status: 'unavailable', workspaceId: null,
      warning: expect.stringContaining('ambiguous') })
    expect(reads).toEqual({ regions: graph.regions.length, tabs: graph.tabs.length })
  }
})

it('reads only the requested existing resource through Desktop IPC without acquiring another page', async () => {
  const f = await fixture()
  await f.manager.create('healthy', 'https://example.invalid/healthy', 'workspace', 'original')
  const original = await f.manager.create('page', 'https://example.invalid/page', 'workspace', 'original')
  const list = vi.spyOn(f.manager, 'targets'), create = vi.spyOn(f.manager, 'create')
  const unrelated = vi.spyOn(f.views[0]!.webContents, 'getURL')
  const handlers = new Map<string, (...args: any[]) => unknown>()
  registerBrowserResourceIpc({ handle: (name, listener) => handlers.set(name, listener), workspace: () => 'workspace',
    browsers: f.manager, processes: () => new Map(f.app.getAppMetrics().map(process => [process.pid, process.creationTime])) })
  wire.invoke.mockImplementation(async (name: string, ...args: unknown[]) => handlers.get(name)!(...args))
  const browser = wire.api!.browser
  await expect(browser.inspectResource('page')).resolves.toMatchObject({ id: 'page', resource: { state: 'live',
    processes: [{ pid: f.views[1]!.webContents.id, creationTime: 100 }] } })
  await expect(browser.inspectResource('absent')).resolves.toBeNull()
  expect((await browser.release('page', original.navigationId)).status).toBe('released')
  await expect(browser.inspectResource('page')).resolves.toMatchObject({ id: 'page', resource: { state: 'released', processes: [] } })
  expect(f.app.getAppMetrics).toHaveBeenCalledOnce()
  expect(list).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  expect(unrelated).not.toHaveBeenCalled()
  expect(f.spatialState.read).not.toHaveBeenCalled()
})

it('reads every original target and location beyond 256 through the registered Main owner and strict codec without acquisition', async () => {
  const f = await fixture(); await f.manager.create('live', 'https://fixture.invalid/live', 'workspace', 'original')
  const beforeRelease = await f.manager.create('released', 'https://fixture.invalid/released', 'workspace', 'original')
  await Promise.resolve(); await Promise.resolve()
  const released = await f.manager.release('released', beforeRelease.navigationId)
  expect(released.status).toBe('released')
  const originalView = f.views[0]!, create = vi.spyOn(f.manager, 'create'), ensure = vi.spyOn(f.manager, 'ensure'), close = originalView.webContents.close
  const calls = f.partition.mock.calls.length
  const raw = await f.list('workspace'), parsed = parseBrowserTargetsResult(raw)
  expect(parsed.coverage).toBe('complete'); expect(parsed.targets).toHaveLength(260)
  expect(parsed.targets.some(row => row.id === 'cold-257')).toBe(true)
  const live = parsed.targets.find(row => row.id === 'live')!
  expect(live.resource?.locations).toHaveLength(257)
  expect(live.resource?.processes).toEqual([{ pid: originalView.webContents.id, creationTime: 100 }])
  expect(parsed.targets.find(row => row.id === 'released')?.resource).toMatchObject({ state: 'released', processes: [] })
  expect(parsed.targets.filter(row => row.resource?.state === 'cold')).toHaveLength(258)
  expect(f.views).toHaveLength(1); expect(create).not.toHaveBeenCalled(); expect(ensure).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled()
  expect(f.browserProfiles.initialize).not.toHaveBeenCalled(); expect(f.partition).toHaveBeenCalledTimes(calls)
  expect(f.app.getAppMetrics).toHaveBeenCalledOnce()
  fact('actual-main-directory', { coverage: parsed.coverage, ids: parsed.targets.map(row => row.id), live, released, nativeViews: f.views.length, initializeCalls: f.browserProfiles.initialize.mock.calls.length, acquisitionCalls: create.mock.calls.length + ensure.mock.calls.length })
  await expect(f.list('another-workspace')).rejects.toThrow('Wrong original workspace')
})

it('separates membership coverage from graph or process observation failure while retaining live original owners', async () => {
  const f = await fixture(); await f.manager.create('live', 'https://fixture.invalid/live', 'workspace', 'original')
  const original = f.views[0]!, navigation = f.manager.targets().find(target => target.id === 'live')!.navigationId
  f.app.getAppMetrics.mockImplementationOnce(() => { throw new Error('metrics not observed') })
  const metricsUnknown = parseBrowserTargetsResult(await f.list())
  expect(metricsUnknown.coverage).toBe('complete'); expect(metricsUnknown.targets.find(row => row.id === 'live')?.resource?.processes).toBeNull()
  f.app.getAppMetrics.mockReturnValueOnce([{ pid: original.webContents.id, creationTime: Number.NaN }])
  expect(parseBrowserTargetsResult(await f.list()).targets.find(row => row.id === 'live')?.resource?.processes).toBeNull()
  f.spatialState.read.mockRejectedValueOnce(new Error('graph unavailable'))
  const partial = parseBrowserTargetsResult(await f.list())
  expect(partial.coverage).toBe('partial'); expect(partial.targets.map(row => row.id)).toEqual(['live']); expect(partial.warning).toContain('unconfirmed')
  expect(original.webContents.dead).toBe(false); expect(f.manager.targets().find(target => target.id === 'live')!.navigationId).toBe(navigation)
  expect(original.webContents.loads).toEqual(['https://fixture.invalid/live'])
  f.spatialState.read.mockResolvedValueOnce(null)
  expect(parseBrowserTargetsResult(await f.list()).coverage).toBe('partial')
  original.webContents.dead = true
  const unavailable = parseBrowserTargetsResult(await f.list()).targets.find(row => row.id === 'live')!
  expect(unavailable.status).toBe('unavailable'); expect(unavailable.resource?.state).toBe('unknown'); expect(unavailable.resource?.processes).toBeNull()
  original.webContents.dead = false
  fact('unknown-observation-keeps-original', { partial, metricsUnknown: metricsUnknown.targets.find(row => row.id === 'live'), unavailable })
})

it('uses original external load membership rather than ready or mutable persistence warning', async () => {
  const f = await fixture(savedGraph(1)), path = join(f.directory, 'unreadable-external.json')
  await writeFile(path, '{invalid JSON')
  const failed = new ExternalBrowserBridge(path); bridges.push(failed); await failed.ready()
  expect(failed.list()).toEqual([]); expect(failed.warning).toBeDefined()
  const list = mainReaders({ browsers: f.manager, spatialState: f.spatialState, app: f.app, config: {},
    externalBridge: failed, coldBrowserTargets, browserResourceLocations, workspace: vi.fn() }).list
  const result = parseBrowserTargetsResult(await list())
  expect(result.coverage).toBe('partial'); expect(failed.membershipCoverage).toBe('partial'); expect(result.targets).toHaveLength(2); expect(result.warning).toContain('Shared Browser membership')
  expect(await readFile(path, 'utf8')).toBe('{invalid JSON')
  expect(failed.warning).toBeDefined()
  expect(f.bridge.membershipCoverage).toBe('complete')
  await writeFile(path, JSON.stringify({ version: 1, targets: [] }))
  const repaired = parseBrowserTargetsResult(await list())
  expect(repaired.coverage).toBe('complete')
  expect(failed.warning).toBeUndefined()
  fact('external-membership-load-owner', { result, repaired, missingFile: f.bridge.membershipCoverage })
})

it('rejects absent or invented required coverage without changing the original row validation', async () => {
  const f = await fixture(savedGraph(1)), original = await f.list()
  const { coverage: _coverage, ...missing } = original
  expect(() => parseBrowserTargetsResult(missing)).toThrow('coverage')
  expect(() => parseBrowserTargetsResult({ ...original, coverage: 'unknown' })).toThrow('coverage')
  expect(() => parseBrowserTargetsResult({ ...original, targets: [...original.targets, original.targets[0]] })).toThrow('identity')
  expect(parseBrowserTargetsResult(await previewListTargets()).coverage).toBe('partial')
})

async function runDirectoryCli(socketPath: string, workspace?: string) {
  return runBrowserCli(socketPath, ['targets', ...(workspace === undefined ? [] : ['--workspace', workspace])])
}

async function runBrowserCli(socketPath: string, command: string[]) {
  const cli = process.env.AGENTMUX_DIRECTORY_CLI
  if (!cli) throw new Error('The original Core CLI must be emitted before running the public consumer')
  return await new Promise<{ exit: number | null; pid: number | undefined; stdout: string; stderr: string }>((resolve, reject) => {
    const env = Object.fromEntries(['PATH', 'HOME', 'CODEX_HOME', 'TMPDIR'].filter(key => process.env[key]).map(key => [key, process.env[key]!]))
    env.AGENTMUX_RPC_ENDPOINT = 'unix:' + socketPath
    const args = ['browser', ...command]
    const child = spawn(process.execPath, [cli, ...args], { cwd: dirname(socketPath), env, stdio: ['ignore', 'pipe', 'pipe'] })
    fact('original-cli-process', { pid: child.pid, cli, args, endpoint: socketPath })
    let stdout = '', stderr = ''; child.stdout.on('data', bytes => { stdout += bytes }); child.stderr.on('data', bytes => { stderr += bytes })
    const timer = setTimeout(() => { child.kill(); reject(new Error('The exact private CLI child exceeded its bounded read')) }, 10000)
    child.once('error', error => { clearTimeout(timer); reject(error) }); child.once('close', exit => { clearTimeout(timer); resolve({ exit, pid: child.pid, stdout, stderr }) })
  })
}

it('reads the original Main directory through actual CLI while the Renderer bridge is unavailable', async () => {
  const f = await fixture(); await f.manager.create('live', 'https://fixture.invalid/live', 'workspace', 'original')
  const socketRoot = await mkdtemp('/tmp/amux-dir-'); roots.push(socketRoot)
  wire.invoke.mockImplementation(async (channel: string, workspaceId?: string) => {
    expect(channel).toBe('browser:listTargets'); return await f.list(workspaceId)
  })
  vi.spyOn(api.browser, 'listTargets').mockImplementation(id => wire.api!.browser.listTargets(id))
  const execute = vi.fn(f.execute)
  const server = new AgentMuxControlServer({ socketPath: join(socketRoot, 'control.sock'), coreClients: () => [],
    execute })
  const run = () => runDirectoryCli(server.path, 'workspace')
  try {
    await server.start()
    const complete = await run(); fact('original-cli-complete', complete); expect(complete.exit, complete.stderr).toBe(0)
    const receipt = objectCliReceipt(JSON.parse(complete.stdout)); expect(receipt.ok).toBe(true); expect(receipt.operation).toBe('browser.targets')
    const material = parseBrowserTargetsResult(receipt.result)
    expect(material.coverage).toBe('complete'); expect(material.targets).toHaveLength(259)
    expect(material.targets.find(row => row.id === 'live')?.resource?.locations).toHaveLength(257)
    expect(material.targets.find(row => row.id === 'live')?.resource?.processes).toEqual([{ pid: f.views[0]!.webContents.id, creationTime: 100 }])
    f.spatialState.read.mockRejectedValueOnce(new Error('graph unavailable'))
    const partial = await run(); fact('original-cli-partial', partial); expect(partial.exit, partial.stderr).toBe(0)
    const observed = objectCliReceipt(JSON.parse(partial.stdout)); expect(observed.ok).toBe(true)
    expect(observed.result.coverage).toBe('partial'); expect(observed.result.targets.map((row: { id: string }) => row.id)).toEqual(['live'])
    expect(execute).toHaveBeenCalledTimes(2)
    const getOperation = vi.spyOn(f.manager, 'getOperation')
    const inspected = await runBrowserCli(server.path, ['inspect', '--operation-id', 'original-unknown'])
    expect(inspected.exit, inspected.stderr + inspected.stdout).toBe(0)
    expect(objectCliReceipt(JSON.parse(inspected.stdout))).toMatchObject({ ok: true, result: { runOperation: null } })
    expect(getOperation).toHaveBeenCalledExactlyOnceWith('original-unknown')
    expect(f.rendererBridge).not.toHaveBeenCalled()
    expect(wire.invoke).not.toHaveBeenCalled()
    const local = await wire.api!.browser.listTargets('workspace')
    expect(parseBrowserTargetsResult(local)).toEqual(material)
    expect(wire.invoke).toHaveBeenCalledExactlyOnceWith('browser:listTargets', 'workspace')
    expect(f.views).toHaveLength(1); expect(f.views[0]!.webContents.close).not.toHaveBeenCalled()
    fact('actual-public-consumers', { execute: execute.mock.calls.map(([request]) => request), preload: wire.invoke.mock.calls, nativeViews: f.views.length, closeCalls: f.views[0]!.webContents.close.mock.calls.length })
  } finally { await server.stop() }
})

it('keeps neighboring pages discoverable through Desktop CLI when a saved page title exceeds the wire budget', async () => {
  const graph = savedGraph(3)
  const originalTitle = 'a'.repeat(511) + '🧭' + 'b'.repeat(265)
  const longTitle = graph.resources['region:region-0'] as { title: string }
  const exactTitle = graph.resources['region:region-1'] as { title: string }
  longTitle.title = originalTitle
  exactTitle.title = 'a'.repeat(510) + '🧭'
  const held = structuredClone(graph)
  const f = await fixture(graph), socketRoot = await mkdtemp('/tmp/amux-long-'); roots.push(socketRoot)
  wire.invoke.mockImplementation(async (channel: string, workspaceId?: string) => {
    expect(channel).toBe('browser:listTargets')
    return await f.list(workspaceId)
  })
  vi.spyOn(api.browser, 'listTargets').mockImplementation(id => wire.api!.browser.listTargets(id))
  const server = new AgentMuxControlServer({ socketPath: join(socketRoot, 'control.sock'), coreClients: () => [],
    execute: f.execute })
  try {
    await server.start()
    for (const workspace of [undefined, 'workspace']) {
      const reply = await runDirectoryCli(server.path, workspace)
      expect(reply.exit, reply.stderr).toBe(0)
      const result = parseBrowserTargetsResult(objectCliReceipt(JSON.parse(reply.stdout)).result)
      const byId = new Map(result.targets.map(target => [target.id, target]))
      expect(result.coverage).toBe('complete')
      expect(byId.get('cold-0')).toMatchObject({ title: 'a'.repeat(511), status: 'unavailable', workspaceId: 'workspace',
        url: 'https://fixture.invalid/cold-0', profile: { id: 'saved-profile', label: 'Saved Profile' },
        resource: { state: 'cold', locations: [{ workspaceId: 'workspace', tabId: 'tab-0', regionId: 'region-0' }] } })
      expect(byId.get('cold-1')?.title).toBe(exactTitle.title)
      expect(byId.get('cold-2')?.title).toBe('Original cold-2')
    }
    expect(graph).toEqual(held)
    expect(f.partition).not.toHaveBeenCalled()
    expect(f.views).toHaveLength(0)
  } finally { await server.stop() }
})

it('reads a long native title and an ordinary neighbor from the original standalone directory through CLI', async () => {
  const directory = await mkdtemp('/tmp/amux-stand-title-'); roots.push(directory)
  const registry = join(directory, 'browser-targets.json'), socketPath = join(directory, 'control.sock')
  const url = 'https://fixture.invalid/standalone?document=original#anchor'
  const title = 'x'.repeat(778)
  const saved = { version: 1, engine: null, targets: [
    { id: 'original-long', targetId: null, navigationId: '', status: 'unavailable', url, title },
    { id: 'ordinary-neighbor', targetId: null, navigationId: '', status: 'unavailable', url: 'about:blank', title: 'Neighbor title' }
  ] }
  await writeFile(registry, JSON.stringify(saved))
  const host = await serveStandaloneBrowser({ directory, executablePath: join(directory, 'unused-engine'), socketPath })
  try {
    const reply = await runDirectoryCli(socketPath)
    expect(reply.exit, reply.stderr).toBe(0)
    const result = parseBrowserTargetsResult(objectCliReceipt(JSON.parse(reply.stdout)).result)
    expect(result.targets).toMatchObject([
      { id: 'original-long', source: 'standalone', status: 'unavailable', url, title: 'x'.repeat(512), capabilities: [] },
      { id: 'ordinary-neighbor', title: 'Neighbor title' }
    ])
    expect(JSON.parse(await readFile(registry, 'utf8'))).toEqual(saved)
  } finally { await host.stop() }
})

it('original browser continuity keeps adjacent targets discoverable for long live and saved addresses', async () => {
  const graph = savedGraph(2)
  const address = 'https://fixture.invalid/document?source=' + 'x'.repeat(9000)
  const cold = graph.resources['region:region-0'] as { url: string }
  cold.url = address
  const f = await fixture(graph)
  await f.manager.create('live', address, 'workspace', 'original')
  const server = new AgentMuxControlServer({ socketPath: join(f.directory, 'targets.sock'), coreClients: () => [], execute: f.execute })
  try {
    await server.start()
    const reply = await runDirectoryCli(server.path, 'workspace')
    expect(reply.exit, reply.stderr).toBe(0)
    const result = parseBrowserTargetsResult(objectCliReceipt(JSON.parse(reply.stdout)).result)
    expect(result.coverage).toBe('complete')
    for (const id of ['live', 'cold-0']) {
      expect(result.targets.find(row => row.id === id)).toMatchObject({ url: '', warning: expect.stringContaining('address') })
    }
    expect(result.targets.find(row => row.id === 'cold-1')?.url).toBe('https://fixture.invalid/cold-1')
    expect(f.views[0]!.webContents.getURL()).toBe(address)
    expect(cold.url).toBe(address)
  } finally { await server.stop() }
})

it('stops the exact operation through the compiled CLI while the Renderer is unreachable', async () => {
  const f = await fixture()
  const journal = new BrowserOperationJournal(new BrowserOperationFileStore(join(f.directory, 'operations.db')))
  const original = await journal.start({ id: 'shared-operation', browserId: 'shared-browser',
    operator: { id: 'person', name: 'Person' }, summary: 'Read', url: 'https://example.invalid/' })
  const external = vi.fn(async (id: string) => {
    if (id !== original.id) return null
    await journal.finish(id, 'stopped')
    return await journal.get(id)
  })
  const embedded = vi.spyOn(f.manager, 'stopOperationById')
  const { execute, rendererBridge } = mainReaders({ browsers: f.manager, externalBrowsers: { stopOperationById: external } })
  const server = new AgentMuxControlServer({ socketPath: join(f.directory, 'stop.sock'), coreClients: () => [], execute })
  await server.start()
  try {
    const stopped = await runBrowserCli(server.path, ['stop', '--operation-id', 'original-operation'])
    expect(stopped.exit, stopped.stderr).toBe(0)
    expect(objectCliReceipt(JSON.parse(stopped.stdout))).toMatchObject({ ok: true, result: { runOperation: null } })
    expect(external).toHaveBeenCalledExactlyOnceWith('original-operation')
    const shared = await runBrowserCli(server.path, ['stop', '--operation-id', original.id])
    expect(shared.exit, shared.stderr).toBe(0)
    expect(objectCliReceipt(JSON.parse(shared.stdout))).toMatchObject({ ok: true,
      result: { runOperation: { id: original.id, browserId: original.browserId, phase: 'stopped' } } })
    expect(external).toHaveBeenLastCalledWith(original.id)
    expect(embedded).toHaveBeenCalledExactlyOnceWith('original-operation')
    expect(rendererBridge).not.toHaveBeenCalled()
  } finally { await server.stop() }
})
