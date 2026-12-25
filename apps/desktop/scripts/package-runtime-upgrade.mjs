import { unconfirmedRunRegions } from './package-binding-diagnostics.mjs'
import { AGENTMUX_CONTROL_MAX_MESSAGE_BYTES } from '@agentmux/core/control'
import { parseDesktopClientObservationForInstall as parseDesktopClientObservation } from '../src/shared/client-observation.ts'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { chmod, lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir, userInfo } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual, promisify } from 'node:util'
import { ctxmuxOwnerReceiptPath } from '../../../packages/core/src/runtime-paths.ts'
import { probeSocketLiveness } from '../../../packages/core/src/socket-liveness.ts'

const exec = promisify(execFile)
const script = fileURLToPath(import.meta.url)
const nativeObservation = join(dirname(script), 'package-native-observation.mjs')
const coreRelative = 'Contents/Resources/app/node_modules/@agentmux/core'
const capability = 'services.planned_exec_upgrade_continuity'
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const fail = (condition, message) => { if (!condition) throw new Error(message) }
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** Resolve the namespace used by the login-session launcher. */
export async function installedRuntimeEnvironment() {
  const keys = ['AGENTMUX_RUNTIME_DIRECTORY', 'AGENTMUX_STATE_DIRECTORY', 'AGENTMUX_DESKTOP_USER_DATA', 'HOME']
  const entries = await Promise.all(keys.map(async key => {
    const { stdout } = await exec('/bin/launchctl', ['getenv', key], { env: {}, maxBuffer: 8192 })
    return [key, stdout.trim() || undefined]
  }))
  const environment = Object.fromEntries(entries)
  fail(environment.AGENTMUX_STATE_DIRECTORY || (environment.HOME ?? userInfo().homedir) === homedir(),
    'The login home differs from the installer home. Verify the installed Runtime namespace before replacing the application.')
  return environment
}

async function runtimeArtifact(core, runtimeEnvironment, root = join(core, 'vendor/ctxmux', `${process.platform}-${process.arch}`)) {
  const bytes = await readFile(join(root, 'manifest.json'))
  const manifest = JSON.parse(bytes)
  fail(manifest.schema === 'ctxmux.local-artifacts.v1', 'Unsupported Runtime artifact manifest.')
  const daemon = manifest.binaries.find((entry) => entry.name === 'ctxmuxd')
  fail(daemon?.path === 'bin/ctxmuxd' && manifest.support.platform === process.platform && manifest.support.architecture === process.arch,
    'Runtime artifact does not match this host.')
  const daemonPath = join(root, daemon.path)
  fail(hash(await readFile(daemonPath)) === daemon.sha256, 'Runtime executable digest does not match its artifact.')
  const archiveName = manifest.sdk.archive.path
  fail(archiveName === basename(archiveName), 'The Runtime SDK archive must belong to this artifact.')
  const archivePath = join(root, archiveName)
  fail(hash(await readFile(archivePath)) === manifest.sdk.archive.sha256, 'Runtime SDK archive digest does not match its artifact.')
  return { root, manifest, manifestSha256: hash(bytes), daemonPath, daemonSha256: daemon.sha256, daemonVersion: daemon.version,
    daemonCdHash: await artifactCodeIdentity(daemonPath, daemon.sha256), archivePath, corePath: join(core, 'dist/index.js'),
    ...await runtimeLocation(core, runtimeEnvironment) }
}

async function runtimeLocation(core, runtimeEnvironment) {
  const paths = await import(pathToFileURL(join(core, 'dist/runtime-paths.js')).href)
  return { socketPath: paths.defaultCtxmuxSocketPath(runtimeEnvironment), stateDirectory: paths.defaultCtxmuxStateDirectory(runtimeEnvironment) }
}

async function artifact(app, runtimeEnvironment) {
  return runtimeArtifact(join(app, coreRelative), runtimeEnvironment)
}

/** Observe the installed candidate and the exact stopped source; do not start a daemon here. */
export async function inspectColdRuntimeRepair(appPath, runtimeEnvironment) {
  const location = await runtimeLocation(join(appPath, coreRelative), runtimeEnvironment)
  if (await probeSocketLiveness(location.socketPath) !== 'dead') return null
  const { readColdRuntimeState } = await import('./package-cold-runtime-conversion.mjs')
  try {
    const source = await readColdRuntimeState(location.stateDirectory)
    const root = join(appPath, coreRelative, 'vendor/ctxmux', process.platform + '-' + process.arch)
    const manifest = JSON.parse(await readFile(join(root, 'manifest.json')))
    const daemon = manifest.binaries.find(entry => entry.name === 'ctxmuxd')
    const { stdout } = await exec(join(root, 'bin/ctxmuxd'), ['--version'], { maxBuffer: 4096 })
    const { contract } = parseDeclaration(stdout, { manifest, daemonVersion: daemon.version })
    if (!contract || contract.stateSchema <= source.schema) return null
    return { state: 'available', sourceSchema: source.schema, targetSchema: contract.stateSchema, source }
  } catch (error) {
    if (error.code === 'ENOENT') return null
    return { state: 'unavailable', detail: 'The original Native database schema or its cold lock could not be confirmed.' }
  }
}


