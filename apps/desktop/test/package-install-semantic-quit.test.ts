const { fixturePath: _reshape_fixturePath } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
const { fixturePath: _hygiene_fixturePath, fixturePsBirth: _hygiene_fixturePsBirth, fixtureTime: _hygiene_fixtureTime } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { AgentMuxCreationAuthority, AgentMuxFileAgentSessionStore, inspectUpgradeAuthority } from '@agentmux/core'
import { renameSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { access, appendFile, cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'

type Row = { uid: number; pid: number; ppid: number; birth: string; command: string }
type Scope = {
  root: string; home: string; app: string; candidate: string; store: string
  stage?: string
  gui: Row | null; host: Row | null; worker: Row | null
  nativeChild?: boolean; run?: Row
  hostMode: string; workerMode?: string; retainNamespaceWorker?: boolean; publicPid: number; publicStore: string
  omitSystemAncestor?: boolean
  events: string[]; signals: [number, string][]; cutover: boolean
  beforeQuit?: () => Promise<void>
  prepareReaders?: (current: string, next: string) => Promise<unknown>
  quitCheckpointFails?: boolean
  appLaunchOffsets?: (number | null)[]
  afterGuiQuit?: () => void
  beforeSemanticStop?: () => void
  completeActivation?: boolean
  afterLaunch?: () => void
  afterHostStop?: () => void
  loginProfile?: string
}
const boundary = vi.hoisted(() => ({ scope: undefined as Scope | undefined }))
const roots: string[] = []

// Control OS, UI/SDK and unrelated reader observations. The full
// installer, default quit, process classifier and semantic fences are real.
// No operation can escape the private filesystem/OS snapshot below.
vi.mock('../scripts/package-toolkit-readers.mjs', () => ({
  prepareToolkitReaders: (current: string, next: string) =>
    boundary.scope?.prepareReaders?.(current, next) ?? { report: { candidate: 'ready' }, confirmInstalled: async () => {} }
}))
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const execute = async (command: string, args: string[]) => {
    const f = boundary.scope
    if (!f) throw new Error('No owned installer OS scope')
    const system: Row = { uid: process.getuid!(), pid: 1, ppid: 0, birth: _hygiene_fixturePsBirth(24019200000), command: '/sbin/launchd' }
    const daemon: Row = { ...system, pid: 999, ppid: f.nativeChild && f.host ? f.host.pid : 1, command: `${f.app}/Contents/Resources/app/vendor/ctxmuxd --socket ${f.root}/native.sock` }
    const rows = [f.omitSystemAncestor ? null : system, f.gui, f.host, f.worker, f.run ?? null, daemon].filter((row): row is Row => row !== null)
    if (command === process.execPath && args[1] === '--bootstrap') {
      expect(args[0]).toMatch(/package-semantic-host\.mjs$/)
      if (f.events.includes('normal-gui-quit')) {
        f.beforeSemanticStop?.(); f.beforeSemanticStop = undefined
      }
      f.events.push('public-owner')
      return { stdout: JSON.stringify({ hostProcessId: f.publicPid, storePath: f.publicStore,
        socketPath: join(f.root, 'native.sock'), owner: { runtimeId: 'original-runtime',
          ownerInstanceId: f.publicPid === 311 ? 'candidate-owner' : 'original-owner' } }), stderr: '' }
    }
    if (command === process.execPath && args[1] === '--node-modes') {
      expect(args[0]).toMatch(/package-native-observation\.mjs$/)
      const requested = args.slice(2).map(Number)
      return { stdout: JSON.stringify(rows.filter(row => requested.includes(row.pid)).map(row => ({
        uid: row.uid, pid: row.pid, ppid: row.ppid, birth: row.birth,
        mode: row.pid === f.gui?.pid ? 'gui' : row.pid === f.host?.pid ? f.hostMode : f.workerMode ?? 'node',
        executable: `${f.app}/Contents/MacOS/AgentMux`
      }))), stderr: '' }
    }
    if (command === '/bin/ps') {
      const requested = args[0] === '-p' ? args[1]!.split(',').map(Number) : null
      const selected = requested ? rows.filter(row => requested.includes(row.pid)) : rows
      if (!selected.length) throw Object.assign(new Error('Owned process exited'), { code: 1, stdout: '', stderr: '' })
      return { stdout: selected.map(row => `${row.uid} ${row.pid} ${row.ppid} ${row.birth} ${row.command}`).join('\n') + '\n', stderr: '' }
    }
    if (command === '/bin/launchctl') {
      if (args[0] === 'getenv') {
        expect(['AGENTMUX_RUNTIME_DIRECTORY', 'AGENTMUX_STATE_DIRECTORY', 'AGENTMUX_DESKTOP_USER_DATA', 'HOME']).toContain(args[1])
        if (args[1] === 'AGENTMUX_DESKTOP_USER_DATA') return { stdout: f.loginProfile ?? '', stderr: '' }
        return { stdout: '', stderr: '' }
      }
      const responses: Record<string, string> = {
        managername: 'Aqua', manageruid: String(process.getuid!()), list: 'PID\tStatus\tLabel\n-\t0\tprivate.unrelated-service'
      }
      expect(args).toHaveLength(1)
      expect(responses).toHaveProperty(args[0]!)
      return { stdout: responses[args[0]!], stderr: '' }
    }
    if (command === '/usr/sbin/lsof' && f.completeActivation && f.host?.pid === 311) {
      expect(args).toContain('311')
      const file = join(f.app, 'Contents/MacOS/AgentMux'), stat = await lstat(file, { bigint: true })
      return { stdout: `ftxt\nD0x${stat.dev.toString(16)}\ni${stat.ino}\nn${file}\n`, stderr: '' }
    }
    throw new Error(`Unowned OS read refused: ${command}`)
  }
  const execFile = Object.assign(() => { throw new Error('Only the product promisified OS boundary is admitted') }, {
    [Symbol.for('nodejs.util.promisify.custom')]: execute
  })
  return { ...actual, execFile, spawn: (command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() })
    queueMicrotask(async () => {
      try {
        const f = boundary.scope
        if (!f) throw new Error('No owned installer copy scope')
        let output = ''
        if (command === 'ditto' || command === 'cp') {
          if (command === 'cp') args = args.slice(1)
          expect(args[0]).toBe(command === 'cp' ? f.candidate + '/.' : f.candidate)
          expect(dirname(args[1]!)).toBe(join(f.home, 'Applications'))
          expect(args[1]!.slice(dirname(args[1]!).length + 1)).toMatch(/^\.AgentMux\.install-\d+-[a-f0-9-]{36}\.app$/)
          f.stage = args[1]
          await cp(args[0]!, args[1]!, { recursive: true })
        } else if (command === 'codesign') {
          expect(args).toContain(f.stage)
        } else if (command === 'plutil') output = 'dev.agentmux.desktop\n'
        else if (command === '/usr/bin/osascript') {
          expect(args.slice(0, 3)).toEqual(['-l', 'JavaScript', '-e'])
          const gui = f.gui!
          const applicationUrl = (path: string) => ({ isNil: () => false, URLByResolvingSymlinksInPath: { path } })
          const lookup = (pid: number) => {
            expect(pid).toBe(gui.pid)
            const offset = f.appLaunchOffsets?.shift()
            return {
              isNil: () => false, terminated: false, processIdentifier: gui.pid, bundleIdentifier: 'dev.agentmux.desktop',
              bundleURL: applicationUrl(f.app), executableURL: applicationUrl(gui.command),
              launchDate: { isNil: () => offset === null, timeIntervalSince1970: Date.parse(gui.birth) / 1000 + (offset ?? 0) },
              get terminate() {
                f.events.push('normal-gui-quit')
                if (f.quitCheckpointFails) return true
                f.gui = null
                if (f.host) f.host.ppid = 1
                if (f.worker?.ppid === 201) f.worker.ppid = 1
                f.afterGuiQuit?.()
                return true
              }
            }
          }
          const evaluate = new Function('$', 'ObjC', 'argv', args[3] + '\nreturn run(argv)')
          output = evaluate({ NSRunningApplication: { runningApplicationWithProcessIdentifier: lookup } },
            { import: () => {}, unwrap: (value: string) => value }, [args[4]])
        } else if (command === '/usr/bin/open' && f.completeActivation) {
          expect(args).toEqual(['-a', f.app, '--args', '--agentmux-install-activation'])
          const executable = join(f.app, 'Contents/MacOS/AgentMux'), uid = process.getuid!(), birth = _hygiene_fixturePsBirth(24024800000)
          f.gui = { uid, pid: 301, ppid: 1, birth, command: executable }
          f.host = { uid, pid: 311, ppid: 301, birth, command: `${executable} ${f.app}/Contents/Resources/app/out/main/agentmux-host.js --store ${f.store}` }
          f.publicPid = 311; f.events.push('candidate-launched'); f.afterLaunch?.()
        } else throw new Error(`Unowned installer command refused: ${command}`)
        child.stdout.end(output); child.stderr.end(); child.emit('exit', 0, null)
      } catch (error) { child.emit('error', error) }
    })
    return child
  } }
})

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, rename: async (from: string, to: string) => {
    const f = boundary.scope
    if (f && from === f.app && to.startsWith(join(f.home, '.Trash/AgentMux-'))) {
      f.cutover = true; f.events.push('cutover')
      if (f.completeActivation) return await actual.rename(from, to)
      throw new Error('OWNED_CUTOVER_BOUNDARY')
    }
    if (f?.completeActivation && from === f.stage && to === f.app) return await actual.rename(from, to)
    if (dirname(from) === dirname(to) && roots.some(root => dirname(to) === join(root, 'peer') ||
      dirname(to).startsWith(join(root, 'home', 'Library') + '/'))) return actual.rename(from, to)
    throw new Error('Unowned directory cutover refused')
  } }
})

