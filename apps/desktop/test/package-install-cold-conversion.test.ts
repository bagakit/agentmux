import { ctxmuxSdkArchive } from '../../../packages/core/scripts/lib/ctxmux-sdk-archive.ts'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPackageIdentity, readPackageIdentity } from '../scripts/package-identity.mjs'
import { discardColdRuntimeCopy, sealColdRuntimeDirectory } from '../scripts/package-cold-runtime-conversion.mjs'
import { repairInstalledRuntime } from '../scripts/repair-installed-runtime.mjs'

const exec = promisify(execFile)
const platform = 'darwin-arm64'
const native = 'Contents/Resources/app/node_modules/@agentmux/core'
const vendor = join(native, 'vendor/ctxmux', platform)
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const restartVersions = [process.env.AGENTMUX_TEST_RESTART_OLD_ARTIFACT, process.env.AGENTMUX_TEST_RESTART_NEW_ARTIFACT]
const versions = [process.env.AGENTMUX_TEST_COLD_OLD_ARTIFACT, process.env.AGENTMUX_TEST_COLD_NEW_ARTIFACT]
const gui = vi.hoisted(() => ({ notify: vi.fn(), pid: 0, failureAfterExchange: '', failAfterLaunch: false, failHostStop: false,
  failAppInstallAt: '', failAppRetirementAt: '', failTrashDirectoryAt: '', workspace: 'original-workspace',
  alterRestartCopy: undefined as undefined | ((path: string) => void),
  beforeDiscardRename: undefined as undefined | (() => Promise<void>),
  eligibilityIo: undefined as undefined | string[] }))
const hostStopFailure = 'Private Semantic Host shutdown failed.'
const appInstallFailure = 'Private candidate App directory installation failed.'
const appRetirementFailure = 'Private original App could not be retained.'
const trashDirectoryFailure = 'Private old App directory could not be opened.'
const originalLaunchFailure = 'Private original App relaunch failed.'
const draftDigest = 'd'.repeat(64)

// The Native owners, socket identity, signature checks, package staging, state
// locks and swaps all run for real. Only the private GUI, reader and semantic observations
// are substituted, since this test qualifies the installer/Native transaction.
vi.mock('../scripts/package-toolkit-readers.mjs', () => ({ prepareToolkitReaders: async () => ({ report: { candidate: 'ready' }, confirmInstalled: async () => {} }) }))
vi.mock('../scripts/package-process-scope.mjs', async original => ({
  ...await original<typeof import('../scripts/package-process-scope.mjs')>(),
  observeApplicationProcesses: async () => {
    const processes = gui.pid ? [{ pid: gui.pid, ppid: 1, birth: 'private-activation' }] : []
    return { processes, serving: processes.map(row => row.pid), admissions: [], crashReporter: [] }
  }
}))
vi.mock('../scripts/package-semantic-host.mjs', async original => ({
  ...await original<typeof import('../scripts/package-semantic-host.mjs')>(),
  prepareSemanticHostReload: async () => null,
  stopSemanticHostForInstall: async () => {
    if (gui.failHostStop) throw new Error(hostStopFailure)
  },
  confirmSemanticHostReload: async () => {}
}))
vi.mock('../scripts/package-runtime-upgrade.mjs', async original => ({
  ...await original<typeof import('../scripts/package-runtime-upgrade.mjs')>(),
  notifyRestartIssue: gui.notify,
  observeUiClient: async (app: string) => {
    const path = join(dirname(app), 'test-workbench')
    return {
      schema: 'agentmux.desktop-client-observation.v1',
      main: { pid: gui.pid, package: await readPackageIdentity(app), runtimes: [],
        storage: { spatialRevision: 1, userState: { path, availability: 'present', contentDigest: draftDigest,
          sizeBytes: 1, diskDurability: 'confirmed', confirmedAt: 1, lastFailure: null,
          lastConfirmedWrite: { path, contentDigest: draftDigest, sizeBytes: 1, diskDurability: 'confirmed', confirmedAt: 1 } } },
        renderer: { kind: 'bundled', id: 'a'.repeat(64), identity: { shell: 'private-shell', ctxmux: 'private-native' } } },
      workbench: { loading: false, startupProgress: { step: 'layout' }, activeWorkspaceId: gui.workspace, mainSurface: 'workbench',
        desktop: null, focus: { executionSessionId: null, pmoSessionId: null }, tabs: [], layouts: {},
        persistence: { userStatePending: false, userStateContentDigest: draftDigest, spatial: { aligned: true, revision: 1 } } }
    }
  }
}))
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      gui.eligibilityIo?.push(`read ${String(args[0])}`)
      return actual.readFile(...args)
    },
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      gui.eligibilityIo?.push(`list ${String(args[0])}`)
      return actual.readdir(...args)
    },
    copyFile: async (...args: Parameters<typeof actual.copyFile>) => {
      gui.eligibilityIo?.push(`copy ${String(args[0])}`)
      return actual.copyFile(...args)
    },
    mkdir: async (...args: Parameters<typeof actual.mkdir>) => {
      // SDK extraction occurs after the private copies have been sealed.
      if (String(args[0]).startsWith('/private/tmp/amx-restart-') && String(args[0]).endsWith('/new'))
        gui.alterRestartCopy?.(join(dirname(String(args[0])), 'target'))
      if (String(args[0]) === gui.failTrashDirectoryAt) throw new Error(trashDirectoryFailure)
      return actual.mkdir(...args)
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      const [source, destination] = args.map(String)
      if (destination.startsWith(join(dirname(source), '.repair-discard-'))) {
        await gui.beforeDiscardRename?.()
      }
      if (destination === gui.failAppInstallAt && source.startsWith(join(dirname(destination), '.AgentMux.install-'))) {
        throw new Error(appInstallFailure)
      }
      if (source === gui.failAppRetirementAt) throw new Error(appRetirementFailure)
      return actual.rename(...args)
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const file = await actual.open(...args)
      if (String(args[0]) === gui.failureAfterExchange) {
        file.sync = async () => {
          gui.failureAfterExchange = ''
          throw new Error('Private failure syncing the exchanged directory')
        }
      }
      return file
    }
  }
})