async function staticCodeRead(image, architecture) {
  const child = spawn(process.execPath, [nativeObservation, '--static-code', architecture],
    { stdio: ['ignore', 'pipe', 'pipe', image.fd], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
  const receipt = { originalPid: child.pid ?? null, exitConfirmed: false, code: null, signal: null,
    interruption: null, signals: [], errors: [], observerCleanup: [] }
  let stdout = '', stderr = '', timer, grace, unknown, settled = false
  return new Promise((resolve) => {
    const finish = () => {
      if (settled) return
      settled = true; clearTimeout(timer); clearTimeout(grace); clearTimeout(unknown)
      for (const [owner, release] of [
        ['reader-observer', () => {
          child.off('exit', onExit); child.off('close', finish); child.off('error', onError)
          // An ended observation must not leave an unhandled EventEmitter error.
          // This callback retains no observation or other resource owner.
          child.on('error', () => {})
        }],
        ['reader-stdout', () => { child.stdout.off('data', onStdout); child.stdout.destroy() }],
        ['reader-stderr', () => { child.stderr.off('data', onStderr); child.stderr.destroy() }],
        ['reader-handle', () => child.unref()]
      ]) {
        try { release(); receipt.observerCleanup.push({ owner, released: true }) }
        catch (cause) {
          receipt.observerCleanup.push({ owner, released: false })
          receipt.errors.push(Object.assign(new Error(`Original ${owner} release failed.`, { cause }), { owner }))
        }
      }
      resolve({ ...receipt, errors: [...receipt.errors], signals: receipt.signals.map(entry => ({ ...entry })),
        observerCleanup: [...receipt.observerCleanup], stdout, stderr })
    }
    const signal = (name) => {
      if (receipt.exitConfirmed || settled) return
      const entry = { name, accepted: null }; receipt.signals.push(entry)
      try { entry.accepted = child.kill(name) }
      catch (error) { entry.accepted = false; receipt.errors.push(error) }
    }
    const stop = (reason) => {
      if (settled || receipt.interruption) return
      if (receipt.exitConfirmed) { receipt.interruption = reason; finish(); return }
      receipt.interruption = reason; signal('SIGTERM')
      grace = setTimeout(() => { signal('SIGKILL'); unknown = setTimeout(finish, 1_000) }, 1_000)
    }
    // Observe the original ChildProcess before any cancellation can run. Neither
    // accepted signals nor a JSON response confirm this reader's actual exit.
    const onExit = (code, signal) => { receipt.exitConfirmed = true; receipt.code = code; receipt.signal = signal }
    const onError = (error) => {
      receipt.errors.push(error)
      // Spawn failure has no original process. Errors after a PID was assigned
      // do not prove exit; stop only this reader and await its real receipt.
      if (receipt.originalPid === null) finish()
      else stop('reader-error')
    }
    const onStdout = (bytes) => {
      if (Buffer.byteLength(stdout) + bytes.length > 16384) stop('output-limit')
      else stdout += bytes
    }
    const onStderr = (bytes) => {
      if (Buffer.byteLength(stderr) + bytes.length > 16384) stop('output-limit')
      else stderr += bytes
    }
    child.once('exit', onExit)
    child.once('close', finish)
    child.on('error', onError)
    child.stdout.on('data', onStdout)
    child.stderr.on('data', onStderr)
    timer = setTimeout(() => stop('timeout'), 5_000)
  })
}

// The full digest and regular-file identity bind the original open image before
// and after CF reads its inherited FD. The reader may change the shared offset.
async function artifactCodeIdentity(path, expectedSHA) {
  const image = await open(path, 'r'), cleanup = []
  let primary, cdHash
  try {
    const before = await image.stat({ bigint: true })
    const check = async () => {
      const digest = createHash('sha256')
      for await (const bytes of image.createReadStream({ start: 0, autoClose: false })) digest.update(bytes)
      const metadata = await image.stat({ bigint: true }), named = await lstat(path, { bigint: true })
      fail(before.isFile() && metadata.isFile() && named.isFile() && metadata.dev === before.dev && metadata.ino === before.ino &&
        typeof before.mtimeNs === 'bigint' && typeof before.ctimeNs === 'bigint' && metadata.size === before.size &&
        metadata.mtimeNs === before.mtimeNs && metadata.ctimeNs === before.ctimeNs &&
        named.dev === before.dev && named.ino === before.ino && digest.digest('hex') === expectedSHA,
        'The Runtime artifact changed while its code identity was being read.')
    }
    await check()
    const architecture = process.arch === 'x64' ? 'x86_64' : process.arch
    const reader = await staticCodeRead(image, architecture)
    if (!reader.exitConfirmed || reader.code !== 0 || reader.signal !== null || reader.interruption !== null || reader.errors.length)
      throw Object.assign(new Error('The original static code reader did not confirm a natural successful exit.',
        { cause: reader.errors[0] }), { reader })
    const observation = JSON.parse(reader.stdout)
    if (observation.primary) primary = Object.assign(new Error(observation.primary.message), { detail: observation, reader })
    for (const entry of observation.cleanup ?? []) if (entry.released !== true)
      cleanup.push(Object.assign(new Error(entry.error?.message ?? 'CF owner release is unconfirmed.'), { owner: entry.owner }))
    if (primary) throw primary
    const identity = observation.result
    fail(identity?.kind === 'security-static-code' && identity.architecture === architecture && identity.valid === true &&
      identity.dictionaryKey === 'kSecCodeInfoUnique' && identity.dataType === 'CFData' && identity.byteLength === 20 &&
      /^[a-f0-9]{40}$/.test(identity.cdHash) &&
      JSON.stringify(observation.calls) === JSON.stringify(['SecStaticCodeCreateWithPathAndAttributes', 'SecStaticCodeCheckValidity',
        'SecCodeCopySigningInformation'].map(api => ({ api, status: 0 }))) &&
      JSON.stringify(observation.cleanup?.map(entry => entry.owner)) === JSON.stringify(['signing-information', 'static-code',
        'architecture-attributes', 'architecture-string', 'file-url']), 'The Runtime static code identity is unconfirmed.')
    await check()
    cdHash = identity.cdHash
  } catch (error) { primary = error }
  try { await image.close() } catch (cause) {
    cleanup.push(Object.assign(new Error(cause.message, { cause }), { owner: 'artifact-file' }))
  }
  if (primary || cleanup.length) throw new AggregateError([...(primary ? [primary] : []), ...cleanup],
    primary?.message ?? 'Runtime static code observation cleanup is unconfirmed.', { cause: primary })
  return cdHash
}

async function kernelOwnerIdentity(pid) {
  const result = await exec(process.execPath, [nativeObservation, '--kernel-code', String(pid)],
    { timeout: 5_000, maxBuffer: 4096, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
  const identity = JSON.parse(result.stdout)
  fail(identity.valid === true && /^[a-f0-9]{40}$/.test(identity.cdHash),
    'The socket owner executing code identity is unavailable.')
  fail(identity.pid === pid && Number.isSafeInteger(identity.uid) && identity.uid >= 0 &&
    typeof identity.startSeconds === 'string' && /^[1-9][0-9]*$/.test(identity.startSeconds) &&
    Number.isSafeInteger(identity.startMicroseconds) && identity.startMicroseconds >= 0 && identity.startMicroseconds < 1_000_000,
    'The Runtime kernel process birth identity is unavailable.')
  return { pid: identity.pid, uid: identity.uid, birth: `${identity.startSeconds}:${identity.startMicroseconds}`,
    imageIdentity: { kind: 'kernel-code-directory', cdHash: identity.cdHash } }
}

/** A declaration query has no deadline; cancelling it affects only its own child. */
async function readRuntimeVersion(daemonPath) {
  const started = Date.now(), pending = exec(daemonPath, ['--version'], { maxBuffer: 4096 })
  let interruption = null
  const progress = () => (process.argv[2] === '--align-installed' ? process.stderr : process.stdout).write(`runtime_version_wait=${JSON.stringify({ candidate: daemonPath, pid: pending.child.pid ?? null, waitedMs: Date.now() - started })}\n`)
  const cancel = signal => {
    if (interruption) return
    interruption = signal
    pending.child.kill('SIGTERM')
  }
  const onInterrupt = () => cancel('SIGINT'), onTerminate = () => cancel('SIGTERM')
  process.once('SIGINT', onInterrupt); process.once('SIGTERM', onTerminate)
  progress()
  const timer = setInterval(progress, 5000)
  try {
    const response = await pending
    if (interruption) throw new Error(`Runtime version query interrupted by ${interruption}.`)
    return response
  } catch (cause) {
    if (!interruption) throw cause
    throw Object.assign(new Error(`Runtime version query for ${daemonPath} was interrupted by ${interruption}; the staged candidate is retained.`, { cause }),
      { stage: 'runtime-version', candidate: daemonPath, interruption, queryPid: pending.child.pid ?? null })
  } finally {
    clearInterval(timer)
    process.off('SIGINT', onInterrupt); process.off('SIGTERM', onTerminate)
  }
}

// The first line lets the original daemon preflight its own outgoing format.
// A directional declaration separately identifies what this image writes.
function parseDeclaration(stdout, selected) {
  const [header, record, extra] = stdout.trimEnd().split('\n')
  const match = /^ctxmuxd (\S+) \(protocol (\d+), handoff ([^\s(),]+)\)$/.exec(header)
  const protocol = selected.manifest.product.protocol
  fail(match && match[1] === selected.daemonVersion && Number(match[2]) === protocol && extra === undefined,
    'The selected Runtime candidate did not declare its selected version, protocol and handoff.')
  const declaration = { version: match[1], protocol, handoff: match[3] }
  if (record === undefined) return declaration
  const contract = JSON.parse(record)
  const token = value => typeof value === 'string' && /^[^\s(),]+$/.test(value)
  fail(contract?.schema === 'ctxmux.handoff-contract.v1' && contract.protocol === protocol &&
    Number.isSafeInteger(contract.stateSchema) && contract.stateSchema > 0 && token(contract.writes) &&
    Array.isArray(contract.accepts) && contract.accepts.every(entry =>
      Number.isSafeInteger(entry?.protocol) && entry.protocol > 0 && token(entry.handoff)) &&
    contract.accepts.some(entry => entry.protocol === protocol && entry.handoff === contract.writes),
  'The selected Runtime handoff contract is invalid.')
  return { ...declaration, contract }
}

async function daemonDeclaration(selected) {
  const image = await lstat(selected.daemonPath, { bigint: true })
  fail(image.isFile(), 'The selected Runtime candidate is not a regular executable file.')
  const response = await readRuntimeVersion(selected.daemonPath)
  const declaration = parseDeclaration(response.stdout, selected)
  const opened = await open(selected.daemonPath, 'r')
  try {
    const metadata = await opened.stat({ bigint: true })
    fail(metadata.isFile() && metadata.dev === image.dev && metadata.ino === image.ino &&
      hash(await opened.readFile()) === selected.daemonSha256,
    'The selected Runtime candidate changed while its version response was being checked.')
    const final = await lstat(selected.daemonPath, { bigint: true })
    fail(final.isFile() && final.dev === image.dev && final.ino === image.ino,
      'The selected Runtime candidate changed while its version response was being checked.')
  } finally { await opened.close() }
  return { declaration, image }
}

function handoffWriter(declaration) {
  return declaration.contract?.writes ?? declaration.handoff
}

async function handoffPair(old, candidate) {
  const declarations = await Promise.allSettled([daemonDeclaration(old), daemonDeclaration(candidate)])
  const [source, target] = declarations.map(result => {
    if (result.status === 'rejected') throw result.reason
    return result.value.declaration
  })
  const writer = handoffWriter(source)
  // A one-line source will check the header itself before releasing its Runs.
  const headerMatches = source.contract !== undefined || writer === target.handoff
  const compatible = target.contract
    ? headerMatches && (!source.contract || source.contract.stateSchema === target.contract.stateSchema) &&
      target.contract.accepts.some(entry => entry.protocol === source.protocol && entry.handoff === writer)
    : !source.contract && source.protocol === target.protocol && headerMatches
  return { source, target, compatible }
}

async function qualifyColdState(old, candidate, freshOnly) {
  const directory = candidate.stateDirectory
  fail(!old || old.stateDirectory === directory || old.daemonSha256 === candidate.daemonSha256,
    'Cold Runtime replacement changes the durable Runtime address. No application was changed.')
  const metadata = await lstat(directory).catch(error => {
    if (error.code === 'ENOENT') return null
    throw new Error('The durable Runtime directory could not be verified.', { cause: error })
  })
  if (metadata === null) return
  fail(metadata.isDirectory(), 'The durable Runtime directory could not be verified.')
  const entries = await readdir(directory)
  if (entries.length === 0) return
  fail(old && !freshOnly, 'Cold Runtime installation requires an empty state directory. Preserve the original Runtime and review its recovery first.')
  if (old.daemonSha256 === candidate.daemonSha256) return
  const { compatible, target } = await handoffPair(old, candidate)
  fail(compatible,
    'Cold Runtime state qualification is unavailable for this replacement. Preserve the original Runtime and use a verified cold migration.')
  if (target.contract) {
    const { readColdRuntimeState } = await import('./package-cold-runtime-conversion.mjs')
    const state = await readColdRuntimeState(directory)
    fail(state.schema === target.contract.stateSchema,
      'The selected Runtime cannot open the existing state schema. The original state was kept.')
  }
}

async function extractSdk(artifact, directory) {
  await mkdir(directory)
  // Local, identity-checked archive: its size bounds the work. A fixed short timeout only killed
  // healthy extractions on a loaded machine; the caller's own stage window still applies.
  await exec('/usr/bin/tar', ['-xzf', artifact.archivePath, '-C', directory], { maxBuffer: 1024 * 1024 })
  return join(directory, 'package/dist/index.js')
}

// The SDK's public attachment collects the whole replay. Cold verification
// consumes the same native frames through the exact SDK's bounded transport
// and generated validator, without restoring a terminal or retaining chunks.
async function coldReplayReader(sdkPath, socket, runtime) {
  const [transport, validation] = await Promise.all(['wire.js', 'validation.js'].map(module =>
    import(pathToFileURL(join(dirname(sdkPath), module)).href)))
  return async run => {
    const connect = new AbortController()
    const timeout = setTimeout(() => connect.abort(), OBSERVATION_REQUEST_WAIT_MS)
    const wire = await transport.JsonLinesConnection.connect(socket, connect.signal).finally(() => clearTimeout(timeout))
    const read = (stage, operation) => inspectRead(stage, socket, { runId: run.id }, operation)
    const receive = async () => validation.validateServerFrame(await wire.receive())
    try {
      await read('cold replay handshake', () => wire.send({ type: 'hello', hello: { protocol: runtime.protocolGeneration } }))
      const hello = await read('cold replay handshake', receive)
      fail(hello.type === 'hello' && hello.runtime.runtimeId === runtime.runtimeId &&
        hello.runtime.daemonInstanceId === runtime.daemonInstanceId && hello.runtime.protocolGeneration === runtime.protocolGeneration,
      'The private Native replay came from a different Runtime.')
      await read('cold replay attach', () => wire.send({
        type: 'request', request: { type: 'attach', id: run.id, after_byte: run.first_available_byte, view: 'raw' }
      }))
      const attached = await read('cold replay attach', receive)
      const snapshot = attached.type === 'attached' ? attached.snapshot : null
      fail(snapshot?.run.id === run.id && snapshot.terminal.type === 'not_requested' &&
        snapshot.replay.first_available_byte === run.first_available_byte &&
        snapshot.replay.latest_output_bytes === run.durable_output_bytes && !snapshot.replay.truncated,
      'The original retained Native replay range could not be confirmed.')
      return await digestColdReplay(read, receive, run)
    } finally { wire.close() }
  }
}

async function digestColdReplay(read, receive, run) {
  const content = createHash('sha256')
  let position = run.first_available_byte
  while (position < run.durable_output_bytes) {
    const frame = await read('cold replay output', receive)
    const chunk = frame.type === 'event' && frame.event.type === 'output' ? frame.event.chunk : null
    fail(chunk?.start_byte === position && chunk.end_byte > position && chunk.end_byte <= run.durable_output_bytes,
      'The original retained Native replay could not be read completely.')
    content.update(chunk.data)
    position = chunk.end_byte
  }
  return content.digest('hex')
}

async function inspectColdStore(selected, directory, temporary, label, runtimeId, verifyReplay = false) {
  const sdkPath = await extractSdk(selected, join(temporary, label))
  const { CtxmuxClient } = await import(pathToFileURL(sdkPath).href)
  const socket = join(temporary, label + '.sock')
  const daemon = spawn(selected.daemonPath, ['--socket', socket, '--state-dir', directory, '--readiness-fd', '3'],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] })
  // This is an explicitly created verifier for a private copy. Native input
  // and shutdown for the original Runtime never use this method.
  const exited = once(daemon, 'exit')
  try {
    await Promise.race([
      once(daemon.stdio[3], 'data', { signal: AbortSignal.timeout(30_000) }),
      exited.then(() => { throw new Error('The private Native verifier exited before readiness.') })
    ])
    const read = (stage, target, operation) => inspectRead(stage, socket, target, operation)
    const endpoint = new CtxmuxClient({ socketPath: socket })
    const runtime = await read('private cold Runtime', {}, () => endpoint.runtimeInfo())
    fail(runtime.runtimeId === runtimeId && runtime.runtimeIdPersistence === 'state_dir' &&
      runtime.protocolGeneration === selected.manifest.product.protocol,
    'The private cold verifier did not open the expected persistent Runtime.')
    const client = new CtxmuxClient({ socketPath: socket, expectedRuntimeIdentity: runtime })
    const replay = verifyReplay ? await coldReplayReader(sdkPath, socket, runtime) : null
    const runs = new Map()
    let cursor = null
    do {
      const page = await read('cold Run inventory', { cursor }, () => client.listPage(cursor, 128))
      for (const summary of page.runs) {
        const run = await read('cold Run status', { runId: summary.id }, () => client.status(summary.id))
        fail(run.id === summary.id && !runs.has(run.id) && ['exited', 'interrupted'].includes(run.state.type) &&
          run.latest_output_bytes === run.durable_output_bytes && run.first_available_byte <= run.durable_output_bytes,
        'The original Runtime has an active or unsettled Run.')
        runs.set(run.id, { id: run.id, state: run.state, first: run.first_available_byte,
          published: run.latest_output_bytes, committed: run.durable_output_bytes,
          ...(replay && run.durable_output_bytes > run.first_available_byte
            ? { replaySha256: await replay(run) } : {}) })
      }
      fail(page.nextCursor === null || page.nextCursor !== cursor, 'The private Native inventory cursor did not advance.')
      cursor = page.nextCursor
    } while (cursor !== null)
    return [...runs.values()].sort((left, right) => left.id.localeCompare(right.id))
  } finally {
    if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill('SIGINT')
    const [code, signal] = await exited
    fail(code === 0 && signal === null, 'The private Native verifier did not close cleanly.')
  }
}

/** Create the ordinary reviewed conversion from its exact Native owners. */
export async function prepareColdRuntimeRepair(appPath, _homeDirectory, runtimeEnvironment, operationId) {
  fail(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/u.test(operationId), 'An original Runtime repair operation ID is required.')
  const qualification = await inspectColdRuntimeRepair(appPath, runtimeEnvironment)
  fail(qualification?.state === 'available', qualification?.detail ?? 'The original Runtime is no longer eligible for cold repair.')
  const { source } = qualification
  const candidate = await artifact(appPath, runtimeEnvironment)
  const { sealColdRuntimeDirectory } = await import('./package-cold-runtime-conversion.mjs')
  const parent = dirname(source.directory)
  const reviewDirectory = join(parent, 'repair-' + operationId)
  const converted = join(parent, 'converted-' + operationId)
  const temporary = await mkdtemp('/private/tmp/amx-repair-')
  let destinationCreated = false, reviewCreated = false, prepared = false
  try {
    const sourceSeal = await sealColdRuntimeDirectory(source.directory)
    fail(await probeSocketLiveness(candidate.socketPath) === 'dead', 'The original Runtime is no longer stopped.')
    // The Native converter itself opens the source under its exclusive state
    // lock and checks the entire retained store before publishing the copy.
    const { stdout } = await exec(candidate.daemonPath, ['convert-state', source.directory, converted])
    destinationCreated = true
    const conversion = JSON.parse(stdout)
    fail(conversion.source_schema === source.schema && Number.isSafeInteger(conversion.destination_schema) &&
      conversion.destination_schema === qualification.targetSchema && conversion.runtime_id === source.runtimeId, 'The Native conversion did not report the original state and Runs.')
    const runs = await inspectColdStore(candidate, converted, temporary, 'new', source.runtimeId)
    fail(conversion.runs === runs.length && conversion.retained_bytes === runs.reduce((sum, run) => sum + run.committed - run.first, 0),
      'The converted Runtime could not recover the original Run count and retained bytes.')
    const targetSeal = await sealColdRuntimeDirectory(converted)
    fail(await sealColdRuntimeDirectory(source.directory) === sourceSeal, 'The original Runtime changed during cold conversion.')
    await mkdir(reviewDirectory, { mode: 0o700 })
    reviewCreated = true
    const reviewFile = join(reviewDirectory, 'review.json')
    const text = JSON.stringify({ coldConversion: {
      schema: 'agentmux.cold-runtime-conversion.v1',
      source: { runtimeId: source.runtimeId, verifier: 'ctxmux.convert-state', stateSha256: sourceSeal },
      target: { runtimeId: source.runtimeId, manifestSha256: candidate.manifestSha256, stateSha256: targetSeal, stateDirectory: converted },
      conversion,
      // The review lists lifecycle categories. Verification compares the SDK outcomes directly.
      runs: runs.map(run => ({ ...run, state: run.state.type }))
    } })
    await writeFile(reviewFile, text, { flag: 'wx', mode: 0o600, flush: true })
    prepared = true
    return { reviewFile, digest: hash(text), sourceSchema: source.schema,
      targetSchema: conversion.destination_schema, runtimeId: source.runtimeId, originalRuns: runs.length }
  } finally {
    await rm(temporary, { recursive: true })
    if (!prepared && destinationCreated) await rm(converted, { recursive: true })
    if (!prepared && reviewCreated) await rm(reviewDirectory, { recursive: true })
  }
}

// Match the public SDK's disposable foreground-observation wait. This is a
// per-request read budget, not a Run lifetime or a shared inventory deadline.
const OBSERVATION_REQUEST_WAIT_MS = 30_000
async function inspectRead(stage, socketPath, target, read) {
  const started = Date.now()
  let timer
  try {
    return await Promise.race([Promise.resolve().then(read), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('The read response did not arrive within this request wait.')),
        OBSERVATION_REQUEST_WAIT_MS)
    })])
  } catch (cause) {
    const detail = { stage, socketPath, ...target, elapsedMs: Date.now() - started,
      requestWaitMs: OBSERVATION_REQUEST_WAIT_MS }
    throw Object.assign(new Error(`Runtime inspection is unconfirmed: ${JSON.stringify(detail)}. ${cause.message}. ` +
      'Existing processes remain under their original owners; retry this observation.', { cause }),
      { code: 'RUNTIME_INSPECTION_UNCONFIRMED', detail })
  } finally { clearTimeout(timer) }
}