// Load the actual service and control modules once outside the timed installer calls.
const platformService = await vi.importActual<typeof import('../../host/dist/macos-service.js')>('../../host/dist/macos-service.js')
const runtimeUpgrade = await vi.importActual<typeof import('../scripts/package-runtime-upgrade.mjs')>('../scripts/package-runtime-upgrade.mjs')
const { stopSemanticHostForInstall, semanticHostProcessIds } = await import('../scripts/package-semantic-host.mjs')

// The outgoing Host is foreground; a successfully activated candidate has its
// original platform service. Only that external service observation is controlled.
vi.mock('../../host/dist/macos-service.js', () => ({
  ...platformService,
  macosHostServiceRegistration: async () => boundary.scope?.host?.pid === 311 ? { pid: 311 } : null,
  macosHostServicePid: async () => {
    expect(boundary.scope?.host?.pid).toBe(311)
    return 311
  },
  inspectMacosHostService: async (service: { executable: string; storePath: string }) => {
    const f = boundary.scope!
    expect(f.host?.pid).toBe(311)
    expect(service.executable).toBe(join(f.app, 'Contents/MacOS/AgentMux'))
    expect(service.storePath).toBe(f.store)
    return { owner: { processId: 311, runtimeId: 'original-runtime', ownerInstanceId: 'candidate-owner' },
      storePath: f.store, process: { ...f.host! } }
  }
}))

vi.mock('../scripts/package-runtime-upgrade.mjs', () => {
  return { ...runtimeUpgrade,
    observeUiClient: async () => {
      const f = boundary.scope!
      return { main: { pid: f.gui?.pid, package: JSON.parse(await readFile(join(f.app, 'Contents/Resources/app/package-identity.json'), 'utf8')),
        renderer: { identity: { shell: 'original-shell', ctxmux: 'original-native' } } }, workbench: { loading: false, tabs: [],
          survey: { pageReferences: [], collectedZoneIds: ['original-survey-zone'], organization: { ungrouped: ['original-survey-zone'], groups: [] }, selection: null } } }
    },
    requireOutgoingWorkbenchStorage: () => {},
    inspectInstalledRuntimeImage: async () => ({ status: 'current' }),
    prepareUiRuntime: async () => { await boundary.scope?.beforeQuit?.(); return { privateObservation: true } },
    confirmUiRuntime: async () => {}, closeRuntimeUpgrade: async () => {},
    confirmUiTerminalRebindings: async () => [],
    assertUiRuntimeObservation: (before: unknown) => { expect(before).toBeTruthy() }
  }
})

afterEach(async () => {
  const scope = boundary.scope
  vi.restoreAllMocks(); boundary.scope = undefined
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
    expect(await access(root).then(() => false, (error: NodeJS.ErrnoException) => error.code === 'ENOENT'), 'The private installer filesystem must be removed').toBe(true)
    if (process.env.PACKAGE_INSTALL_QUIT_SCOPE_RECEIPT) await appendFile(process.env.PACKAGE_INSTALL_QUIT_SCOPE_RECEIPT,
      JSON.stringify({ caseName: expect.getState().currentTestName, root, removed: true, noLiveProcessCreated: true,
        events: scope?.events, signals: scope?.signals, cutover: scope?.cutover }) + '\n', { mode: 0o600 })
  }
})

