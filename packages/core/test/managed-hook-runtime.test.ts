import { constants, createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import * as files from 'node:fs/promises'
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { prepareManagedHookRuntime, reclaimManagedHookInterpreters } from '../src/managed-hook-runtime.js'
import { mutateManagedHookRuntime } from './vitest.managed-hook-runtime.config.mjs'

vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>() }))

const execFileAsync = promisify(execFile)
const workerPath = fileURLToPath(new URL('../dist/agentmux-hook.mjs', import.meta.url))
const publisherPath = fileURLToPath(new URL('../src/managed-hook-runtime.ts', import.meta.url))
const repositoryRoot = fileURLToPath(new URL('../../..', import.meta.url))
const roots: string[] = []
type Source = { executablePath: string; workerPath: string; electron?: boolean }
type Runtime = Awaited<ReturnType<typeof prepareManagedHookRuntime>>
type Fixture = { root: string; home: string; state: string; sourceDirectory: string; source: Source }
type Receipt = { receiptId: string; eventName: string; payload: Record<string, unknown> }

afterEach(async () => {
  for (const root of roots.splice(0).reverse()) await rm(root, { recursive: true, force: true })
})

async function fixture(outsidePackage = false): Promise<Fixture> {
  // Repeated publishers use the repository volume; the first worker proof also
  // leaves its package resolution tree, with the same native COW copy operation.
  const parent = outsidePackage ? tmpdir()
    : process.env.AGENTMUX_TEST_HOOK_RUNTIME_DIRECTORY ?? join(repositoryRoot, '.local/state/managed-hook-runtime-tests')
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const root = await realpath(await mkdtemp(join(parent, outsidePackage ? 'amx-hook-runtime-case-' : 'case-')))
  roots.push(root)
  const home = join(root, 'home'), state = join(root, 'state'), sourceDirectory = join(root, 'private-source')
  for (const path of [home, state, sourceDirectory, join(root, 'tmp')]) await mkdir(path, { mode: 0o700 })
  const source = { executablePath: join(sourceDirectory, 'node'), workerPath: join(sourceDirectory, 'worker.mjs') }
  const f = { root, home, state, sourceDirectory, source }
  if (process.platform === 'darwin' && (await lstat(process.execPath)).dev === (await lstat(sourceDirectory)).dev) {
    await execFileAsync('/bin/cp', ['-c', process.execPath, source.executablePath], { env: privateEnvironment(f) })
  } else await copyFile(process.execPath, source.executablePath, constants.COPYFILE_FICLONE)
  // This is the real built worker, not a test replacement with the same filename.
  await copyFile(workerPath, source.workerPath)
  await chmod(source.executablePath, 0o755)
  await chmod(source.workerPath, 0o644)
  return f
}

function privateEnvironment(f: Fixture): NodeJS.ProcessEnv {
  return { HOME: f.home, TMPDIR: join(f.root, 'tmp'), PATH: '/usr/bin:/bin', LANG: 'C',
    ELECTRON_RUN_AS_NODE: '1', AGENTMUX_ENV: '1', AGENTMUX_PROVIDER_ID: 'codex',
    AGENTMUX_HOOK_PROVIDER: 'codex', AGENTMUX_HOOK_PAYLOAD_KEY: 'hook_event_name' }
}

function expectPrivateRuntime(f: Fixture, runtime: Runtime): void {
  for (const path of [runtime.nodePath, runtime.runnerPath]) {
    expect(isAbsolute(path)).toBe(true)
    const within = relative(f.state, path)
    expect(within && within !== '..' && !within.startsWith(`..${sep}`) && !isAbsolute(within), path).toBeTruthy()
    expect(path.startsWith(f.sourceDirectory + sep), 'published path must not refer to the private source').toBe(false)
  }
}

async function fileDigest(path: string): Promise<string> {
  const digest = createHash('sha256')
  for await (const bytes of createReadStream(path)) digest.update(bytes)
  return digest.digest('hex')
}

async function runWorker(f: Fixture, runtime: Runtime, event: Record<string, unknown>, env: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string }> {
  return await new Promise((resolveResult, reject) => {
    const child = execFile(runtime.nodePath, [runtime.runnerPath, '--launch-scoped'], {
      cwd: f.root, env: { ...privateEnvironment(f), ...env }, encoding: 'utf8', timeout: 15_000,
      maxBuffer: 1024 * 1024
    }, (error, stdout, stderr) => error ? reject(error) : resolveResult({ stdout, stderr }))
    child.stdin!.end(JSON.stringify(event))
  })
}

async function withIngress<T>(run: (ingress: { url: string; token: string; receipts: Receipt[] }) => Promise<T>): Promise<T> {
  const token = 'private-hook-runtime-token'
  const receipts: Receipt[] = []
  const server = createServer((request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401); response.end(); return
    }
    const chunks: Buffer[] = []
    request.on('data', chunk => chunks.push(Buffer.from(chunk)))
    request.on('end', () => {
      try {
        receipts.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Receipt)
        response.writeHead(200, { 'content-type': 'application/json', 'x-agentmux-hook-mode': 'observer' })
        response.end('{}')
      } catch { response.writeHead(400); response.end() }
    })
  })
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Private Hook ingress did not bind a TCP port')
  try { return await run({ url: `http://127.0.0.1:${address.port}/private-hook`, token, receipts }) }
  finally {
    server.closeAllConnections()
    await new Promise<void>((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()))
  }
}