async function inspect(sdk, socket, core, runIds) {
  const { stdout } = await exec(process.execPath, [script, '--inspect', sdk, socket,
    ...(core ? [core] : []), ...(runIds ? [JSON.stringify(runIds)] : [])], {
    maxBuffer: 1024 * 1024, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  })
  return JSON.parse(stdout)
}

const missingRun = Symbol('run_not_found')
async function inspectRun(sdk, client, socketPath, runtime, id, observeMissing) {
  const target = { runtimeId: runtime.runtimeId, daemonInstanceId: runtime.daemonInstanceId, runId: id }
  const run = await inspectRead('status', socketPath, target, async () => {
    try { return await client.status(id) }
    catch (error) {
      if (observeMissing && error instanceof sdk.CtxmuxProtocolError && error.code === 'run_not_found') return missingRun
      throw error
    }
  })
  if (run !== missingRun) await inspectRead('status identity', socketPath, target, () => {
    fail(run?.id === id, 'The Runtime returned another Run instead of the requested identity.')
  })
  return run
}

// Only metadata leaves this private helper. A failed per-request observation
// exits this process and releases its own wires; it cannot signal any Run.
async function inspectPublicRuntime(sdkPath, socketPath, corePath, runIds) {
  const sdk = await import(pathToFileURL(sdkPath).href)
  const client = new sdk.CtxmuxClient({ socketPath })
  const runtime = await inspectRead('runtimeInfo', socketPath, {}, () => client.runtimeInfo())
  const identity = { runtimeId: runtime.runtimeId, daemonInstanceId: runtime.daemonInstanceId }
  if (corePath) {
    await inspectRead('compatibility', socketPath, identity, async () => {
      const { assertAgentMuxRuntimeCompatibility } = await import(pathToFileURL(corePath).href)
      assertAgentMuxRuntimeCompatibility(runtime)
    })
  }
  // Each status request is fenced to the identity established above.
  const scopedClient = new sdk.CtxmuxClient({ socketPath, expectedRuntimeIdentity: runtime })
  const running = []
  const readRun = async (id, allowMissing) => {
    const run = await inspectRun(sdk, scopedClient, socketPath, runtime, id, allowMissing)
    if (run !== missingRun && run.state.type === 'running') running.push({ id: run.id, pid: run.pid, backend: run.backend,
      acceptedInputBytes: run.applied_input_bytes, outputBytes: run.latest_output_bytes,
      currentSize: run.current_size })
  }
  if (runIds !== undefined) {
    for (const id of new Set(runIds)) await readRun(id, true)
  } else {
    // Native exec preflight has no outgoing Region scope and must retain its
    // whole running inventory. Ordinary UI installation never enters this path.
    let cursor = null
    do {
      const page = await inspectRead('listPage', socketPath, { ...identity, cursor }, () => scopedClient.listPage(cursor, 128))
      for (const summary of page.runs) if (summary.state.type === 'running') await readRun(summary.id, false)
      await inspectRead('inventory cursor', socketPath, { ...identity, cursor }, () => {
        fail(page.nextCursor === null || page.nextCursor !== cursor, 'Runtime inventory cursor did not advance.')
      })
      cursor = page.nextCursor
    } while (cursor !== null)
  }
  process.stdout.write(JSON.stringify({ protocol: sdk.PROTOCOL_VERSION, runtime, running }))
}