async function fixture({ host = true, worker = false, sameSource = false } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'agentmux-semantic-gui-quit-'))); roots.push(root)
  const home = join(root, 'home'), app = join(home, 'Applications/AgentMux.app'), candidate = join(root, 'candidate.app')
  const profile = join(home, 'Library', 'Application Support', 'dev.agentmux.desktop')
  const store = join(profile, 'agent-sessions.json'), uid = process.getuid!()
  const authority = new AgentMuxCreationAuthority({ stateDirectory: profile, runtimeId: 'original-runtime' })
  const signer = await authority.identity()
  await new AgentMuxFileAgentSessionStore(store).initializeRuntimeAddress(async () => ({
    runtimeId: signer.runtimeId, signerPublicKey: signer.publicKey
  }))
  const birth = _hygiene_fixturePsBirth(24022800000), executable = `${app}/Contents/MacOS/AgentMux`
  const f: Scope = { root, home, app, candidate, store,
    gui: { uid, pid: 201, ppid: 1, birth, command: executable },
    host: host ? { uid, pid: 211, ppid: 201, birth, command: `${executable} ${app}/Contents/Resources/app/out/main/agentmux-host.js --store ${store}` } : null,
    worker: worker ? { uid, pid: 212, ppid: 201, birth, command: `${executable} ${app}/Contents/Resources/app/out/main/file-worker.js` } : null,
    publicPid: 211, publicStore: store, hostMode: 'node', events: [], signals: [], cutover: false }
  for (const [directory, sourceCommit] of [[app, 'a'.repeat(40)], [candidate, (sameSource ? 'a' : 'b').repeat(40)]]) {
    const files = {
      'Contents/MacOS/AgentMux': 'Private executable identity, never executed',
      'Contents/Info.plist': 'Private plist, OS parse boundary controlled',
      'Contents/_CodeSignature/CodeResources': 'Private signature fixture',
      'Contents/Resources/app/node_modules/@agentmux/core/dist/runtime-paths.js': 'export const defaultAgentMuxControlSocketPath = () => "/private/control.sock"',
      'Contents/Resources/app/package-identity.json': JSON.stringify({ schema: 'agentmux.package-identity.v1', sourceCommit,
        sourceTree: 'c'.repeat(40), appVersion: '0.1.0', platform: process.platform, arch: process.arch }),
      'Contents/Resources/app/out/renderer/release.json': JSON.stringify({ identity: { shell: 'original-shell', ctxmux: 'original-native' } }),
      [`Contents/Resources/app/node_modules/@agentmux/core/vendor/ctxmux/${process.platform}-${process.arch}/manifest.json`]: 'Identical private host artifact'
    }
    for (const [relative, bytes] of Object.entries(files)) {
      const target = join(directory!, relative); await mkdir(dirname(target), { recursive: true }); await writeFile(target, bytes)
    }
  }
  boundary.scope = f
  expect(await realpath(app), 'The private OS snapshot must use the actual canonical application path').toBe(app)
  // Advance only this test's installation deadline. There is no live process,
  // no caller write timeout and no production clock change.
  let time = _hygiene_fixtureTime(24024400000)
  vi.spyOn(Date, 'now').mockImplementation(() => time += 10_000)
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    expect(pid, 'Only the original semantic owner may receive a shutdown signal').toBe(211)
    expect(signal).toBe('SIGTERM'); expect(f.gui).toBeNull(); expect(f.host?.ppid).toBe(1)
    f.signals.push([pid, String(signal)]); f.events.push('semantic-host-shutdown'); f.host = null; f.afterHostStop?.()
    if (f.worker?.ppid === 211 && !f.retainNamespaceWorker) f.worker = null
    return true
  })
  return f
}
type Maintenance = (owner: { hostProcessId: number; storePath: string; runtimeId: string; ownerInstanceId: string;
  originalSource: string; candidateSource: string }) => Promise<{ safeToOpen: boolean } | void>
async function install(f: Scope, intent = 'full', maintainStoppedHost?: Maintenance) {
  const { installApplication } = await import('../scripts/package-macos.mjs')
  // Deliberately omit quit and launch overrides: this is the default production IO.
  return await installApplication(f.candidate, { intent, homeDirectory: f.home, maintainStoppedHost }).then(
    result => ({ error: null, native: result.native, result }), (error: unknown) => ({
      error: error instanceof Error ? error.message : String(error),
      ownership: (error as { transaction?: { ui?: { ownership?: unknown } } }).transaction?.ui?.ownership,
      transaction: (error as { transaction?: unknown }).transaction,
      native: (error as { transaction?: { native?: { status: string } } }).transaction?.native }))
}

it('reports a stopped background Host without replacing the App after authorization loss', async () => {
  const f = await fixture()
  f.gui = null
  f.host!.ppid = 1
  const file = join(dirname(f.store), 'agent-creation-identity.json')
  f.afterHostStop = () => {
    renameSync(file, file + '.held')
    renameSync(file + '.original', file + '.original.held')
  }
  const outcome = await install(f, 'ui-only')
  expect(outcome.transaction).toMatchObject({ ui: { status: 'unknown', failure: { stage: 'confirm-stopped-host-authority' },
    reason: expect.stringContaining('background Host stopped') } })
  expect(f.signals).toEqual([[211, 'SIGTERM']])
  expect(f.cutover).toBe(false)
})

it('rejects a relative login profile before touching the original Host', async () => {
  const f = await fixture()
  f.loginProfile = 'relative'
  const outcome = await install(f, 'ui-only')
  expect(outcome.error).toContain('directory must be absolute')
  expect(f.signals).toEqual([])
  expect(f.cutover).toBe(false)
})

it.each([true, false])('rechecks the original profile even when the old bundle is absent (custom: %s)', async custom => {
  const f = await fixture({ host: false })
  f.gui = null
  await rm(f.app, { recursive: true })
  const file = join(dirname(f.store), 'agent-creation-identity.json')
  await writeFile(file, 'unreadable')
  if (custom) {
    f.loginProfile = join(f.root, 'login-profile')
    renameSync(dirname(f.store), f.loginProfile)
  }
  const outcome = await install(f, 'ui-only')
  expect(outcome.error).toContain('authorization is unconfirmed')
  expect(f.events).not.toContain('candidate-launched')
})

