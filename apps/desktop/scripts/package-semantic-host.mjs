import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lstat, readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { observeApplicationProcesses, applicationQuitOwnershipDiagnostic } from './package-process-scope.mjs'

const exec = promisify(execFile)
const script = fileURLToPath(import.meta.url)
const fail = (condition, message) => { if (!condition) throw new Error(message) }
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const core = app => join(app, 'Contents/Resources/app/node_modules/@agentmux/core/dist/public-rpc-client.js')
const runtimePaths = client => import(new URL('./runtime-paths.js', pathToFileURL(client)))
const macosService = () => typeof AGENTMUX_PACKAGED_INSTALLER === 'undefined'
  ? import('../../host/dist/macos-service.js') : import('@agentmux/host/macos-service')
const scope = app => ({ executable: join(app, 'Contents/MacOS/AgentMux'), helperRoot: join(app, 'Contents/Frameworks') + '/' })

async function packageSource(app) {
  const identity = JSON.parse(await readFile(join(app, 'Contents/Resources/app/package-identity.json'), 'utf8'))
  fail(/^[a-f0-9]{40}$/.test(identity.sourceCommit), 'The App Source identity is unconfirmed; the original service is retained.')
  return identity.sourceCommit
}

async function bootstrap(app, runtimeDirectory) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  // LaunchServices can use a different namespace from the installing shell.
  if (runtimeDirectory === null) delete env.AGENTMUX_RUNTIME_DIRECTORY
  else if (runtimeDirectory !== undefined) env.AGENTMUX_RUNTIME_DIRECTORY = runtimeDirectory
  const result = await exec(process.execPath, [script, '--bootstrap', core(app)], {
    maxBuffer: 64 * 1024, env
  })
  return JSON.parse(result.stdout)
}

async function processRow(pid) {
  let output
  try { output = (await exec('/bin/ps', ['-p', String(pid), '-o', 'uid=,pid=,ppid=,lstart=,command='], { env: { ...process.env, LC_ALL: 'C' } })).stdout }
  catch (error) { if (error.code === 1) return null; throw error }
  const row = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+?)\s*$/.exec(output)
  fail(row, 'The Semantic Host OS identity is unconfirmed; no process was signalled.')
  return { uid: Number(row[1]), pid: Number(row[2]), ppid: Number(row[3]), birth: row[4].replace(/\s+/g, ' '), command: row[5] }
}

async function bundleImage(app) {
  const image = await lstat(scope(app).executable, { bigint: true })
  fail(image.isFile(), 'The candidate App executable identity is unconfirmed.')
  return { device: image.dev.toString(), inode: image.ino.toString() }
}

async function processImage(pid, expected) {
  const result = await exec('/usr/sbin/lsof', ['-n', '-P', '-a', '-p', String(pid), '-d', 'txt', '-FfDin'],
    { timeout: 5000, maxBuffer: 256 * 1024 })
  let file
  for (const line of result.stdout.split('\n')) {
    if (line.startsWith('f')) file = {}
    else if (file && ['D', 'i', 'n'].includes(line[0])) {
      file[line[0]] = line.slice(1)
      if (file.n === expected && /^0x[0-9a-f]+$/i.test(file.D ?? '') && /^\d+$/.test(file.i ?? '')) {
        return { device: BigInt(file.D).toString(), inode: file.i }
      }
    }
  }
  throw new Error('The new Semantic Host mapped App image is unconfirmed; its Runs are retained.')
}

/** Public identity plus OS identity selects one Host; other Node workers stay untouched. */
export function assertSemanticHostOwner(app, identity, row, mode) {
  fail(identity && Number.isSafeInteger(identity.hostProcessId) && identity.hostProcessId > 1 &&
    typeof identity.storePath === 'string' && isAbsolute(identity.storePath), 'The original Semantic Host namespace is unconfirmed; retry this installation when its public endpoint responds.')
  const expected = `${scope(app).executable} ${join(app, 'Contents/Resources/app/out/main/agentmux-host.js')} --store ${identity.storePath}`
  const argvMatches = row?.command === expected
  fail(row && row.pid === identity.hostProcessId && row.uid === process.getuid() && argvMatches,
    'The public Semantic Host does not match the original installed namespace; no process was signalled.')
  fail(mode && mode.pid === row.pid && mode.uid === row.uid && mode.birth === row.birth && mode.ppid === row.ppid &&
    mode.mode === 'node' && mode.executable === scope(app).executable,
    'The Semantic Host OS mode or birth is unconfirmed; no process was signalled.')
  return row
}