function socketOwners(output, socket) {
  const owners = []
  let pid, uid, type
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) { pid = Number(line.slice(1)); uid = undefined; type = undefined }
    else if (line.startsWith('u')) uid = Number(line.slice(1))
    else if (line.startsWith('f')) type = undefined
    else if (line.startsWith('t')) type = line.slice(1)
    else if (line === `n${socket}` && type === 'unix') owners.push({ pid, uid })
  }
  return [...new Map(owners.map((entry) => [entry.pid, entry])).values()]
}

function processFiles(output, expectedPid) {
  const files = []
  let pid, file
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) { pid = Number(line.slice(1)); file = undefined }
    else if (line.startsWith('f')) { file = { pid, fd: line.slice(1) }; files.push(file) }
    else if (file && ['t', 'D', 'i', 'n', 'l'].includes(line[0])) file[line[0]] = line.slice(1)
  }
  return files.filter(entry => entry.pid === expectedPid)
}

function mappedIdentity(file) {
  fail(file.t === 'REG' && /^0x[0-9a-f]+$/i.test(file.D ?? '') && /^\d+$/.test(file.i ?? '') && file.n?.startsWith('/'),
    'The Runtime file has no regular OS device/inode identity.')
  return { device: BigInt(file.D).toString(), inode: BigInt(file.i).toString() }
}

async function fileIdentity(file) {
  mappedIdentity(file)
  const metadata = await lstat(file.n, { bigint: true })
  fail(metadata.isFile() && metadata.dev === BigInt(file.D) && metadata.ino === BigInt(file.i),
    'The Runtime OS mapping and its path do not identify the same regular file.')
  return { device: metadata.dev.toString(), inode: metadata.ino.toString() }
}

async function socketOwner(socket) {
  // lsof's file operands must come last. Field output avoids truncating names or
  // interpreting a socket name embedded in some other process's argv.
  const sockets = await exec('/usr/sbin/lsof', ['-n', '-P', '-a', '-U', '-Fpuftn', socket],
    { timeout: 5_000, maxBuffer: 1024 * 1024 })
  const owners = socketOwners(sockets.stdout, socket)
  fail(owners.length === 1 && Number.isSafeInteger(owners[0].pid) && owners[0].pid > 0 && owners[0].uid === process.getuid(),
    'The selected Runtime socket has no unique process owned by this user.')
  return owners[0]
}

async function processOwner(socket, selected) {
  const { pid, uid } = await socketOwner(socket)
  const before = await kernelOwnerIdentity(pid)
  fail(!selected || before.imageIdentity.cdHash === selected.daemonCdHash,
    'The socket owner executing code is not the selected Runtime artifact.')
  fail(before.uid === uid, 'The Runtime socket and kernel process owners differ.')
  const birth = before.birth
  const mapped = await exec('/usr/sbin/lsof', ['-n', '-P', '-a', '-p', String(pid), '-FpuftDinl'],
    { timeout: 5_000, maxBuffer: 1024 * 1024 })
  const files = processFiles(mapped.stdout, pid)
  const executables = files.filter(file => file.fd === 'txt' && basename(file.n ?? '') === 'ctxmuxd')
  fail(executables.length === 1, 'The Runtime process has no unique ctxmuxd executable mapping.')
  const executable = executables[0].n
  const executableIdentity = mappedIdentity(executables[0])
  const imageIdentity = selected
    ? { ...before.imageIdentity, artifactSha256: selected.daemonSha256 }
    : before.imageIdentity
  const locks = files.filter(file => /^\d+[a-z]*$/i.test(file.fd) && basename(file.n ?? '') === 'state.lock')
  fail(locks.length === 1, 'The Runtime process has no unique state.lock descriptor.')
  const stateIdentity = await fileIdentity(locks[0])
  // An open FD alone does not prove an OS lock. The exact qualified Native's
  // StateLockGuard owns this descriptor for its persistent Runtime lifetime.
  const state = { directory: dirname(locks[0].n), path: locks[0].n, ...stateIdentity,
    fd: locks[0].fd, osLock: locks[0].l ?? null }
  // Planned exec intentionally keeps PID, birth and socket. Re-read the file
  // set too: those process facts alone cannot fence an exec during this read.
  const finalFiles = processFiles((await exec('/usr/sbin/lsof', ['-n', '-P', '-a', '-p', String(pid), '-FpuftDinl'],
    { timeout: 5_000, maxBuffer: 1024 * 1024 })).stdout, pid)
  const finalImages = finalFiles.filter(file => file.fd === 'txt' && basename(file.n ?? '') === 'ctxmuxd')
  const finalLocks = finalFiles.filter(file => /^\d+[a-z]*$/i.test(file.fd) && basename(file.n ?? '') === 'state.lock')
  fail(finalImages.length === 1 && finalLocks.length === 1 && finalImages[0].n === executable && finalLocks[0].n === state.path,
    'The Runtime files changed while its serving authority was being observed.')
  const finalImageIdentity = mappedIdentity(finalImages[0]), finalStateIdentity = await fileIdentity(finalLocks[0])
  fail(finalImageIdentity.device === executableIdentity.device && finalImageIdentity.inode === executableIdentity.inode &&
    finalStateIdentity.device === state.device && finalStateIdentity.inode === state.inode,
    'The Runtime file identities changed while its serving authority was being observed.')
  const finalSockets = await exec('/usr/sbin/lsof', ['-n', '-P', '-a', '-U', '-Fpuftn', socket],
    { timeout: 5_000, maxBuffer: 1024 * 1024 })
  const finalOwners = socketOwners(finalSockets.stdout, socket)
  const after = await kernelOwnerIdentity(pid)
  fail(after.imageIdentity.cdHash === imageIdentity.cdHash, 'The Runtime executing code changed during owner observation.')
  fail(after.birth === birth && after.uid === uid && finalOwners.length === 1 && finalOwners[0].pid === pid && finalOwners[0].uid === uid,
    'The Runtime process changed while its serving authority was being observed.')
  return { pid, uid, birth, executable, executableIdentity, imageIdentity, state }
}

function assertServingOwner(original, current) {
  fail(current.pid === original.pid && current.birth === original.birth && current.uid === original.uid,
    'The Runtime process identity changed during handoff.')
  fail(current.state.directory === original.state.directory && current.state.device === original.state.device &&
    current.state.inode === original.state.inode, 'The Runtime state authority changed during handoff.')
}

async function ownerReceiptDiagnostic(path, old, before, owner) {
  try {
    const metadata = await lstat(path)
    if (!metadata.isFile() || metadata.uid !== process.getuid() || (metadata.mode & 0o777) !== 0o600 || metadata.size > 65536)
      return { status: 'unreadable', path, error: 'Owner receipt is not a bounded private regular file.' }
    const receipt = JSON.parse(await readFile(path, 'utf8'))
    const matches = metadata.isFile() && metadata.uid === process.getuid() && (metadata.mode & 0o777) === 0o600 &&
      receipt.schema === 'agentmux.ctxmux-owner.v1' && receipt.socketPath === old.socketPath &&
      receipt.stateDirectory === owner.state.directory && receipt.daemonSha256 === old.daemonSha256 &&
      receipt.manifestSha256 === old.manifestSha256 && receipt.runtimeId === before.runtime.runtimeId &&
      receipt.daemonInstanceId === before.runtime.daemonInstanceId && receipt.runtimeBuildId === before.runtime.buildId
    return { status: matches ? 'matching' : 'mismatch', path,
      recorded: { schema: receipt.schema, daemonSha256: receipt.daemonSha256, stateDirectory: receipt.stateDirectory,
        runtimeId: receipt.runtimeId, daemonInstanceId: receipt.daemonInstanceId } }
  } catch (error) { return { status: error.code === 'ENOENT' ? 'missing' : 'unreadable', path, error: error.message } }
}

function sameRuntime(before, after) {
  return before.runtimeId === after.runtimeId && before.daemonInstanceId === after.daemonInstanceId &&
    before.runtimeIdPersistence === after.runtimeIdPersistence
}

async function readRunStatuses(sdk, socketPath, ids, runtime, observeMissing = false) {
  // Keep argv and response size bounded per helper. The inventory may span any number of batches.
  const batchSize = 128
  const statuses = []
  for (let index = 0; index < ids.length; index += batchSize) {
    const batch = ids.slice(index, index + batchSize)
    const { stdout } = await exec(process.execPath, [script, '--status', sdk, socketPath,
      JSON.stringify(batch), JSON.stringify(runtime), ...(observeMissing ? ['--observe-missing'] : [])], {
      maxBuffer: 1024 * 1024, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    })
    const rows = JSON.parse(stdout)
    fail(Array.isArray(rows) && rows.length === batch.length && rows.every((row, offset) => row?.id === batch[offset]),
      'Original Run observations are incomplete or do not match the requested identities.')
    statuses.push(...rows)
  }
  return statuses
}

async function assertRunsKept(plan, inspection, sdk, outgoing = null) {
  fail(sameRuntime(plan.before.runtime, inspection.runtime), 'Runtime/daemon identity changed during installation.')
  const originalRuns = plan.handoffRuns ?? plan.before.running
  const statuses = await readRunStatuses(sdk, plan.old.socketPath, originalRuns.map(run => run.id), inspection.runtime, outgoing !== null)
  const kept = [], unconfirmed = []
  let boundRuns
  for (const [index, current] of statuses.entries()) {
    const original = originalRuns[index]
    if (current.unavailable === 'run_not_found') {
      // Only the pre-signal exception for a missing Run needs negative binding evidence.
      // Check the original sample once, never a new workbench after the old GUI has exited.
      if (!boundRuns) {
        const observed = outgoing && parseDesktopClientObservation(outgoing)
        fail(observed && !observed.workbench.loading && matchesLocalRuntime(observed, inspection.runtime),
          `Original Run ${original.id} is missing. Its original workbench and serving Runtime are unconfirmed.`)
        const unresolved = unconfirmedRunRegions(observed.workbench)
        fail(!unresolved.length, `Cannot exclude a binding to missing Run ${original.id} in Region ${unresolved.join(', ')}. Recheck the original workbench before retrying.`)
        boundRuns = localWorkbenchRunIds(observed, true)
      }
      fail(!boundRuns.has(original.id), `Original Run ${original.id} is unconfirmed (run_not_found).`)
      unconfirmed.push({ runId: original.id, reason: current.unavailable })
      continue
    }
    // An observed natural exit remains part of the continuity proof.
    fail(current.state.type === 'exited' || (current.state.type === 'running' &&
      original.state?.type !== 'exited' && current.pid === original.pid),
      'An original Run was interrupted, lost or assigned another child during handoff.')
    fail(current.acceptedInputBytes >= original.acceptedInputBytes && current.outputBytes >= original.outputBytes,
      'Original Run byte cursors moved backwards during handoff.')
    kept.push(current)
  }
  return { kept, unconfirmed }
}

