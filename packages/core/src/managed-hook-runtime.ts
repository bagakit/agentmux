import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, constants } from 'node:fs'
import { cp, lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, realpath, rename, rm, rmdir, writeFile, type FileHandle } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { AgentMuxError } from './errors.js'
import { resolveCoreBinPath } from './runtime-paths.js'

type HookAdmission = { discardUndispatched?: () => Promise<void>; cleanupIssue?: string }
type PublishedInterpreter = HookAdmission & { directory: string }
export type ManagedHookRuntime = HookAdmission & { nodePath: string; runnerPath: string }
export type ManagedHookLaunch = { ready: boolean; runtime?: ManagedHookRuntime }
export type ManagedHookRuntimeUse = { runtimeId: string; operationId: string; nodePath?: string }
export type ManagedHookReconciliation = {
  runtimeId: string
  owners: Iterable<{ agentSessionId: string; operationId: string }>
  exitedNode(agentSessionId: string, operationId: string): Promise<string | undefined>
}
/** Native local publication inputs, never a wire option or a Session routing source. */
export type ManagedHookRuntimeSource = { executablePath: string; workerPath: string; electron?: boolean }
type Entry = { path: string; mode: number; kind: 'file'; bytes: number; sha256: string } |
  { path: string; mode: number; kind: 'directory' } | { path: string; mode: number; kind: 'symlink'; target: string }
type FileIdentity = { dev: number; ino: number }
type ConfirmedLocations = Map<string, FileIdentity & { path: string }>
type Interpreter = {
  identity: string; entries: Entry[]; roots: { from: string; to: string }[]; executable: string
  validated: ConfirmedLocations
}
type Description = { interpreter: Interpreter; worker: Buffer; workerIdentity: string; workerMode: number; workers: ConfirmedLocations }
const execFileAsync = promisify(execFile)
const descriptions = new WeakMap<ManagedHookRuntimeSource, Promise<Description>>()
const publications = new Map<string, Promise<ManagedHookRuntime>>()
const workerPublications = new Map<string, Promise<string>>()
const defaultSource: ManagedHookRuntimeSource = { executablePath: process.execPath,
  workerPath: resolve(dirname(resolveCoreBinPath('agentmux-hook.js')), '../dist/agentmux-hook.mjs'),
  electron: typeof process.versions.electron === 'string' }
const managedPublications = new Map<string, Promise<PublishedInterpreter>>()
const managedInterpreterName = /^managed-[a-f0-9]{64}-[a-f0-9-]{36}$/
const runtimeReferences = 'references'
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

function unavailable(message: string): never { throw new AgentMuxError(message, 'HOOK_RUNTIME_UNAVAILABLE') }
function isAbsent(error: unknown): boolean { return (error as NodeJS.ErrnoException).code === 'ENOENT' }
async function fileSha(path: string): Promise<string> {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(path)) digest.update(chunk)
  return digest.digest('hex')
}
async function syncDirectory(path: string): Promise<void> {
  const file = await open(path, 'r')
  try { await file.sync() } finally { await file.close() }
}

// Keep a few state roots warm per source. Eviction only requires cold verification.
function remember(locations: ConfirmedLocations, path: string, identity: FileIdentity): void {
  const parent = dirname(path)
  locations.delete(parent)
  locations.set(parent, { path, dev: identity.dev, ino: identity.ino })
  if (locations.size > 8) locations.delete(locations.keys().next().value!)
}

function confirmed(locations: ConfirmedLocations, path: string, identity: FileIdentity): boolean {
  const last = locations.get(dirname(path))
  return last?.path === path && last.dev === identity.dev && last.ino === identity.ino
}

