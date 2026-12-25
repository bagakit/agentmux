import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
import { afterEach, expect, it } from 'vitest'
import { createServer, type Server, type Socket } from 'node:net'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseDesktopClientObservation, parseDesktopClientObservationForInstall, type DesktopClientObservation } from '../src/shared/client-observation'

const repository = resolve(import.meta.dirname, '../../..')
const installerPath = process.env.AGENTMUX_UI_OBSERVATION_SOURCE ?? join(repository, 'apps/desktop/scripts/package-runtime-upgrade.mjs')
const installer = await import(pathToFileURL(installerPath).href)
const originalEndpoint = process.env.AGENTMUX_RPC_ENDPOINT
const roots: string[] = []
const servers: Server[] = []
const sockets = new Set<Socket>()

const observation: DesktopClientObservation = {
  schema: 'agentmux.desktop-client-observation.v1',
  main: { pid: 123, package: { schema: 'agentmux.package-identity.v1', sourceCommit: 'private-loaded-source',
    sourceTree: 'private-loaded-tree', appVersion: '1', platform: 'darwin', arch: 'arm64' },
    renderer: { kind: 'bundled', id: 'b'.repeat(64), identity: { shell: 'private-shell', ctxmux: 'private-native' } },
    storage: { userData: _hygiene_fixturePath("private-user-data"), sessionData: _hygiene_fixturePath("private-session-data"), directory: _hygiene_fixturePath("private-storage"),
      localStorage: 'present', detail: null }, runtimes: [] },
  workbench: { loading: false, startupProgress: { step: 'layout' }, startupAgentAvailability: null, activeWorkspaceId: 'workspace', mainSurface: 'workbench',
    focus: { executionSessionId: null, pmoSessionId: null },
    survey: { collectedZoneIds: ['saved-missing-zone', 'original-zone'], pageReferences: [],
      organization: { ungrouped: ['original-zone'], groups: [{ groupId: 'original-group', name: 'Retained group', collapsed: true, zoneIds: ['saved-missing-zone', 'closed-slot'] }] },
      selection: { zoneId: 'original-zone', selection: [{ tabId: 'tab', regionId: 'file' }], active: { tabId: 'tab', regionId: 'file' } } },
    desktop: {
      selection: { surface: 'space', mainSurface: 'workbench', focusView: null, space: { spaceId: 'space', zoneId: 'zone', workspaceId: 'workspace',
        tabId: 'tab', groupId: 'group', regionId: 'file', topicId: null }, goalId: null },
      presentation: { provenance: 'observed', state: 'main-visible', tabId: 'tab', regionId: 'file', blockers: [] },
      input: { provenance: 'observed', scope: 'none', ownerKind: null, tabId: null, regionId: null, sessionId: null,
        connected: false, visible: false, inert: false },
      floating: { provenance: 'observed', state: 'closed', topicId: null, tabId: null, regionId: null, sessionId: null, presentation: 'hidden' },
      overlays: { provenance: 'observed', settings: false, quickSwitcher: false }, focus: { executionSessionId: null, pmoSessionId: null, agent: null }
    },
    tabs: [{ id: 'tab', workspaceId: 'workspace', titleRegionId: 'file', layout: { root: { type: 'leaf', regionId: 'file' }, activeRegionId: 'file' },
      regions: [{ kind: 'file', regionId: 'file', workspaceId: 'workspace', path: _hygiene_fixturePath("private-file") }] }],
    layouts: { workspace: { root: { type: 'leaf', groupId: 'group' }, activeGroupId: 'group',
      groups: [{ id: 'group', activeTabId: 'tab', tabOrder: ['tab'], recentTabIds: ['tab'] }] } }
  }
}

