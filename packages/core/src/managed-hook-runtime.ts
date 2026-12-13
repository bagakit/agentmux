import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, constants } from 'node:fs'
import { cp, lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { AgentMuxError } from './errors.js'
import { resolveCoreBinPath } from './runtime-paths.js'

type PublishedInterpreter = { nodePath: string; discardUndispatched?: () => Promise<void> }
export type ManagedHookRuntime = PublishedInterpreter & { runnerPath: string }
export type ManagedHookLaunch = { ready: boolean; runtime?: ManagedHookRuntime }
export type ManagedHookRuntimeUse = { runtimeId: string; operationId: string }
/** Native local publication inputs, never a wire option or a Session routing source. */
export type ManagedHookRuntimeSource = { executablePath: string; workerPath: string; electron?: boolean }
type Entry = { path: string; mode: number; kind: 'file'; bytes: number; sha256: string } |
  { path: string; mode: number; kind: 'directory' } | { path: string; mode: number; kind: 'symlink'; target: string }
type Interpreter = { identity: string; entries: Entry[]; roots: { from: string; to: string }[]; executable: string }
type Description = { interpreter: Interpreter; worker: Buffer; workerIdentity: string; workerMode: number }
const execFileAsync = promisify(execFile)
const descriptions = new WeakMap<ManagedHookRuntimeSource, Promise<Description>>()
const publications = new Map<string, Promise<ManagedHookRuntime>>()
const defaultSource: ManagedHookRuntimeSource = { executablePath: process.execPath,
  workerPath: resolve(dirname(resolveCoreBinPath('agentmux-hook.js')), '../dist/agentmux-hook.mjs'),
  electron: typeof process.versions.electron === 'string' }
const validatedInterpreters = new Set<string>()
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
  return { interpreter: { identity, entries, roots, executable: destinationExecutable }, worker,
    workerIdentity: sha(Buffer.concat([Buffer.from(workerMode.toString(8) + '\0'), worker])), workerMode }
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

async function publishInterpreter(parent: string, interpreter: Interpreter, use?: ManagedHookRuntimeUse): Promise<PublishedInterpreter> {
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const destination = join(parent, use ? `managed-${interpreter.identity}-${randomUUID()}` : interpreter.identity)
  if (use) {
    const current = await findManagedInterpreter(parent, interpreter, use)
    if (current) return current
  } else {
    try { await lstat(destination); await validateInterpreter(destination, interpreter); return { nodePath: join(destination, interpreter.executable) } }
    catch (error) { if (!isAbsent(error)) throw error }
  }
  const temporary = await mkdtemp(join(parent, '.prepare-'))
  try {
    for (const root of interpreter.roots) {
      await mkdir(dirname(join(temporary, root.to)), { recursive: true, mode: 0o700 })
      if (process.platform === 'darwin') {
        // The system copier preserves native bundle metadata and uses clonefile.
        // The existing Desktop package copier uses this same native operation.
        await execFileAsync('/bin/cp', ['-cR', root.from, join(temporary, root.to)])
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
    let discardUndispatched: PublishedInterpreter['discardUndispatched']
    if (use) {
      const current = await findManagedInterpreter(parent, interpreter, use)
      if (current) return current
      await mkdir(join(temporary, runtimeReferences), { mode: 0o700 })
      discardUndispatched = await admitInterpreter(temporary, use, destination)
      await syncDirectory(temporary)
    }
    const manifest = await open(join(temporary, 'manifest.json'), 'r')
    try { await manifest.sync() } finally { await manifest.close() }
    try { await rename(temporary, destination) }
    catch (error) {
      if (use || !['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      await validateInterpreter(destination, interpreter)
    }
    await syncDirectory(parent)
    if (use) validatedInterpreters.add(destination)
    return { nodePath: join(destination, interpreter.executable), ...(discardUndispatched ? { discardUndispatched } : {}) }
  } finally { await rm(temporary, { recursive: true, force: true }) }
}

function referenceName(use: ManagedHookRuntimeUse): string {
  return sha(JSON.stringify([use.runtimeId, use.operationId]))
}

async function admitInterpreter(directory: string, use: ManagedHookRuntimeUse, destination = directory): Promise<PublishedInterpreter['discardUndispatched']> {
  const references = join(directory, runtimeReferences)
  const marker = referenceName(use)
  try { await mkdir(join(references, marker), { mode: 0o700 }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    await syncDirectory(references)
    return
  }
  await syncDirectory(references)
  // Only the admitting lifecycle reservation can roll back this generation's new marker.
  return () => releaseInterpreterReferences(destination, [marker])
}

async function findManagedInterpreter(parent: string, interpreter: Interpreter, use: ManagedHookRuntimeUse): Promise<PublishedInterpreter | null> {
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !managedInterpreterName.test(entry.name) || !entry.name.startsWith(`managed-${interpreter.identity}-`)) continue
    const directory = join(parent, entry.name)
    try {
      if (!validatedInterpreters.has(directory)) {
        await validateInterpreter(directory, interpreter)
        validatedInterpreters.add(directory)
      }
      const discardUndispatched = await admitInterpreter(directory, use)
      return { nodePath: join(directory, interpreter.executable), ...(discardUndispatched ? { discardUndispatched } : {}) }
    } catch (error) {
      // Removing the empty reference directory prevents admissions to this generation.
      if (isAbsent(error)) continue
      throw error
    }
  }
  return null
}

async function publishManagedInterpreter(parent: string, interpreter: Interpreter, use: ManagedHookRuntimeUse): Promise<PublishedInterpreter> {
  const key = join(parent, interpreter.identity)
  while (true) {
    const other = managedPublications.get(key)
    if (other) { await other.catch(() => {}); continue }
    const pending = publishInterpreter(parent, interpreter, use)
    managedPublications.set(key, pending)
    try { return await pending } finally { managedPublications.delete(key) }
  }
}

/** Retire exact Core references after the original Runtime confirms their terminal facts.
 * The reference directory itself arbitrates concurrent admission and reclamation. */
export async function reclaimManagedHookInterpreters(stateDirectory: string, uses: readonly ManagedHookRuntimeUse[]): Promise<void> {
  const parent = join(resolve(stateDirectory), 'hook-runtime', 'interpreters')
  const retired = new Set(uses.map(referenceName))
  let entries
  try { entries = await readdir(parent, { withFileTypes: true }) }
  catch (error) { if (isAbsent(error)) return; throw error }
  for (const entry of entries) {
    if (!entry.isDirectory() || !managedInterpreterName.test(entry.name)) continue
    const directory = join(parent, entry.name), references = join(directory, runtimeReferences)
    let markers: string[]
    try { markers = await readdir(references) }
    catch (error) { if (!isAbsent(error)) throw error; markers = [] }
    await releaseInterpreterReferences(directory, markers.filter(marker => retired.has(marker)))
  }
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
  validatedInterpreters.delete(directory)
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
    return destination
  } catch (error) { if (!isAbsent(error)) throw error }
  const temporary = await mkdtemp(join(parent, '.prepare-'))
  try {
    const path = join(temporary, 'worker.mjs')
    await writeFile(path, description.worker, { mode: description.workerMode })
    const file = await open(path, 'r'); try { await file.sync() } finally { await file.close() }
    // Equal content has an equal name; replacing it with the same complete bytes is safe
    // across independent Core publishers, and never overwrites another revision.
    await rename(path, destination); await syncDirectory(parent)
    return destination
  } finally { await rm(temporary, { recursive: true, force: true }) }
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
  const existing = publications.get(key)
  if (existing) return existing
  const pending = (async () => {
    const runnerPath = await publishWorker(join(root, 'workers'), value)
    const interpreter = use
      ? await publishManagedInterpreter(join(root, 'interpreters'), value.interpreter, use)
      : await publishInterpreter(join(root, 'interpreters'), value.interpreter)
    return { ...interpreter, runnerPath }
  })()
  publications.set(key, pending)
  try { return await pending } finally { if (publications.get(key) === pending) publications.delete(key) }
}