/** One invocation owns this fresh private namespace, never the installed/default Runtime. */
export async function createPrivateRuntimeScope(corePath) {
  const selected = await runtimeArtifact(corePath)
  const directory = await realpath(await mkdtemp(join('/tmp', `amx-private-${process.getuid()}-`)))
  const originalDirectory = await lstat(directory, { bigint: true })
  const socketPath = join(directory, 'ctxmux.sock'), stateDirectory = join(directory, 'state', 'ctxmux')
  let originalOwner
  const assertDirectory = async () => {
    const current = await lstat(directory, { bigint: true })
    fail(current.isDirectory() && current.uid === BigInt(process.getuid()) && (current.mode & 0o777n) === 0o700n &&
      current.dev === originalDirectory.dev && current.ino === originalDirectory.ino,
      'The private Runtime directory identity changed. Its resources were retained.')
  }
  const observeOwner = async () => {
    await assertDirectory()
    const current = await processOwner(socketPath, selected)
    fail(current.state.directory === stateDirectory && current.state.path === join(stateDirectory, 'state.lock'),
      'The socket owner does not own this private Runtime state.')
    if (originalOwner) {
      assertServingOwner(originalOwner, current)
      fail(JSON.stringify(current.executableIdentity) === JSON.stringify(originalOwner.executableIdentity) &&
        JSON.stringify(current.imageIdentity) === JSON.stringify(originalOwner.imageIdentity),
        'The private Runtime executing image changed. Its resources were retained.')
    } else originalOwner = structuredClone(current)
    return structuredClone({ ...current, socketPath, stateDirectory })
  }
  const originalAlive = () => {
    try { process.kill(originalOwner.pid, 0); return true }
    catch (error) { if (error.code === 'ESRCH') return false; throw error }
  }
  const waitForExit = async (milliseconds) => {
    const end = Date.now() + milliseconds
    while (originalAlive()) {
      if (Date.now() >= end) return false
      await sleep(20)
    }
    return true
  }
  const cleanup = async () => {
    const signals = []
    try {
      await assertDirectory()
      if (!originalOwner) await observeOwner()
      if (originalAlive()) {
        const owner = await observeOwner()
        try { process.kill(owner.pid, 'SIGTERM'); signals.push('SIGTERM') }
        catch (error) { if (error.code !== 'ESRCH') throw error }
        if (!await waitForExit(5_000)) {
          const current = await observeOwner()
          process.kill(current.pid, 'SIGKILL'); signals.push('SIGKILL')
          fail(await waitForExit(2_000), 'The original private Runtime has not exited.')
        }
      }
      fail(await probeSocketLiveness(socketPath) === 'dead', 'The private endpoint exit is unconfirmed.')
      await assertDirectory()
      return { status: 'exited', directory, pid: originalOwner.pid, birth: originalOwner.birth, signals, exitConfirmed: true }
    } catch (cause) {
      throw Object.assign(new Error('Private Runtime cleanup is unconfirmed; the original profile was retained.', { cause }),
        { code: 'PRIVATE_RUNTIME_CLEANUP_UNCONFIRMED', detail: { directory, socketPath, originalOwner, signals } })
    }
  }
  const ownerReceiptPath = async () => {
    const scratch = await mkdtemp(join(directory, 'receipt-sdk-'))
    try {
      const sdk = await extractSdk(selected, join(scratch, 'sdk'))
      const observed = await inspect(sdk, socketPath, selected.corePath, [])
      return ctxmuxOwnerReceiptPath(socketPath, observed.runtime, selected.manifestSha256)
    } finally { await rm(scratch, { recursive: true, force: true }) }
  }
  return Object.freeze({ directory, socketPath, stateDirectory, daemonPath: selected.daemonPath, observeOwner, ownerReceiptPath, cleanup })
}

/** Bind a serving socket to the installed artifact's actual mapped image and state lock. */
export async function observeInstalledRuntimeOwner(appPath) {
  const selected = await artifact(appPath)
  const owner = await processOwner(selected.socketPath, selected)
  return { ...owner, socketPath: selected.socketPath, stateDirectory: selected.stateDirectory, sourceCommit: selected.manifest.source.commit,
    sourceTree: selected.manifest.source.tree, manifestSha256: selected.manifestSha256 }
}

/** Compare the installed release with the image serving its actual socket. */
export async function inspectInstalledRuntimeImage(appPath, runtimeEnvironment) {
  try {
    const environment = runtimeEnvironment ?? await installedRuntimeEnvironment()
    const core = join(appPath, coreRelative)
    const paths = await import(pathToFileURL(join(core, 'dist/runtime-paths.js')).href)
    const socket = paths.defaultCtxmuxSocketPath(environment)
    const liveness = await probeSocketLiveness(socket)
    if (liveness === 'dead') return { status: 'absent' }
    fail(liveness === 'alive', 'Runtime listener liveness is unknown.')
    const installed = await runtimeArtifact(core, environment)
    const { pid, uid } = await socketOwner(socket)
    const owner = await kernelOwnerIdentity(pid)
    fail(owner.uid === uid, 'The Runtime socket and kernel process owners differ.')
    return { status: owner.imageIdentity.cdHash === installed.daemonCdHash ? 'current' : 'different' }
  } catch (error) {
    return { status: 'unknown', reason: error.message }
  }
}

// The installer can also reopen an older App. Check its own public parser locally
// so a legacy reader still makes just one request with the original parameters.
export function browserRestoreInspectionParams(sdk) {
  try {
    const request = sdk.parseAgentMuxControlRequest?.({ schemaVersion: sdk.AGENTMUX_CONTROL_SCHEMA_VERSION,
      requestId: 'browser-restore-inspection', operation: 'inspect.client', browserRestore: true })
    if (request?.browserRestore === true) return { browserRestore: true }
  } catch (error) {
    if (error.code !== 'INVALID_CONTROL_REQUEST') throw error
  }
  return {}
}

/** One public RPC read; no Renderer injection or lifecycle action. */
export async function observeUiClient(appPath, { browserRestore = false } = {}) {
  // The child relays one complete public RPC result, including the original workbench.
  const args = [script, '--inspect-ui', join(appPath, coreRelative, 'dist/index.js')]
  if (browserRestore) args.push('--browser-restore')
  const { stdout } = await exec(process.execPath, args, {
    maxBuffer: AGENTMUX_CONTROL_MAX_MESSAGE_BYTES, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  })
  return parseDesktopClientObservation(JSON.parse(stdout))
}

export { unconfirmedRunRegions }

function localWorkbenchRunIds(observation, includeRawBindings = false) {
  const ids = new Set()
  for (const tab of observation.workbench.tabs) for (const region of tab.regions) {
    if (region.kind !== 'agent' && region.kind !== 'terminal') continue
    if (region.control?.hostId === 'local') ids.add(region.control.run.runId)
    // A raw Terminal's own Session ID protects its Run when control is absent.
    if (includeRawBindings && !region.control && region.kind === 'terminal' && region.phase === 'attached') ids.add(region.sessionId)
  }
  return ids
}

function matchesLocalRuntime(observation, runtime) {
  const entries = observation.main.runtimes.filter(entry => entry.hostId === 'local')
  const local = entries[0]?.identity
  return entries.length === 1 && local?.hostId === 'local' && local.instanceId === runtime.daemonInstanceId &&
    local.buildIdentity === runtime.buildId && local.protocolVersion === runtime.protocolGeneration
}

/** UI-only preflight: no owner receipt, mapped-image claim, signal or spawn authority. */
export async function prepareUiRuntime(currentApp, candidateApp, observation, { runtimeEnvironment } = {}) {
  const candidate = await artifact(candidateApp, runtimeEnvironment)
  // A first cold installation selects its address from the actual candidate.
  // This does not claim that a previous GUI or Native image was loaded.
  const old = currentApp ? await artifact(currentApp, runtimeEnvironment) : candidate
  fail(old.socketPath === candidate.socketPath && old.stateDirectory === candidate.stateDirectory,
    'UI update changes the durable Runtime address. No application was changed.')
  const liveness = await probeSocketLiveness(old.socketPath)
  if (liveness === 'dead' && observation === null) {
    await qualifyColdState(currentApp ? old : null, candidate, false)
    return null
  }
  fail(liveness === 'alive', 'The existing Runtime listener is unavailable or unknown; no UI was changed.')
  const temporary = await mkdtemp(join(tmpdir(), 'agentmux-install-sdk-'))
  try {
    const newSdk = await extractSdk(candidate, join(temporary, 'candidate'))
    const observed = observation === null ? null : parseDesktopClientObservation(observation)
    const ids = observed ? [...localWorkbenchRunIds(observed)] : []
    // Durable history references remain in the full observation. Only current
    // Native running summaries in this exact workface are preservation pins.
    const before = await inspect(newSdk, old.socketPath, candidate.corePath, ids)
    if (observed) {
      fail(matchesLocalRuntime(observed, before.runtime), 'The GUI and selected listener do not report the same serving Runtime.')
    }
    // Cold observation has no outgoing Region -> Run baseline. The helper's
    // empty inventory must not be reported as proof that original Runs survived.

    return { old, candidate, newSdk, before, temporary, corePath: candidate.corePath }
  } catch (error) {
    await rm(temporary, { recursive: true, force: true })
    throw error
  }
}

// Preflight owns the inventory. Rechecking the listener must not enumerate
// unrelated history again before assertRunsKept reads the original IDs.
async function inspectIdentity(sdk, socket) {
  const { stdout } = await exec(process.execPath, [script, '--identity', sdk, socket], {
    maxBuffer: 1024 * 1024, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  })
  return JSON.parse(stdout)
}

/** Re-read the exact original service and Runs without Native mutation. */
export async function confirmUiRuntime(plan) {
  const after = await inspectIdentity(plan.newSdk, plan.old.socketPath)
  const { kept: originalRuns } = await assertRunsKept(plan, after, plan.newSdk)
  return { runtime: after.runtime, originalRuns }
}