afterEach(async () => {
  if (originalEndpoint === undefined) delete process.env.AGENTMUX_RPC_ENDPOINT
  else process.env.AGENTMUX_RPC_ENDPOINT = originalEndpoint
  for (const socket of sockets) socket.destroy()
  await Promise.all(servers.splice(0).map(server => new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()))))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function fixture(mode: 'success' | 'rpc-error' | 'invalid-observation', startupDetail?: unknown, desktopDetail?: unknown, readerDelayMs = 0,
  observationPayload: (value: DesktopClientObservation) => unknown = value => value, sdk: 'current' | 'legacy' = 'current') {
  const root = await mkdtemp(_hygiene_fixturePath("tmp/amx-ui-reader-")); roots.push(root)
  const endpoint = join(root, 'rpc.sock'), disposed = join(root, 'disposed.txt')
  const core = join(root, 'current.app/Contents/Resources/app/node_modules/@agentmux/core')
  await mkdir(join(core, 'dist'), { recursive: true })
  await writeFile(join(core, 'package.json'), JSON.stringify({ type: 'module' }))
  // Both versions use the real compiled transport. A legacy package has no
  // local parser for opting in to Browser recovery evidence.
  const entry = JSON.stringify(pathToFileURL(join(repository, 'packages/core/dist/index.js')).href)
  await writeFile(join(core, 'dist/index.js'), `
import { connectAgentMuxRpc as connect } from ${entry};
${sdk === 'current' ? 'export { parseAgentMuxControlRequest, AGENTMUX_CONTROL_SCHEMA_VERSION } from ' + entry + ';' : ''}
import { appendFile } from 'node:fs/promises';
export async function connectAgentMuxRpc(...args) {
  await new Promise(resolve => setTimeout(resolve, ${readerDelayMs}));
  const client = await connect(...args);
  return { call: (...args) => client.call(...args), dispose: async () => {
    await client.dispose(); await appendFile(${JSON.stringify(disposed)}, 'disposed\\n');
  } };
}`)
  const requests: Record<string, unknown>[] = []
  let connections = 0, closed = 0
  const server = createServer(socket => {
    sockets.add(socket); connections++
    socket.on('close', () => { sockets.delete(socket); closed++ })
    let buffer = ''
    socket.on('data', bytes => {
      buffer += String(bytes)
      const end = buffer.indexOf('\n')
      if (end < 0) return
      const request = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1)
      requests.push(request)
      const current = structuredClone(observation)
      if (startupDetail !== undefined) Object.assign(current.workbench, { startupAgentAvailability: startupDetail })
      if (desktopDetail !== undefined) Object.assign(current.workbench, { desktop: desktopDetail })
      const body = mode === 'rpc-error' ? { error: { code: -32000, message: 'Private observation unavailable' } }
        : { result: { observation: mode === 'invalid-observation' ? { ...current, main: { ...current.main, pid: 0 } } : observationPayload(current) } }
      // Keep the server side open: the bounded reader must close its own connection.
      socket.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...body }) + '\n')
    })
  })
  servers.push(server)
  await new Promise<void>((done, reject) => { server.once('error', reject); server.listen(endpoint, done) })
  process.env.AGENTMUX_RPC_ENDPOINT = `unix:${endpoint}`
  return { app: join(root, 'current.app'), requests, disposed, counts: () => ({ connections, closed, open: sockets.size }) }
}

it('reads the current loaded identity and nonempty workbench through the actual public Unix JSON-RPC helper', async () => {
  const f = await fixture('success')
  const read = await installer.observeUiClient(f.app).then((value: unknown) => ({ ok: true, value }), (error: Error) => ({ ok: false, error: error.message }))
  expect(read, 'error' in read ? read.error : undefined).toEqual({ ok: true, value: observation })
  expect(f.requests).toEqual([{ jsonrpc: '2.0', id: expect.any(String), method: 'app.inspect', params: {} }])
  expect(await readFile(f.disposed, 'utf8')).toBe('disposed\n')
  expect(f.counts()).toEqual({ connections: 1, closed: 1, open: 0 })
})

it.each(['current', 'legacy'] as const)('the inspector child negotiates Browser restore evidence in one %s SDK request', async sdk => {
  const expected = structuredClone(observation)
  expected.workbench.tabs[0]!.regions = [{ kind: 'browser', browserId: 'original', regionId: 'file', workspaceId: 'workspace',
    profileId: 'profile', mode: 'normal', url: 'https://example.invalid/restored', title: '', navigationId: 'nav', error: null, loading: false }]
  if (sdk === 'current') expected.main.browserRestoreDigests = { original: null }
  const f = await fixture('success', undefined, undefined, 0, () => expected, sdk)
  const read = await installer.observeUiClient(f.app, { browserRestore: true })
  expect(f.requests, 'Expected the exact browserRestore selection for this SDK, received ' +
    JSON.stringify(f.requests.map(request => request.params))).toEqual([{ jsonrpc: '2.0', id: expect.any(String),
    method: 'app.inspect', params: sdk === 'current' ? { browserRestore: true } : {} }])
  expect(read).toEqual(expected)
  expect(await readFile(f.disposed, 'utf8')).toBe('disposed\n')
  expect(f.counts()).toEqual({ connections: 1, closed: 1, open: 0 })
})