/** Describe the actual executable closure once; normal Runs and callbacks never scan it. */
async function describe(source: ManagedHookRuntimeSource): Promise<Description> {
  const worker = await readFile(source.workerPath), workerInfo = await lstat(source.workerPath)
  if (!workerInfo.isFile() || workerInfo.isSymbolicLink()) return unavailable('The built Hook worker is not a regular self-contained artifact.')
  const executable = await realpath(source.executablePath)
  const roots: Interpreter['roots'] = []
  let nativeRoot = dirname(executable), destinationExecutable = 'node'
  if (source.electron) {
    if (process.platform !== 'darwin') return unavailable('This Electron runtime has no qualified portable Hook closure on this platform.')
    nativeRoot = dirname(dirname(executable))
    if (basename(nativeRoot) !== 'Contents') return unavailable('The original Electron executable has no application Contents owner.')
    destinationExecutable = join('Contents', 'MacOS', basename(executable))
    roots.push({ from: executable, to: destinationExecutable })
    for (const name of ['Info.plist', 'PkgInfo']) {
      const from = join(nativeRoot, name)
      try { await lstat(from) } catch (error) { if (name === 'PkgInfo' && isAbsent(error)) continue; throw error }
      roots.push({ from, to: join('Contents', name) })
    }
  } else roots.push({ from: executable, to: destinationExecutable })

  // Probe with no AgentMux credentials. A standalone Node requiring libraries from an
  // unrelated package tree is not silently certified as a one-file closure.
  const probe = await execFileAsync(executable, ['-e', 'console.log(JSON.stringify({node:process.versions.node,sharedObjects:process.report.getReport().sharedObjects}))'], {
    env: { ELECTRON_RUN_AS_NODE: '1' }, maxBuffer: 1024 * 1024
  })
  const native = JSON.parse(probe.stdout.trim()) as { node?: string; sharedObjects?: unknown }
  if (!native.node || Number(native.node.split('.')[0]) < 24 || !Array.isArray(native.sharedObjects)) {
    return unavailable('The original interpreter did not confirm a supported Node Hook runtime.')
  }
  const frameworks = new Set<string>()
  for (const path of native.sharedObjects) {
    // Linux maps this virtual object into each process. It has no file to retain.
    if (process.platform === 'linux' && path === 'linux-vdso.so.1') continue
    if (typeof path !== 'string' || !isAbsolute(path)) return unavailable('The interpreter reported an unqualified library location.')
    const system = process.platform === 'darwin' ? path.startsWith('/usr/lib/') || path.startsWith('/System/Library/')
      : ['/lib/', '/lib64/', '/usr/lib/', '/usr/lib64/'].some(prefix => path.startsWith(prefix))
    const retained = path === executable || source.electron && (path === nativeRoot || path.startsWith(nativeRoot + sep))
    if (!system && !retained) return unavailable(`The interpreter depends on a library outside its retained native closure: ${path}`)
    if (source.electron && retained && path !== executable) {
      const relative = path.slice(nativeRoot.length + 1).split(sep)
      if (relative[0] !== 'Frameworks' || !relative[1]?.endsWith('.framework')) {
        return unavailable(`The Hook runtime did not report a supported Framework dependency: ${path}`)
      }
      frameworks.add(relative[1])
    }
  }
  for (const framework of frameworks) {
    roots.push({ from: join(nativeRoot, 'Frameworks', framework), to: join('Contents', 'Frameworks', framework) })
  }

  const entries: Entry[] = []
  async function walk(from: string, to: string): Promise<void> {
    const info = await lstat(from), mode = info.mode & 0o777
    if (info.isSymbolicLink()) {
      const target = await readlink(from), resolved = resolve(dirname(from), target)
      if (isAbsolute(target) || !(resolved === nativeRoot || resolved.startsWith(nativeRoot + sep))) {
        return unavailable(`The native Hook closure contains an external link at ${from}.`)
      }
      entries.push({ path: to, mode, kind: 'symlink', target }); return
    }
    if (info.isDirectory()) {
      entries.push({ path: to, mode, kind: 'directory' })
      for (const name of (await readdir(from)).sort()) await walk(join(from, name), join(to, name))
      return
    }
    if (!info.isFile()) return unavailable(`The native Hook closure contains a non-file at ${from}.`)
    entries.push({ path: to, mode, kind: 'file', bytes: info.size, sha256: await fileSha(from) })
  }
  for (const root of roots) await walk(root.from, root.to)
  entries.sort((a, b) => a.path.localeCompare(b.path))
  const identity = sha(JSON.stringify({ executable: destinationExecutable, entries }))
  const workerMode = workerInfo.mode & 0o777
  // Older publishers could leave a masked worker at the unmasked mode's address.
  // Never overwrite or reinterpret a frozen Run's file.
  const workerIdentity = sha(Buffer.concat([Buffer.from('worker-v2\0' + workerMode.toString(8) + '\0'), worker]))
  return { interpreter: { identity, entries, roots, executable: destinationExecutable, validated: new Map() },
    worker, workerIdentity, workerMode, workers: new Map() }
}

