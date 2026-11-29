import { fixturePath } from './helpers/fixture-values.js'
import { runtimeWorkspacePackages } from './helpers/runtime-workspace-packages.js'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { cp, mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createConnection, createServer, type Server, type Socket } from 'node:net'
import { createRequire } from 'node:module'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'

import { CtxmuxClient } from '@ctxmux/sdk'
import { CTXMUX_MANIFEST_SHA256, ctxmuxOwnerReceiptPath } from '../src/runtime-paths.js'

const execFileAsync = promisify(execFile)
const repositoryRoot = resolve(import.meta.dirname, '../../..')
const packedConsumerFixture = fileURLToPath(new URL('./fixtures/packed-consumer.mjs', import.meta.url))
const compatibleRuntimeFixture = fileURLToPath(new URL('./fixtures/ctxmux-compatible-runtime.mjs', import.meta.url))
const controlFixture = fileURLToPath(new URL('./fixtures/ctxmux-terminal-control.mjs', import.meta.url))
const stubbornFixture = fileURLToPath(new URL('./fixtures/stubborn-process-tree.mjs', import.meta.url))
const fakeCodexFixture = fileURLToPath(new URL('./fixtures/fake-codex-cli.mjs', import.meta.url))
const lifecycleCrashFixture = fileURLToPath(new URL('./fixtures/lifecycle-crash-worker.mjs', import.meta.url))
const promptCrashFixture = fileURLToPath(new URL('./fixtures/prompt-submit-crash-worker.mjs', import.meta.url))
const interactionCrashFixture = fileURLToPath(new URL('./fixtures/interaction-response-crash-worker.mjs', import.meta.url))
const ownerReceiptFailurePreloadFixture = fileURLToPath(new URL('./fixtures/ctxmux-owner-receipt-failure.mjs', import.meta.url))
const ownerRelocationFixture = fileURLToPath(new URL('./fixtures/ctxmux-owner-relocation.mjs', import.meta.url))
const liveRuntimeFenceFixture = fileURLToPath(new URL('./fixtures/ctxmux-live-runtime-fence.mjs', import.meta.url))
const stopResponseLossFixture = fileURLToPath(new URL('./fixtures/ctxmux-stop-response-loss-worker.mjs', import.meta.url))
const stopRecoveryFixture = fileURLToPath(new URL('./fixtures/ctxmux-stop-recovery-worker.mjs', import.meta.url))
const ctxmuxRuntimeId = createHash('sha256').update(CTXMUX_MANIFEST_SHA256).digest('hex').slice(0, 24)
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => await rm(root, { recursive: true, force: true })))
})

/**
 * 等打包出来的 ctxmuxd 起来接受 ping。
 *
 * **没有挂钟预算。** 三条真正的终止条件都在环内：spawn 失败、进程自己退出、ping 成功。这三条覆盖了
 * 所有失败模式，剩下的"还没起来"只是慢。上界由外层持有——这条 it 自己声明了 240 秒。
 *
 * 原先环上另有一个 5 秒 deadline。它在机器被压满时会**先于**外层触发，把"慢"报成"起不来"：实测
 *  负载 ~120 时，同一份构建里解一个 84KB tarball 花了 3 分 42 秒挂钟而只用 0.01 秒 CPU，
 * 纯调度饥饿。两个预算守同一件事时，短的那个只贡献假阴性。
 *
 * ping 自身保留 `timeout`：那是**对端可能永不回答**的调用（socket 在但守护进程卡住），而这一层的
 * 循环会重试，所以砍掉一次慢 ping 不丢信息。这正是挂钟预算该用的地方，与上面那个删掉的不同。
 */
async function waitForDaemonReady(
  path: string,
  cliPath: string,
  daemon: ReturnType<typeof spawn>,
  stderr: () => string,
  spawnError: () => Error | null
): Promise<void> {
  for (;;) {
    if (spawnError()) throw spawnError()
    if (daemon.exitCode !== null || daemon.signalCode !== null) {
      throw new Error(`Packed ctxmuxd exited before readiness: ${stderr()}`)
    }
    try {
      if ((await stat(path)).isSocket()) {
        await execFileAsync(cliPath, ['--socket', path, 'ping'], {
          timeout: 2_000,
          maxBuffer: 64 * 1024
        })
        return
      }
    } catch {}
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 20))
  }
}

type DaemonProcess = {
  pid: number
  socketPath: string
  stateDirectory: string
}

function processIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return true
    throw error
  }
}

async function daemonProcesses(daemonPath: string, runtimeDirectory: string): Promise<DaemonProcess[]> {
  const result = await execFileAsync('ps', ['-axo', 'pid=,command='], {
    timeout: 5_000,
    maxBuffer: 4 * 1024 * 1024
  })
  return result.stdout.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(.+)$/u.exec(line)
    if (!match) return []
    const args = match[2]!.trim().split(/\s+/u)
    const executableIndex = args.indexOf(daemonPath)
    const socketIndex = args.indexOf('--socket')
    const stateIndex = args.indexOf('--state-dir')
    const socketPath = args[socketIndex + 1]
    const stateDirectory = args[stateIndex + 1]
    if (
      executableIndex < 0 ||
      socketIndex < 0 ||
      stateIndex < 0 ||
      !socketPath?.startsWith(runtimeDirectory) ||
      !stateDirectory?.startsWith(runtimeDirectory)
    ) return []
    return [{
      pid: Number(match[1]),
      socketPath,
      stateDirectory
    }]
  })
}

async function waitForDaemonProcess(
  daemonPath: string,
  runtimeDirectory: string
): Promise<DaemonProcess> {
  const deadline = Date.now() + 5_000
  while (Date.now() <= deadline) {
    const processes = await daemonProcesses(daemonPath, runtimeDirectory)
    if (processes.length === 1) return processes[0]!
    if (processes.length > 1) throw new Error('Multiple packed ctxmuxd owners share one runtime root.')
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 20))
  }
  throw new Error('AgentMux did not activate its packed ctxmuxd owner.')
}

async function stopDaemon(daemon: DaemonProcess): Promise<void> {
  try {
    process.kill(daemon.pid, 'SIGTERM')
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error
  }
  const deadline = Date.now() + 5_000
  while (Date.now() <= deadline) {
    try {
      process.kill(daemon.pid, 0)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return
      throw error
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 20))
  }
  throw new Error(`CtxMux daemon ${daemon.pid} did not stop.`)
}