it('returns a complete large workbench through one public inspection and releases the reader', async () => {
  const large = structuredClone(observation)
  const group = large.workbench.layouts.workspace!.groups[0]!
  const query = 'q'.repeat(1750)
  for (let i = 0; i < 550; i++) {
    const id = `page-${i}`, regionId = `region-${i}`
    group.tabOrder.push(id)
    large.workbench.tabs.push({ id, workspaceId: 'workspace', titleRegionId: regionId,
      layout: { root: { type: 'leaf', regionId }, activeRegionId: regionId },
      regions: [{ kind: 'browser', regionId, workspaceId: 'workspace', browserId: id,
        url: `https://example.test/${i}?${query}`, title: id, profileId: null, navigationId: id, error: null, loading: false }] })
  }
  expect(Buffer.byteLength(JSON.stringify(large))).toBeGreaterThan(1024 * 1024)
  const f = await fixture('success', undefined, undefined, 0, () => large)
  expect(await installer.observeUiClient(f.app)).toEqual(large)
  expect(f.requests).toHaveLength(1)
  expect(await readFile(f.disposed, 'utf8')).toBe('disposed\n')
  expect(f.counts()).toEqual({ connections: 1, closed: 1, open: 0 })
})

function withoutPageReferences(value: DesktopClientObservation) {
  const { pageReferences: _pageReferences, ...survey } = value.workbench.survey!
  return { ...value, workbench: { ...value.workbench, survey } }
}

it('[install-page-reference-coverage] the actual inspector child retains absent page references and all observed Survey facts', async () => {
  const legacy = withoutPageReferences(observation), original = JSON.stringify(legacy)
  expect(() => parseDesktopClientObservation(legacy), 'The current public producer remains strict').toThrow()
  const f = await fixture('success', undefined, undefined, 0, withoutPageReferences)
  expect(await installer.observeUiClient(f.app)).toEqual(legacy)
  const parsed = parseDesktopClientObservationForInstall(legacy)
  expect(parsed).toEqual(legacy)
  expect(parsed.workbench.survey).not.toHaveProperty('pageReferences')
  expect(JSON.stringify(legacy), 'No empty value is manufactured in the original observation').toBe(original)
  expect(f.requests).toEqual([{ jsonrpc: '2.0', id: expect.any(String), method: 'app.inspect', params: {} }])
  expect(await readFile(f.disposed, 'utf8')).toBe('disposed\n')
  expect(f.counts()).toEqual({ connections: 1, closed: 1, open: 0 })
})

it.each([{ references: [] }, { references: [{ regionId: 'original-region', browserId: 'original-browser' }] }])(
  '[install-page-reference-coverage] both codecs retain provided page references exactly: %j', async ({ references }) => {
    const current = { ...observation, workbench: { ...observation.workbench,
      survey: { ...observation.workbench.survey!, pageReferences: references } } }
    expect(parseDesktopClientObservation(current)).toEqual(current)
    const f = await fixture('success', undefined, undefined, 0, () => current)
    expect(await installer.observeUiClient(f.app)).toEqual(current)
    expect(f.counts()).toEqual({ connections: 1, closed: 1, open: 0 })
  })

it.each([null, 'unknown', [{ regionId: 'original-region' }], [{ regionId: '', browserId: 'original-browser' }],
  [{ regionId: 'original-region', browserId: 'original-browser', extra: true }]].map(references => ({ references }))) (
  '[install-page-reference-coverage] the actual inspector child rejects malformed provided page references: %j', async ({ references }) => {
    const change = (value: DesktopClientObservation) => ({ ...value, workbench: { ...value.workbench,
      survey: { ...value.workbench.survey!, pageReferences: references } } })
    const malformed = change(observation), original = JSON.stringify(malformed)
    expect(() => parseDesktopClientObservation(malformed)).toThrow()
    expect(() => parseDesktopClientObservationForInstall(malformed)).toThrow()
    const f = await fixture('success', undefined, undefined, 0, change)
    await expect(installer.observeUiClient(f.app)).rejects.toThrow('pageReferences')
    expect(JSON.stringify(malformed)).toBe(original)
    expect(f.requests).toHaveLength(1)
    expect(await readFile(f.disposed, 'utf8')).toBe('disposed\n')
    expect(f.counts()).toEqual({ connections: 1, closed: 1, open: 0 })
  })

it('[ui-reader-budget] the default inspector child can finish a legitimate read after ten seconds and releases its original RPC client', async () => {
  // Delay only the fixture App's SDK entry before its real public connection.
  // This crosses the old whole-child timer without depending on an RPC timeout.
  const f = await fixture('success', undefined, undefined, 10_250)
  const read = await installer.observeUiClient(f.app).then((value: unknown) => ({ ok: true, value }), (error: Error & { killed?: boolean; signal?: string }) => ({
    ok: false, error: error.message, killed: error.killed, signal: error.signal
  }))
  expect(read, 'The original UI reader must survive the removed ten-second wrapper limit: ' + JSON.stringify({
    killed: 'killed' in read ? read.killed : null, signal: 'signal' in read ? read.signal : null
  })).toEqual({ ok: true, value: observation })
  expect(f.requests).toEqual([{ jsonrpc: '2.0', id: expect.any(String), method: 'app.inspect', params: {} }])
  expect(await readFile(f.disposed, 'utf8')).toBe('disposed\n')
  expect(f.counts()).toEqual({ connections: 1, closed: 1, open: 0 })
}, 25_000)