async function validateInterpreter(directory: string, interpreter: Interpreter, durable = false): Promise<void> {
  const manifest = JSON.stringify({ executable: interpreter.executable, entries: interpreter.entries })
  if ((await readFile(join(directory, 'manifest.json'), 'utf8')) !== manifest) return unavailable('The retained Hook interpreter manifest does not match its content identity.')
  for (const entry of interpreter.entries) {
    const path = join(directory, entry.path), info = await lstat(path)
    if ((info.mode & 0o777) !== entry.mode) return unavailable(`The retained Hook interpreter mode changed at ${entry.path}.`)
    if (entry.kind === 'symlink') {
      if (!info.isSymbolicLink() || await readlink(path) !== entry.target) return unavailable(`The retained Hook interpreter link changed at ${entry.path}.`)
    } else if (entry.kind === 'directory') {
      if (!info.isDirectory() || info.isSymbolicLink()) return unavailable(`The retained Hook interpreter directory changed at ${entry.path}.`)
    } else {
      if (!info.isFile() || info.isSymbolicLink() || info.size !== entry.bytes || await fileSha(path) !== entry.sha256) {
        return unavailable(`The retained Hook interpreter file changed at ${entry.path}.`)
      }
      if (durable) { const file = await open(path, 'r'); try { await file.sync() } finally { await file.close() } }
    }
  }
  if (durable) {
    // Child directory entries must reach disk before the complete artifact is published.
    const directories = new Set(interpreter.entries.filter(entry => entry.kind === 'directory').map(entry => entry.path))
    for (const entry of interpreter.entries) {
      let parent = dirname(entry.path)
      while (parent !== '.') { directories.add(parent); parent = dirname(parent) }
    }
    for (const path of [...directories].sort((a, b) => b.split(sep).length - a.split(sep).length)) await syncDirectory(join(directory, path))
    await syncDirectory(directory)
  }
}

async function claimColdPublication(parent: string, identity: string) {
  let handle: FileHandle | undefined
  try {
    const native = createRequire(import.meta.url)('fs-native-extensions') as { tryLock(fd: number): boolean }
    const slot = join(dirname(parent), `.interpreter-${identity[0]}.lock`)
    handle = await open(slot, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600)
    if (native.tryLock(handle.fd)) return { handle, contended: false }
    for (let remaining = 1000; remaining > 0; remaining -= 25) {
      await delay(25)
      if (native.tryLock(handle.fd)) return { handle, contended: true }
    }
  } catch {}
  await handle?.close().catch(() => {})
}