async function activateRegisteredService(app, runtimeDirectory) {
  const [{ defaultAgentMuxControlSocketPath }, { macosHostServiceAddress, macosHostServiceRegistration, macosHostServicePid }] =
    await Promise.all([runtimePaths(core(app)), macosService()])
  const address = macosHostServiceAddress(defaultAgentMuxControlSocketPath(runtimeDirectory === undefined ? undefined : { AGENTMUX_RUNTIME_DIRECTORY: runtimeDirectory ?? undefined }))
  if (!await macosHostServiceRegistration(address)) return false
  await macosHostServicePid(address)
  return true
}
async function serviceOwner(app, identity) {
  const { macosHostService, macosHostServiceRegistration, inspectMacosHostService } = await macosService()
  const service = macosHostService({ executable: scope(app).executable,
    entrypoint: join(app, 'Contents/Resources/app/out/main/agentmux-host.js'),
    storePath: identity.storePath, socketPath: identity.socketPath,
    mobileBuildDirectory: join(app, 'Contents/Resources/app/out/mobile') })
  if (!await macosHostServiceRegistration(service, identity.hostProcessId)) return null
  const expected = await inspectMacosHostService(service)
  fail(expected.owner.processId === identity.hostProcessId && expected.owner.runtimeId === identity.owner.runtimeId &&
    expected.owner.ownerInstanceId === identity.owner.ownerInstanceId,
    'The platform service does not match the original public owner; no service was stopped.')
  return { service, expected }
}

async function authority(storePath) {
  const { inspectUpgradeAuthority } = await import('@agentmux/core')
  return inspectUpgradeAuthority({ stateDirectory: dirname(storePath), storePath })
}

async function checkAuthority(plan, identity, ops) {
  const { assertUpgradeAuthority } = await import('@agentmux/core')
  if (identity.storePath !== plan.identity.storePath)
    throw Object.assign(new Error('The upgrade authorization Store changed. Preserve the original profile.'), { code: 'UPGRADE_AUTHORITY_UNCONFIRMED' })
  const current = await ops.authority(identity.storePath)
  if (current.runtimeId !== identity.owner.runtimeId)
    throw Object.assign(new Error('The Host and its original authorization Store disagree. Preserve the original profile.'), { code: 'UPGRADE_AUTHORITY_UNCONFIRMED' })
  assertUpgradeAuthority(plan.authority, current)
  return current
}

const operations = { bootstrap, authority, processRow, processes: observeApplicationProcesses, activateRegisteredService, serviceOwner,
  stopService: async binding => (await macosService()).stopMacosHostService(binding.service, binding.expected),
  source: packageSource, bundleImage, processImage,
  signal: (pid, signal) => process.kill(pid, signal), wait, now: () => Date.now() }

/** Only bound Node ancestry belongs to the already-confirmed semantic namespace. */
export function semanticHostProcessIds(app, owner, processes) {
  const rows = new Map(processes.processes.map(row => [row.pid, row]))
  const modes = new Map(processes.nodeModes.map(mode => [mode.pid, mode]))
  const bound = row => {
    const mode = row && modes.get(row.pid)
    return mode?.mode === 'node' && mode.uid === owner.uid && mode.birth === row.birth &&
      mode.ppid === row.ppid && mode.executable === scope(app).executable
  }
  const root = owner && rows.get(owner.pid), selected = new Set()
  if (!root || root.birth !== owner.birth || !bound(root)) return selected
  for (const row of rows.values()) {
    let ancestor = row
    const visited = new Set()
    while (ancestor && bound(ancestor) && !visited.has(ancestor.pid)) {
      if (ancestor.pid === owner.pid) { selected.add(row.pid); break }
      visited.add(ancestor.pid); ancestor = rows.get(ancestor.ppid)
    }
  }
  return selected
}

export async function inspectDormantAuthority(profile, candidateApp, ops = operations, runtimeDirectory) {
  const storePath = join(profile, 'agent-sessions.json')
  return { dormant: true, runtimeDirectory, identity: { storePath }, authority: await ops.authority(storePath),
    candidateSource: await ops.source(candidateApp), candidateImage: await ops.bundleImage(candidateApp) }
}

async function hasSemanticHost(currentApp, processes, ops) {
  const entry = join(currentApp, 'Contents/Resources/app/out/main/agentmux-host.js')
  // No semantic worker from this bundle means ordinary new App startup owns the cold path.
  const selectedPids = [...new Set([...processes.serving, ...processes.externalNode])]
  const rows = await Promise.all(selectedPids.map(pid => ops.processRow(pid)))
  return rows.some(row => row?.command?.startsWith(`${scope(currentApp).executable} ${entry} --store `))
}