it.each([
  { hostId: 'local', current: 0, total: null, pending: true, waiting: true },
  { phase: 'unconfirmed', detail: { unavailable: ['executor-observation'] } }
])('the actual inspector child preserves auxiliary startup detail without refusing required facts: %j', async detail => {
  const f = await fixture('success', detail)
  const read = await installer.observeUiClient(f.app).then((value: unknown) => ({ ok: true, value }), (error: Error) => ({ ok: false, error: error.message }))
  expect(read.ok, 'Auxiliary startup detail must not block the actual inspector child').toBe(true)
  expect(read).toEqual({ ok: true, value: { ...observation, workbench: { ...observation.workbench, startupAgentAvailability: detail } } })
  expect(f.requests).toEqual([{ jsonrpc: '2.0', id: expect.any(String), method: 'app.inspect', params: {} }])
  expect(await readFile(f.disposed, 'utf8')).toBe('disposed\n')
  expect(f.counts()).toEqual({ connections: 1, closed: 1, open: 0 })
})

it('the actual inspector child still refuses invalid required identity beside unknown auxiliary detail', async () => {
  const f = await fixture('invalid-observation', { phase: 'unconfirmed' })
  const read = await installer.observeUiClient(f.app).then(() => ({ ok: true }), (error: Error) => ({ ok: false, error: error.message }))
  expect(read).toMatchObject({ ok: false, error: expect.stringContaining('pid') })
  expect(f.requests).toHaveLength(1)
  expect(await readFile(f.disposed, 'utf8')).toBe('disposed\n')
  expect(f.counts()).toEqual({ connections: 1, closed: 1, open: 0 })
})

const legacyDesktop = (() => {
  const { focusView: _focusView, ...selection } = observation.workbench.desktop.selection
  return { ...structuredClone(observation.workbench.desktop), selection: { ...selection, spaceView: null } }
})()
it.each([legacyDesktop, { provenance: 'unavailable', detail: ['selection', { input: 'unknown' }] }])(
  'the actual inspector child retains auxiliary desktop observations without granting installation authority: %j', async desktop => {
    const f = await fixture('success', undefined, desktop)
    const read = await installer.observeUiClient(f.app).then((value: unknown) => ({ ok: true, value }), (error: Error) => ({ ok: false, error: error.message }))
    expect(read).toEqual({ ok: true, value: { ...observation, workbench: { ...observation.workbench, desktop } } })
    expect(() => parseDesktopClientObservation({ ...observation, workbench: { ...observation.workbench, desktop } }), 'The current public producer stays strict').toThrow()
    expect(f.requests).toEqual([{ jsonrpc: '2.0', id: expect.any(String), method: 'app.inspect', params: {} }])
    expect(await readFile(f.disposed, 'utf8')).toBe('disposed\n')
    expect(f.counts()).toEqual({ connections: 1, closed: 1, open: 0 })
  })

it('the actual inspector child refuses invalid required identity beside opaque desktop observation', async () => {
  const f = await fixture('invalid-observation', undefined, { provenance: 'unknown' })
  const read = await installer.observeUiClient(f.app).then(() => ({ ok: true }), (error: Error) => ({ ok: false, error: error.message }))
  expect(read).toMatchObject({ ok: false, error: expect.stringContaining('pid') })
  expect(f.requests).toHaveLength(1)
  expect(await readFile(f.disposed, 'utf8')).toBe('disposed\n')
  expect(f.counts()).toEqual({ connections: 1, closed: 1, open: 0 })
})

it.each(['rpc-error', 'invalid-observation'] as const)('preserves %s and releases the observation connection without a lifecycle request', async mode => {
  const f = await fixture(mode)
  const read = await installer.observeUiClient(f.app).then((value: unknown) => ({ ok: true, value }), (error: Error) => ({ ok: false, error: error.message }))
  expect(read).toMatchObject({ ok: false, error: expect.stringContaining(mode === 'rpc-error' ? 'Private observation unavailable' : 'pid') })
  expect(f.requests).toEqual([{ jsonrpc: '2.0', id: expect.any(String), method: 'app.inspect', params: {} }])
  expect(await readFile(f.disposed, 'utf8')).toBe('disposed\n')
  expect(f.counts()).toEqual({ connections: 1, closed: 1, open: 0 })
})