async function stopDaemonRuns(cliPath: string, daemon: DaemonProcess): Promise<void> {
  const listed = await execFileAsync(cliPath, ['--socket', daemon.socketPath, 'list'], {
    timeout: 5_000,
    maxBuffer: 4 * 1024 * 1024
  })
  const runningRunIds = listed.stdout.split('\n').flatMap((line) => {
    const [runId, state] = line.split('\t')
    return runId && state === 'running' ? [runId] : []
  })
  const stopped = await Promise.allSettled(runningRunIds.map(async (runId) => {
    await execFileAsync(cliPath, ['--socket', daemon.socketPath, 'stop', runId], {
      timeout: 10_000,
      maxBuffer: 256 * 1024
    })
  }))
  const errors = stopped.flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
  if (errors.length > 0) {
    throw new AggregateError(errors, 'Packed consumer cleanup could not stop every live CtxMux Run.')
  }
}

async function stopDaemonAndRuns(cliPath: string, daemon: DaemonProcess): Promise<void> {
  let failure: unknown = null
  try {
    await stopDaemonRuns(cliPath, daemon)
  } catch (error) {
    failure = error
  }
  try {
    await stopDaemon(daemon)
  } catch (error) {
    failure = failure
      ? new AggregateError([failure, error], 'Packed consumer Run and daemon cleanup both failed.')
      : error
  }
  if (failure) throw failure
}

async function waitForNoDaemon(daemonPath: string, runtimeDirectory: string): Promise<void> {
  const deadline = Date.now() + 5_000
  while (Date.now() <= deadline) {
    if ((await daemonProcesses(daemonPath, runtimeDirectory)).length === 0) return
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 20))
  }
  throw new Error('AgentMux left a ctxmuxd process after failed owner receipt commit.')
}