it.each(['full', 'ui-only'])('keeps a late Host and stops a %s cutover when its original grant changes', async intent => {
  const f = await fixture()
  const original = f.host!
  f.host = null
  const directory = dirname(f.store)
  const target = new AgentMuxCreationAuthority({ stateDirectory: directory, runtimeId: 'original-runtime' })
  const source = await new AgentMuxCreationAuthority({ stateDirectory: join(f.root, 'peer'), runtimeId: 'peer' }).identity()
  await target.trust({ sourceRuntimeId: source.runtimeId, publicKey: source.publicKey,
    targetRuntimeId: target.runtimeId, targetKeyFingerprint: (await target.identity()).fingerprint }, { kind: 'user', id: 'test' })
  f.afterGuiQuit = () => {
    f.host = { ...original, ppid: 1 }
    renameSync(join(directory, 'agent-creation-trusted-sources'), join(f.root, 'retained'))
  }
  const outcome = await install(f, intent)
  expect(outcome.error).toContain('authorization changed (creation)')
  expect(f.cutover).toBe(false)
  expect(f.signals).toEqual([])
})

it.each([true, false])('cannot certify an activation that lost message trust (original Host present: %s)', async host => {
  const f = await fixture({ host })
  f.completeActivation = true
  const directory = dirname(f.store)
  const target = new AgentMuxCreationAuthority({ stateDirectory: directory, runtimeId: 'original-runtime' })
  const source = await new AgentMuxCreationAuthority({ stateDirectory: join(f.root, 'peer'), runtimeId: 'peer' }).identity()
  await target.trustMessageSource({ sourceRuntimeId: source.runtimeId, publicKey: source.publicKey,
    targetRuntimeId: target.runtimeId, targetKeyFingerprint: (await target.identity()).fingerprint }, { kind: 'user', id: 'test' })
  f.afterLaunch = () => renameSync(join(directory, 'agent-message-trusted-sources'), join(f.root, 'retained'))
  const outcome = await install(f, 'ui-only')
  expect(f.events).toContain('candidate-launched')
  expect(outcome.error).toContain('authorization changed (messages)')
  expect(outcome.transaction).toMatchObject({ ui: { status: 'unknown', failure: { stage: 'confirm-semantic-host-reload' } } })
  expect(f.host?.pid).toBe(311)
  expect(await target.listTrustedMessageSources()).toEqual([])
})

it('keeps both owners live on reader refusal, then publishes the qualified stage before launch', async () => {
  const f = await fixture()
  const { prepareToolkitReaders } = await vi.importActual<typeof import('../scripts/package-toolkit-readers.mjs')>(
    '../scripts/package-toolkit-readers.mjs')
  f.prepareReaders = async (current, next) => {
    expect([current, next]).toEqual([f.app, f.stage])
    const readers = await prepareToolkitReaders(current, next)
    f.events.push('readers-ready')
    return {
      report: readers.report,
      async confirmInstalled(app: string) {
        expect(app).toBe(f.app)
        await readers.confirmInstalled(app)
        f.events.push('readers-published')
      }
    }
  }
  const refused = await install(f)
  expect(refused.error).toContain('public-rpc-client.js')
  expect(refused.transaction).toMatchObject({ ui: { status: 'not-started' }, native: { status: 'unchanged' } })
  expect([f.gui?.pid, f.host?.pid, f.cutover, f.signals]).toEqual([201, 211, false, []])

  f.completeActivation = true
  const client = pathToFileURL(join(import.meta.dirname, '../../../packages/core/dist/public-rpc-client.js'))
  await writeFile(join(f.candidate, 'Contents/Resources/app/node_modules/@agentmux/core/dist/public-rpc-client.js'),
    `export { connectAgentMuxRpc } from ${JSON.stringify(client.href)}`)
  const result = await install(f)
  expect(result.error).toBeNull()
  expect(f.events.filter(event => event !== 'public-owner')).toEqual([
    'readers-ready', 'normal-gui-quit', 'semantic-host-shutdown', 'cutover', 'readers-published', 'candidate-launched'
  ])
})

it.each(['mode-unconfirmed', 'ancestry-unconfirmed'] as const)(
  'the installer returns the exact semantic-stop ownership refusal (%s)', async gap => {
    const f = await fixture({ worker: true })
    f.worker!.ppid = 1
    const retainedHost = { ...f.host!, ppid: 1 }
    f.completeActivation = true
    f.beforeSemanticStop = () => {
      if (gap === 'mode-unconfirmed') f.workerMode = 'unknown'
      else f.worker!.ppid = 998
    }
    f.afterLaunch = () => { f.host = retainedHost; f.publicPid = retainedHost.pid }
    const outcome = await install(f, 'ui-only')
    if (process.env.SEMANTIC_STOP_FACTS) await appendFile(process.env.SEMANTIC_STOP_FACTS, JSON.stringify({
      gap, error: outcome.error, transaction: outcome.transaction, ownership: outcome.ownership,
      signals: f.signals, cutover: f.cutover, retainedHostPid: f.host?.pid
    }) + '\n', { mode: 0o600 })
    expect(outcome.error, 'The original guard must still refuse before stopping or replacing anything').toContain('Semantic Host namespace')
    expect(f.events).toContain('normal-gui-quit')
    expect(f.events).toContain('candidate-launched')
    expect(f.signals).toEqual([]); expect(f.cutover).toBe(false)
    expect(f.host).toEqual(retainedHost)
    expect(outcome.transaction).toMatchObject({ intent: 'ui-only', ui: { status: 'restored' }, native: { status: 'deferred' } })
    expect(outcome.ownership, 'The real transaction consumer must receive the same fresh stop observation').toMatchObject({
      schema: 'agentmux.semantic-host-stop-ownership-diagnostic.v1', stage: 'semantic-host-stop',
      preparedOwner: { runtimeId: 'original-runtime', ownerInstanceId: 'original-owner',
        process: { uid: process.getuid!(), pid: 211, ppid: 201, birth: retainedHost.birth } },
      freshOwner: { uid: process.getuid!(), pid: 211, ppid: 1, birth: retainedHost.birth },
      serving: [212], namespace: [211], blockerPids: [212],
      blockers: [{ affected: { identity: { uid: process.getuid!(), pid: 212, ppid: gap === 'mode-unconfirmed' ? 1 : 998 },
        mode: { status: gap === 'mode-unconfirmed' ? 'unknown' : 'bound' },
        admission: { classification: 'unknown', source: gap } },
      ancestry: { termination: gap === 'mode-unconfirmed' ? 'system-root' : 'missing-parent',
        missingPid: gap === 'mode-unconfirmed' ? null : 998 } }]
    })
    const serialized = JSON.stringify(outcome.ownership)
    expect(serialized).not.toContain('file-worker.js')
    expect(serialized).not.toContain('agentmux-host.js')
    expect(serialized).not.toContain('--store')
    expect(serialized).not.toContain('ELECTRON_RUN_AS_NODE')
  })