async function publishInterpreter(parent: string, interpreter: Interpreter, use?: ManagedHookRuntimeUse): Promise<PublishedInterpreter> {
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const destination = join(parent, use ? `managed-${interpreter.identity}-${randomUUID()}` : interpreter.identity)
  if (use) {
    const current = await findManagedInterpreter(parent, interpreter, use)
    if (current) return current
  } else {
    try {
      const existing = await lstat(destination)
      await validateInterpreter(destination, interpreter)
      if (!confirmed(interpreter.validated, destination, existing)) {
        await syncDirectory(parent)
        remember(interpreter.validated, destination, existing)
      }
      return { directory: destination }
    }
    catch (error) { if (!isAbsent(error)) throw error }
  }
  const claim = use && await claimColdPublication(parent, interpreter.identity)
  let temporary: string | undefined
  try {
    if (use && claim?.contended) {
      const current = await findManagedInterpreter(parent, interpreter, use)
      if (current) return current
    }
    temporary = await mkdtemp(join(parent, '.prepare-'))
    for (const root of interpreter.roots) {
      await mkdir(dirname(join(temporary, root.to)), { recursive: true, mode: 0o700 })
      if (process.platform === 'darwin') {
        // clonefile alone recreates relative links under the publisher's umask.
        // Preserve the sealed source modes inside our private staging directory.
        await execFileAsync('/bin/cp', ['-cRp', root.from, join(temporary, root.to)])
      } else {
        await cp(root.from, join(temporary, root.to), { recursive: true, dereference: false,
          verbatimSymlinks: true, preserveTimestamps: true, mode: constants.COPYFILE_FICLONE })
      }
    }
    await writeFile(join(temporary, 'manifest.json'), JSON.stringify({ executable: interpreter.executable, entries: interpreter.entries }), { mode: 0o600 })
    await validateInterpreter(temporary, interpreter, true)
    if (interpreter.executable !== 'node') {
      await execFileAsync(join(temporary, interpreter.executable), ['-e', 'require("node:sqlite")'], { env: { ELECTRON_RUN_AS_NODE: '1' } })
    }
    let publication: PublishedInterpreter = { directory: destination }
    if (use) {
      await mkdir(join(temporary, runtimeReferences), { mode: 0o700 })
      publication = await admitInterpreter(temporary, use, destination)
      await syncDirectory(temporary)
    }
    const manifest = await open(join(temporary, 'manifest.json'), 'r')
    try { await manifest.sync() } finally { await manifest.close() }
    if (use) {
      const current = await findManagedInterpreter(parent, interpreter, use)
      if (current) {
        // The elected generation already holds our marker. Losing the cleanup
        // receipt for the unused private copy must not lose that admission.
        const unused = temporary
        temporary = undefined
        try { await rm(unused, { recursive: true, force: true }) }
        catch (error) {
          current.cleanupIssue = `The Hook is ready. Removing its unused staging directory ${unused} is unconfirmed. Check directory permissions. ${error}`
        }
        return current
      }
    }
    const staged = await lstat(temporary).catch(() => undefined)
    try { await rename(temporary, destination); temporary = undefined }
    catch (error) {
      if (use || !['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      await validateInterpreter(destination, interpreter)
    }
    await confirmAdmission(parent, publication)
    if (staged && !temporary) remember(interpreter.validated, destination, staged)
    return publication
  } finally {
    await claim?.handle.close().catch(() => {})
    if (temporary) await rm(temporary, { recursive: true, force: true })
  }
}

function referenceName(use: ManagedHookRuntimeUse): string {
  return sha(JSON.stringify([use.runtimeId, use.operationId]))
}

// The lifecycle reservation has not yet received the rollback handle. The path may
// already be shared, so on failure return only this admission's newly created marker.
async function confirmAdmission(path: string, admission?: HookAdmission): Promise<void> {
  try { await syncDirectory(path) }
  catch (error) {
    try { await admission?.discardUndispatched?.() }
    catch (rollback) {
      throw new AggregateError([error, rollback], `Hook publication sync failed (${error}). Releasing its new reference is unconfirmed (${rollback}).`)
    }
    throw error
  }
}

async function admitInterpreter(directory: string, use: ManagedHookRuntimeUse, destination = directory): Promise<PublishedInterpreter> {
  const references = join(directory, runtimeReferences)
  const marker = referenceName(use)
  try { await mkdir(join(references, marker), { mode: 0o700 }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    await syncDirectory(references)
    return { directory: destination }
  }
  const publication = { directory: destination, discardUndispatched: () => releaseInterpreterReferences(destination, [marker]) }
  // A private staging directory is removed as a unit until rename makes it visible.
  await confirmAdmission(references, directory === destination ? publication : undefined)
  return publication
}

async function admitExistingInterpreter(directory: string, interpreter: Interpreter, use: ManagedHookRuntimeUse): Promise<PublishedInterpreter | null> {
  try {
    const current = await lstat(directory)
    if (!current.isDirectory()) return null
    if (!confirmed(interpreter.validated, directory, current)) {
      await validateInterpreter(directory, interpreter)
      // A competing publisher may have renamed the directory but not yet synced its parent.
      await syncDirectory(dirname(directory))
      remember(interpreter.validated, directory, current)
    }
    return await admitInterpreter(directory, use)
  } catch (error) {
    if (isAbsent(error)) return null
    if ((error as NodeJS.ErrnoException).code === 'EINVAL' &&
        await lstat(join(directory, runtimeReferences)).then(() => false, isAbsent)) return null
    throw error
  }
}

async function findManagedInterpreter(parent: string, interpreter: Interpreter, use: ManagedHookRuntimeUse): Promise<PublishedInterpreter | null> {
  const last = interpreter.validated.get(parent)
  if (last && managedInterpreterName.test(basename(last.path))) {
    const present = await lstat(join(last.path, interpreter.executable)).then(info => info.isFile(), () => false)
    const current = present && await admitExistingInterpreter(last.path, interpreter, use)
    if (current) return current
    if (last === interpreter.validated.get(parent)) interpreter.validated.delete(parent)
  }
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !managedInterpreterName.test(entry.name) || !entry.name.startsWith(`managed-${interpreter.identity}-`)) continue
    const current = await admitExistingInterpreter(join(parent, entry.name), interpreter, use)
    if (current) return current
  }
  return null
}

function sharePublication<Result>(active: Map<string, Promise<Result>>, key: string, publish: () => Promise<Result>): Promise<Result> {
  const current = active.get(key)
  if (current) return current
  const pending = publish().finally(() => active.delete(key))
  active.set(key, pending)
  return pending
}

async function publishManagedInterpreter(parent: string, interpreter: Interpreter, use: ManagedHookRuntimeUse): Promise<PublishedInterpreter> {
  const key = join(parent, interpreter.identity)
  while (true) {
    const other = managedPublications.get(key)
    if (!other) return sharePublication(managedPublications, key, () => publishInterpreter(parent, interpreter, use))
    const current = await other.catch(() => undefined)
    if (!current) continue
    const admitted = await admitExistingInterpreter(current.directory, interpreter, use)
    if (admitted) return admitted
  }
}

function interpreterDirectory(parent: string, node: string): string | undefined {
  if (resolve(node) !== node) return
  const [name] = relative(parent, node).split(sep)
  if (!name || !managedInterpreterName.test(name)) return
  const directory = join(parent, name)
  if (node === join(directory, 'node') || dirname(node) === join(directory, 'Contents', 'MacOS')) return directory
}

/** Retire exact Core references after the original Runtime confirms their terminal facts.
 * The reference directory itself arbitrates concurrent admission and reclamation. */
export async function reclaimManagedHookInterpreters(stateDirectory: string, uses: readonly ManagedHookRuntimeUse[],
  reconcile?: () => ManagedHookReconciliation | undefined): Promise<void> {
  const parent = join(resolve(stateDirectory), 'hook-runtime', 'interpreters')
  const retired = new Set<string>()
  for (const use of uses) {
    const marker = referenceName(use)
    if (!use.nodePath) { retired.add(marker); continue }
    const directory = interpreterDirectory(parent, use.nodePath)
    if (!directory) continue
    try {
      if ((await lstat(directory)).isDirectory() && (await lstat(join(directory, runtimeReferences))).isDirectory())
        await releaseInterpreterReferences(directory, [marker])
    } catch (error) { if (!isAbsent(error)) throw error }
  }
  if (uses.length && !retired.size && !reconcile) return
  const unresolved = new Map<string, string[]>()
  let entries
  try { entries = await readdir(parent, { withFileTypes: true }) }
  catch (error) { if (isAbsent(error)) return; throw error }
  for (const entry of entries) {
    if (!entry.isDirectory() || !managedInterpreterName.test(entry.name)) continue
    const directory = join(parent, entry.name), references = join(directory, runtimeReferences)
    let markers: string[]
    try { markers = await readdir(references) }
    catch (error) { if (!isAbsent(error)) throw error; markers = [] }
    const ended = markers.filter(marker => retired.has(marker))
    if (!markers.length || ended.length) await releaseInterpreterReferences(directory, ended)
    if (reconcile) for (const marker of markers) {
      if (retired.has(marker) || !/^[a-f0-9]{64}$/u.test(marker)) continue
      const paths = unresolved.get(marker)
      if (paths) paths.push(directory)
      else unresolved.set(marker, [directory])
    }
  }
  const review = unresolved.size ? reconcile?.() : undefined
  if (!review) return
  let issue: unknown
  for (const { agentSessionId, operationId } of review.owners) {
    const marker = referenceName({ runtimeId: review.runtimeId, operationId })
    const paths = unresolved.get(marker)
    if (!paths) continue
    try {
      const node = await review.exitedNode(agentSessionId, operationId)
      const directory = node && interpreterDirectory(parent, node)
      if (directory && paths.includes(directory)) await releaseInterpreterReferences(directory, [marker])
    } catch (error) { issue ??= error }
  }
  if (issue) throw issue
}

async function releaseInterpreterReferences(directory: string, markers: readonly string[]): Promise<void> {
  const references = join(directory, runtimeReferences)
  for (const marker of markers) {
    try { await rmdir(join(references, marker)) }
    catch (error) { if (!isAbsent(error)) throw error }
  }
  try { await rmdir(references) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOTEMPTY') return
    if (!isAbsent(error)) throw error
  }
  // A closed generation is never published again at the same path. Restart can finish this removal.
  await rm(directory, { recursive: true, force: true })
  await syncDirectory(dirname(directory))
}

async function publishWorker(parent: string, description: Description): Promise<string> {
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const destination = join(parent, description.workerIdentity + '.mjs')
  try {
    const info = await lstat(destination)
    if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o777) !== description.workerMode ||
        !(await readFile(destination)).equals(description.worker)) return unavailable('The retained Hook worker does not match its immutable identity.')
    if (!confirmed(description.workers, destination, info)) {
      await syncDirectory(parent)
      remember(description.workers, destination, info)
    }
    return destination
  } catch (error) { if (!isAbsent(error)) throw error }
  // A single exclusive file leaves no staging directory to remove after publication.
  const temporary = join(parent, '.prepare-' + randomUUID())
  const file = await open(temporary, 'wx', 0o600)
  let staged: FileIdentity | undefined
  try {
    try {
      await writeFile(file, description.worker)
      // The retained identity pins the source mode, regardless of the publisher's umask.
      await file.chmod(description.workerMode)
      await file.sync()
      staged = await file.stat().catch(() => undefined)
    } finally { await file.close() }
    // Equal content has an equal name; replacing it with the same complete bytes is safe
    // across independent Core publishers, and never overwrites another revision.
    await rename(temporary, destination)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
  await syncDirectory(parent)
  if (staged) remember(description.workers, destination, staged)
  return destination
}

/** One immutable interpreter closure shared by worker revisions, and one built worker per
 * content identity. Product launch admissions retain the interpreter for the exact Run. */
export async function prepareManagedHookRuntime(stateDirectory: string, source = defaultSource, use?: ManagedHookRuntimeUse): Promise<ManagedHookRuntime> {
  let description = descriptions.get(source)
  if (!description) {
    description = describe(source)
    descriptions.set(source, description)
    void description.catch(() => descriptions.delete(source!))
  }
  const value = await description
  const root = join(resolve(stateDirectory), 'hook-runtime')
  const key = JSON.stringify([root, value.interpreter.identity, value.workerIdentity, use ? referenceName(use) : null])
  return sharePublication(publications, key, async () => {
    const workers = join(root, 'workers')
    const runnerPath = await sharePublication(workerPublications, join(workers, value.workerIdentity), () => publishWorker(workers, value))
    const { directory, ...admission } = use
      ? await publishManagedInterpreter(join(root, 'interpreters'), value.interpreter, use)
      : await publishInterpreter(join(root, 'interpreters'), value.interpreter)
    return { ...admission, nodePath: join(directory, value.interpreter.executable), runnerPath }
  })
}