async function readJsonLine(
  lines: AsyncIterator<string>,
  label: string
): Promise<Record<string, unknown>> {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const result = await Promise.race([
      lines.next(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}.`)), 5_000)
      })
    ])
    if (result.done) throw new Error(`Packed child closed before ${label}.`)
    const parsed: unknown = JSON.parse(result.value)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error(`Packed child emitted an invalid ${label}.`)
    }
    return parsed as Record<string, unknown>
  } finally {
    if (timer) clearTimeout(timer)
  }
}

type StopResponseLossProxy = {
  dropped: Promise<void>
  restore(): Promise<void>
}

async function installStopResponseLossProxy(socketPath: string): Promise<StopResponseLossProxy> {
  const upstreamPath = join(dirname(socketPath), `.stop-${randomUUID().slice(0, 8)}.sock`)
  await rename(socketPath, upstreamPath)
  const pairs = new Set<{ downstream: Socket; upstream: Socket }>()
  let settled = false
  let resolveDropped!: () => void
  let rejectDropped!: (error: Error) => void
  const dropped = new Promise<void>((resolve, reject) => {
    resolveDropped = resolve
    rejectDropped = reject
  })
  void dropped.catch(() => {})
  const fail = (error: Error): void => {
    if (settled) return
    settled = true
    rejectDropped(error)
  }
  const server: Server = createServer((downstream) => {
    const upstream = createConnection(upstreamPath)
    const pair = { downstream, upstream }
    pairs.add(pair)
    let requestWindow = ''
    let responseBuffer = ''
    let recoverableStopRequested = false
    const remove = (): void => { pairs.delete(pair) }
    downstream.on('data', (chunk: Buffer) => {
      requestWindow = `${requestWindow}${chunk.toString('utf8')}`.slice(-64 * 1024)
      if (requestWindow.includes('"type":"attach_recoverable_stop"')) {
        recoverableStopRequested = true
      }
      if (!upstream.destroyed) upstream.write(chunk)
    })
    upstream.on('data', (chunk: Buffer) => {
      responseBuffer += chunk.toString('utf8')
      while (true) {
        const newline = responseBuffer.indexOf('\n')
        if (newline < 0) return
        const line = responseBuffer.slice(0, newline)
        responseBuffer = responseBuffer.slice(newline + 1)
        let frame: unknown = null
        try { frame = JSON.parse(line) } catch {}
        if (
          recoverableStopRequested &&
          typeof frame === 'object' &&
          frame !== null &&
          !Array.isArray(frame) &&
          (frame as { type?: unknown }).type === 'response'
        ) {
          if (!settled) {
            settled = true
            resolveDropped()
          }
          downstream.destroy()
          upstream.destroy()
          return
        }
        if (!downstream.destroyed) downstream.write(`${line}\n`)
      }
    })
    downstream.once('error', (error) => {
      upstream.destroy()
      if (!recoverableStopRequested) fail(error)
    })
    upstream.once('error', (error) => {
      downstream.destroy()
      if (!recoverableStopRequested) fail(error)
    })
    downstream.once('close', remove)
    upstream.once('close', remove)
    downstream.once('end', () => upstream.end())
    upstream.once('end', () => downstream.end())
  })
  server.once('error', fail)
  try {
    server.listen(socketPath)
    await once(server, 'listening')
  } catch (error) {
    await rm(socketPath, { force: true })
    await rename(upstreamPath, socketPath)
    throw error
  }
  let restored = false
  return {
    dropped,
    async restore() {
      if (restored) return
      restored = true
      for (const pair of pairs) {
        pair.downstream.destroy()
        pair.upstream.destroy()
      }
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
      await rm(socketPath, { force: true })
      await rename(upstreamPath, socketPath)
    }
  }
}

describe.runIf(process.platform === 'darwin' && process.arch === 'arm64')(
  'packed @agentmux/core ctxmux consumer',
  () => {
    it('runs the Shell vertical outside the checkout with the pinned SDK and binaries', async () => {
      const root = await realpath(await mkdtemp(fixturePath("tmp/agentmux-packed-ctxmux-")))
      roots.push(root)
      const packDirectory = join(root, 'pack')
      const packWorkspace = join(root, 'pack-workspace')
      const consumerDirectory = join(root, 'consumer')
      const testUid = `t${process.pid}-${randomUUID().slice(0, 8)}`
      const runtimeDirectory = join('/private/tmp', `amx-${testUid}-${ctxmuxRuntimeId}`)
      roots.push(runtimeDirectory)
      await Promise.all([
        mkdir(packDirectory),
        mkdir(packWorkspace),
        mkdir(consumerDirectory, { recursive: true }),
        mkdir(join(consumerDirectory, 'bin'), { recursive: true }),
        mkdir(join(root, 'helpers')),
        mkdir(runtimeDirectory, { mode: 0o700 })
      ])
      await writeFile(join(consumerDirectory, 'package.json'), JSON.stringify({
        name: 'agentmux-external-consumer',
        private: true,
        type: 'module'
      }))

      // Pack the existing artifacts in an owned workspace. A prepack must never rebuild shared
      // dist while other consumers read it. pnpm supplies the actual publish-time workspace
      // dependency conversion; npm pack would retain workspace:* and produce an unusable Core.
      await cp(join(repositoryRoot, 'pnpm-workspace.yaml'), join(packWorkspace, 'pnpm-workspace.yaml'))
      async function pack(directory: string): Promise<{ filename: string; files: Array<{ path: string }> }> {
        try {
          const result = await execFileAsync('pnpm', ['pack', '--pack-destination', packDirectory, '--json'], {
            cwd: join(packWorkspace, 'packages', directory), maxBuffer: 8 * 1024 * 1024
          })
          return JSON.parse(result.stdout)
        } catch (error) {
          const failure = error as { stdout?: string; stderr?: string; message: string }
          throw new Error(`Private ${directory} publish pack failed:\n${failure.stdout ?? ''}${failure.stderr ?? ''}${failure.message}`)
        }
      }
      const manifests = new Map<string, { name: string; version: string; files: string[]; scripts?: Record<string, string>; dependencies?: Record<string, string>; os?: string[]; cpu?: string[] }>()
      const workspacePackages = await runtimeWorkspacePackages(join(repositoryRoot, 'packages/core'))
      for (const { directory, source, manifest } of workspacePackages) {
        const destination = join(packWorkspace, 'packages', directory)
        expect(manifest.files.length).toBeGreaterThan(0)
        manifests.set(manifest.name, manifest)
        await mkdir(destination, { recursive: true })
        for (const file of manifest.files) await cp(join(source, file), join(destination, file), { recursive: true })
        const privateManifest = structuredClone(manifest)
        if (privateManifest.scripts) delete privateManifest.scripts.prepack
        await writeFile(join(destination, 'package.json'), JSON.stringify(privateManifest))
      }
      const sourceManifest = manifests.get('@agentmux/core')!
      // Reproduce the workspace link inside the owned copy; pnpm reads its version to publish
      // workspace:*. The external consumer below installs tarballs, never this link or checkout.
      const workspaceByName = new Map(workspacePackages.map(item => [item.manifest.name, item]))
      for (const item of workspacePackages) for (const [name, version] of Object.entries(item.manifest.dependencies ?? {})) {
        if (!version.startsWith('workspace:')) continue
        const target = workspaceByName.get(name)!
        const link = join(packWorkspace, 'packages', item.directory, 'node_modules', name)
        await mkdir(dirname(link), { recursive: true })
        await symlink(relative(dirname(link), join(packWorkspace, 'packages', target.directory)), link)
      }
      const workspaceArchives: string[] = []
      for (const item of workspacePackages) {
        if (item.manifest.name === '@agentmux/core') continue
        const packed = await pack(item.directory)
        if (item.manifest.name === '@agentmux/demand') expect(packed.files.map(file => file.path)).toContain('dist/src/goals.js')
        workspaceArchives.push(resolve(packDirectory, packed.filename))
      }

      // Artifact freshness remains the global setup's responsibility. These deterministic local
      // packing/install steps share the owning test deadline, never a shorter competing budget.
      // 下面这些 `execFileAsync` 都没有挂钟预算，判据同 `waitForDaemonReady` 那段（见 :92 起）：
      // npm 的 pack/install、tsc、以及本测试自己起的那几个 worker fixture，都是**本机对固定输入的
      // 确定性步骤**——它们一定会答，被压满时只是慢。期限由外层 `it(…, 240_000)` 持有；再插一个更短的
      // 预算只贡献假阴性，而且 `execFile` 的超时错误从不说自己是超时，会把「慢」伪装成「坏」。
      // 保留 `timeout` 的是另一类：`ps`、以及经 socket 找/停守护进程那几处——socket 在而进程卡住时，
      // 对端可能永不回答。
      const metadata = await pack('core')
      const packedArchive = resolve(packDirectory, metadata.filename)
      // Provide the locked installed dependency graph, including native prebuilds, as ordinary
      // tarballs. An offline external consumer must not depend on an incidental npm cache.
      const { packExternalRuntimeDependencies } = await import(/* @vite-ignore */ new URL('./helpers/offline-package-archives.mjs', import.meta.url).href)
      const dependencyArchives: string[] = await packExternalRuntimeDependencies(workspacePackages, packDirectory)
      expect(dependencyArchives.length).toBeGreaterThan(0)
      const packedPaths = metadata.files.map((file) => file.path)
      expect(packedPaths).not.toContain('bin/agentmux')
      expect(packedPaths).toContain('bin/amux')
      expect(packedPaths).toContain('dist/sharing.js')
      expect(packedPaths).toContain('dist/sharing.d.ts')
      expect(packedPaths).not.toContain('bin/agentmuxd.js')
      expect(packedPaths).toContain('dist/index.d.ts')
      expect(packedPaths).toContain('vendor/ctxmux/darwin-arm64/manifest.json')
      expect(packedPaths).toContain('vendor/ctxmux/darwin-arm64/ctxmux-sdk-0.0.0.tgz')
      expect(packedPaths).toContain('vendor/ctxmux/darwin-arm64/bin/ctxmux')
      expect(packedPaths).toContain('vendor/ctxmux/darwin-arm64/bin/ctxmuxd')
      expect(packedPaths.some((path) => /agentmuxd|daemon-protocol|node-pty/u.test(path))).toBe(false)

      await execFileAsync('npm', [
        'install',
        '--offline',
        '--cache', join(root, 'consumer-cache'),
        '--ignore-scripts',
        '--no-package-lock',
        '--no-save',
        ...dependencyArchives,
        ...workspaceArchives,
        packedArchive
      ], {
        cwd: consumerDirectory,
        maxBuffer: 8 * 1024 * 1024
      })
      await Promise.all([
        cp(packedConsumerFixture, join(consumerDirectory, 'packed-consumer.mjs')),
        cp(new URL('./helpers/fixture-epoch.mjs', import.meta.url), join(root, 'helpers', 'fixture-epoch.mjs')),
        cp(new URL('./fixtures/desktop-focus-facts.ts', import.meta.url), join(consumerDirectory, 'desktop-focus-facts.ts')),
        cp(new URL('./fixtures/packed-public-rpc.mjs', import.meta.url), join(consumerDirectory, 'packed-public-rpc.mjs')),
        cp(compatibleRuntimeFixture, join(consumerDirectory, 'ctxmux-compatible-runtime.mjs')),
        cp(controlFixture, join(consumerDirectory, 'ctxmux-terminal-control.mjs')),
        cp(stubbornFixture, join(consumerDirectory, 'stubborn-process-tree.mjs')),
        cp(fakeCodexFixture, join(consumerDirectory, 'bin', 'codex')),
        cp(lifecycleCrashFixture, join(consumerDirectory, 'lifecycle-crash-worker.mjs')),
        cp(new URL('./fixtures/packed-crash-session.mjs', import.meta.url), join(consumerDirectory, 'packed-crash-session.mjs')),
        cp(promptCrashFixture, join(consumerDirectory, 'prompt-submit-crash-worker.mjs')),
        cp(interactionCrashFixture, join(consumerDirectory, 'interaction-response-crash-worker.mjs')),
        cp(ownerReceiptFailurePreloadFixture, join(consumerDirectory, 'ctxmux-owner-receipt-failure.mjs')),
        cp(ownerRelocationFixture, join(consumerDirectory, 'ctxmux-owner-relocation.mjs')),
        cp(liveRuntimeFenceFixture, join(consumerDirectory, 'ctxmux-live-runtime-fence.mjs')),
        cp(stopResponseLossFixture, join(consumerDirectory, 'ctxmux-stop-response-loss-worker.mjs')),
        cp(stopRecoveryFixture, join(consumerDirectory, 'ctxmux-stop-recovery-worker.mjs'))
      ])

      const packageRoot = join(consumerDirectory, 'node_modules', '@agentmux', 'core')
      const resolvedPackageRoot = await realpath(packageRoot)
      expect(resolvedPackageRoot.startsWith(consumerDirectory)).toBe(true)
      expect(resolvedPackageRoot.startsWith(repositoryRoot)).toBe(false)
      // npm strips executable bits from ordinary files. Run only the packed Core's
      // install lifecycle to verify and prepare its Native binaries, keeping dependency scripts off.
      await execFileAsync('npm', ['rebuild', '@agentmux/core', '--offline', '--cache', join(root, 'consumer-cache')], {
        cwd: consumerDirectory
      })
      const consumerRequire = createRequire(join(consumerDirectory, 'package.json'))
      const vectors = await realpath(consumerRequire.resolve('@agentmux/terminal-semantics/conformance.json'))
      expect(vectors.startsWith(consumerDirectory + '/')).toBe(true)
      expect(await readFile(vectors, 'utf8')).toBe(await readFile(join(repositoryRoot, 'packages/terminal-semantics/conformance.json'), 'utf8'))
      // Simulate an npm install whose external dependency is the stock registry artifact.
      // The Core executable must reach the patched parser shipped inside terminal-semantics.
      const externalHeadless = consumerRequire.resolve('@xterm/headless')
      const parkedHeadless = externalHeadless + '.test-displaced'
      await rename(externalHeadless, parkedHeadless)
      try {
        await execFileAsync(process.execPath, ['--input-type=module', '-e', `
          import assert from 'node:assert/strict'
          import { AgentTerminalScreen } from './node_modules/@agentmux/core/dist/agent-terminal-screen.js'
          import conformance from '@agentmux/terminal-semantics/conformance.json' with { type: 'json' }
          const original = conformance.vectors.find(vector => vector.id === 'off-wide-then-combine')
          assert.ok(original?.steps.length >= 3)
          const { cols, rows } = original.size
          const steps = original.steps.map(step => ({ ...step, bytes: Buffer.from(step.output, 'base64') }))
          for (const split of [false, true]) {
            const screen = new AgentTerminalScreen(cols, rows)
            try {
              let startByte = 0
              for (const step of steps) {
                for (const dataBytes of split ? Array.from(step.bytes, byte => Uint8Array.of(byte)) : [step.bytes]) {
                  const endByte = startByte + dataBytes.byteLength
                  await screen.write({ startByte, endByte, dataBytes })
                  startByte = endByte
                }
                const snapshot = screen.snapshot()
                assert.deepEqual(snapshot.cursor, step.cursor)
                for (const { row, column, chars, width } of step.cells) {
                  assert.equal(snapshot.lines[row].cells[column].chars, chars)
                  const active = screen.terminal.buffer.active
                  assert.equal(active.getLine(active.baseY + row).getCell(column).getWidth(), width)
                }
              }
            } finally { screen.dispose() }
          }
        `], { cwd: consumerDirectory, timeout: 10_000 })
      } finally {
        await rename(parkedHeadless, externalHeadless)
      }
      const installedManifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
      expect(installedManifest).toMatchObject({
        license: 'UNLICENSED',
        repository: {
          type: 'git',
          url: 'git+ssh://git@github.com/bagakit/agentmux.git',
          directory: 'packages/core'
        },
        engines: { node: '>=24.0.0' },
        exports: {
          '.': { types: './dist/index.d.ts', import: './dist/index.js' },
          './runtime': { types: './dist/runtime.d.ts', import: './dist/runtime.js' }
        },
        bin: {
          amux: './bin/amux',
          ctxmux: './bin/ctxmux',
          ctxmuxd: './bin/ctxmuxd',
          'agentmux-runtime': './bin/agentmux-runtime'
        }
      })
      expect(installedManifest.os).toEqual(sourceManifest.os)
      expect(installedManifest.cpu).toEqual(sourceManifest.cpu)
      expect(installedManifest.dependencies).not.toHaveProperty('node-pty')
      const { catalogs } = parseYaml(await readFile(join(packWorkspace, 'pnpm-workspace.yaml'), 'utf8'))
      const publishedDependencies = Object.fromEntries(Object.entries(sourceManifest.dependencies!).map(([name, version]) => {
        if (version.startsWith('catalog:')) return [name, catalogs[version.slice('catalog:'.length)][name]]
        return [name, version === 'workspace:*' ? manifests.get(name)!.version : version]
      }))
      expect(installedManifest.dependencies).toEqual(publishedDependencies)
      expect(installedManifest.dependencies['@agentmux/demand']).toBe(manifests.get('@agentmux/demand')!.version)
      expect(installedManifest.dependencies['@agentmux/providers']).toBe(manifests.get('@agentmux/providers')!.version)
      const defaultProviders = await execFileAsync(process.execPath, ['--input-type=module', '--eval', `
        import assert from 'node:assert/strict'
        import { AgentMuxClient, AgentMuxFileAgentSessionStore, BUILT_IN_AGENT_PROVIDER_IDS } from '@agentmux/core'
        const client = new AgentMuxClient({ store: new AgentMuxFileAgentSessionStore(process.cwd() + '/provider-consumer-sessions.json') })
        try {
          assert.deepEqual(client.catalog().map(entry => entry.id).sort(), [...BUILT_IN_AGENT_PROVIDER_IDS].sort())
          assert.equal(client.providers.get('antigravity').executable, 'agy')
          const plan = client.providers.get('antigravity').buildResumeLaunch({
            workspacePath: process.cwd(), args: [], env: {},
            nativeHandle: { kind: 'provider', providerId: 'antigravity', sessionId: 'same-native-conversation' }
          })
          assert.deepEqual(plan.args, ['--conversation', 'same-native-conversation'])
          process.stdout.write('packaged default Provider and original resume verified')
        } finally { await client.dispose() }
      `], { cwd: consumerDirectory, env: {
        ...process.env, AGENTMUX_STATE_DIRECTORY: join(consumerDirectory, 'provider-consumer-state'),
        AGENTMUX_RUNTIME_DIRECTORY: join(consumerDirectory, 'provider-consumer-runtime')
      } })
      expect(defaultProviders.stdout).toBe('packaged default Provider and original resume verified')
      const packagedHook = await execFileAsync(process.execPath, [join(packageRoot, 'dist/agentmux-hook.mjs'), '--event', 'PreToolUse'], {
        cwd: consumerDirectory, env: { AGENTMUX_HOOK_PROVIDER: 'antigravity' }
      })
      expect(packagedHook.stdout).toBe('{"decision":"ask"}\n')
      const developmentSdk = 'file:vendor/ctxmux/darwin-arm64/ctxmux-sdk-0.0.0.tgz'
      expect(installedManifest.devDependencies['@ctxmux/sdk']).toBe(developmentSdk)
      const sdkArchive = await realpath(join(packageRoot, developmentSdk.slice('file:'.length)))
      expect(sdkArchive.startsWith(`${resolvedPackageRoot}/`)).toBe(true)
      expect(sdkArchive.startsWith(repositoryRoot)).toBe(false)
      const artifactManifest = JSON.parse(await readFile(join(packageRoot, 'vendor/ctxmux/darwin-arm64/manifest.json'), 'utf8'))
      expect(createHash('sha256').update(await readFile(sdkArchive)).digest('hex')).toBe(artifactManifest.sdk.archive.sha256)
      const publicManifest = structuredClone(installedManifest)
      delete publicManifest.devDependencies['@ctxmux/sdk']
      expect(JSON.stringify(publicManifest)).not.toMatch(/(?:workspace|catalog|file|link):/u)
      expect(await realpath(join(consumerDirectory, 'node_modules/@agentmux/demand'))).toBe(join(consumerDirectory, 'node_modules/@agentmux/demand'))
      await Promise.all([
        writeFile(join(consumerDirectory, 'consumer.ts'), [
          "import type { AgentMuxAgentSession, AgentMuxRuntimeDiagnostics } from '@agentmux/core'",
          // 整个导出面也要一起编。只 import 两个 type 时，其余 .d.ts 全靠 skipLibCheck:false 顺带扫到——
          // 那是碰巧，不是保证。types:[] 下这行让「导出面不依赖 Node 全局」变成显式契约：
          // 任何一处把 Buffer / NodeJS.* 写进公共签名，这条立刻红（durable-write 就这么漏过一次）。
          "import type * as AgentMuxCore from '@agentmux/core'",
          "const platform: AgentMuxRuntimeDiagnostics['platform'] = 'darwin'",
          'const session = null as AgentMuxAgentSession | null',
          'const surface = null as unknown as typeof AgentMuxCore',
          'void platform',
          'void session',
          'void surface',
          ''
        ].join('\n')),
        writeFile(join(consumerDirectory, 'tsconfig.json'), `${JSON.stringify({
          compilerOptions: {
            strict: true,
            noEmit: true,
            target: 'ES2022',
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            lib: ['ES2022', 'DOM'],
            types: [],
            skipLibCheck: false
          },
          files: ['consumer.ts']
        }, null, 2)}\n`)
      ])
      // tsc 把诊断写在 stdout，execFile 的 Error 只带一句 "Command failed"。吞掉诊断会让「打包出去的
      // .d.ts 编不过」退化成一条无从下手的报错——把诊断原样抛出来，失败时才指得到具体那一行。
      try {
        await execFileAsync(join(repositoryRoot, 'node_modules', '.bin', 'tsc'), [
          '--project', join(consumerDirectory, 'tsconfig.json')
        ], {
          cwd: consumerDirectory,
          maxBuffer: 2 * 1024 * 1024
        })
      } catch (error) {
        const failure = error as { stdout?: string; stderr?: string; message: string }
        throw new Error(`Packed @agentmux/core types do not compile for a consumer:\n${
          [failure.stdout, failure.stderr].filter(Boolean).join('\n').trim() || failure.message
        }`)
      }

      const artifactBytes = await readFile(
        join(packageRoot, 'vendor', 'ctxmux', 'darwin-arm64', 'manifest.json'),
        'utf8'
      )
      expect(createHash('sha256').update(artifactBytes).digest('hex')).toBe(CTXMUX_MANIFEST_SHA256)
      expect(artifactBytes).toBe(await readFile(join(repositoryRoot,
        'packages/core/vendor/ctxmux/darwin-arm64/manifest.json'), 'utf8'))

      const daemonPath = join(packageRoot, 'vendor', 'ctxmux', 'darwin-arm64', 'bin', 'ctxmuxd')
      const cliPath = join(packageRoot, 'vendor', 'ctxmux', 'darwin-arm64', 'bin', 'ctxmux')
      // Every namespace is an explicit private override. Keep the actual OS uid
      // so production namespace ownership checks remain meaningful.
      const ambientFreeEnvironment = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith('AGENTMUX_'))
      )
      const runtimeEnvironment = {
        ...ambientFreeEnvironment,
        NO_COLOR: '1',
        AGENTMUX_RUNTIME_DIRECTORY: runtimeDirectory,
        AGENTMUX_STATE_DIRECTORY: join(runtimeDirectory, 'private-durable')
      }
      let activeDaemon: DaemonProcess | null = null
      let replacement: ReturnType<typeof spawn> | null = null
      let liveRuntimeFence: ReturnType<typeof spawn> | null = null
      let stopResponseLossWorker: ReturnType<typeof spawn> | null = null
      let stopResponseLossProxy: StopResponseLossProxy | null = null
      let cleanupSentinelPid: number | null = null
      try {
        // 这里**没有**挂钟预算。期限由外层那个 `it(…, 240_000)` 持有，两个预算守同一件事时，短的
        // 那个只贡献假阴性：它一到点就 SIGTERM 掉整个消费者进程，而进程本来只是在被压满的机器上
        // 变慢。实测（，负载 ~55）：`[packed-consumer] still waiting for handshake race
        // controlled composer pending` 一路数到 50s，然后在 63.55s 整个测试失败——不是里面哪个
        // 等待放弃了，是这条 60 秒把它砍了。
        //
        // 更糟的是 `execFile` 的超时错误**从不说自己是超时**：它只报
        // `Command failed: … packed-consumer.mjs`，`code: null`、`killed: true`、`signal: SIGTERM`，
        // 消息里绝口不提。于是「消费者被外层砍掉」和「消费者自己崩了」长成同一个样子，这个 flake
        // 因此被登记成 handshake 超时并追错了位点。留下来的诊断行现在会点名卡住的那次等待。
        // 消费者的 stderr 边到边转发到本进程，**不能**只靠 execFile 把它攒在 buffer 里：vitest 在
        // 外层预算掐掉这条 it 时，那个 buffer 连同 reject 一起被丢掉，于是最需要诊断的那条路径
        // （整体卡死）反而一行都不留。实测  有三次 `Test timed out in 95000ms` 就是这样，
        // 明明 packed-consumer 一直在写 `still waiting for …`，日志里却什么都没有。
        const consumer = execFile(process.execPath, ['packed-consumer.mjs'], {
          cwd: consumerDirectory,
          maxBuffer: 8 * 1024 * 1024,
          env: {
            ...runtimeEnvironment,
            PATH: `${join(consumerDirectory, 'bin')}:${process.env.PATH ?? ''}`,
            AGENTMUX_CONTROL_FIXTURE: join(consumerDirectory, 'ctxmux-terminal-control.mjs'),
            AGENTMUX_STUBBORN_FIXTURE: join(consumerDirectory, 'stubborn-process-tree.mjs'),
            AGENTMUX_FAKE_CODEX: join(consumerDirectory, 'bin', 'codex'),
            AGENTMUX_LIFECYCLE_CRASH_FIXTURE: join(consumerDirectory, 'lifecycle-crash-worker.mjs'),
            AGENTMUX_PROMPT_CRASH_FIXTURE: join(consumerDirectory, 'prompt-submit-crash-worker.mjs'),
            AGENTMUX_INTERACTION_CRASH_FIXTURE: join(consumerDirectory, 'interaction-response-crash-worker.mjs'),
            AGENTMUX_CLI_PATH: join(consumerDirectory, 'node_modules', '.bin', 'amux')
          }
        })
        consumer.stderr?.pipe(process.stderr)
        const result = await new Promise<{ stdout: string }>((settle, fail) => {
          let stdout = ''
          consumer.stdout?.setEncoding('utf8')
          consumer.stdout?.on('data', (chunk: string) => { stdout += chunk })
          consumer.once('error', fail)
          consumer.once('close', (code, signal) => {
            if (code === 0) return settle({ stdout })
            fail(new Error(`packed-consumer.mjs exited with code=${code} signal=${signal}`))
          })
        })
        const consumerReceipt = JSON.parse(result.stdout.trim()) as { cleanupSentinelPid: number }
        expect(consumerReceipt).toMatchObject({
          replayStartByte: 7,
          sharedReplayWhileAttached: true,
          agentSharedReplayWhileAttached: true,
          freshViewReplayIndependentOfDurableSession: true,
          resize: '101x37',
          interruptStillLive: true,
          dedupOccurrences: 1,
          codexSemanticSession: 'codex-semantic-1',
          codexNativeSession: 'native-codex-semantic-1',
          semanticContinuity: 'conflict-resumed-retired',
          terminalHandshake: 'query-ack-prompt',
          stopEpochReadiness: [
            'missing-stop-rejected-before-payload',
            'tail-lookbehind-ready',
            'post-cursor-live-ready',
            'concurrent-single-consumer',
            'crash-recovered-once'
          ],
          promptCrashRecovery: true,
          interactionCrashRecovery: true,
          cliResolveKinds: ['agent-session', 'provider-native', 'acp-native', 'run'],
          cliControl: true,
          naturalTerminalStop: true,
          crashRecovery: true,
          remote: 'unsupported'
        })
        cleanupSentinelPid = consumerReceipt.cleanupSentinelPid
        expect(Number.isInteger(cleanupSentinelPid) && cleanupSentinelPid > 0).toBe(true)

        activeDaemon = await waitForDaemonProcess(daemonPath, runtimeDirectory)
        const ownerReceiptPath = ctxmuxOwnerReceiptPath(activeDaemon.socketPath,
          await new CtxmuxClient({ socketPath: activeDaemon.socketPath }).runtimeInfo(), CTXMUX_MANIFEST_SHA256)
        const ownerReceipt = JSON.parse(await readFile(ownerReceiptPath, 'utf8')) as {
          daemonPath: string
          daemonSha256: string
          daemonInstanceId: string
        }

        // Compare all stderr with an otherwise empty SQLite process under the same Node.
        // Only its process id differs on releases that announce experimental SQLite.
        const sqlite = await execFileAsync(process.execPath, ['-e', 'require("node:sqlite")'], {
          cwd: consumerDirectory, env: runtimeEnvironment
        })
        const sqliteStderr = (pid: number | undefined) => sqlite.stderr.replace(/^\(node:\d+\)/u, `(node:${pid})`)

        stopResponseLossWorker = spawn(
          process.execPath,
          ['ctxmux-stop-response-loss-worker.mjs'],
          {
            cwd: consumerDirectory,
            env: {
              ...runtimeEnvironment,
              AGENTMUX_FAKE_CODEX: join(consumerDirectory, 'bin', 'codex')
            },
            stdio: ['pipe', 'pipe', 'pipe']
          }
        )
        const stopResponseLossExited = once(stopResponseLossWorker, 'exit')
        let stopResponseLossStderr = ''
        stopResponseLossWorker.stderr?.setEncoding('utf8')
        stopResponseLossWorker.stderr?.on('data', (chunk) => { stopResponseLossStderr += chunk })
        const stopResponseLossLines = createInterface({
          input: stopResponseLossWorker.stdout!,
          crlfDelay: Infinity
        })[Symbol.asyncIterator]()
        let stopResponseLossReady: Record<string, unknown>
        try {
          stopResponseLossReady = await readJsonLine(
            stopResponseLossLines,
            'recoverable Stop response-loss readiness'
          )
        } catch (error) {
          const [exitCode, signal] = await stopResponseLossExited
          throw new Error(
            `${error instanceof Error ? error.message : String(error)} ` +
            `(exit=${String(exitCode)}, signal=${String(signal)}): ${stopResponseLossStderr}`
          )
        }
        expect(stopResponseLossReady).toMatchObject({
          phase: 'ready',
          agentSessionId: 'packed-stop-response-loss'
        })
        const stopResponseLossRun = stopResponseLossReady.run as { runId: string }
        stopResponseLossProxy = await installStopResponseLossProxy(activeDaemon.socketPath)
        stopResponseLossWorker.stdin?.end('stop\n')
        const stopReservation = await readJsonLine(
          stopResponseLossLines,
          'persisted recoverable Stop operation'
        )
        expect(stopReservation).toMatchObject({
          phase: 'stop-reserved',
          operation: {
            daemonInstance: ownerReceipt.daemonInstanceId,
            runId: stopResponseLossRun.runId
          }
        })
        const stopResponseLossResult = await readJsonLine(
          stopResponseLossLines,
          'recoverable Stop lost response'
        )
        await stopResponseLossProxy.dropped
        expect(stopResponseLossResult).toMatchObject({
          phase: 'stop-result',
          ok: false,
          detail: 'unknown'
        })
        stopResponseLossWorker.kill('SIGKILL')
        const [, stopResponseLossSignal] = await stopResponseLossExited
        expect(stopResponseLossSignal).toBe('SIGKILL')
        expect(stopResponseLossStderr).toBe(sqliteStderr(stopResponseLossWorker.pid))
        stopResponseLossWorker = null
        await stopResponseLossProxy.restore()
        stopResponseLossProxy = null

        const recoveredStop = await execFileAsync(
          process.execPath,
          ['ctxmux-stop-recovery-worker.mjs'],
          {
            cwd: consumerDirectory,
            maxBuffer: 2 * 1024 * 1024,
            env: runtimeEnvironment
          }
        )
        const recoveredStopReceipt = JSON.parse(recoveredStop.stdout.trim()) as {
          operation: unknown
          agentSessions: unknown[]
          recoveredRun: { state: { type: string } } | null
        }
        expect(recoveredStopReceipt.operation).toEqual(stopReservation.operation)
        expect(recoveredStopReceipt.agentSessions).toEqual([])
        expect(recoveredStopReceipt.recoveredRun?.state.type).not.toBe('running')
        expect((await waitForDaemonProcess(daemonPath, runtimeDirectory)).pid).toBe(activeDaemon.pid)

        const relocatedReceipt = {
          ...ownerReceipt,
          daemonPath: join(
            runtimeDirectory,
            'relocated',
            'AgentMux.app',
            'Contents',
            'Resources',
            'app',
            'node_modules',
            '@agentmux',
            'core',
            'vendor',
            'ctxmux',
            'darwin-arm64',
            'bin',
            'ctxmuxd'
          )
        }
        await writeFile(ownerReceiptPath, `${JSON.stringify(relocatedReceipt)}\n`)
        const relocated = await execFileAsync(process.execPath, ['ctxmux-owner-relocation.mjs'], {
          cwd: consumerDirectory,
          maxBuffer: 2 * 1024 * 1024,
          env: runtimeEnvironment
        })
        expect(JSON.parse(relocated.stdout.trim())).toMatchObject({
          instanceId: ownerReceipt.daemonInstanceId
        })
        expect((await waitForDaemonProcess(daemonPath, runtimeDirectory)).pid).toBe(activeDaemon.pid)

        liveRuntimeFence = spawn(process.execPath, ['ctxmux-live-runtime-fence.mjs'], {
          cwd: consumerDirectory,
          env: runtimeEnvironment,
          stdio: ['pipe', 'pipe', 'pipe']
        })
        const liveRuntimeFenceExited = once(liveRuntimeFence, 'exit')
        let liveRuntimeFenceStderr = ''
        liveRuntimeFence.stderr?.setEncoding('utf8')
        liveRuntimeFence.stderr?.on('data', (chunk) => { liveRuntimeFenceStderr += chunk })
        const liveRuntimeFenceLines = createInterface({
          input: liveRuntimeFence.stdout!,
          crlfDelay: Infinity
        })[Symbol.asyncIterator]()
        expect(await readJsonLine(liveRuntimeFenceLines, 'live Runtime fence readiness')).toMatchObject({
          phase: 'ready',
          identity: { instanceId: ownerReceipt.daemonInstanceId }
        })

        await writeFile(ownerReceiptPath, `${JSON.stringify({
          ...relocatedReceipt,
          daemonSha256: '0'.repeat(64)
        })}\n`)
        const artifactMismatch = await execFileAsync(process.execPath, ['ctxmux-compatible-runtime.mjs'], {
          cwd: consumerDirectory,
          maxBuffer: 2 * 1024 * 1024,
          env: runtimeEnvironment
        })
        expect(JSON.parse(artifactMismatch.stdout.trim())).toMatchObject({ instanceId: ownerReceipt.daemonInstanceId, ownership: 'unverified' })
        expect((await waitForDaemonProcess(daemonPath, runtimeDirectory)).pid).toBe(activeDaemon.pid)
        await rm(ownerReceiptPath)
        const missingReceipt = await execFileAsync(process.execPath, ['ctxmux-compatible-runtime.mjs'], {
          cwd: consumerDirectory, env: runtimeEnvironment
        })
        expect(JSON.parse(missingReceipt.stdout.trim())).toMatchObject({ instanceId: ownerReceipt.daemonInstanceId, ownership: 'unverified' })
        expect((await waitForDaemonProcess(daemonPath, runtimeDirectory)).pid).toBe(activeDaemon.pid)

        await stopDaemon(activeDaemon)
        await rm(ownerReceiptPath, { force: true })
        const receiptFailure = await execFileAsync(
          process.execPath,
          ['ctxmux-compatible-runtime.mjs'],
          {
            cwd: consumerDirectory,
            maxBuffer: 2 * 1024 * 1024,
            env: { ...runtimeEnvironment, NODE_OPTIONS: [process.env.NODE_OPTIONS,
              `--import=${join(consumerDirectory, 'ctxmux-owner-receipt-failure.mjs')}`].filter(Boolean).join(' ') }
          }
        )
        expect(JSON.parse(receiptFailure.stdout.trim())).toMatchObject({ ownership: 'unverified' })
        // Failure to persist provenance must not kill the new, otherwise healthy daemon.
        const receiptlessDaemon = await waitForDaemonProcess(daemonPath, runtimeDirectory)
        const blockedReceiptPath = ctxmuxOwnerReceiptPath(receiptlessDaemon.socketPath,
          await new CtxmuxClient({ socketPath: receiptlessDaemon.socketPath }).runtimeInfo(), CTXMUX_MANIFEST_SHA256)
        await stopDaemon(receiptlessDaemon)
        await waitForNoDaemon(daemonPath, runtimeDirectory)
        // 目录整个空了的话，下面那条 `some(...)===false` 照样绿——而 runtime 目录被清空
        // 比「留下一个 .owner- 临时文件」严重得多。preload 刚把准确新实例 receipt 路径建成
        // 目录、其后没有删过它；以该已知条目证明没有清空原 Runtime 目录。
        const runtimeEntries = await readdir(runtimeDirectory)
        expect(runtimeEntries, 'runtime 目录被清空了').toContain(basename(blockedReceiptPath))
        expect(runtimeEntries.some((entry) => entry.startsWith('.owner-'))).toBe(false)
        await rm(blockedReceiptPath, { recursive: true, force: true })

        const replacementStateDirectory = join(runtimeDirectory, 'replacement-state')
        await mkdir(replacementStateDirectory, { mode: 0o700 })
        replacement = spawn(daemonPath, [
          '--socket', activeDaemon.socketPath,
          '--state-dir', replacementStateDirectory
        ], { stdio: ['ignore', 'ignore', 'pipe'] })
        let replacementStderr = ''
        let replacementError: Error | null = null
        replacement.once('error', (error) => { replacementError = error })
        replacement.stderr?.setEncoding('utf8')
        replacement.stderr?.on('data', (chunk) => { replacementStderr += chunk })
        await waitForDaemonReady(
          activeDaemon.socketPath,
          cliPath,
          replacement,
          () => replacementStderr,
          () => replacementError
        )
        liveRuntimeFence.stdin?.end('dispatch\n')
        const liveFenceResult = await readJsonLine(
          liveRuntimeFenceLines,
          'live Runtime replacement dispatch result'
        )
        expect(liveFenceResult).toMatchObject({
          phase: 'dispatch',
          ok: false,
          code: 'CTXMUX_UNAVAILABLE'
        })
        expect(liveFenceResult.message).toMatch(/reachable Runtime identity .* does not match expected/u)
        const replacementRuns = await execFileAsync(cliPath, [
          '--socket', activeDaemon.socketPath, 'list'
        ], {
          timeout: 5_000,
          maxBuffer: 256 * 1024
        })
        expect(replacementRuns.stdout.trim()).toBe('')
        const [liveRuntimeFenceExitCode] = await liveRuntimeFenceExited
        expect(liveRuntimeFenceExitCode).toBe(0)
        expect(liveRuntimeFenceStderr).toBe(sqliteStderr(liveRuntimeFence.pid))
        liveRuntimeFence = null
        const fenced = await execFileAsync(process.execPath, ['ctxmux-compatible-runtime.mjs'], {
          cwd: consumerDirectory,
          maxBuffer: 4 * 1024 * 1024,
          env: runtimeEnvironment
        })
        expect(JSON.parse(fenced.stdout.trim())).toMatchObject({ ownership: 'unverified' })
        expect(JSON.parse(fenced.stdout.trim()).instanceId).not.toBe(ownerReceipt.daemonInstanceId)
      } finally {
        if (
          stopResponseLossWorker?.pid &&
          stopResponseLossWorker.exitCode === null &&
          stopResponseLossWorker.signalCode === null
        ) {
          const exited = once(stopResponseLossWorker, 'exit')
          stopResponseLossWorker.kill('SIGKILL')
          await exited.catch(() => {})
        }
        await stopResponseLossProxy?.restore()
        if (
          liveRuntimeFence?.pid &&
          liveRuntimeFence.exitCode === null &&
          liveRuntimeFence.signalCode === null
        ) {
          const exited = once(liveRuntimeFence, 'exit')
          liveRuntimeFence.kill('SIGTERM')
          await exited.catch(() => {})
        }
        if (replacement?.pid && replacement.exitCode === null && replacement.signalCode === null) {
          const exited = once(replacement, 'exit')
          replacement.kill('SIGTERM')
          await exited.catch(() => {})
        }
        for (const daemon of await daemonProcesses(daemonPath, runtimeDirectory)) {
          await stopDaemonAndRuns(cliPath, daemon)
        }
      }
      if (cleanupSentinelPid !== null) {
        expect(processIsGone(cleanupSentinelPid)).toBe(true)
      }
    // Cold offline pack/install/types take about 28s. The native scenarios observed about
    // 85s before the concurrency oracle; remaining real render/crash/lifecycle observations
    // and cleanup require another 90s. One 240s outer bound covers this measured work and
    // scheduling variance. No behavioral assertion or cleanup is skipped or shortened.
    }, 240_000)
  }
)