it('the default full installer completes GUI quit while only its fenced semantic owner survives', async () => {
  const f = await fixture(), outcome = await install(f)
  expect(outcome.error, 'Normal GUI quit must complete while its exact fenced semantic Host remains alive').toBe('OWNED_CUTOVER_BOUNDARY')
  expect(f.events.filter(event => event !== 'public-owner')).toEqual(['normal-gui-quit', 'semantic-host-shutdown', 'cutover'])
  expect(f.signals).toEqual([[211, 'SIGTERM']]); expect(f.cutover).toBe(true)
})

it('awaits opted-in maintenance only between the original Host exit and full cutover', async () => {
  const f = await fixture()
  f.completeActivation = true
  const result = await install(f, 'full', async owner => {
    expect(owner).toEqual({ hostProcessId: 211, storePath: f.store, runtimeId: 'original-runtime',
      ownerInstanceId: 'original-owner', originalSource: 'a'.repeat(40), candidateSource: 'b'.repeat(40) })
    expect([f.gui, f.host, f.cutover]).toEqual([null, null, false])
    await new Promise(resolve => setTimeout(resolve, 15))
    f.events.push('maintenance-complete')
    return { safeToOpen: true }
  })
  expect(result.error).toBeNull()
  expect(f.events.filter(event => event !== 'public-owner')).toEqual([
    'normal-gui-quit', 'semantic-host-shutdown', 'maintenance-complete', 'cutover', 'candidate-launched'
  ])
})

it.each(['authority', 'authority and error', 'login profile'])(
  'does not reactivate a changed %s after maintenance', async change => {
    const f = await fixture()
    f.completeActivation = true
    const file = join(dirname(f.store), 'agent-creation-identity.json')
    const result = await install(f, 'full', async () => {
      if (change === 'login profile') { f.loginProfile = join(f.home, 'other'); return }
      renameSync(file, file + '.held')
      renameSync(file + '.original', file + '.original.held')
      if (change === 'authority and error') throw new Error('Unconfirmed exchange')
    })
    expect(result.transaction).toMatchObject({ ui: { status: 'unknown', failure: { stage: 'recheck-maintenance-owner' } } })
    if (change === 'authority and error') expect(result.error).toContain('Unconfirmed exchange')
    expect([f.gui, f.host, f.cutover]).toEqual([null, null, false])
    expect(f.events).not.toContain('candidate-launched')
  })

it.each(['rejected', 'cancelled', 'timeout', 'no receipt'])(
  'does not reopen either application after %s maintenance', async outcome => {
    const f = await fixture()
    f.completeActivation = true
    const result = await install(f, 'full', async () => {
      if (outcome === 'rejected') throw new Error('Exchange unconfirmed')
      if (outcome === 'timeout') throw new DOMException('Writer still active', 'TimeoutError')
      if (outcome === 'cancelled') return { safeToOpen: false }
    })
    expect(result.transaction).toMatchObject({ ui: { status: 'unknown', failure: { stage: 'maintain-stopped-host' } } })
    if (outcome === 'rejected') expect(result.error).toBe('Exchange unconfirmed')
    expect([f.gui, f.host, f.cutover]).toEqual([null, null, false])
    expect(f.events).not.toContain('candidate-launched')
    expect(f.signals).toEqual([[211, 'SIGTERM']])
  })

it('skips maintenance if a replacement Host is already serving after shutdown', async () => {
  const f = await fixture(), host = f.host!
  f.afterHostStop = () => { f.host = { ...host, pid: 411, ppid: 1 } }
  const maintain = vi.fn(async () => {})
  const result = await install(f, 'full', maintain)
  expect(maintain).not.toHaveBeenCalled()
  expect(result.transaction).toMatchObject({ ui: { status: 'unknown', failure: { stage: 'recheck-maintenance-owner' } } })
  expect(f.host?.pid).toBe(411)
  expect(f.cutover).toBe(false)
})

it.each(['GUI', 'Host'])('retains a %s that starts during maintenance without relaunching or replacing it', async target => {
  const f = await fixture(), gui = f.gui!, host = f.host!
  f.completeActivation = true
  const result = await install(f, 'full', async () => {
    if (target === 'GUI') f.gui = { ...gui, pid: 401 }
    else f.host = { ...host, pid: 411, ppid: 1 }
  })
  expect(result.transaction).toMatchObject({ ui: { status: 'unknown', failure: { stage: 'recheck-maintenance-owner' } } })
  expect(f.events).not.toContain('candidate-launched')
  expect(f.signals).toEqual([[211, 'SIGTERM']])
  expect(f.cutover).toBe(false)
})

it.each(['ui-only', 'dormant', 'background-only'])('skips stopped Host maintenance with %s', async mode => {
  const f = await fixture({ host: mode !== 'dormant' })
  if (mode === 'background-only') { f.gui = null; f.host!.ppid = 1 }
  const maintain = vi.fn(async () => {})
  const result = await install(f, mode === 'ui-only' ? mode : 'full', maintain)
  expect(result.error).toBe('OWNED_CUTOVER_BOUNDARY')
  expect(maintain).not.toHaveBeenCalled()
})

it('keeps the original GUI and Core when the quit request was accepted but the save did not finish', async () => {
  const f = await fixture()
  f.quitCheckpointFails = true
  const outcome = await install(f)
  expect(outcome.error).toContain('has not exited gracefully')
  expect(outcome.transaction).toMatchObject({ ui: { failedStage: 'application-quit', quitRequest: { pid: 201, status: 'requested' } } })
  expect(f.gui?.pid).toBe(201)
  expect(f.signals).toEqual([])
  expect(f.cutover).toBe(false)
})

it('quits the original GUI when AppKit and the process table use different launch times', async () => {
  const f = await fixture()
  f.appLaunchOffsets = [-0.625, -0.625]
  const outcome = await install(f)
  expect(outcome.error).toBe('OWNED_CUTOVER_BOUNDARY')
  expect(f.events.filter(event => event !== 'public-owner')).toEqual(['normal-gui-quit', 'semantic-host-shutdown', 'cutover'])
})