describe.runIf(process.platform === 'darwin' && process.arch === 'arm64' && (versions.every(Boolean) || restartVersions.every(Boolean)))('reviewed cold conversion through installApplication', () => {
  let sandbox: string, reviewPath: string
  let installApplication: typeof import('../scripts/package-macos.mjs').installApplication
  const processes = new Set<ChildProcess>()

  beforeAll(async () => {
    ;({ installApplication } = await import('../scripts/package-macos.mjs'))
  })
  beforeEach(async () => {
    sandbox = await mkdtemp('/private/tmp/amux-convert-install-')
    reviewPath = join(sandbox, 'review.json')
  })
  async function stop(child: ChildProcess) {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    child.kill('SIGINT')
    expect(await exited).toEqual([0, null])
  }
  afterEach(async () => {
    gui.pid = 0
    gui.notify.mockReset()
    gui.failureAfterExchange = ''
    gui.failAfterLaunch = false
    gui.failHostStop = false
    gui.failAppInstallAt = ''
    gui.failAppRetirementAt = ''
    gui.failTrashDirectoryAt = ''
    gui.alterRestartCopy = undefined
    gui.beforeDiscardRename = undefined
    gui.eligibilityIo = undefined
    gui.workspace = 'original-workspace'
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    await Promise.all([...processes].map(stop))
    processes.clear()
    await rm(sandbox, { recursive: true })
  })

  async function bundle(app: string, artifacts: string, marker: string) {
    const resources = join(app, 'Contents/Resources/app')
    await mkdir(join(app, 'Contents/MacOS'), { recursive: true })
    await mkdir(join(resources, 'out/renderer'), { recursive: true })
    await mkdir(dirname(join(app, vendor)), { recursive: true })
    await cp(artifacts, join(app, vendor), { recursive: true })
    await cp('/usr/bin/true', join(app, 'Contents/MacOS/AgentMux'))
    await writeFile(join(app, 'Contents/Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict>
      <key>CFBundleIdentifier</key><string>org.example.private-cold-${marker}</string>
      <key>CFBundlePackageType</key><string>APPL</string>
      <key>CFBundleExecutable</key><string>AgentMux</string></dict></plist>`)
    const core = join(app, native)
    await mkdir(join(core, 'dist'))
    await writeFile(join(core, 'package.json'), '{"type":"module"}')
    await writeFile(join(core, 'dist/runtime-paths.js'), `
      export const defaultCtxmuxSocketPath = (env = process.env) => env.AGENTMUX_RUNTIME_DIRECTORY + '/ctxmux.sock'
      export const defaultCtxmuxStateDirectory = (env = process.env) => env.AGENTMUX_STATE_DIRECTORY + '/ctxmux'
    `)
    await writeFile(join(resources, 'out/renderer/release.json'), JSON.stringify({ identity: { shell: 'private-shell', ctxmux: 'private-native' } }))
    await writeFile(join(resources, 'package-identity.json'), JSON.stringify(createPackageIdentity({
      sourceCommit: marker.repeat(40), sourceTree: 'a'.repeat(40), appVersion: '0.1.0', platform: process.platform, arch: process.arch
    })))
    await exec('/usr/bin/codesign', ['--sign', '-', '--force', app])
  }

  async function daemon(app: string, socket: string, state: string) {
    const child = spawn(join(app, vendor, 'bin/ctxmuxd'), ['--socket', socket, '--state-dir', state, '--readiness-fd', '3'],
      { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] })
    processes.add(child)
    const detail: Buffer[] = []
    child.stderr!.on('data', chunk => detail.push(chunk))
    await Promise.race([
      once(child.stdio[3]!, 'data'),
      once(child, 'exit').then(result => { throw new Error(`Private daemon exited ${result}: ${Buffer.concat(detail)}`) })
    ])
    return child
  }
  async function sdk(artifact: string, root: string) {
    await mkdir(root)
    await exec('/usr/bin/tar', ['-xzf', ctxmuxSdkArchive(artifact), '-C', root])
    return import(pathToFileURL(join(root, 'package/dist/index.js')).href)
  }
  async function fixture({ candidateAlreadyInstalled = false, exitCode = 0 } = {}) {
    const root = sandbox, home = join(root, 'home')
    const oldApp = join(home, 'Applications/AgentMux.app'), newApp = join(root, 'Candidate.app')
    const sourceApp = candidateAlreadyInstalled ? join(root, 'Original.app') : oldApp
    const installedSource = candidateAlreadyInstalled ? 'd' : 'b'
    const runtime = join(root, 'socket'), data = join(root, 'data')
    const socket = join(runtime, 'ctxmux.sock'), state = join(data, 'ctxmux'), converted = join(data, 'converted')
    vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', runtime)
    vi.stubEnv('AGENTMUX_STATE_DIRECTORY', data)
    await Promise.all([mkdir(runtime), mkdir(data), bundle(sourceApp, versions[0]!, 'b'), bundle(newApp, versions[1]!, 'c'),
      ...(candidateAlreadyInstalled ? [bundle(oldApp, versions[1]!, installedSource)] : [])])
    const [old, next] = await Promise.all([sdk(versions[0]!, join(root, 'old-sdk')), sdk(versions[1]!, join(root, 'new-sdk'))])
    const oldNative = await daemon(sourceApp, socket, state)
    const oldClient = new old.CtxmuxClient({ socketPath: socket })
    await expect(sealColdRuntimeDirectory(state)).rejects.toThrow('still has a Native writer')
    const run = await oldClient.start(old.defineRun('/bin/sh', {
      args: ['-c', `printf original; exit ${exitCode}`], cwd: root, env: {}, initialSize: { rows: 16, cols: 80 }
    }))
    await vi.waitFor(async () => {
      const status = await oldClient.status(run.id)
      expect(status.state).toEqual({ type: 'exited', code: exitCode, signal: null })
      expect(status.durable_output_bytes).toBe(8)
      expect(status.latest_output_bytes).toBe(8)
    })
    const original = await oldClient.runtimeInfo()
    await stop(oldNative)
    const { stdout } = await exec(join(newApp, vendor, 'bin/ctxmuxd'), ['convert-state', state, converted])
    const conversion = JSON.parse(stdout)
    const proofSocket = join(runtime, 'verified.sock')
    const proofOwner = await daemon(newApp, proofSocket, converted)
    const proofClient = new next.CtxmuxClient({ socketPath: proofSocket })
    const verified = await proofClient.runtimeInfo()
    expect(verified.runtimeId).toBe(original.runtimeId)
    await expectReplay(proofClient, run.id, exitCode)
    await stop(proofOwner)
    const [sourceSeal, convertedSeal] = await Promise.all([sealColdRuntimeDirectory(state), sealColdRuntimeDirectory(converted)])
    const review = { ...(candidateAlreadyInstalled ? { outgoingArtifact: join(sourceApp, vendor) } : {}), coldConversion: {
      schema: 'agentmux.cold-runtime-conversion.v1',
      source: { manifestSha256: sha(await readFile(join(sourceApp, vendor, 'manifest.json'))), stateSha256: sourceSeal,
        runtimeId: original.runtimeId },
      target: { manifestSha256: sha(await readFile(join(newApp, vendor, 'manifest.json'))), stateSha256: convertedSeal,
        stateDirectory: converted, runtimeId: verified.runtimeId },
      conversion,
      runs: [{ id: run.id, state: 'exited', published: 8, committed: 8 }]
    } }
    const launch = vi.fn(async (app: string) => {
      await daemon(app, socket, state)
      if (gui.failAfterLaunch) throw new Error('Private launch result unknown after starting Native')
      gui.pid = 5101
      return [gui.pid]
    })
    const install = async (options = {}) => {
      const text = JSON.stringify(review)
      await writeFile(reviewPath, text)
      return installApplication(newApp, { homeDirectory: home, launch, reviewedRuntime: { path: reviewPath, text }, ...options })
    }
    async function repair(operationId: string, beforeInstall?: () => Promise<void>, expectedReviewDigest?: string,
      installerOptions?: Parameters<typeof installApplication>[1]) {
      await writeFile(reviewPath, JSON.stringify(review))
      return repairInstalledRuntime(reviewPath, operationId, { homeDirectory: home, expectedReviewDigest,
        install: async (app: string, options: Parameters<typeof installApplication>[1]) => {
          await beforeInstall?.()
          return installApplication(app, { ...options, launch, ...installerOptions })
        } })
    }
    async function readRepair(operationId: string) {
      const { stdout } = await exec(process.execPath, [
        fileURLToPath(new URL('../scripts/repair-installed-runtime.mjs', import.meta.url)), 'inspect', operationId, reviewPath
      ])
      const receipt = JSON.parse(stdout)
      expect(receipt.ok).toBe(true)
      return receipt.result
    }
    async function retireRepair(operationId: string, reviewDigest?: string) {
      const { stdout } = await exec(process.execPath, [
        fileURLToPath(new URL('../scripts/repair-installed-runtime.mjs', import.meta.url)),
        'retire-unstarted', operationId, reviewPath, oldApp, ...(reviewDigest ? [reviewDigest] : [])
      ], { env: { ...process.env, HOME: home } })
      const receipt = JSON.parse(stdout)
      expect(receipt.ok).toBe(true)
      return receipt.result
    }
    async function expectNoCutover() {
      expect((await readPackageIdentity(oldApp)).sourceCommit).toBe(installedSource.repeat(40))
      expect(launch).not.toHaveBeenCalled()
    }
    async function originalIsKept() {
      await expectNoCutover()
      expect(await sealColdRuntimeDirectory(state)).toBe(sourceSeal)
      expect(await sealColdRuntimeDirectory(converted)).toBe(convertedSeal)
    }
    return { home, oldApp, sourceApp, newApp, old, next, original, verified, run, socket, state, converted, sourceSeal, review,
      install, repair, readRepair, retireRepair, expectNoCutover, originalIsKept, launch }
  }

  async function expectReplay(client: any, runId: string, code = 0) {
    const attachment = await client.attach(runId, 0)
    try {
      expect(attachment.snapshot.run.state).toEqual({ type: 'exited', code, signal: null })
      expect(Buffer.concat(attachment.snapshot.replay.chunks.map((chunk: { data: Uint8Array }) => Buffer.from(chunk.data))).toString()).toBe('original')
    } finally { attachment.close() }
  }

  function changeExitCode(directory: string, id: string) {
    const db = new DatabaseSync(join(directory, 'state.sqlite3'))
    try {
      // Change only the outcome. The Run ID, exited tag and retained bytes still agree.
      const result = db.prepare(`UPDATE runs SET state_json = json_set(state_json, '$.code', 0)
        WHERE id = ? AND json_extract(state_json, '$.code') = 7`).run(id)
      expect(result.changes).toBe(1)
    } finally { db.close() }
  }

  describe.runIf(restartVersions.every(Boolean))('same-schema restart with incompatible live handoff', () => {
    async function restartFixture() {
      const home = join(sandbox, 'home'), app = join(home, 'Applications/AgentMux.app')
      const candidate = join(sandbox, 'Candidate.app'), socket = join(sandbox, 'ctxmux.sock'), state = join(sandbox, 'ctxmux')
      vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', sandbox)
      vi.stubEnv('AGENTMUX_STATE_DIRECTORY', sandbox)
      await Promise.all([bundle(app, restartVersions[0]!, 'b'), bundle(candidate, restartVersions[1]!, 'c')])
      const old = await sdk(restartVersions[0]!, join(sandbox, 'old-sdk'))
      const next = await sdk(restartVersions[1]!, join(sandbox, 'new-sdk'))
      const original = await daemon(app, socket, state)
      const client = new old.CtxmuxClient({ socketPath: socket })
      const runtime = await client.runtimeInfo()
      const start = (command: string) => client.start(old.defineRun('/bin/sh', {
        args: ['-c', command], cwd: sandbox, env: {}, initialSize: { rows: 16, cols: 80 }
      }))
      const run = await start('printf original; exit 7')
      await vi.waitFor(async () => expect((await client.status(run.id)).state.code).toBe(7))
      await mkdir(join(state, 'hooks'))
      await writeFile(join(state, 'hooks/preserved'), 'Core')
      const launch = vi.fn(async (target: string) => {
        await daemon(target, socket, state)
        gui.pid = 5101
        return [gui.pid]
      })
      const install = (confirmRestart: () => Promise<boolean>, startApp = launch) => installApplication(candidate, { homeDirectory: home,
        intent: 'full', launch: startApp, confirmRestart })
      return { app, state, client, runtime, original, run, next: new next.CtxmuxClient({ socketPath: socket }),
        start, install, launch }
    }

    it('cancels before stopping the original owner, and rechecks newly admitted tasks', async () => {
      const f = await restartFixture()
      await expect(f.install(async () => false)).rejects.toThrow('cancelled')
      expect((await f.client.runtimeInfo()).daemonInstanceId).toBe(f.runtime.daemonInstanceId)
      await expect(f.install(async () => { await f.start('exec sleep 90'); return true })).rejects.toThrow('changed after confirmation')
      expect((await f.client.runtimeInfo()).daemonInstanceId).toBe(f.runtime.daemonInstanceId)
      expect(f.launch).not.toHaveBeenCalled()
      expect((await readPackageIdentity(f.app)).sourceCommit).toBe('b'.repeat(40))
    }, 45_000)

    it('rejects a changed exit code even when the Run ID and retained bytes match', async () => {
      const f = await restartFixture()
      await stop(f.original)
      const seal = await sealColdRuntimeDirectory(f.state)
      gui.alterRestartCopy = path => changeExitCode(path, f.run.id)
      await expect(f.install(async () => true)).rejects.toThrow('changed a Run outcome')
      expect(await sealColdRuntimeDirectory(f.state)).toBe(seal)
      expect(f.launch).not.toHaveBeenCalled()
      expect((await readPackageIdentity(f.app)).sourceCommit).toBe('b'.repeat(40))
    }, 45_000)

    it('waits for delayed Native startup after the GUI without relaunching or alerting', async () => {
      const f = await restartFixture()
      await stop(f.original)
      let started: Promise<number[]> | undefined
      const open = vi.fn(async (target: string) => {
        gui.pid = 5101
        started = new Promise<void>(resolve => setTimeout(resolve, 1200)).then(() => f.launch(target))
        return [gui.pid]
      })
      try {
        const receipt = await f.install(async () => true, open)
        expect(receipt.native).toMatchObject({ status: 'committed', restart: { runtimeId: f.runtime.runtimeId, originalRuns: 1 } })
        expect(open).toHaveBeenCalledOnce()
        expect(gui.notify).not.toHaveBeenCalled()
        await expectReplay(f.next, f.run.id, 7)
      } finally { await started }
    }, 45_000)

    it('reports the restored workbench and unverified history without leaking diagnostics or launching again', async () => {
      const f = await restartFixture()
      await stop(f.original)
      const open = vi.fn(async (target: string) => {
        changeExitCode(f.state, f.run.id)
        return f.launch(target)
      })
      const message = '新版工作面已打开，后台身份或历史记录尚未核实。请保留备份，在设置中查看“诊断与恢复”。'
      gui.notify.mockRejectedValueOnce(new Error('Notifications disabled'))
      await expect(f.install(async () => true, open)).rejects.toMatchObject({ transaction: {
        ui: { status: 'unknown', reason: message, notificationError: 'Notifications disabled',
          failure: { stage: 'confirm-cold-runtime', reason: expect.stringContaining('original Run') },
          observation: { main: { pid: 5101 } } },
        native: { status: 'unknown', previousStateDirectory: expect.any(String) }
      } })
      expect(gui.notify).toHaveBeenCalledExactlyOnceWith(message)
      expect(open).toHaveBeenCalledOnce()
      await expectReplay(f.next, f.run.id, 0)
    }, 45_000)

    it('leaves an absent listener unconfirmed at the startup guard without starting a replacement', async () => {
      const { waitForColdListener } = await import('../scripts/package-runtime-upgrade.mjs')
      const address = join(sandbox, 'missing.sock')
      await expect(waitForColdListener(address, performance.now())).rejects.toThrow('has not been observed')
      await expect(lstat(address)).rejects.toMatchObject({ code: 'ENOENT' })
    })

    for (const active of [true, false]) it('verifies retained bytes and real exit on restart, active=' + active, async () => {
      const f = await restartFixture()
      const live = active ? await f.start('printf live; exec sleep 90') : null
      if (live) await vi.waitFor(async () => expect((await f.client.status(live.id)).latest_output_bytes).toBe(4))
      else await stop(f.original)
      const approve = vi.fn(async () => true)
      const receipt = await f.install(approve)
      expect(approve).toHaveBeenCalledTimes(active ? 1 : 0)
      expect(receipt.native).toMatchObject({ status: 'committed', restart: { runtimeId: f.runtime.runtimeId,
        originalRuns: active ? 2 : 1, stopped: live ? [live.id] : [] } })
      expect((await f.next.runtimeInfo()).daemonInstanceId).not.toBe(f.runtime.daemonInstanceId)
      await expectReplay(f.next, f.run.id, 7)
      if (live) expect((await f.next.status(live.id)).state.type).toBe('exited')
      expect(await readFile(join(f.state, 'hooks/preserved'), 'utf8')).toBe('Core')
      expect(await readdir(receipt.native.restart.previousStateDirectory)).not.toContain('hooks')
    }, 45_000)
  })

  describe.runIf(versions.every(Boolean))('cross-schema conversion', () => {
  it('preserves managed Hook receipts and relative framework links across the real exchange', async () => {
    const f = await fixture()
    const hooks = (root: string) => join(root, 'hooks')
    const restartVersions = [process.env.AGENTMUX_TEST_RESTART_OLD_ARTIFACT, process.env.AGENTMUX_TEST_RESTART_NEW_ARTIFACT]
const versions = (root: string) => join(hooks(root), 'hook-runtime/interpreters/Test.framework/Versions')
    await mkdir(join(versions(f.state), 'A'), { recursive: true })
    await symlink('A', join(versions(f.state), 'Current'))
    await writeFile(join(hooks(f.state), 'receipt'), 'original hook')
    f.review.coldConversion.source.stateSha256 = await sealColdRuntimeDirectory(f.state)
    expect((await f.install()).native.status).toBe('committed')
    for (const root of [f.state, f.converted]) {
      expect(await readlink(join(versions(root), 'Current'))).toBe('A')
      expect(await readFile(join(hooks(root), 'receipt'), 'utf8')).toBe('original hook')
    }
    await expectReplay(new f.next.CtxmuxClient({ socketPath: f.socket }), f.run.id)
  }, 30_000)

  it('cold-starts the exact installed candidate over the converted original Runtime', async () => {
    const f = await fixture({ exitCode: 7 })
    const result = await f.install()
    expect(result.native).toMatchObject({ status: 'committed', coldConversion: {
      runtimeId: f.original.runtimeId, originalRuns: 1, previousStateDirectory: f.converted
    } })
    expect((await readPackageIdentity(f.oldApp)).sourceCommit).toBe('c'.repeat(40))
    await expectReplay(new f.next.CtxmuxClient({ socketPath: f.socket }), f.run.id, 7)
    expect(await sealColdRuntimeDirectory(f.converted)).toBe(f.sourceSeal)
  }, 20_000)

  it('keeps both stores unconfirmed if the actual listener reports a different exit code', async () => {
    const f = await fixture({ exitCode: 7 })
    await expect(f.install({ launch: async (app: string) => {
      changeExitCode(f.state, f.run.id)
      return f.launch(app)
    } })).rejects.toMatchObject({ transaction: {
      ui: { status: 'unknown', error: expect.stringContaining('original Run') },
      native: { status: 'unknown', previousStateDirectory: f.converted }
    } })
    expect(await sealColdRuntimeDirectory(f.converted)).toBe(f.sourceSeal)
    await expectReplay(new f.next.CtxmuxClient({ socketPath: f.socket }), f.run.id, 0)
  }, 30_000)

  it('converts the original store when the installed App already contains the candidate', async () => {
    const f = await fixture({ candidateAlreadyInstalled: true })
    const result = await f.install()
    expect(result.native).toMatchObject({ status: 'committed', coldConversion: {
      runtimeId: f.original.runtimeId, originalRuns: 1, previousStateDirectory: f.converted
    } })
    await expectReplay(new f.next.CtxmuxClient({ socketPath: f.socket }), f.run.id)
    await expect(discardColdRuntimeCopy(f.converted, f.review.coldConversion.target.stateSha256))
      .rejects.toThrow('differs from the prepared copy')
    expect(await sealColdRuntimeDirectory(f.converted)).toBe(f.sourceSeal)
  }, 30_000)

  it.each(['different Runtime identity', 'incomplete Run set'] as const)('rejects a cold review inventory with %s before quitting', async discrepancy => {
    const f = await fixture({ candidateAlreadyInstalled: true })
    const review = f.review.coldConversion
    if (discrepancy === 'different Runtime identity') {
      const differentRuntimeId = '00000000-0000-4000-8000-000000000001'
      review.source.runtimeId = differentRuntimeId
      review.target.runtimeId = differentRuntimeId
      review.conversion.runtime_id = differentRuntimeId
    } else {
      review.runs = []
      review.conversion.runs = 0
    }
    gui.pid = 4101
    const quit = vi.fn(async () => {
      gui.pid = 0
      return { wasRunning: true, pids: [4101], admissions: [] }
    })
    await expect(f.install({ quit })).rejects.toMatchObject({
      message: expect.stringContaining(discrepancy === 'different Runtime identity'
        ? 'original Runtime database identity and schemas' : 'complete original Native Run inventory'),
      transaction: { native: { status: 'unchanged' }, ui: { status: 'not-started' } }
    })
    expect(quit).not.toHaveBeenCalled()
    await f.originalIsKept()
    await daemon(f.sourceApp, f.socket, f.state)
    const original = new f.old.CtxmuxClient({ socketPath: f.socket })
    expect((await original.runtimeInfo()).runtimeId).toBe(f.original.runtimeId)
    await expectReplay(original, f.run.id)
  }, 30_000)

  it.each([
    ['outgoing', 'replay'], ['native', 'replay'],
    ['outgoing', 'exit code'], ['native', 'exit code']
  ])('rejects a resealed target with different %s evidence (%s) before quitting', async (mode, drift) => {
    const f = await fixture({ candidateAlreadyInstalled: true, exitCode: 7 })
    if (mode === 'native') {
      delete f.review.outgoingArtifact
      const source = f.review.coldConversion.source
      Reflect.deleteProperty(source, 'manifestSha256')
      Object.assign(source, { verifier: 'ctxmux.convert-state' })
    }
    if (drift === 'exit code') {
      changeExitCode(f.converted, f.run.id)
    } else {
      const replay = join(f.converted, 'replay')
      const files = await readdir(replay)
      expect(files).toHaveLength(1)
      const file = join(replay, files[0]!)
      const bytes = await readFile(file)
      const offset = bytes.indexOf('original')
      expect(offset).toBeGreaterThanOrEqual(0)
      bytes.write('modified', offset, 8)
      await writeFile(file, bytes)
    }
    const changedSeal = await sealColdRuntimeDirectory(f.converted)
    f.review.coldConversion.target.stateSha256 = changedSeal
    gui.pid = 4101
    const quit = vi.fn(async () => {
      gui.pid = 0
      return { wasRunning: true, pids: [4101], admissions: [] }
    })
    await expect(f.install({ quit })).rejects.toMatchObject({
      message: expect.stringContaining('retained replay differs'),
      transaction: { native: { status: 'unchanged' }, ui: { status: 'not-started' } }
    })
    expect(quit).not.toHaveBeenCalled()
    await f.expectNoCutover()
    expect(await sealColdRuntimeDirectory(f.state)).toBe(f.sourceSeal)
    expect(await sealColdRuntimeDirectory(f.converted)).toBe(changedSeal)
    await daemon(f.sourceApp, f.socket, f.state)
    await expectReplay(new f.old.CtxmuxClient({ socketPath: f.socket }), f.run.id, 7)
  }, 30_000)

  it('keeps a cancelled conversion locked against installation until its copy is detached', async () => {
    const f = await fixture({ candidateAlreadyInstalled: true })
    const beforeDetach = vi.fn(async () => {
      await expect(f.install()).rejects.toThrow('still has a Native writer')
      await f.expectNoCutover()
    })
    gui.beforeDiscardRename = beforeDetach
    await discardColdRuntimeCopy(f.converted, f.review.coldConversion.target.stateSha256)
    expect(beforeDetach).toHaveBeenCalledOnce()
    await expect(lstat(f.converted)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await sealColdRuntimeDirectory(f.state)).toBe(f.sourceSeal)
    await daemon(f.sourceApp, f.socket, f.state)
    const client = new f.old.CtxmuxClient({ socketPath: f.socket })
    expect((await client.runtimeInfo()).runtimeId).toBe(f.original.runtimeId)
    await expectReplay(client, f.run.id)
  }, 30_000)

  it.each([
    ['missing', undefined],
    ['the candidate itself', 'candidate'],
  ] as const)('keeps the same-artifact installation and state when the original artifact is %s', async (_label, replacement) => {
    const f = await fixture({ candidateAlreadyInstalled: true })
    f.review.outgoingArtifact = replacement === 'candidate' ? join(f.newApp, vendor) : undefined
    await expect(f.install()).rejects.toThrow(replacement
      ? 'does not match the selected outgoing and incoming Runtime artifacts'
      : 'needs the original Runtime artifact')
    await f.originalIsKept()
  }, 30_000)

  it('restores the same-artifact installation and original store after an exchange sync failure', async () => {
    const f = await fixture({ candidateAlreadyInstalled: true })
    gui.failureAfterExchange = dirname(f.state)
    await expect(f.repair('exchange-failure')).rejects.toMatchObject({ message: 'Private failure syncing the exchanged directory',
      transaction: { ui: { status: 'restored' }, native: { status: 'unchanged' } } })
    await expect(f.readRepair('exchange-failure')).resolves.toMatchObject({ operationId: 'exchange-failure',
      status: 'settled', ui: { status: 'restored' }, native: { status: 'unchanged' } })
    await f.originalIsKept()
    await daemon(f.sourceApp, f.socket, f.state)
    const client = new f.old.CtxmuxClient({ socketPath: f.socket })
    expect((await client.runtimeInfo()).runtimeId).toBe(f.original.runtimeId)
    await expectReplay(client, f.run.id)
  }, 30_000)

  const launchFailure = { stage: 'relaunch-original-app', reason: originalLaunchFailure,
    context: 'Reopening the original App could not be confirmed.' }
  it.each([
    ['relaunch fails', 'stop-semantic-host', hostStopFailure, launchFailure],
    ['relaunch fails after the candidate directory could not be installed', 'install-candidate-app', appInstallFailure, launchFailure],
    ['relaunch fails after the original App could not be moved', 'retain-original-app', appRetirementFailure, launchFailure],
    ['workbench is restored after the previous App directory cannot be prepared', 'prepare-original-app-retention', trashDirectoryFailure, null],
    ['workbench verification fails', 'stop-semantic-host', hostStopFailure, { stage: 'observe-original-workbench',
      reason: 'Workbench continuity is unconfirmed. The observed workbench differs from the outgoing preflight.',
      context: 'The reopened workbench could not be verified.' }],
    ['workbench is restored', 'stop-semantic-host', hostStopFailure, null]
  ] as const)('keeps the pre-cutover failure when the original App %s', async (_outcome, stage, reason, recovery) => {
    const f = await fixture({ candidateAlreadyInstalled: true })
    const originalApp = await lstat(f.oldApp)
    const operationId = `pre-cutover-${stage}-${recovery?.stage ?? 'restored'}`
    gui.pid = 4101
    if (stage === 'install-candidate-app') gui.failAppInstallAt = f.oldApp
    else if (stage === 'retain-original-app') gui.failAppRetirementAt = f.oldApp
    else if (stage === 'prepare-original-app-retention') gui.failTrashDirectoryAt = join(f.home, '.Trash')
    else gui.failHostStop = true
    const quit = vi.fn(async () => {
      gui.pid = 0
      return { wasRunning: true, pids: [4101], admissions: [] }
    })
    const launch = vi.fn(async (_app: string) => {
      if (recovery?.stage === 'relaunch-original-app') throw new Error(originalLaunchFailure)
      gui.pid = 4102
      if (recovery?.stage === 'observe-original-workbench') {
        gui.workspace = 'different-workspace'
        let now = Date.now()
        vi.spyOn(Date, 'now').mockImplementation(() => now += 300_000)
      }
      return [gui.pid]
    })
    const failure = { stage, reason }
    const uiStatus = recovery ? 'unknown' : 'restored'
    await expect(f.repair(operationId, undefined, undefined, { quit, launch })).rejects.toMatchObject({
      message: failure.reason, transaction: { native: { status: 'unchanged' }, ui: { status: uiStatus, failure } }
    })
    const receipt = await f.readRepair(operationId)
    expect(receipt).toMatchObject({ operationId, status: 'settled', native: { status: 'unchanged' },
      ui: { status: uiStatus, failure } })
    if (recovery) {
      const { context, ...recoveryFailure } = recovery
      expect(receipt.ui.recoveryFailure).toEqual(recoveryFailure)
      expect(receipt.issue).toBe(`${failure.reason} ${context} ${recoveryFailure.reason}`)
    } else {
      expect(receipt.ui).not.toHaveProperty('recoveryFailure')
      expect(receipt.issue).toBe(reason)
    }
    expect(quit).toHaveBeenCalledOnce()
    expect(launch).toHaveBeenCalledExactlyOnceWith(f.oldApp)
    expect((await lstat(f.oldApp)).ino).toBe(originalApp.ino)
    await f.originalIsKept()
    await daemon(f.sourceApp, f.socket, f.state)
    const client = new f.old.CtxmuxClient({ socketPath: f.socket })
    expect((await client.runtimeInfo()).runtimeId).toBe(f.original.runtimeId)
    await expectReplay(client, f.run.id)
  }, 30_000)

  it('queries the original same-App repair after cold activation and refuses to reapply it', async () => {
    const f = await fixture({ candidateAlreadyInstalled: true })
    const result = await f.repair('original-repair', async () => {
      await expect(f.readRepair('original-repair')).resolves.toMatchObject({ operationId: 'original-repair', status: 'unknown' })
      await expect(f.retireRepair('original-repair')).rejects.toMatchObject({
        stdout: expect.stringContaining('repair operation already exists')
      })
      await expect(f.repair('original-repair')).rejects.toThrow('Runtime repair operation already exists')
      await f.originalIsKept()
    })
    expect(result).toMatchObject({ operationId: 'original-repair', publication: 'confirmed', status: 'settled',
      native: { status: 'committed', coldConversion: { runtimeId: f.original.runtimeId, originalRuns: 1 } } })
    await expect(f.readRepair('original-repair')).resolves.toMatchObject({ reviewDigest: result.reviewDigest, native: result.native })
    await expect(f.repair('original-repair')).rejects.toThrow('Runtime repair operation already exists')
    expect(f.launch).toHaveBeenCalledOnce()
    await expectReplay(new f.next.CtxmuxClient({ socketPath: f.socket }), f.run.id)
    expect(await sealColdRuntimeDirectory(f.converted)).toBe(f.sourceSeal)
  }, 30_000)

  it.each([false, true])('reconciles an unclaimed repair without applying it or blocking a later confirmed review (container exists: %s)', async containerExists => {
    const f = await fixture({ candidateAlreadyInstalled: true })
    const originalOperation = containerExists ? 'original-unpublished-claim' : 'original-unclaimed-repair'
    const reviewBytes = JSON.stringify(f.review)
    const reviewDigest = sha(Buffer.from(reviewBytes))
    await writeFile(reviewPath, reviewBytes)
    if (containerExists) {
      const unfinished = join(dirname(reviewPath), '.agentmux-runtime-repairs', originalOperation, '.receipt-unpublished')
      await mkdir(unfinished, { recursive: true, mode: 0o700 })
      await writeFile(join(unfinished, 'entry'), '{"schema":', { mode: 0o600 })
    }
    await expect(f.readRepair(originalOperation)).resolves.toBeNull()
    await expect(f.retireRepair(originalOperation, reviewDigest)).resolves.toMatchObject({
      operationId: originalOperation, reviewDigest, status: 'settled', publication: 'confirmed',
      native: { status: 'unchanged' }, ui: { status: 'not-started' }
    })
    await expect(f.repair(originalOperation)).rejects.toThrow('repair operation already exists')
    await f.originalIsKept()
    await expect(f.repair('retry-' + originalOperation)).resolves.toMatchObject({ native: { status: 'committed' } })
    await expect(f.readRepair(originalOperation)).resolves.toMatchObject({
      operationId: originalOperation, reviewDigest, native: { status: 'unchanged' }, ui: { status: 'not-started' }
    })
    await expectReplay(new f.next.CtxmuxClient({ socketPath: f.socket }), f.run.id)
  }, 30_000)

  it('reconciles an unclaimed repair using the same exclusive claim as the detached installer', async () => {
    const f = await fixture({ candidateAlreadyInstalled: true })
    const operationId = 'original-racing-repair'
    const install = vi.fn(async () => ({ native: { status: 'committed' }, ui: { status: 'committed' } }))
    await writeFile(reviewPath, JSON.stringify(f.review))
    const results = await Promise.allSettled([
      repairInstalledRuntime(reviewPath, operationId, { homeDirectory: f.home, install }),
      repairInstalledRuntime(reviewPath, operationId, { homeDirectory: f.home, retireUnstarted: true, install })
    ])
    const accepted = results.find(result => result.status === 'fulfilled')
    const rejected = results.find(result => result.status === 'rejected')
    expect(accepted).toBeDefined()
    expect(rejected?.reason).toEqual(expect.objectContaining({ message: expect.stringContaining('repair operation already exists') }))
    expect(install).toHaveBeenCalledTimes(accepted?.value.native.status === 'committed' ? 1 : 0)
    await expect(f.readRepair(operationId)).resolves.toMatchObject({ native: accepted?.value.native })
  }, 15_000)

  it('keeps a confirmed no-change receipt when the review changes after confirmation', async () => {
    const f = await fixture({ candidateAlreadyInstalled: true })
    const digest = sha(Buffer.from(JSON.stringify(f.review)))
    f.review.outgoingArtifact = join(f.newApp, vendor)
    await expect(f.repair('changed-review', undefined, digest)).rejects.toThrow('changed after confirmation')
    await expect(f.readRepair('changed-review')).resolves.toMatchObject({
      operationId: 'changed-review', reviewDigest: digest, status: 'settled',
      ui: { status: 'not-started' }, native: { status: 'unchanged' }
    })
    await f.originalIsKept()
  }, 30_000)

  it('reads cold eligibility without touching irrelevant receipts, prior Apps or checkpointed database copies', async () => {
    const f = await fixture({ candidateAlreadyInstalled: true })
    const { inspectColdRuntimeRepair } = await import('../scripts/package-runtime-upgrade.mjs')
    async function observe() {
      gui.eligibilityIo = []
      try {
        await expect(inspectColdRuntimeRepair(f.oldApp, process.env)).resolves.toMatchObject({ state: 'available', sourceSchema: 6 })
        return gui.eligibilityIo.slice()
      } finally { gui.eligibilityIo = undefined }
    }
    const baseline = await observe()
    const trash = join(f.home, '.Trash')
    await mkdir(trash)
    for (let index = 1; index <= 24; index++) {
      await writeFile(join(dirname(f.socket), `owner-${index.toString(16).padStart(64, '0')}.json`), '{}')
      await mkdir(join(trash, `AgentMux-other-${index}.app`))
    }
    const withHistory = await observe()
    expect(withHistory).toEqual(baseline)
    expect(withHistory).toEqual([`read ${join(f.oldApp, vendor, 'manifest.json')}`])
    await f.originalIsKept()
  }, 30_000)

  it('upgrades after reboot without a retained App or transient owner receipt', async () => {
    const f = await fixture({ candidateAlreadyInstalled: true })
    const { inspectColdRuntimeRepair, prepareColdRuntimeRepair } = await import('../scripts/package-runtime-upgrade.mjs')
    await expect(inspectColdRuntimeRepair(f.oldApp, process.env)).resolves.toMatchObject({
      state: 'available', sourceSchema: 6
    })
    await rm(f.sourceApp, { recursive: true })
    const preparation = await prepareColdRuntimeRepair(f.oldApp, f.home, process.env, 'automatic-repair')
    expect(preparation).toMatchObject({ sourceSchema: 6, targetSchema: 12, runtimeId: f.original.runtimeId, originalRuns: 1 })
    const review = JSON.parse(await readFile(preparation.reviewFile, 'utf8'))
    expect(review.outgoingArtifact).toBeUndefined()
    expect(review.coldConversion.source.verifier).toBe('ctxmux.convert-state')
    expect(await sealColdRuntimeDirectory(f.state)).toBe(f.sourceSeal)
    const result = await repairInstalledRuntime(preparation.reviewFile, 'automatic-repair', {
      homeDirectory: f.home, expectedReviewDigest: preparation.digest,
      install: (app: string, options: Parameters<typeof installApplication>[1]) => installApplication(app, { ...options, launch: f.launch })
    })
    expect(result).toMatchObject({ operationId: 'automatic-repair', native: { status: 'committed',
      coldConversion: { runtimeId: f.original.runtimeId, originalRuns: 1 } } })
    await expectReplay(new f.next.CtxmuxClient({ socketPath: f.socket }), f.run.id)
  }, 30_000)

  it('restores the original package and state if publication fails before admitting a writer', async () => {
    const f = await fixture()
    gui.failureAfterExchange = dirname(f.state)
    await expect(f.install()).rejects.toMatchObject({ message: 'Private failure syncing the exchanged directory',
      transaction: { ui: { status: 'restored' }, native: { status: 'unchanged' } } })
    await f.originalIsKept()
    await daemon(f.oldApp, f.socket, f.state)
    const client = new f.old.CtxmuxClient({ socketPath: f.socket })
    expect((await client.runtimeInfo()).runtimeId).toBe(f.original.runtimeId)
    await expectReplay(client, f.run.id)
  }, 20_000)

  it.each([
    ['unsettled output', /unsettled Run/, (review: any) => { review.runs[0].committed-- }],
    ['wrong delivery', /does not match the selected outgoing and incoming/, (review: any) => { review.target.manifestSha256 = '0'.repeat(64) }],
    ['wrong reviewed Runtime', /must name the same original Runtime/, (review: any) => { review.target.runtimeId = 'different-runtime' }]
  ] as const)('preserves the original app and store for %s', async (_label, reason, mutate) => {
    const f = await fixture()
    mutate(f.review.coldConversion)
    await expect(f.install()).rejects.toThrow(reason)
    await f.originalIsKept()
  }, 20_000)

  it('keeps the original state when the Native converter could not publish its destination', async () => {
    const f = await fixture()
    // The destination already exists. The exact Native converter must refuse
    // publication without replacing either this directory or the source.
    await expect(exec(join(f.newApp, vendor, 'bin/ctxmuxd'), ['convert-state', f.state, f.converted]))
      .rejects.toMatchObject({ stderr: expect.stringContaining('destination already exists') })
    delete (f.review.coldConversion as { conversion?: unknown }).conversion
    await expect(f.install()).rejects.toThrow('successful Native conversion receipt')
    await f.originalIsKept()
  }, 20_000)

  it('retains both pairs when activation may have admitted a Native writer', async () => {
    const f = await fixture()
    gui.failAfterLaunch = true
    const error = await f.install().catch((failure: Error & { transaction: any }) => failure)
    expect(error).toMatchObject({ transaction: {
      ui: { status: 'unknown' },
      native: { status: 'unknown', previousStateDirectory: f.converted }
    } })
    expect((await readPackageIdentity(error.transaction.previous)).sourceCommit).toBe('b'.repeat(40))
    expect((await readPackageIdentity(f.oldApp)).sourceCommit).toBe('c'.repeat(40))
    expect(await sealColdRuntimeDirectory(f.converted)).toBe(f.sourceSeal)
    await expectReplay(new f.next.CtxmuxClient({ socketPath: f.socket }), f.run.id)
  }, 20_000)

  it('holds current state when the old Native listener is still serving', async () => {
    const f = await fixture()
    await daemon(f.oldApp, f.socket, f.state)
    await expect(f.install()).rejects.toThrow('existing or unconfirmed listener')
    expect((await readPackageIdentity(f.oldApp)).sourceCommit).toBe('b'.repeat(40))
    const client = new f.old.CtxmuxClient({ socketPath: f.socket })
    expect((await client.runtimeInfo()).runtimeId).toBe(f.original.runtimeId)
    await expectReplay(client, f.run.id)
  }, 20_000)

  it('keeps a Native writer that owns the original directory through another socket', async () => {
    const f = await fixture()
    const otherSocket = join(dirname(f.socket), 'other.sock')
    const owner = await daemon(f.oldApp, otherSocket, f.state)
    const client = new f.old.CtxmuxClient({ socketPath: otherSocket })
    const original = await client.runtimeInfo()
    const originalDirectory = await lstat(f.state, { bigint: true })

    await expect(f.install()).rejects.toThrow('still has a Native writer')
    await f.expectNoCutover()
    expect(owner.exitCode).toBeNull()
    expect(await lstat(f.state, { bigint: true })).toMatchObject({ dev: originalDirectory.dev, ino: originalDirectory.ino })
    expect(await client.runtimeInfo()).toMatchObject({ runtimeId: f.original.runtimeId, daemonInstanceId: original.daemonInstanceId })
    await expectReplay(client, f.run.id)
    expect(await sealColdRuntimeDirectory(f.converted)).toBe(f.review.coldConversion.target.stateSha256)
  }, 30_000)

  it('keeps both directories if the converted state changes after review', async () => {
    const f = await fixture()
    const lateFile = join(f.converted, 'late-write')
    await writeFile(lateFile, 'changed after the review')
    const changedSeal = await sealColdRuntimeDirectory(f.converted)

    await expect(f.install()).rejects.toThrow('does not match its verified cold conversion seal')
    await f.expectNoCutover()
    expect(await sealColdRuntimeDirectory(f.state)).toBe(f.sourceSeal)
    expect(await sealColdRuntimeDirectory(f.converted)).toBe(changedSeal)
  }, 30_000)
  })
})