async function verifyOriginalReceipt(f: Fixture, runtime: Runtime): Promise<void> {
  await withIngress(async ingress => {
    const original = { hook_event_name: 'PreToolUse', session_id: 'private-original-native-session',
      tool_use_id: 'private-original-tool', tool_name: 'Read', tool_input: { file_path: join(f.root, 'original.txt') } }
    const result = await runWorker(f, runtime, original, { AGENTMUX_HOOK_URL: ingress.url, AGENTMUX_HOOK_TOKEN: ingress.token })
    expect(result.stdout).toBe('{}\n')
    expect(result.stderr).toBe('')
    expect(ingress.receipts).toHaveLength(1)
    expect(ingress.receipts[0]).toMatchObject({ eventName: 'PreToolUse', payload: original })
    expect(ingress.receipts[0]!.receiptId).toEqual(expect.any(String))
    expect(ingress.receipts[0]!.receiptId.length).toBeGreaterThan(0)
  })
}

/** Compile only the actual publishing owner for independent process contention. */
async function publisherHelper(f: Fixture): Promise<string> {
  const require = createRequire(import.meta.url)
  const vitestRequire = createRequire(require.resolve('vitest/package.json'))
  const viteRequire = createRequire(vitestRequire.resolve('vite/package.json'))
  const esbuild = viteRequire('esbuild') as { build(options: Record<string, unknown>): Promise<unknown> }
  const owner = join(f.root, 'publisher-owner.mjs')
  await esbuild.build({ entryPoints: [publisherPath], outfile: owner, bundle: true, platform: 'node',
    format: 'esm', target: 'node24', logLevel: 'silent',
    alias: { '@agentmux/identity': fileURLToPath(new URL('../../identity/src/index.ts', import.meta.url)) },
    plugins: [{ name: 'same-publisher-owner-mutation', setup(build: { onLoad(options: { filter: RegExp },
      callback: (args: { path: string }) => Promise<{ contents: string; loader: string } | undefined>): void }) {
      build.onLoad({ filter: /managed-hook-runtime\.ts$/ }, async args => args.path === publisherPath
        ? { contents: mutateManagedHookRuntime(await readFile(args.path, 'utf8'), args.path, 'esbuild-owner'), loader: 'ts' }
        : undefined)
    } }] })
  const helper = join(f.root, 'publish.mjs')
  await writeFile(helper, `import { prepareManagedHookRuntime } from ${JSON.stringify(pathToFileURL(owner).href)}
import files from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
const [state, source, operationId] = process.argv.slice(2)
if (process.env.PRIVATE_RESTRICTIVE_MASK) process.umask(0o077)
const use = operationId && { runtimeId: 'private', operationId }
let preparations = 0
if (use && process.argv[5] !== 'independent') {
  const { readdir, mkdtemp } = files
  const parent = join(state, 'hook-runtime', 'interpreters')
  files.readdir = async (path, options) => {
    const entries = await readdir(path, options)
    if (path === parent) {
      files.readdir = readdir
      syncBuiltinESMExports()
      await files.mkdir(join(state, 'ready-' + operationId))
      while ((await readdir(state)).filter(name => name.startsWith('ready-')).length < 2) await delay(5)
    }
    return entries
  }
  files.mkdtemp = async (prefix, ...args) => {
    if (prefix.startsWith(parent + '/')) preparations++
    return mkdtemp(prefix, ...args)
  }
  syncBuiltinESMExports()
}
const runtime = await prepareManagedHookRuntime(state, JSON.parse(source), use)
process.stdout.write(JSON.stringify(use ? { runtime, preparations } : runtime) + '\\n')
`)
  return helper
}