it('keeps the original GUI when its initial AppKit identity is unavailable', async () => {
  const f = await fixture()
  f.appLaunchOffsets = [null, 0]
  const outcome = await install(f)
  expect(outcome.transaction).toMatchObject({ ui: { failedStage: 'application-quit', quitRequest: { status: 'identity-unconfirmed' } } })
  expect(f.events).not.toContain('normal-gui-quit')
  expect(f.signals).toEqual([])
  expect(f.cutover).toBe(false)
})

it('never directs a quit to a different birth at the original GUI PID', async () => {
  const f = await fixture()
  f.appLaunchOffsets = [0.125, 0.25]
  const outcome = await install(f)
  expect(outcome.transaction).toMatchObject({ ui: { failedStage: 'application-quit', quitRequest: { pid: 201, status: 'identity-mismatch' } } })
  expect(f.events).not.toContain('normal-gui-quit')
  expect(f.signals).toEqual([])
  expect(f.cutover).toBe(false)
})

it('the default installer shuts down its exact semantic owner when only unrelated system ancestry is unavailable', async () => {
  const f = await fixture()
  f.afterGuiQuit = () => { f.omitSystemAncestor = true }
  const outcome = await install(f, 'ui-only')
  expect(f.signals, 'The confirmed owner must receive its shutdown after GUI exit despite missing unrelated ancestry').toEqual([[211, 'SIGTERM']])
  expect(outcome.error, 'Confirmed GUI exit and exact owner must reach cutover without a second external-ancestry admission').toBe('OWNED_CUTOVER_BOUNDARY')
  expect(f.events.filter(event => event !== 'public-owner')).toEqual(['normal-gui-quit', 'semantic-host-shutdown', 'cutover'])
  expect(f.signals).toEqual([[211, 'SIGTERM']]); expect(f.cutover).toBe(true)
})

it('the default full installer protects another original worker after GUI reparenting', async () => {
  const f = await fixture({ worker: true }), outcome = await install(f)
  expect(outcome.error, 'A different original worker must still block application cutover').toContain('has not exited gracefully')
  expect(f.worker?.ppid).toBe(1); expect(f.signals).toEqual([]); expect(f.cutover).toBe(false)
})

it('the default full installer resolves an unknown admission after exact external Node confirmation', async () => {
  const f = await fixture({ worker: true })
  f.worker!.ppid = 1; f.workerMode = 'unknown'
  f.afterGuiQuit = () => { f.workerMode = 'node' }
  const outcome = await install(f)
  expect(outcome.error).toBe('OWNED_CUTOVER_BOUNDARY')
  expect(f.signals).toEqual([[211, 'SIGTERM']]); expect(f.cutover).toBe(true)
  expect(f.worker?.pid).toBe(212)
})

it('the default full installer carries confirmed GUI ownership across a later unknown observation', async () => {
  const f = await fixture({ worker: true })
  f.beforeQuit = async () => { f.workerMode = 'unknown' }
  f.afterGuiQuit = () => { f.workerMode = 'node' }
  const outcome = await install(f)
  expect(outcome.error, 'A later observation gap cannot erase the original GUI ownership admission').toContain('has not exited gracefully')
  expect(f.signals).toEqual([]); expect(f.cutover).toBe(false)
  expect(outcome.ownership, 'The original refusal must explain the same original and current ownership facts').toMatchObject({
    stage: 'graceful-quit', mainPid: null, remainingCount: 1,
    affected: { identity: { pid: 212 }, admission: { classification: 'gui', confirmedGui: { source: 'gui-ancestry' }, initial: { ppid: 201 } },
      previousAdmission: { classification: 'gui', initial: { ppid: 201 } } }
  })
  expect(JSON.stringify(outcome.ownership)).not.toContain('file-worker.js')
})

it('the default full installer activates the candidate while an originally uncertain external client survives', async () => {
  const f = await fixture({ worker: true })
  f.completeActivation = true; f.worker!.ppid = 1; f.workerMode = 'unknown'
  f.afterGuiQuit = () => { f.workerMode = 'node' }
  const outcome = await install(f)
  expect(outcome.error, 'An original uncertain candidate settled by bound external facts cannot block the actual activation consumer').toBeNull()
  expect(outcome.result?.ui.status).toBe('committed')
  expect(outcome.result?.ui.main.pid).toBe(301)
  expect(f.signals).toEqual([[211, 'SIGTERM']]); expect(f.worker?.pid).toBe(212)
  expect(f.events).toContain('candidate-launched')
})

it('the default full installer rejects a confirmed original GUI worker that reappears at activation', async () => {
  const f = await fixture({ worker: true }), original = { ...f.worker!, ppid: 1 }
  f.completeActivation = true
  f.afterGuiQuit = () => { f.worker = null }
  f.afterLaunch = () => { f.worker = original }
  const outcome = await install(f)
  expect(f.events).toContain('candidate-launched')
  expect(outcome.error, 'A surviving confirmed GUI owner must refuse activation').not.toBeNull()
  expect(outcome.error, 'The final product consumer must retain the original GUI admission even after an intermediate absence').toContain('previous application owner is still running')
  expect(f.signals).toEqual([[211, 'SIGTERM']]); expect(f.worker).toEqual(original)
})

it.each(['bare-executable', 'script-argument'] as const)(
  'the default full installer keeps the original Native Run outside GUI and semantic shutdown (%s)', async form => {
    const f = await fixture(), executable = `${f.app}/Contents/MacOS/AgentMux`
    f.nativeChild = true
    f.run = { uid: process.getuid!(), pid: 213, ppid: 999, birth: _hygiene_fixturePsBirth(24022800000),
      command: form === 'bare-executable' ? executable : `${executable} ${_hygiene_fixturePath('work/original-request.js')}` }
    const outcome = await install(f)
    expect(outcome.error).toBe('OWNED_CUTOVER_BOUNDARY')
    expect(f.signals).toEqual([[211, 'SIGTERM']]); expect(f.cutover).toBe(true)
    expect(f.run.pid).toBe(213); expect(f.run.ppid).toBe(999)
  })

it('the default quit retains a prepared owner whose Node mode becomes unknown during GUI exit', async () => {
  const f = await fixture()
  f.afterGuiQuit = () => { f.hostMode = 'unknown' }
  const outcome = await install(f)
  expect(f.events).toContain('normal-gui-quit')
  expect(f.host?.ppid).toBe(1)
  expect(outcome.error, 'A prepared owner with newly unknown mode must remain protected during quit polling').toContain('has not exited gracefully')
  expect(f.signals).toEqual([]); expect(f.cutover).toBe(false)
})