// Never bootstrap or reactivate a service while checking a stopped namespace.
export async function confirmMaintenanceExit(app, ops = operations) {
  const processes = await ops.processes(scope(app))
  fail(!processes.serving.length && !await hasSemanticHost(app, processes, ops),
    'The application or Host reopened during maintenance. The installation was kept.')
}

export async function prepareSemanticHostReload(currentApp, candidateApp, ops = operations, profile, runtimeDirectory) {
  const originalSource = await ops.source(currentApp), candidateSource = await ops.source(candidateApp)
  // A registered but stopped service may initialize a profile when activated.
  const original = profile ? await inspectDormantAuthority(profile, candidateApp, ops, runtimeDirectory) : null
  const registered = await ops.activateRegisteredService(currentApp, runtimeDirectory)
  const registeredIdentity = registered ? await ops.bootstrap(currentApp, runtimeDirectory) : null
  const processes = await ops.processes(scope(currentApp))
  if (!await hasSemanticHost(currentApp, processes, ops)) {
    fail(!registered, 'The registered Host is outside this installed bundle. Its original service and Runs were retained.')
    return original
  }
  const identity = registeredIdentity ?? await ops.bootstrap(currentApp, runtimeDirectory)
  const row = assertSemanticHostOwner(currentApp, identity, await ops.processRow(identity.hostProcessId), processes.nodeModes.find(mode => mode.pid === identity.hostProcessId))
  const retained = original ? await checkAuthority(original, identity, ops) : await ops.authority(identity.storePath)
  fail(retained.runtimeId === identity.owner.runtimeId, 'The original Host authorization Store is unconfirmed. No service was stopped.')
  return { currentApp, originalSource, candidateSource, runtimeDirectory, authority: retained, candidateImage: await ops.bundleImage(candidateApp), identity, owner: row, service: await ops.serviceOwner(currentApp, identity) }
}

/** Read the prepared namespace again; preparation is not permanent exit authority. */
export async function inspectSemanticHostForInstall(plan, ops = operations) {
  // The Store read can wait for a writer. Observe the live owner and process after that wait.
  await checkAuthority(plan, plan.identity, ops)
  fail(await ops.source(plan.currentApp) === plan.originalSource, 'Another installation changed the App; its current Host is retained.')
  const identity = await ops.bootstrap(plan.currentApp, plan.runtimeDirectory)
  fail(identity.hostProcessId === plan.identity.hostProcessId && identity.storePath === plan.identity.storePath &&
    identity.owner.runtimeId === plan.identity.owner.runtimeId && identity.owner.ownerInstanceId === plan.identity.owner.ownerInstanceId,
    'The original Semantic Host owner changed before activation; retry without replacing the original namespace.')
  const processes = await ops.processes(scope(plan.currentApp))
  const row = assertSemanticHostOwner(plan.currentApp, identity, await ops.processRow(identity.hostProcessId), processes.nodeModes.find(mode => mode.pid === identity.hostProcessId))
  fail(row.birth === plan.owner.birth && row.command === plan.owner.command && row.uid === plan.owner.uid,
    'The original Semantic Host process changed before activation; no process was signalled.')
  return { processes, row }
}

/** Called only after normal GUI quit. Never signals a daemon or a Run. */
export async function stopSemanticHostForInstall(plan, ops = operations) {
  if (!plan) return null
  const { processes, row } = await inspectSemanticHostForInstall(plan, ops)
  const namespace = semanticHostProcessIds(plan.currentApp, row, processes)
  const original = processes.processes.filter(process => namespace.has(process.pid))
  const blockers = processes.serving.filter(pid => !namespace.has(pid))
  if (blockers.length) throw Object.assign(new Error(
    'GUI or unconfirmed application processes remain outside the original Semantic Host namespace; its Host and Runs are retained.'),
  { ownershipDiagnostic: {
    schema: 'agentmux.semantic-host-stop-ownership-diagnostic.v1', stage: 'semantic-host-stop',
    preparedOwner: { runtimeId: plan.identity.owner.runtimeId, ownerInstanceId: plan.identity.owner.ownerInstanceId,
      process: { uid: plan.owner.uid, pid: plan.owner.pid, ppid: plan.owner.ppid, birth: plan.owner.birth } },
    freshOwner: { uid: row.uid, pid: row.pid, ppid: row.ppid, birth: row.birth },
    serving: processes.serving, namespace: [...namespace], blockerPids: blockers,
    blockers: blockers.map(pid => {
      const { affected, ancestry } = applicationQuitOwnershipDiagnostic({ ...processes, serving: [pid] }, [])
      return { affected, ancestry }
    })
  } })
  // Removing the exact platform job precedes replacement, so KeepAlive cannot reload the outgoing image.
  if (plan.service) await ops.stopService(plan.service)
  else {
    fail(!await ops.serviceOwner(plan.currentApp, plan.identity), 'The original foreground Host acquired a platform owner. Re-observe before installation.')
    ops.signal(row.pid, 'SIGTERM')
  }
  const deadline = ops.now() + 10000
  while ((await Promise.all(original.map(async process => {
    const current = await ops.processRow(process.pid)
    return current?.birth === process.birth
  }))).some(Boolean)) {
    fail(ops.now() < deadline, 'The Semantic Host has not completed normal shutdown. No force kill or Native signal was attempted.')
    await ops.wait(100)
  }
  return { ...plan, stopped: true }
}