async function electronSource(f: Fixture): Promise<Source> {
  // Use the repository's installed Electron as read-only input. In a Git worktree,
  // the common Git directory identifies the original checkout without a personal path.
  const repository = repositoryRoot
  const git = await execFileAsync('git', ['rev-parse', '--git-common-dir'], { cwd: repository, env: {
    ...privateEnvironment(f), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null'
  } })
  const mainRoot = dirname(resolve(repository, git.stdout.trim()))
  const candidates = [repository, mainRoot].map(root => join(root, 'apps/desktop/node_modules/electron/dist/Electron.app'))
  let original: string | undefined
  for (const path of candidates) {
    try { if ((await lstat(join(path, 'Contents/MacOS/Electron'))).isFile()) { original = path; break } }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
  if (!original) throw new Error('The actual installed Electron runtime is required for the Darwin closure proof')
  const contents = join(f.sourceDirectory, 'Private Electron.app/Contents')
  await mkdir(contents, { recursive: true, mode: 0o700 })
  const cloneMode = (await lstat(original)).dev === (await lstat(contents)).dev ? '-cR' : '-pR'
  for (const entry of ['MacOS', 'Frameworks', 'Info.plist', 'PkgInfo']) {
    const source = join(original, 'Contents', entry)
    try { await lstat(source) } catch (error) {
      if (entry === 'PkgInfo' && (error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    await execFileAsync('/bin/cp', [cloneMode, source, join(contents, entry)], { env: privateEnvironment(f) })
  }
  return { executablePath: join(contents, 'MacOS/Electron'), workerPath: f.source.workerPath, electron: true }
}

describe('managed Hook runtime preserves its executable lifetime', () => {
  it('runs the real bundled worker after its private Node source is removed', async () => {
    const f = await fixture(true)
    const runtime = await prepareManagedHookRuntime(f.state, f.source)
    expectPrivateRuntime(f, runtime)
    expect(await readFile(runtime.runnerPath)).toEqual(await readFile(f.source.workerPath))
    await rm(f.sourceDirectory, { recursive: true })
    await expect(lstat(f.sourceDirectory)).rejects.toMatchObject({ code: 'ENOENT' })
    // The state and cwd have no node_modules. A surviving import back into the
    // package or its dependency tree cannot borrow the removed private source.
    await expect(lstat(join(f.root, 'node_modules'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(join(f.state, 'node_modules'))).rejects.toMatchObject({ code: 'ENOENT' })
    await verifyOriginalReceipt(f, runtime)
  })

  it('publishes one usable content identity under concurrent calls in one process', async () => {
    const f = await fixture()
    const runtimes = await Promise.all(Array.from({ length: 3 }, () => prepareManagedHookRuntime(f.state, f.source)))
    expect(runtimes).toEqual([runtimes[0], runtimes[0], runtimes[0]])
    expectPrivateRuntime(f, runtimes[0]!)
    await rm(f.sourceDirectory, { recursive: true })
    await verifyOriginalReceipt(f, runtimes[0]!)
  })

  it('converges two actual publisher processes on the same complete artifact', async () => {
    const f = await fixture(), helper = await publisherHelper(f)
    const results = await Promise.all(Array.from({ length: 2 }, () => execFileAsync(process.execPath,
      [helper, f.state, JSON.stringify(f.source)], { cwd: f.root, env: privateEnvironment(f), timeout: 20_000 })))
    const runtimes = results.map(result => JSON.parse(result.stdout.trim()) as Runtime)
    expect(runtimes[0]).toEqual(runtimes[1])
    expectPrivateRuntime(f, runtimes[0]!)
    await rm(f.sourceDirectory, { recursive: true })
    await verifyOriginalReceipt(f, runtimes[0]!)
  })

  it('publishes one managed generation for two cold processes with independent Run references', async () => {
    const f = await fixture(), helper = await publisherHelper(f)
    const revised = join(f.sourceDirectory, 'revised.mjs')
    await writeFile(revised, Buffer.concat([await readFile(f.source.workerPath), Buffer.from('\nvoid 0\n')]))
    const uses = ['first', 'second'].map(operationId => ({ runtimeId: 'private', operationId }))
    const results = await Promise.all(uses.map(async (use, index) => {
      const source = index ? { ...f.source, workerPath: revised } : f.source
      const { stdout } = await execFileAsync(process.execPath, [helper, f.state, JSON.stringify(source), use.operationId], {
        cwd: f.root, env: { ...privateEnvironment(f), NODE_PATH: join(repositoryRoot, 'packages/core/node_modules') }, timeout: 25_000
      })
      return JSON.parse(stdout) as { runtime: Runtime; preparations: number }
    }))
    const first = results[0]!.runtime, second = results[1]!.runtime
    const directory = dirname(first.nodePath), parent = dirname(directory)
    expect(results.reduce((sum, result) => sum + result.preparations, 0)).toBe(1)
    expect(second.nodePath).toBe(first.nodePath)
    expect(second.runnerPath).not.toBe(first.runnerPath)
    expect(await readdir(parent)).toEqual([basename(directory)])
    expect(await readdir(join(directory, 'references'))).toHaveLength(2)
    await rm(f.sourceDirectory, { recursive: true })
    await verifyOriginalReceipt(f, second)
    await reclaimManagedHookInterpreters(f.state, [{ ...uses[1]!, nodePath: second.nodePath }])
    expect(await readdir(join(directory, 'references'))).toHaveLength(1)
    await verifyOriginalReceipt(f, first)
    await reclaimManagedHookInterpreters(f.state, [{ ...uses[0]!, nodePath: first.nodePath }])
    expect(await readdir(parent)).toEqual([])
  })

  it('reuses a live generation without locking and publishes with a busy or unavailable lock', async () => {
    const f = await fixture()
    const publish = (operationId: string) => prepareManagedHookRuntime(f.state, f.source, { runtimeId: 'private', operationId })
    const first = await publish('first')
    const root = join(f.state, 'hook-runtime')
    const slots = (await readdir(root)).filter(name => name.endsWith('.lock'))
    expect(slots).toHaveLength(1)
    const slot = join(root, slots[0]!)
    const native = createRequire(import.meta.url)('fs-native-extensions') as { tryLock(fd: number): boolean }
    const held = await files.open(slot, 'r+')
    const identity = await held.stat()
    try {
      expect(native.tryLock(held.fd)).toBe(true)
      const attempt = vi.spyOn(native, 'tryLock')
      try {
        const next = await publish('next')
        expect(next.nodePath).toBe(first.nodePath)
        expect(attempt).not.toHaveBeenCalled()
        await first.discardUndispatched!()
        await next.discardUndispatched!()
        const busy = await publish('busy')
        expect(attempt).toHaveReturnedWith(false)
        expect(busy.nodePath).not.toBe(first.nodePath)
        await verifyOriginalReceipt(f, busy)
        await busy.discardUndispatched!()
        attempt.mockClear().mockImplementation(() => { throw Object.assign(new Error('No locking'), { code: 'ENOTSUP' }) })
        const unlocked = await publish('unavailable')
        expect(attempt).toHaveBeenCalled()
        await verifyOriginalReceipt(f, unlocked)
        expect((await lstat(slot)).ino).toBe(identity.ino)
      } finally { attempt.mockRestore() }
    } finally { await held.close() }
  })

  it('confirms cold worker and interpreter parents before borrowing a published path and retries failed syncs', async () => {
    const f = await fixture()
    const holder = await prepareManagedHookRuntime(f.state, { ...f.source }, { runtimeId: 'private', operationId: 'holder' })
    const workers = dirname(holder.runnerPath), interpreters = dirname(dirname(holder.nodePath))
    const references = join(dirname(holder.nodePath), 'references'), before = await readdir(references)
    const borrow = () => prepareManagedHookRuntime(f.state, f.source, { runtimeId: 'private', operationId: 'borrower' })
    const confirmations: string[] = []
    const failure = Object.assign(new Error('Cold parent sync failed'), { code: 'ENOSPC' })
    const open = files.open
    const fault = vi.spyOn(files, 'open').mockImplementation(async (path, flags, mode) => {
      const file = await open(path, flags, mode)
      if (path === workers || path === interpreters) {
        const sync = file.sync.bind(file)
        vi.spyOn(file, 'sync').mockImplementationOnce(async () => {
          const first = !confirmations.includes(path)
          confirmations.push(path)
          if (first) throw failure
          await sync()
        })
      }
      return file
    })
    try {
      for (const parent of [workers, interpreters]) {
        await expect(borrow()).rejects.toBe(failure)
        expect(confirmations.at(-1)).toBe(parent)
        expect(await readdir(references)).toEqual(before)
      }
      const next = await borrow()
      expect(next.nodePath).toBe(holder.nodePath)
      expect((await borrow()).discardUndispatched).toBeUndefined()
      expect(confirmations).toEqual([workers, workers, interpreters, interpreters])
      await next.discardUndispatched!()
      expect(await readdir(references)).toEqual(before)
    } finally { fault.mockRestore() }
    await verifyOriginalReceipt(f, holder)
  })

  it('keeps a borrowed admission and its rollback when its private duplicate cannot be cleaned', async () => {
    const f = await fixture()
    const peer = await prepareManagedHookRuntime(f.state, { ...f.source }, { runtimeId: 'private', operationId: 'peer' })
    const directory = dirname(peer.nodePath), references = join(directory, 'references'), before = await readdir(references)
    // The first discovery sees no generation. The pre-rename recheck sees the concurrent winner.
    const discovery = vi.spyOn(files, 'readdir').mockResolvedValueOnce([])
    const cleanup = vi.spyOn(files, 'rm').mockRejectedValueOnce(Object.assign(new Error('private cleanup failed'), { code: 'EIO' }))
    let adopted: Runtime
    try {
      const publication = prepareManagedHookRuntime(f.state, f.source, { runtimeId: 'private', operationId: 'borrower' })
      await expect(publication).resolves.toMatchObject({ nodePath: peer.nodePath, cleanupIssue: expect.stringContaining('private cleanup failed') })
      adopted = await publication
      expect(discovery.mock.calls[0]![0]).toBe(dirname(directory))
      const unused = String(cleanup.mock.calls[0]![0])
      expect(dirname(unused)).toBe(dirname(directory))
      expect(basename(unused)).toMatch(/^\.prepare-/)
      await expect(lstat(unused)).resolves.toBeDefined()
    } finally { discovery.mockRestore(); cleanup.mockRestore() }
    expect(await readdir(references)).toHaveLength(2)
    await verifyOriginalReceipt(f, adopted)
    await adopted.discardUndispatched!()
    expect(await readdir(references)).toEqual(before)
    await verifyOriginalReceipt(f, peer)
  })

  it.each(['cold', 'joining', 'warm', 'replay'])('rolls back only a new undispatched reference after %s sync failure', async phase => {
    const f = await fixture(), parent = join(f.state, 'hook-runtime', 'interpreters')
    const first = { runtimeId: 'private', operationId: 'first' }
    const peer = { ...first, operationId: 'peer' }
    const original = phase === 'replay' ? first : peer
    let retained = phase === 'warm' || phase === 'replay'
      ? await prepareManagedHookRuntime(f.state, f.source, original) : undefined
    const helper = phase === 'joining' && await publisherHelper(f)
    const target = retained ? join(dirname(retained.nodePath), 'references') : parent
    const failed = Object.assign(new Error('Private sync failure'), { code: 'ENOSPC' })
    const open = files.open
    let injected = false
    const fault = vi.spyOn(files, 'open').mockImplementation(async (path, flags, mode) => {
      const file = await open(path, flags, mode)
      if (path === target && !injected) vi.spyOn(file, 'sync').mockImplementationOnce(async () => {
        injected = true
        if (helper) {
          // A second Core can already see the renamed directory before its publisher syncs the parent.
          const { stdout } = await execFileAsync(process.execPath,
            [helper, f.state, JSON.stringify(f.source), peer.operationId, 'independent'],
            { cwd: f.root, env: privateEnvironment(f), timeout: 25_000 })
          retained = (JSON.parse(stdout) as { runtime: Runtime }).runtime
        }
        throw failed
      })
      return file
    })
    try {
      await expect(prepareManagedHookRuntime(f.state, f.source, first)).rejects.toBe(failed)
      expect(injected).toBe(true)
    } finally { fault.mockRestore() }
    if (retained) {
      const marker = createHash('sha256').update(JSON.stringify([original.runtimeId, original.operationId])).digest('hex')
      expect(await readdir(join(dirname(retained.nodePath), 'references'))).toEqual([marker])
      await verifyOriginalReceipt(f, retained)
    } else expect(await readdir(parent)).toEqual([])
    const retry = await prepareManagedHookRuntime(f.state, f.source, first)
    expect(typeof retry.discardUndispatched).toBe(phase === 'replay' ? 'undefined' : 'function')
    if (retained) expect(retry.nodePath).toBe(retained.nodePath)
    await reclaimManagedHookInterpreters(f.state, [{ ...first, nodePath: retry.nodePath }])
    if (retained && phase !== 'replay') await reclaimManagedHookInterpreters(f.state, [{ ...peer, nodePath: retained.nodePath }])
    expect(await readdir(parent)).toEqual([])
  })

  it('reclaims a shared interpreter only after the last exact Run reference ends', async () => {
    const f = await fixture()
    const first = { runtimeId: 'private-a', operationId: 'start' }
    const second = { runtimeId: 'private-b', operationId: 'start' }
    const [a, b] = await Promise.all([first, second].map(use => prepareManagedHookRuntime(f.state, f.source, use)))
    // Paths are shared, rollback authority belongs to the individual admission.
    expect(a).toMatchObject({ nodePath: b!.nodePath, runnerPath: b!.runnerPath })
    expect(a!.discardUndispatched).toBeTypeOf('function')
    expect(b!.discardUndispatched).toBeTypeOf('function')
    expect(a!.discardUndispatched).not.toBe(b!.discardUndispatched)
    await reclaimManagedHookInterpreters(f.state, [first])
    const generation = dirname(b!.nodePath)
    expect(await readdir(dirname(generation))).toContain(basename(generation))
    expect(await readdir(join(generation, 'references'))).toHaveLength(1)
    await verifyOriginalReceipt(f, b!)
    // A second reconciliation for the same original operation must be harmless.
    await reclaimManagedHookInterpreters(f.state, [first])
    await expect(lstat(b!.nodePath)).resolves.toBeDefined()
    await reclaimManagedHookInterpreters(f.state, [second])
    await expect(lstat(b!.nodePath)).rejects.toMatchObject({ code: 'ENOENT' })
    const next = await prepareManagedHookRuntime(f.state, f.source, { ...first, operationId: 'next' })
    expect(next.nodePath).not.toBe(a!.nodePath)
    await verifyOriginalReceipt(f, next)
  })

  it('releases only the confirmed interpreter without enumerating unrelated generations', async () => {
    const original = await fixture()
    const use = { runtimeId: 'retained', operationId: 'start' }
    const { nodePath } = await prepareManagedHookRuntime(original.state, original.source, use)
    const directory = dirname(nodePath)
    const [marker] = await readdir(join(directory, 'references'))
    expect(marker).toBeDefined()
    const other = join(dirname(directory), `managed-${'a'.repeat(64)}-${'b'.repeat(36)}`, 'references', marker!)
    await mkdir(other, { recursive: true })
    const reads = vi.spyOn(files, 'readdir')
    try {
      await reclaimManagedHookInterpreters(original.state, [{ ...use, nodePath }])
      expect(reads).not.toHaveBeenCalled()
    } finally { reads.mockRestore() }
    await expect(lstat(nodePath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await lstat(other)).isDirectory()).toBe(true)
  })

  it('keeps both legacy and concurrently admitted runtime paths usable', async () => {
    const f = await fixture()
    const legacy = await prepareManagedHookRuntime(f.state, f.source)
    const first = { runtimeId: 'private', operationId: 'first' }
    const second = { runtimeId: 'private', operationId: 'second' }
    const ended = await prepareManagedHookRuntime(f.state, f.source, first)
    expect(ended.nodePath).not.toBe(legacy.nodePath)
    const [, live] = await Promise.all([
      reclaimManagedHookInterpreters(f.state, [first]),
      prepareManagedHookRuntime(f.state, f.source, second)
    ])
    await verifyOriginalReceipt(f, legacy)
    await verifyOriginalReceipt(f, live)
    await reclaimManagedHookInterpreters(f.state, [second])
    await expect(lstat(live.nodePath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('retains both immutable worker revisions while reusing the interpreter', async () => {
    const f = await fixture()
    const originalBytes = await readFile(f.source.workerPath)
    const original = await prepareManagedHookRuntime(f.state, f.source)
    const revisedPath = join(f.sourceDirectory, 'revised-worker.mjs')
    await writeFile(revisedPath, Buffer.concat([originalBytes, Buffer.from('\n// private revision\n')]), { mode: 0o644 })
    const revised = await prepareManagedHookRuntime(f.state, { ...f.source, workerPath: revisedPath })
    expect(revised.nodePath).toBe(original.nodePath)
    expect(revised.runnerPath).not.toBe(original.runnerPath)
    expect(await readFile(original.runnerPath)).toEqual(originalBytes)
    await rm(f.sourceDirectory, { recursive: true })
    await verifyOriginalReceipt(f, original)
    await verifyOriginalReceipt(f, revised)
  })

  it('does not damage a published runtime when another preparation fails', async () => {
    const f = await fixture()
    const original = await prepareManagedHookRuntime(f.state, f.source)
    const executable = await fileDigest(original.nodePath), worker = await fileDigest(original.runnerPath)
    await expect(prepareManagedHookRuntime(f.state, { ...f.source, workerPath: join(f.sourceDirectory, 'absent-worker.mjs') })).rejects.toThrow()
    expect(await fileDigest(original.nodePath)).toEqual(executable)
    expect(await fileDigest(original.runnerPath)).toEqual(worker)
    expect(await prepareManagedHookRuntime(f.state, f.source)).toEqual(original)
    await rm(f.sourceDirectory, { recursive: true })
    await verifyOriginalReceipt(f, original)
  })

  it('preserves executable and worker permission modes in the retained closure', async () => {
    const f = await fixture()
    await chmod(f.source.executablePath, 0o751)
    await chmod(f.source.workerPath, 0o640)
    const helper = await publisherHelper(f)
    const { stdout } = await execFileAsync(process.execPath, [helper, f.state, JSON.stringify(f.source)], {
      cwd: f.root, env: { ...privateEnvironment(f), PRIVATE_RESTRICTIVE_MASK: '1' }, timeout: 20_000
    })
    const runtime = JSON.parse(stdout) as Runtime
    expect((await lstat(runtime.nodePath)).mode & 0o777).toBe(0o751)
    expect((await lstat(runtime.runnerPath)).mode & 0o777).toBe(0o640)
    expect(await prepareManagedHookRuntime(f.state, f.source)).toEqual(runtime)
    const worker = await readFile(runtime.runnerPath)
    await chmod(f.source.workerPath, 0o600)
    const restricted = await prepareManagedHookRuntime(f.state, { ...f.source })
    expect(restricted.nodePath).toBe(runtime.nodePath)
    expect(restricted.runnerPath).not.toBe(runtime.runnerPath)
    expect((await lstat(restricted.runnerPath)).mode & 0o777).toBe(0o600)
    expect((await lstat(runtime.runnerPath)).mode & 0o777).toBe(0o640)
    expect(await readFile(restricted.runnerPath)).toEqual(worker)
    await rm(f.sourceDirectory, { recursive: true })
    await verifyOriginalReceipt(f, runtime)
    await verifyOriginalReceipt(f, restricted)
  })

  it.skipIf(process.platform !== 'darwin')('retains the actual Electron Framework closure and its relative symlinks after private application removal', async () => {
    const f = await fixture(), source = await electronSource(f)
    const sourceFramework = resolve(dirname(source.executablePath), '../Frameworks/Electron Framework.framework')
    // An App staged under 077 can be launched by a Host running under 022.
    // Keep two different modes in the same closure so neither umask can hide the failure.
    await files.lchmod(join(sourceFramework, 'Versions/Current'), 0o700)
    await files.lchmod(join(sourceFramework, 'Electron Framework'), 0o755)
    const originalCurrentLink = await readlink(join(sourceFramework, 'Versions/Current'))
    const originalExecutableLink = await readlink(join(sourceFramework, 'Electron Framework'))
    const originalFrameworkMode = (await lstat(await realpath(join(sourceFramework, 'Electron Framework')))).mode & 0o777
    const use = { runtimeId: 'private', operationId: 'original' }
    const publication = prepareManagedHookRuntime(f.state, source, use)
    await expect(publication).resolves.toMatchObject({ nodePath: expect.stringContaining('/Contents/MacOS/') })
    const runtime = await publication
    expectPrivateRuntime(f, runtime)
    const retainedFramework = resolve(dirname(runtime.nodePath), '../Frameworks/Electron Framework.framework')
    const retainedFrameworks = resolve(dirname(runtime.nodePath), '../Frameworks')
    const originalFrameworks = await readdir(dirname(sourceFramework))
    expect(originalFrameworks.some(name => name.endsWith(' Helper.app'))).toBe(true)
    expect((await readdir(retainedFrameworks)).every(name => name.endsWith('.framework'))).toBe(true)
    expect((await lstat(resolve(retainedFrameworks, '../..'))).mode & 0o777).toBe(0o700)
    expect((await lstat(join(retainedFramework, 'Versions/Current'))).mode & 0o777).toBe(0o700)
    expect((await lstat(join(retainedFramework, 'Electron Framework'))).mode & 0o777).toBe(0o755)
    await expect(readlink(join(retainedFramework, 'Versions/Current'))).resolves.toBe(originalCurrentLink)
    await expect(readlink(join(retainedFramework, 'Electron Framework'))).resolves.toBe(originalExecutableLink)
    expect((await lstat(await realpath(join(retainedFramework, 'Electron Framework')))).mode & 0o777).toBe(originalFrameworkMode)
    await rm(f.sourceDirectory, { recursive: true })
    await expect(lstat(source.executablePath)).rejects.toMatchObject({ code: 'ENOENT' })
    await verifyOriginalReceipt(f, runtime)
    await reclaimManagedHookInterpreters(f.state, [{ ...use, nodePath: runtime.nodePath }])
    await expect(lstat(runtime.nodePath)).rejects.toMatchObject({ code: 'ENOENT' })
  }, 120_000)

  it('admits warm Runs without scanning unrelated generations and rediscovers a retired path', async () => {
    const f = await fixture(), parent = join(f.state, 'hook-runtime', 'interpreters')
    const publish = (state: string, operationId: string) => prepareManagedHookRuntime(state, f.source, { runtimeId: 'private', operationId })
    const first = await publish(f.state, 'first')
    const otherState = join(f.root, 'other')
    const other = await publish(otherState, 'other')
    expect(other.nodePath).not.toBe(first.nodePath)
    for (const count of [0, 219]) {
      for (let index = 0; index < count; index++) await mkdir(join(parent, `managed-${index.toString(16).padStart(64, '0')}-${'a'.repeat(36)}`))
      const reads = vi.spyOn(files, 'readdir'), writes = vi.spyOn(files, 'writeFile')
      const checks = vi.spyOn(files, 'readFile'), opens = vi.spyOn(files, 'open')
      try {
        const next = await publish(f.state, 'warm-' + count)
        expect((await publish(otherState, 'other')).nodePath).toBe(other.nodePath)
        const replay = await publish(f.state, 'warm-' + count)
        expect(next.nodePath).toBe(first.nodePath)
        expect(replay.nodePath).toBe(first.nodePath)
        expect(replay.discardUndispatched).toBeUndefined()
        expect(reads).not.toHaveBeenCalled()
        expect(writes).not.toHaveBeenCalled()
        expect(checks.mock.calls.map(([path]) => path)).toEqual([first.runnerPath, other.runnerPath, first.runnerPath])
        expect(opens.mock.calls.map(([path]) => basename(String(path)))).toEqual(['references', 'references', 'references'])
        await next.discardUndispatched!()
      } finally { reads.mockRestore(); writes.mockRestore(); checks.mockRestore(); opens.mockRestore() }
    }
    await first.discardUndispatched!()
    await expect(lstat(first.nodePath)).rejects.toMatchObject({ code: 'ENOENT' })
    // The same identity can already have a new live generation in another Core.
    const replacement = await prepareManagedHookRuntime(f.state, { ...f.source }, { runtimeId: 'private', operationId: 'peer' })
    const recovered = await publish(f.state, 'recover')
    expect(recovered.nodePath).not.toBe(first.nodePath)
    expect(recovered.nodePath).toBe(replacement.nodePath)
    await replacement.discardUndispatched!()
    await verifyOriginalReceipt(f, recovered)
    await verifyOriginalReceipt(f, other)
    await rm(recovered.nodePath)
    const repaired = await publish(f.state, 'repair')
    expect(repaired.nodePath).not.toBe(recovered.nodePath)
    await verifyOriginalReceipt(f, repaired)
    await repaired.discardUndispatched!()
    await recovered.discardUndispatched!()
    await other.discardUndispatched!()
    expect(await readdir(parent)).toHaveLength(219)
  })

  it.each([1, 8, 32])('shares cold and warm publication work across %i independent Runs', async count => {
    const f = await fixture()
    const worker = await readFile(f.source.workerPath)
    const interpreters = join(f.state, 'hook-runtime', 'interpreters')
    const writes = vi.spyOn(files, 'writeFile'), reads = vi.spyOn(files, 'readFile'), scans = vi.spyOn(files, 'readdir')
    const wave = async (phase: string) => {
      writes.mockClear(); reads.mockClear(); scans.mockClear()
      const uses = Array.from({ length: count }, (_, index) => ({ runtimeId: 'private', operationId: `${phase}-${index}` }))
      const runtimes = await Promise.all(uses.map(use => prepareManagedHookRuntime(f.state, f.source, use)))
      const first = runtimes[0]!
      const workerWrites = writes.mock.calls.filter(([, data]) => Buffer.isBuffer(data))
      const bytes = workerWrites.reduce((sum, [, data]) => sum + (Buffer.isBuffer(data) ? data.length : 0), 0)
      const workerChecks = reads.mock.calls.filter(([path]) => path === first.runnerPath).length
      const discoveries = scans.mock.calls.filter(([path]) => path === interpreters).length
      const manifests = writes.mock.calls.filter(([path]) => basename(String(path)) === 'manifest.json').length
      expect({ writes: workerWrites.length, bytes, workerChecks }).toEqual(phase === 'cold'
        ? { writes: 1, bytes: worker.length, workerChecks: 0 } : { writes: 0, bytes: 0, workerChecks: 1 })
      expect(discoveries).toBeLessThanOrEqual(phase === 'cold' ? 2 : 1)
      expect(manifests).toBe(phase === 'cold' ? 1 : 0)
      expect(new Set(runtimes.map(runtime => runtime.nodePath))).toEqual(new Set([first.nodePath]))
      expect(new Set(runtimes.map(runtime => runtime.runnerPath))).toEqual(new Set([first.runnerPath]))
      expect(new Set(runtimes.map(runtime => runtime.discardUndispatched)).size).toBe(count)
      return { runtimes, uses }
    }
    try {
      const cold = await wave('cold'), warm = await wave('warm')
      const kept = warm.runtimes[0]!, references = join(dirname(kept.nodePath), 'references')
      const markers = (uses: typeof warm.uses) => uses.map(use => createHash('sha256')
        .update(JSON.stringify([use.runtimeId, use.operationId])).digest('hex')).sort()
      expect((await readdir(references)).sort()).toEqual(markers([...cold.uses, ...warm.uses]))
      await Promise.all(cold.runtimes.map(runtime => runtime.discardUndispatched!()))
      expect((await readdir(references)).sort()).toEqual(markers(warm.uses))
      const repeated = await prepareManagedHookRuntime(f.state, f.source, warm.uses[0]!)
      expect(repeated.discardUndispatched).toBeUndefined()
      await rm(f.sourceDirectory, { recursive: true })
      await verifyOriginalReceipt(f, kept)
      await reclaimManagedHookInterpreters(f.state, warm.uses)
      await expect(lstat(kept.nodePath)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      writes.mockRestore(); reads.mockRestore(); scans.mockRestore()
    }
  })

  it.each(['ENOENT', 'EINVAL'])('retries admission after concurrent removal with %s', async code => {
    const f = await fixture()
    const first = { runtimeId: 'private', operationId: 'first' }
    const second = { runtimeId: 'private', operationId: 'second' }
    const create = files.mkdir
    let retired = false
    const insert = vi.spyOn(files, 'mkdir').mockImplementation(async (path, options) => {
      const parent = dirname(String(path))
      if (!retired && basename(parent) === 'references' && basename(dirname(parent)).startsWith('managed-')) {
        retired = true
        await reclaimManagedHookInterpreters(f.state, [first])
        if (code === 'EINVAL') throw Object.assign(new Error('Reference directory was removed during mkdir'), { code })
      }
      return create(path, options)
    })
    try {
      const [earlier, later] = await Promise.all([
        prepareManagedHookRuntime(f.state, f.source, first),
        prepareManagedHookRuntime(f.state, f.source, second).catch((error: Error) => error)
      ])
      expect(retired).toBe(true)
      expect(later).toHaveProperty('nodePath')
      if (later instanceof Error) throw later
      expect(earlier.nodePath).not.toBe(later.nodePath)
      await expect(lstat(earlier.nodePath)).rejects.toMatchObject({ code: 'ENOENT' })
      await rm(f.sourceDirectory, { recursive: true })
      await verifyOriginalReceipt(f, later)
    } finally { insert.mockRestore() }
  })

  it('propagates an admission error when the reference directory still exists', async () => {
    const f = await fixture()
    const use = { runtimeId: 'private', operationId: 'first' }
    const live = await prepareManagedHookRuntime(f.state, f.source, use)
    const references = join(dirname(live.nodePath), 'references')
    const create = files.mkdir
    const insert = vi.spyOn(files, 'mkdir').mockImplementation(async (path, options) => {
      if (dirname(String(path)) === references) throw Object.assign(new Error('Invalid marker'), { code: 'EINVAL' })
      return create(path, options)
    })
    try {
      await expect(prepareManagedHookRuntime(f.state, f.source, { ...use, operationId: 'second' })).rejects.toMatchObject({ code: 'EINVAL' })
      expect(await readdir(references)).toHaveLength(1)
      await verifyOriginalReceipt(f, live)
    } finally { insert.mockRestore() }
  })

  it('publishes a worker without post-rename cleanup and leaves a competing file untouched', async () => {
    const f = await fixture(), workers = join(f.state, 'hook-runtime', 'workers')
    const publish = () => prepareManagedHookRuntime(f.state, f.source, { runtimeId: 'private', operationId: 'first' })
    const open = files.open
    let competing = ''
    const collision = vi.spyOn(files, 'open').mockImplementationOnce(async (path, flags, mode) => {
      competing = String(path)
      await writeFile(competing, 'peer', { flag: 'wx' })
      return open(path, flags, mode)
    })
    try { await expect(publish()).rejects.toMatchObject({ code: 'EEXIST' }) }
    finally { collision.mockRestore() }
    expect(dirname(competing)).toBe(workers)
    const cleanup = vi.spyOn(files, 'rm').mockRejectedValue(new Error('cleanup failed'))
    try {
      const publication = publish()
      await expect(publication).resolves.toHaveProperty('runnerPath')
      const runtime = await publication
      expect(cleanup).not.toHaveBeenCalled()
      expect(await readFile(competing, 'utf8')).toBe('peer')
      expect((await readdir(workers)).sort()).toEqual([basename(competing), basename(runtime.runnerPath)].sort())
      await verifyOriginalReceipt(f, runtime)
    } finally { cleanup.mockRestore() }
  })

  it('keeps worker checks local to each root and retries after a rejected publication', async () => {
    const f = await fixture()
    const use = { runtimeId: 'private', operationId: 'first' }
    const otherState = join(f.root, 'another-state')
    // A prior publisher under umask 077 wrote this exact worker at mode 0600
    // under the address for mode 0644. Its path may still belong to a frozen Run.
    const worker = await readFile(f.source.workerPath)
    const legacyName = createHash('sha256').update('644\0').update(worker).digest('hex') + '.mjs'
    const legacy = join(f.state, 'hook-runtime', 'workers', legacyName)
    await mkdir(dirname(legacy), { recursive: true })
    await writeFile(legacy, worker, { mode: 0o600 })
    const publication = Promise.all([
      prepareManagedHookRuntime(f.state, f.source, use),
      prepareManagedHookRuntime(otherState, f.source, use)
    ])
    await expect(publication).resolves.toHaveLength(2)
    const [first, other] = await publication
    expect(first.runnerPath).not.toBe(legacy)
    expect((await lstat(first.runnerPath)).mode & 0o777).toBe(0o644)
    expect((await lstat(legacy)).mode & 0o777).toBe(0o600)
    expect(await readFile(legacy)).toEqual(worker)
    expect(other.runnerPath.startsWith(otherState + sep)).toBe(true)
    expectPrivateRuntime(f, first)
    await chmod(first.runnerPath, 0o600)
    const next = { ...use, operationId: 'next' }
    await expect(prepareManagedHookRuntime(f.state, f.source, next)).rejects.toMatchObject({ code: 'HOOK_RUNTIME_UNAVAILABLE' })
    await chmod(first.runnerPath, 0o644)
    const retry = await prepareManagedHookRuntime(f.state, f.source, next)
    expect(retry.runnerPath).toBe(first.runnerPath)
    await first.discardUndispatched!()
    await rm(f.sourceDirectory, { recursive: true })
    await verifyOriginalReceipt(f, retry)
  })
})