it.each(['birth', 'Store', 'PID', 'UID', 'argv', 'mode', 'Source'] as const)(
  'the default full installer rejects changed %s facts before excluding or stopping an owner', async change => {
    const f = await fixture()
    f.beforeQuit = async () => {
      if (change === 'birth') f.host!.birth = _hygiene_fixturePsBirth(24022801000)
      if (change === 'Store') f.publicStore = join(f.root, 'foreign-store.json')
      if (change === 'PID') f.publicPid = 999
      if (change === 'UID') f.host!.uid++
      if (change === 'argv') f.host!.command = ("" + (f.app) + ("/Contents/MacOS/AgentMux " + _hygiene_fixturePath("other-worker.js") + " --store ") + (f.store) + "")
      if (change === 'mode') f.hostMode = 'unknown'
      if (change === 'Source') {
        const file = join(f.app, 'Contents/Resources/app/package-identity.json')
        const identity = JSON.parse(await readFile(file, 'utf8')); identity.sourceCommit = 'd'.repeat(40)
        await writeFile(file, JSON.stringify(identity))
      }
    }
    const outcome = await install(f)
    expect(outcome.error, 'Changed owner facts must reject the current installation before ordinary quit').not.toBe('OWNED_CUTOVER_BOUNDARY')
    expect(outcome.error, 'Changed owner facts must remain an explicit ownership rejection').toMatch(/Semantic Host|installation changed/)
    expect(f.events, 'Unverified semantic identity must not permit the GUI quit request').not.toContain('normal-gui-quit')
    expect(f.signals).toEqual([]); expect(f.cutover).toBe(false)
  })

it('the default ui-only installer completes GUI quit while only its fenced semantic owner survives', async () => {
  const f = await fixture(), outcome = await install(f, 'ui-only')
  expect(outcome.error, 'UI-only still replaces the complete App and must close its exact original Host').toBe('OWNED_CUTOVER_BOUNDARY')
  expect(f.events.filter(event => event !== 'public-owner')).toEqual(['normal-gui-quit', 'semantic-host-shutdown', 'cutover'])
  expect(f.signals).toEqual([[211, 'SIGTERM']]); expect(f.cutover).toBe(true)
  expect(outcome.native?.status, 'Semantic reload must not perform the deferred Native Runtime upgrade').toBe('deferred')
})

it('the ui-only installer prepares a Host that first appears after normal GUI quit', async () => {
  const f = await fixture(), lateHost = { ...f.host!, ppid: 1 }
  f.host = null
  f.afterGuiQuit = () => { f.host = lateHost }
  const outcome = await install(f, 'ui-only')
  expect(outcome.error).toBe('OWNED_CUTOVER_BOUNDARY')
  expect(f.events.filter(event => event !== 'public-owner'), 'The late exact Host must close before directory replacement').toEqual(['normal-gui-quit', 'semantic-host-shutdown', 'cutover'])
  expect(f.signals).toEqual([[211, 'SIGTERM']]); expect(f.host).toBeNull()
  expect(outcome.native?.status).toBe('deferred')
})

it('the ui-only installer retains an unconfirmed original semantic owner', async () => {
  const f = await fixture(); f.hostMode = 'unknown'
  const outcome = await install(f, 'ui-only')
  expect(outcome.error).toContain('Semantic Host OS mode or birth is unconfirmed')
  expect(f.events).not.toContain('normal-gui-quit')
  expect(f.signals).toEqual([]); expect(f.cutover).toBe(false)
})

it.each(['birth', 'Store', 'PID', 'UID', 'argv', 'mode', 'Source'] as const)(
  'the default ui-only installer rejects changed %s facts before excluding or stopping an owner', async change => {
    const f = await fixture()
    f.beforeQuit = async () => {
      if (change === 'birth') f.host!.birth = _hygiene_fixturePsBirth(24022801000)
      if (change === 'Store') f.publicStore = join(f.root, 'foreign-store.json')
      if (change === 'PID') f.publicPid = 999
      if (change === 'UID') f.host!.uid++
      if (change === 'argv') f.host!.command = `${f.app}/Contents/MacOS/AgentMux ${_hygiene_fixturePath('other-worker.js')} --store ${f.store}`
      if (change === 'mode') f.hostMode = 'unknown'
      if (change === 'Source') {
        const file = join(f.app, 'Contents/Resources/app/package-identity.json')
        const identity = JSON.parse(await readFile(file, 'utf8')); identity.sourceCommit = 'd'.repeat(40)
        await writeFile(file, JSON.stringify(identity))
      }
    }
    const outcome = await install(f, 'ui-only')
    expect(outcome.error).toMatch(/Semantic Host|installation changed/)
    expect(f.events).not.toContain('normal-gui-quit')
    expect(f.signals).toEqual([]); expect(f.cutover).toBe(false)
  })

it.each(['GUI-child', 'detached', 'endpoint-worker'] as const)(
  'the same-Source full installer reloads its exact %s semantic namespace', async shape => {
    const f = await fixture({ sameSource: true, worker: shape === 'endpoint-worker' })
    if (shape === 'detached') f.host!.ppid = 1
    if (shape === 'endpoint-worker') {
      f.worker!.ppid = 211
      f.worker!.command = `${join(f.app, 'Contents/MacOS/AgentMux')} ${join(f.app, 'Contents/Resources/app/node_modules/@agentmux/core/dist/control-endpoint-listener-worker.js')} ${join(f.root, 'original-namespace')}`
    }
    const outcome = await install(f)
    expect(outcome.error, 'Equal Source commits cannot skip exact owner qualification or independent Host shutdown').toBe('OWNED_CUTOVER_BOUNDARY')
    expect(f.events.filter(event => event !== 'public-owner')).toEqual(['normal-gui-quit', 'semantic-host-shutdown', 'cutover'])
    expect(f.signals).toEqual([[211, 'SIGTERM']]); expect(f.host).toBeNull(); expect(f.worker).toBeNull()
    expect(f.cutover).toBe(true)
  })