/** Match this GUI observation to the already-confirmed exact listener and Run facts. */
export function assertUiRuntimeObservation(observation, confirmation, originalObservation) {
  const observed = parseDesktopClientObservation(observation)
  fail(matchesLocalRuntime(observed, confirmation.runtime), 'The activated GUI is not connected to the confirmed serving Runtime.')
  // No outgoing GUI means no original Region baseline. Native preservation is
  // independently confirmed above this caller; it cannot be inferred from UI.
  if (originalObservation === null) return
  const original = parseDesktopClientObservation(originalObservation)
  for (const tab of original.workbench.tabs) for (const region of tab.regions) {
    if ((region.kind !== 'agent' && region.kind !== 'terminal') || region.control?.hostId !== 'local') continue
    const run = confirmation.originalRuns.find(entry => entry.id === region.control.run.runId)
    if (!run) continue
    const current = observed.workbench.tabs.find(entry => entry.id === tab.id)?.regions.find(entry => entry.regionId === region.regionId)
    fail(current && current.kind === region.kind && current.control?.hostId === 'local' &&
      current.control.run.runId === run.id && current.processState === run.state.type,
    'The activated GUI has not observed the confirmed original Run state.')
  }
}

/** Qualify only changed raw-shell bindings; never relax the original healthy Run pins. */
export async function confirmUiTerminalRebindings(plan, confirmation, originalObservation, observation) {
  if (originalObservation === null) return []
  const original = parseDesktopClientObservation(originalObservation), observed = parseDesktopClientObservation(observation)
  const changed = []
  for (const tab of original.workbench.tabs) for (const region of tab.regions) {
    if (region.kind !== 'terminal') continue
    const current = observed.workbench.tabs.find(row => row.id === tab.id)?.regions.find(row => row.regionId === region.regionId)
    fail(current?.kind === 'terminal', 'The original raw Terminal Region is unconfirmed.')
    const binding = value => value.control?.kind === 'terminal' && value.sessionId === value.control.runId &&
      value.control.runId === value.control.run.runId
    fail((!region.control || binding(region)) && (!current.control || binding(current)),
      'The raw Terminal control does not match its exact Run binding. Its continuity is unconfirmed.')
    if (region.sessionId === current.sessionId) {
      fail(!region.control || !current.control || region.control.hostId === current.control.hostId,
        'The raw Terminal execution Host changed. Its continuity is unconfirmed.')
      continue
    }
    fail(region.processState === 'interrupted' && current.processState === 'running' && binding(region) && binding(current) &&
      region.control.hostId === 'local' && current.control.hostId === region.control.hostId && region.workspaceId === current.workspaceId,
    'The changed raw Terminal binding has no exact interrupted original target. Its continuity is unconfirmed.')
    changed.push({ tabId: tab.id, regionId: region.regionId, hostId: region.control.hostId,
      previousRunId: region.control.run.runId, currentRunId: current.control.run.runId })
  }
  if (!changed.length) return []
  fail(plan && confirmation, 'The changed raw Terminal binding has no confirmed original Native owner. Its continuity is unconfirmed.')
  assertUiRuntimeObservation(observed, confirmation, original)
  const runtime = confirmation.runtime
  const ids = [...new Set(changed.flatMap(row => [row.previousRunId, row.currentRunId]))]
  const statuses = await readRunStatuses(plan.newSdk, plan.old.socketPath, ids, runtime)
  return changed.map(row => {
    const previous = statuses.find(run => run.id === row.previousRunId), current = statuses.find(run => run.id === row.currentRunId)
    fail(previous.state.type === 'interrupted' && previous.state.reason === 'daemon_restart' && current.state.type === 'running' &&
      typeof previous.workspacePath === 'string' && previous.workspacePath.length > 0 && current.workspacePath === previous.workspacePath,
    'The changed raw Terminal has no confirmed daemon-restart recovery in its original cwd. Its continuity is unconfirmed.')
    return { ...row, runtimeId: runtime.runtimeId, daemonInstanceId: runtime.daemonInstanceId,
      previous: { id: previous.id, state: previous.state, workspacePath: previous.workspacePath },
      current: { id: current.id, state: current.state, workspacePath: current.workspacePath } }
  })
}

function needsRestart({ source, target, compatible }) {
  return !compatible && source.contract && target.contract &&
    source.contract.stateSchema === target.contract.stateSchema
}

async function verifiedRestart(old, candidate, source, runtimeEnvironment, live) {
  const { prepareColdRuntimeRestart } = await import('./package-cold-runtime-conversion.mjs')
  const plan = await prepareColdRuntimeRestart(old, candidate, source.contract.stateSchema,
    async (left, right, temporary, runtimeId) => {
      fail(!live || runtimeId === live.runtime.runtimeId, 'The stopped store belongs to a different Runtime.')
      const original = await inspectColdStore(old, left, temporary, 'old', runtimeId, true)
      const recovered = await inspectColdStore(candidate, right, temporary, 'new', runtimeId, true)
      fail(isDeepStrictEqual(original, recovered), 'The restart changed a Run outcome, output boundary or retained replay.')
      const byId = new Map(original.map(run => [run.id, run]))
      for (const { id, outputBytes } of live?.running ?? []) {
        const run = byId.get(id)
        fail(run?.state.type === 'exited' && run.committed >= outputBytes,
          'The original Runtime did not confirm an approved Run exit and its published output: ' + id)
      }
      return original
    })
  return { ...plan, runtimeEnvironment, stopped: live?.running.map(run => run.id) ?? [] }
}

export async function requestRuntimeRestart({ from, to, runtimeId, count }) {
  const message = '本机后台协议 ' + from + ' → ' + to + '，无法在线交接。\n' +
    '将停止本机后台当前运行的 ' + count + ' 个任务，未完成的操作可能中断。请先保存工作。\n\n' +
    '安装器将备份并核对历史，升级后重开原工作面。中断的任务需从原会话继续。\n' +
    '后台 ' + runtimeId
  const { stdout } = await exec('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'activate',
    '-e', 'display dialog (item 1 of argv) with title "升级 AgentMux 后台" buttons {"取消", "停止任务并升级"} default button 1 with icon caution',
    '-e', 'return button returned of result', '-e', 'end run', '--', message])
  return stdout.trim() === '停止任务并升级'
}

async function approveRestart(old, candidate, source, target, owner, runtimeEnvironment, confirmRestart) {
  // A task owned by this daemon cannot finish installing after shutdown.
  for (let pid = process.ppid; pid > 1;) {
    fail(pid !== owner.pid, 'Run the full installer independently of this Runtime via the login session (launchd).')
    const { stdout } = await exec('/bin/ps', ['-p', String(pid), '-o', 'ppid='])
    pid = Number(stdout.trim())
    fail(Number.isSafeInteger(pid) && pid >= 0, 'Installer process ancestry is unavailable.')
  }
  const temporary = await mkdtemp(join(tmpdir(), 'amx-restart-sdk-'))
  try {
    const oldSdk = await extractSdk(old, join(temporary, 'old'))
    await extractSdk(candidate, join(temporary, 'new'))
    const before = await inspect(oldSdk, old.socketPath)
    fail(before.runtime.runtimeIdPersistence === 'state_dir' && before.protocol === source.protocol &&
      before.runtime.protocolGeneration === source.protocol && before.runtime.capabilities['native.recoverable_stop'] >= 1 &&
      owner.state.directory === await realpath(old.stateDirectory), 'The persistent Runtime or its shutdown contract is unconfirmed.')
    assertServingOwner(owner, await processOwner(old.socketPath, old))
    const approved = await confirmRestart({ from: source.protocol, to: target.protocol,
      runtimeId: before.runtime.runtimeId, count: before.running.length })
    fail(approved === true, 'Runtime restart cancelled. The existing application and tasks are still running.')
    return { kind: 'pending-restart', old, candidate, source, owner, before, runtimeEnvironment, oldSdk, temporary }
  } catch (error) {
    await rm(temporary, { recursive: true, force: true })
    throw error
  }
}

export async function stopAndPrepareRestart(plan) {
  const { old, candidate, source, owner, before, oldSdk, runtimeEnvironment } = plan
  try {
    const live = await inspect(oldSdk, old.socketPath)
    const approved = new Map(before.running.map(run => [run.id, run.pid]))
    fail(live.runtime.runtimeId === before.runtime.runtimeId && live.runtime.daemonInstanceId === before.runtime.daemonInstanceId &&
      live.running.every(run => approved.has(run.id) && approved.get(run.id) === run.pid),
    'The Runtime or active tasks changed after confirmation. Retry the full installation to review current tasks.')
    assertServingOwner(owner, await processOwner(old.socketPath, old))
    // Native SIGINT drains writes and settles POSIX sessions. A timeout never
    // authorizes a second signal, escalation, or a new empty Runtime.
    process.kill(owner.pid, 'SIGINT')
    plan.shutdownRequested = true
    const deadline = Date.now() + 90_000
    for (;;) {
      try { process.kill(owner.pid, 0) } catch (error) {
        if (error.code === 'ESRCH') break
        throw error
      }
      fail(Date.now() < deadline, 'Native shutdown is unconfirmed. Inspect the original Runtime before retrying.')
      await sleep(200)
    }
    return await verifiedRestart(old, candidate, source, runtimeEnvironment, live)
  } finally { await closeRuntimeUpgrade(plan) }
}