it('compiled Host codecs initialize the same nonempty RPC registry independently of the first imported leaf', async () => {
  for (const leaf of ['public-rpc-host-settings.js', 'host-network-observation.js']) {
    const entry = new URL('../dist/' + leaf, import.meta.url).href
    const registry = new URL('../dist/public-rpc.js', import.meta.url).href
    const settings = new URL('../dist/public-rpc-host-settings.js', import.meta.url).href
    const script = `await import(${JSON.stringify(entry)}); const rpc = await import(${JSON.stringify(registry)}); const host = await import(${JSON.stringify(settings)}); const methods = Object.keys(host.AGENTMUX_RPC_HOST_SETTINGS_METHODS); if (!methods.length || methods.some(method => !rpc.isAgentMuxRpcMethod(method) || rpc.AGENTMUX_RPC_NATIVE_METHODS[method] !== host.AGENTMUX_RPC_HOST_SETTINGS_METHODS[method])) throw new Error('Original Host methods were omitted during module initialization'); process.stdout.write(String(methods.length))`
    const result = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], { cwd: repositoryRoot }).then(value => ({ ...value, code: 0 }), error => ({ stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? ''), code: error.code }))
    expect(result.code, leaf + ': ' + result.stderr).toBe(0)
    expect(Number(result.stdout), leaf).toBeGreaterThan(0)
    expect(result.stderr, leaf).toBe('')
  }
})