export async function confirmStoppedAuthority(plan, ops = operations) {
  await checkAuthority(plan, plan.identity, ops)
}

export async function confirmDormantAuthority(plan, late, ops = operations) {
  if (!plan) return
  const { assertUpgradeAuthority } = await import('@agentmux/core')
  fail(late && late.identity.storePath === plan.identity.storePath && late.candidateSource === plan.candidateSource &&
    late.candidateImage.device === plan.candidateImage.device && late.candidateImage.inode === plan.candidateImage.inode, 'The original dormant authorization Store changed before replacement.')
  assertUpgradeAuthority(plan.authority, late.authority)
  assertUpgradeAuthority(plan.authority, await ops.authority(plan.identity.storePath))
}

export async function confirmSemanticHostReload(plan, app, ops = operations) {
  if (!plan) return
  fail(await ops.source(app) === plan.candidateSource, 'The activated App Source does not match this installation.')
  const identity = await ops.bootstrap(app, plan.runtimeDirectory)
  fail(identity.storePath === plan.identity.storePath &&
    (plan.dormant || identity.hostProcessId !== plan.identity.hostProcessId &&
      identity.owner.runtimeId === plan.identity.owner.runtimeId && identity.owner.ownerInstanceId !== plan.identity.owner.ownerInstanceId),
    'The new App has not activated its original Semantic Host namespace; the original Runs are retained.')
  fail(await ops.serviceOwner(app, identity), 'The installed Host has no confirmed platform service owner; its Runs are retained.')
  const processes = await ops.processes(scope(app))
  const row = assertSemanticHostOwner(app, identity, await ops.processRow(identity.hostProcessId), processes.nodeModes.find(mode => mode.pid === identity.hostProcessId))
  const current = await ops.bundleImage(app), mapped = await ops.processImage(identity.hostProcessId, scope(app).executable)
  const after = await ops.processRow(identity.hostProcessId), finalImage = await ops.bundleImage(app)
  fail(current.device === plan.candidateImage.device && current.inode === plan.candidateImage.inode &&
    mapped.device === current.device && mapped.inode === current.inode &&
    finalImage.device === current.device && finalImage.inode === current.inode &&
    after?.pid === row.pid && after.uid === row.uid && after.birth === row.birth && after.command === row.command,
    'The Semantic Host is not serving this installed App image; the original Runs are retained.')
  await checkAuthority(plan, identity, ops)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv[2] === '--bootstrap') {
  const { mintObjectId } = await import('@agentmux/core/object-id')
  const { connectAgentMuxRpc } = await import(pathToFileURL(process.argv[3]).href)
  const { defaultAgentMuxControlSocketPath } = await runtimePaths(process.argv[3])
  const rpc = await connectAgentMuxRpc(), consumerId = `package-host-${mintObjectId()}`
  try {
    let owner, last
    for (let attempt = 0; attempt < 100; attempt++) {
      try { owner = (await rpc.call('runtime.owner.identity', {})).owner; break }
      catch (error) { last = error; await wait(50) }
    }
    if (!owner) throw last
    const value = await rpc.call('runtime.bootstrap', { consumerId,
      fence: { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId } })
    process.stdout.write(JSON.stringify({ hostProcessId: value.hostProcessId, storePath: value.storePath,
      owner: value.owner, socketPath: defaultAgentMuxControlSocketPath() }))
  } finally { await rpc.dispose() }

}