/** Preflight before closing the GUI. Never signals or starts a Runtime. */
export async function prepareRuntimeUpgrade(currentApp, candidateApp, { coldOnly = false, runtimeEnvironment, reviewedOutgoingArtifact, coldConversion, confirmRestart } = {}) {
  const candidate = await artifact(candidateApp, runtimeEnvironment)
  let old = currentApp === candidateApp ? candidate : currentApp ? await artifact(currentApp, runtimeEnvironment) : null
  if (coldConversion) {
    fail(!coldOnly, 'A verified cold conversion uses the original Runtime, not a fresh Runtime installation.')
    // An earlier App install can already contain the candidate while the
    // cold state still belongs to the original reviewed artifact.
    const nativeSource = coldConversion.source?.verifier === 'ctxmux.convert-state'
    if (nativeSource) {
      fail(!reviewedOutgoingArtifact && old?.manifestSha256 === candidate.manifestSha256,
        'A local conversion requires the same verified installed application.')
    } else if (old && old.manifestSha256 !== coldConversion.source?.manifestSha256 && reviewedOutgoingArtifact) {
      old = await runtimeArtifact(join(currentApp, coreRelative), runtimeEnvironment, reviewedOutgoingArtifact)
    }
    const { prepareColdRuntimeConversion } = await import('./package-cold-runtime-conversion.mjs')
    const plan = await prepareColdRuntimeConversion(old, candidate, coldConversion, async (source, target, temporary) => {
      const runtimeId = coldConversion.conversion.runtime_id
      // After reboot the ephemeral owner receipt and the outgoing App may
      // both be gone. Let Native read the sealed original again independently
      // of the supplied conversion. Compare its full SDK replay to the target.
      let reference = source
      if (nativeSource) {
        reference = join(temporary, 'reference')
        const { stdout } = await exec(candidate.daemonPath, ['convert-state', source, reference])
        const receipt = JSON.parse(stdout)
        fail(isDeepStrictEqual(receipt, coldConversion.conversion) && receipt.source_schema < receipt.destination_schema,
          'The Native source conversion does not match the reviewed Runtime.')
      }
      const originalRuns = await inspectColdStore(nativeSource ? candidate : old, reference, temporary, 'old', runtimeId, true)
      const convertedRuns = await inspectColdStore(candidate, target, temporary, 'new', runtimeId, true)
      fail(isDeepStrictEqual(originalRuns, convertedRuns),
        'The converted Native Run inventory, outcome or retained replay differs from the original cold Runtime.')
      const reviewed = new Map(coldConversion.runs.map(run => [run.id, run]))
      fail(reviewed.size === originalRuns.length && originalRuns.every(run => {
        const expected = reviewed.get(run.id)
        return expected && expected.state === run.state.type && expected.published === run.published &&
          expected.committed === run.committed && (expected.first === undefined || expected.first === run.first)
      }), 'The cold review does not account for the complete original Native Run inventory.')
      return originalRuns
    })
    return { ...plan, runtimeEnvironment }
  }
  fail(!old || old.socketPath === candidate.socketPath,
    'Runtime upgrade changes the host socket address. No application was changed.')
  if (coldOnly) fail(!old || old.stateDirectory === candidate.stateDirectory,
    'Cold Runtime installation changes the durable Runtime address. No application was changed.')
  const liveness = await probeSocketLiveness(candidate.socketPath)
  if (liveness === 'dead') {
    if (confirmRestart && old && !coldOnly && old.daemonSha256 !== candidate.daemonSha256 &&
      await lstat(candidate.stateDirectory).then(() => true, error => { if (error.code !== 'ENOENT') throw error })) {
      const pair = await handoffPair(old, candidate)
      if (needsRestart(pair)) return verifiedRestart(old, candidate, pair.source, runtimeEnvironment)
    }
    await qualifyColdState(old, candidate, coldOnly)
    return null
  }
  fail(liveness === 'alive', 'Runtime listener liveness is unknown; no application was changed.')
  fail(!coldOnly, 'Cold Runtime installation requires a dead listener; the existing Runtime and application were kept.');
  fail(old, 'Runtime installation found a live listener without an installed application to qualify it.')
  fail(old.stateDirectory === candidate.stateDirectory,
    'Runtime upgrade changes the durable host address. No application was changed.')
  const observed = await processOwner(old.socketPath)
  if (observed.imageIdentity.cdHash !== old.daemonCdHash) {
    // UI-only installation can leave the Runtime loaded from a displaced App.
    // If the mapping has been unlinked, the review can identify the exact retained artifact.
    const root = reviewedOutgoingArtifact ?? dirname(dirname(observed.executable))
    try {
      old = await runtimeArtifact(join(currentApp, coreRelative), runtimeEnvironment, root)
    } catch (error) {
      if (error.code !== 'ENOENT' || reviewedOutgoingArtifact) throw error
      throw new Error('The old Runtime is still serving, but its artifact is unavailable on disk. ' +
        'Identify the exact retained outgoing artifact in the Runtime review before switching.', { cause: error })
    }
  }
  const owner = await processOwner(old.socketPath, old)
  assertServingOwner(observed, owner)
  fail(observed.imageIdentity.cdHash === owner.imageIdentity.cdHash, 'The serving Runtime image changed during upgrade preparation.')
  const { source, target, compatible } = await handoffPair(old, candidate)
  if (confirmRestart && needsRestart({ source, target, compatible }))
    return approveRestart(old, candidate, source, target, owner, runtimeEnvironment, confirmRestart)
  if (!compatible) throw Object.assign(new Error(
    `Runtime handoff is unsupported: ${handoffWriter(source)} -> ${handoffWriter(target)}. ` +
    `Source protocol ${source.protocol}, target protocol ${target.protocol}. ` +
    'The existing application, healthy Runs and durable state were kept. Review a cold restart before switching formats.'),
    { code: 'HANDOFF_FORMAT_MISMATCH' })
  const temporary = await mkdtemp(join(tmpdir(), 'agentmux-install-sdk-'))
  try {
    const oldSdk = await extractSdk(old, join(temporary, 'old'))
    const newSdk = await extractSdk(candidate, join(temporary, 'candidate'))
    const before = await inspect(oldSdk, old.socketPath)
    fail(before.protocol === old.manifest.product.protocol && before.runtime.protocolGeneration === before.protocol &&
      before.runtime.runtimeIdPersistence === 'state_dir' && before.runtime.capabilities[capability] >= 1,
    'The existing Runtime does not declare persistent planned-exec continuity.')
    assertServingOwner(owner, await processOwner(old.socketPath, old))
    const receiptPath = ctxmuxOwnerReceiptPath(old.socketPath, before.runtime, old.manifestSha256)
    const ownerReceipt = await ownerReceiptDiagnostic(receiptPath, old, before, owner)
    return { old, candidate, target, oldSdk, newSdk, before, owner, ownerReceipt, receiptPath, temporary, runtimeEnvironment }
  } catch (error) {
    await rm(temporary, { recursive: true, force: true })
    throw error
  }
}

async function writeUpgradedReceipt(plan, owner, runtime) {
  const { mintObjectId } = await import('@agentmux/core/object-id')
  const receiptPath = ctxmuxOwnerReceiptPath(plan.old.socketPath, runtime, plan.candidate.manifestSha256)
  const temporary = join(dirname(receiptPath), `.owner-install-${mintObjectId()}.json`)
  const receipt = { schema: 'agentmux.ctxmux-owner.v1', sourceCommit: plan.candidate.manifest.source.commit,
    sourceTree: plan.candidate.manifest.source.tree, manifestSha256: plan.candidate.manifestSha256,
    daemonSha256: plan.candidate.daemonSha256, daemonPath: owner.executable, socketPath: plan.old.socketPath,
    stateDirectory: owner.state.directory, daemonInstanceId: runtime.daemonInstanceId,
    runtimeId: runtime.runtimeId, runtimeBuildId: runtime.buildId }
  try {
    await writeFile(temporary, `${JSON.stringify(receipt)}\n`, { flag: 'wx', mode: 0o600 })
    await rename(temporary, receiptPath)
    await chmod(receiptPath, 0o600)
  } finally { await rm(temporary, { force: true }) }
}

// A matching listener never pays for SDK extraction, Run enumeration or a handoff.
export async function alignInstalledRuntime(appPath, runtimeEnvironment) {
  const image = await inspectInstalledRuntimeImage(appPath, runtimeEnvironment)
  if (image.status !== 'different') return image
  let plan
  try {
    plan = await prepareRuntimeUpgrade(appPath, appPath, { runtimeEnvironment })
    if (!plan) return { status: 'absent' }
    if (plan.old.daemonCdHash === plan.candidate.daemonCdHash) return { status: 'current' }
    // Only the full installer coordinates replacement of the connected Core.
    // An old SDK cannot handshake after a cross-protocol exec.
    if (plan.before.protocol !== plan.target.protocol) return { status: 'incompatible' }
    return await finishRuntimeUpgrade(plan, appPath)
  } catch (error) {
    return { status: error.code === 'HANDOFF_FORMAT_MISMATCH' ? 'incompatible' : 'unknown', reason: error.message }
  } finally { await closeRuntimeUpgrade(plan) }
}

/** Only the candidate occupying the canonical App path can take over. */
export async function finishRuntimeUpgrade(plan, currentApp, originalObservation = null) {
  let sent = false, claimed = false, confirmedUpgrade = false, lastError, candidateVersion
  // The outgoing instance and image own one irreversible request. A timeout
  // or a second launch seeing the old image is not evidence of rejection.
  const pending = plan.receiptPath + '.handoff'
  const unconfirmedBeforeHandoff = []
  const confirmOriginalRuns = async inspection => {
    const { kept, unconfirmed } = await assertRunsKept(plan, inspection, plan.oldSdk, originalObservation)
    plan.handoffRuns = kept
    unconfirmedBeforeHandoff.push(...unconfirmed)
  }
  try {
    const owner = await processOwner(plan.old.socketPath, plan.old)
    assertServingOwner(plan.owner, owner)
    await confirmOriginalRuns(await inspectIdentity(plan.oldSdk, plan.old.socketPath))
    const current = await artifact(currentApp, plan.runtimeEnvironment)
    fail(current.daemonSha256 === plan.candidate.daemonSha256 && current.manifestSha256 === plan.candidate.manifestSha256,
      'The canonical application is not the preflighted Runtime candidate.')
    const declared = await daemonDeclaration(current)
    const candidateImage = declared.image
    candidateVersion = declared.declaration
    fail(isDeepStrictEqual(candidateVersion, plan.target), 'The Runtime handoff declaration changed after preflight.')
    try {
      await writeFile(pending, plan.candidate.manifestSha256, { flag: 'wx', mode: 0o600, flush: true })
      claimed = true
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      return { status: 'unknown', signalSent: false, candidateVersion, unconfirmedBeforeHandoff,
        error: 'An earlier handoff for this Runtime instance is unconfirmed. No additional signal was sent.' }
    }
    const signalOwner = await processOwner(plan.old.socketPath, plan.old)
    assertServingOwner(plan.owner, signalOwner)
    process.kill(signalOwner.pid, 'SIGHUP')
    sent = true
    const deadline = Date.now() + 15_000
    do {
      try {
        const after = await inspectIdentity(plan.newSdk, plan.old.socketPath)
        fail(after.protocol === plan.candidate.manifest.product.protocol && after.runtime.protocolGeneration === after.protocol,
          'The Runtime did not adopt the candidate protocol.')
        const upgradedOwner = await processOwner(plan.old.socketPath, plan.candidate)
        assertServingOwner(plan.owner, upgradedOwner)
        fail(upgradedOwner.executableIdentity.device === candidateImage.dev.toString() &&
          upgradedOwner.executableIdentity.inode === candidateImage.ino.toString(),
          'The Runtime has not mapped the preflighted canonical candidate file.')
        const { kept } = await assertRunsKept(plan, after, plan.newSdk)
        // Once the new protocol is confirmed it is unsafe to restore a client
        // for the old protocol, even if receipt writing or GUI launch fails.
        const confirmed = { status: 'upgraded', daemonPid: upgradedOwner.pid,
          runtimeId: after.runtime.runtimeId, daemonInstanceId: after.runtime.daemonInstanceId,
          protocol: after.protocol, originalRuns: kept.length, unconfirmedBeforeHandoff, stateDirectory: upgradedOwner.state.directory,
          daemonPath: upgradedOwner.executable, candidateVersion, previousOwnerReceipt: plan.ownerReceipt }
        confirmedUpgrade = true
        try { await writeUpgradedReceipt(plan, upgradedOwner, after.runtime) }
        catch (error) { return { ...confirmed, ownerReceiptError: error.message } }
        return confirmed
      } catch (error) { lastError = error }
      await sleep(100)
    } while (Date.now() < deadline)
    throw lastError
  } catch (error) {
    lastError = error
    // The old image can keep serving during the handoff's history audit.
    // Once signalled, seeing it again cannot authorize restoring the old App.
    if (sent) return { status: 'unknown', signalSent: true, candidateVersion, unconfirmedBeforeHandoff, error: lastError.message }
    try {
      const oldOwner = await processOwner(plan.old.socketPath, plan.old)
      assertServingOwner(plan.owner, oldOwner)
      const old = await inspectIdentity(plan.oldSdk, plan.old.socketPath)
      await confirmOriginalRuns(old)
      return { status: 'old-confirmed', signalSent: false, protocol: old.protocol, daemonPid: oldOwner.pid, candidateVersion,
        unconfirmedBeforeHandoff, error: lastError.message }
    } catch (confirmationError) {
      return { status: 'unknown', signalSent: false, candidateVersion, unconfirmedBeforeHandoff, error: lastError.message, confirmationError: confirmationError.message }
    }
  } finally {
    if (claimed && (!sent || confirmedUpgrade)) await rm(pending, { force: true }).catch(error => {
      console.warn('The original Runtime handoff record could not be released.', error)
    })
  }
}