it.each(['GUI-child', 'detached', 'endpoint-worker'] as const)(
  'the same-Source ui-only installer reloads its exact %s semantic namespace', async shape => {
    const f = await fixture({ sameSource: true, worker: shape === 'endpoint-worker' })
    if (shape === 'detached') f.host!.ppid = 1
    if (shape === 'endpoint-worker') {
      f.worker!.ppid = 211
      f.worker!.command = `${join(f.app, 'Contents/MacOS/AgentMux')} ${join(f.app, 'Contents/Resources/app/node_modules/@agentmux/core/dist/control-endpoint-listener-worker.js')} ${join(f.root, 'original-namespace')}`
    }
    const outcome = await install(f, 'ui-only')
    expect(outcome.error).toBe('OWNED_CUTOVER_BOUNDARY')
    expect(f.events.filter(event => event !== 'public-owner')).toEqual(['normal-gui-quit', 'semantic-host-shutdown', 'cutover'])
    expect(f.signals).toEqual([[211, 'SIGTERM']]); expect(f.host).toBeNull(); expect(f.worker).toBeNull()
    expect(outcome.native?.status).toBe('deferred')
  })

it('the default ui-only installer preserves the GUI-only cold namespace path', async () => {
  const f = await fixture({ host: false }), outcome = await install(f, 'ui-only')
  expect(outcome.error).toBe('OWNED_CUTOVER_BOUNDARY')
  expect(f.events).toEqual(['normal-gui-quit', 'cutover']); expect(f.signals).toEqual([])
  expect(outcome.native?.status).toBe('deferred')
})

it('the default full installer preserves the GUI-only cold namespace path', async () => {
  const f = await fixture({ host: false }), outcome = await install(f)
  expect(outcome.error, 'An ordinary GUI exit without a semantic Host must still reach cutover').toBe('OWNED_CUTOVER_BOUNDARY')
  expect(f.events).toEqual(['normal-gui-quit', 'cutover']); expect(f.signals).toEqual([])
})


it('the default installer drains the original Host endpoint worker without signalling it', async () => {
  const f = await fixture({ worker: true }); f.worker!.ppid = 211
  f.worker!.command = ("" + (f.app) + "/Contents/MacOS/AgentMux " + (f.app) + ("/Contents/Resources/app/node_modules/@agentmux/core/dist/control-endpoint-listener-worker.js " + _hygiene_fixturePath("original-namespace")))
  const outcome = await install(f)
  expect(outcome.error).toBe('OWNED_CUTOVER_BOUNDARY')
  expect(f.signals).toEqual([[211, 'SIGTERM']]); expect(f.worker).toBeNull()
  expect(f.events.filter(event => event !== 'public-owner')).toEqual(['normal-gui-quit', 'semantic-host-shutdown', 'cutover'])
})

it('unknown mode on a Host child retains that original worker and blocks cutover', async () => {
  const f = await fixture({ worker: true }); f.worker!.ppid = 211; f.workerMode = 'unknown'
  const outcome = await install(f)
  expect(outcome.error).toContain('has not exited gracefully')
  expect(f.signals).toEqual([]); expect(f.cutover).toBe(false)
})

async function semanticShutdownFixture() {
  const f = await fixture({ worker: true }); f.worker!.ppid = 211
  f.gui = null; f.host!.ppid = 1
  const authority = () => inspectUpgradeAuthority({ stateDirectory: dirname(f.store), storePath: f.store })
  const plan = { authority: await authority(), currentApp: f.app, originalSource: 'a'.repeat(40), owner: { ...f.host! },
    identity: { hostProcessId: 211, storePath: f.store,
      owner: { runtimeId: 'original-runtime', ownerInstanceId: 'original-owner' } } }
  const ops = {
    authority, source: async () => 'a'.repeat(40), bootstrap: async () => plan.identity,
    serviceOwner: async () => null,
    processRow: async (pid: number) => [f.host, f.worker].find(row => row?.pid === pid) ?? null,
    processes: async () => { const rows = [f.host, f.worker].filter((row): row is Row => !!row); return {
      serving: [], externalNode: rows.map(row => row.pid), processes: rows,
      nodeModes: rows.map(row => ({ ...row, mode: 'node', executable: `${f.app}/Contents/MacOS/AgentMux` })) } },
    signal: (pid: number, signal: string) => process.kill(pid, signal as NodeJS.Signals),
    now: () => Date.now(), wait: async () => {}
  }
  return { f, plan, ops }
}

it.each(['process birth', 'owner instance'])('retains a Host with the same PID when its %s changes during the authority read', async change => {
  const { f, plan, ops } = await semanticShutdownFixture()
  const inspect = ops.authority
  let current = plan.identity
  ops.bootstrap = async () => current
  ops.authority = async () => {
    const authority = await inspect()
    if (change === 'process birth') f.host = { ...plan.owner, birth: _hygiene_fixturePsBirth(24022801000) }
    else current = { ...current, owner: { ...current.owner, ownerInstanceId: 'replacement' } }
    return authority
  }
  await expect(stopSemanticHostForInstall(plan, ops)).rejects.toThrow(/original Semantic Host (process|owner) changed/)
  expect(f.signals).toEqual([])
  expect(f.host?.pid).toBe(plan.owner.pid)
})

it('the semantic shutdown waits for original children without signalling a lingering child', async () => {
  const { f, plan, ops } = await semanticShutdownFixture()
  f.retainNamespaceWorker = true
  const error = await stopSemanticHostForInstall(plan, ops).then(() => null, (error: Error) => error.message)
  expect(error).toContain('No force kill')
  expect(f.signals).toEqual([[211, 'SIGTERM']]); expect(f.worker?.pid).toBe(212); expect(f.cutover).toBe(false)
})

it.each(['healthy', 'UID', 'birth', 'parent', 'executable', 'mode', 'cycle'])(
  'semantic family requires a complete bound Node chain (%s)', async change => {
    const app = _reshape_fixturePath("Applications/AgentMux.app"), uid = process.getuid!(), executable = `${app}/Contents/MacOS/AgentMux`
    const owner = { uid, pid: 211, ppid: 1, birth: 'owner' }
    const middle = { uid, pid: 212, ppid: 211, birth: 'middle' }, child = { uid, pid: 213, ppid: 212, birth: 'child' }
    const rows = [owner, middle, child], modes = rows.map(row => ({ ...row, mode: 'node', executable }))
    if (change === 'UID') modes[1]!.uid++
    if (change === 'birth') modes[1]!.birth = 'reused'
    if (change === 'parent') { middle.ppid = 999; modes[1]!.ppid = 999 }
    if (change === 'executable') modes[1]!.executable = _hygiene_fixturePath("other/Electron")
    if (change === 'mode') modes[1]!.mode = 'unknown'
    if (change === 'cycle') { middle.ppid = 213; modes[1]!.ppid = 213 }
    expect([...semanticHostProcessIds(app, owner, { processes: rows, nodeModes: modes })]).toEqual(
      change === 'healthy' ? [211, 212, 213] : [211])
  })