export async function closeRuntimeUpgrade(plan) {
  if (plan?.kind === 'cold-conversion') {
    const { releaseColdRuntimeConversion } = await import('./package-cold-runtime-conversion.mjs')
    await releaseColdRuntimeConversion(plan)
    return
  }
  if (plan) await rm(plan.temporary, { recursive: true, force: true })
}

// The restored GUI can answer app.inspect before Native creates its socket.
// Poll only the original address. Never repeat activation or the inventory
// scan. An inconclusive probe still permits direct owner verification.
export async function waitForColdListener(socket, deadline) {
  let delay = 100
  while (await probeSocketLiveness(socket) === 'dead') {
    const remaining = deadline - performance.now()
    fail(remaining > 0, 'The original Native listener has not been observed since relaunch.')
    await sleep(Math.min(remaining, delay))
    delay = Math.min(1_000, delay * 2)
  }
}

export async function notifyRestartIssue(message) {
  await exec('/usr/bin/osascript', ['-e', 'on run argv',
    '-e', 'display notification (item 1 of argv) with title "AgentMux 升级进度"',
    '-e', 'end run', '--', message], { timeout: 5_000 })
}

/** Confirm the actual canonical listener after a reviewed cold exchange. */
export async function confirmColdRuntimeConversion(plan, currentApp) {
  const { source, targetLock } = plan
  const candidate = await artifact(currentApp, plan.runtimeEnvironment)
  fail(candidate.manifestSha256 === plan.candidate.manifestSha256 && candidate.socketPath === plan.candidate.socketPath,
    'The canonical application is not the reviewed cold Runtime candidate.')
  const owner = await processOwner(candidate.socketPath, candidate)
  fail(owner.state.directory === source && owner.state.device === targetLock.device && owner.state.inode === targetLock.inode,
    'The installed Runtime does not own the verified converted state directory.')
  const temporary = await mkdtemp(join(tmpdir(), 'agentmux-install-sdk-'))
  try {
    const sdkPath = await extractSdk(candidate, join(temporary, 'candidate'))
    const { CtxmuxClient } = await import(pathToFileURL(sdkPath).href)
    const read = (stage, target, operation) => inspectRead(stage, candidate.socketPath, target, operation)
    const endpoint = new CtxmuxClient({ socketPath: candidate.socketPath })
    const runtime = await read('converted runtimeInfo', {}, () => endpoint.runtimeInfo())
    fail(runtime.runtimeId === plan.runtimeId && runtime.runtimeIdPersistence === 'state_dir' &&
      runtime.protocolGeneration === candidate.manifest.product.protocol,
    'The cold startup did not resume the reviewed durable Runtime.')
    const client = new CtxmuxClient({ socketPath: candidate.socketPath, expectedRuntimeIdentity: runtime })
    for (const expected of plan.originalRuns) {
      const run = await read('converted status', { runId: expected.id }, () => client.status(expected.id))
      fail(run.id === expected.id && isDeepStrictEqual(run.state, expected.state) &&
        run.first_available_byte === expected.first &&
        run.latest_output_bytes === expected.published && run.durable_output_bytes === expected.committed,
      'An original Run outcome or its confirmed output position differs after cold conversion.')
    }
    assertServingOwner(owner, await processOwner(candidate.socketPath, candidate))
    return { runtimeId: runtime.runtimeId, daemonInstanceId: runtime.daemonInstanceId,
      ...(plan.restart ? { stopped: plan.stopped, stateSha256: plan.digest } : {}),
      daemonPid: owner.pid, originalRuns: plan.originalRuns.length, previousStateDirectory: plan.staged }
  } finally { await rm(temporary, { recursive: true, force: true }) }
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  if (process.argv[2] === '--align-installed' || process.argv[2] === '--check-installed') {
    const appPath = resolve(dirname(script), '../../../../..')
    const identity = JSON.parse(await readFile(join(appPath, 'Contents/Resources/app/package-identity.json'), 'utf8'))
    fail(identity.sourceCommit === process.argv[3] && identity.sourceTree === process.argv[4] && identity.sourceTree,
      'The installed application changed after launch.')
    const result = process.argv[2] === '--align-installed'
      ? await alignInstalledRuntime(appPath, process.env) : await inspectInstalledRuntimeImage(appPath, process.env)
    if (result.reason || result.error) console.warn(result.reason ?? result.error)
    const paths = await import(pathToFileURL(join(appPath, coreRelative, 'dist/runtime-paths.js')).href)
    process.stdout.write(JSON.stringify({ status: result.status, bundled: paths.ctxmuxArtifactSource().commit }))
  } else if (process.argv[2] === '--inspect-ui') {
  const sdk = await import(pathToFileURL(process.argv[3]).href)
  const params = process.argv[4] === '--browser-restore' ? browserRestoreInspectionParams(sdk) : {}
  const client = await sdk.connectAgentMuxRpc()
  try {
    const result = await client.call('app.inspect', params)
    process.stdout.write(JSON.stringify(parseDesktopClientObservation(result.observation)))
  } finally { await client.dispose() }
} else if (process.argv[2] === '--identity') {
  const sdk = await import(pathToFileURL(process.argv[3]).href)
  const runtime = await inspectRead('runtimeInfo', process.argv[4], {}, () =>
    new sdk.CtxmuxClient({ socketPath: process.argv[4] }).runtimeInfo())
  process.stdout.write(JSON.stringify({ protocol: sdk.PROTOCOL_VERSION, runtime }))
} else if (process.argv[2] === '--inspect') await inspectPublicRuntime(process.argv[3], process.argv[4], process.argv[5],
  process.argv[6] === undefined ? undefined : JSON.parse(process.argv[6]))
  else if (process.argv[2] === '--status') {
    const sdk = await import(pathToFileURL(process.argv[3]).href)
    const socketPath = process.argv[4], runtime = JSON.parse(process.argv[6])
    const client = new sdk.CtxmuxClient({ socketPath, expectedRuntimeIdentity: runtime })
    const statuses = []
    for (const id of JSON.parse(process.argv[5])) {
      const run = await inspectRun(sdk, client, socketPath, runtime, id, process.argv[7] === '--observe-missing')
      if (run === missingRun) { statuses.push({ id, unavailable: 'run_not_found' }); continue }
      statuses.push({ id: run.id, pid: run.pid, state: run.state, workspacePath: run.spec?.cwd ?? null, acceptedInputBytes: run.applied_input_bytes,
        outputBytes: run.latest_output_bytes, currentSize: run.current_size })
    }
    process.stdout.write(JSON.stringify(statuses))
  } else throw new Error('Unknown installer Runtime inspection operation.')
}

/** Unknown storage refuses this update before GUI exit; it does not interrupt the serving Agent. */
export function requireOutgoingWorkbenchStorage(observation) {
  const storage = observation.main?.storage, current = observation.workbench?.persistence
  const user = storage?.userState, receipt = user?.lastConfirmedWrite
  if (!user || !current || storage.spatialRevision === undefined) fail(false,
    "This running interface does not report native workbench save evidence. The existing interface and Runs were kept; use the original application's normal Quit, then retry installation with its GUI closed. A cold-install receipt cannot confirm complete workbench continuity.")
  const spatial = current?.spatial
  const unsavedSince = typeof spatial?.pendingSince === 'number' ? ` Workface changes have been unsaved since ${new Date(spatial.pendingSince).toISOString()}` +
    (spatial.lastFailureCode ? ` (last failure ${spatial.lastFailureCode}).` : '.') : ''
  fail(user?.availability === 'present' && receipt?.diskDurability === 'confirmed' && receipt.path === user.path &&
    typeof user.contentDigest === 'string' && user.contentDigest === receipt.contentDigest && user.sizeBytes === receipt.sizeBytes &&
    typeof current.userStatePending === 'boolean' && current.userStateContentDigest === user.contentDigest &&
    spatial.aligned === true && typeof storage.spatialRevision === 'number' &&
    spatial.revision === storage.spatialRevision,
    'The original workbench storage owner is unconfirmed. The existing interface and Runs were kept; restore storage access and retry the update.' + unsavedSince)
  if (current.userStatePending) throw Object.assign(new Error(
    'The workbench save is still pending. The existing interface and Runs were kept; finish saving before retrying the update.'
  ), { code: 'WORKBENCH_SAVE_PENDING' })
}
