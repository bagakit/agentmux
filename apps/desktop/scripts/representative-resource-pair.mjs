import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, realpath, rm, symlink } from 'node:fs/promises'
import { totalmem } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { inspect, promisify } from 'node:util'
import { connectAgentMuxRpc } from '@agentmux/core'
import { folderSpaceFacts } from '@agentmux/core/space-folder'
import { connectHostedAgentMux } from '@agentmux/core/hosted'
import { evaluatePairedResources, pairedSchedule, PAIRED_RUN_COUNT, PAIRED_TAB_COUNT,
  REPRESENTATIVE_HISTORY_BYTES } from '../src/main/representative-resource-budget.ts'
import { PRODUCT_NAME } from './macos-application-brand.mjs'
import { assertPackageIdentity, readPackageIdentity } from './package-identity.mjs'
import { createPrivateRuntimeScope } from './package-runtime-upgrade.mjs'
import { listProbeProcesses, runProbeProcess, stopProbeProcesses } from './probe-process.mjs'
import { checkResourceIsolation, representativeDistribution, seedRepresentativeWorkface } from './representative-resource-fixture.mjs'

const exec = promisify(execFile)
const json = async path => JSON.parse(await readFile(path, 'utf8'))
const digest = async path => createHash('sha256').update(await readFile(path)).digest('hex')
const fileId = async path => {
  const metadata = await lstat(path, { bigint: true })
  return { device: String(metadata.dev), inode: String(metadata.ino) }
}

export function pairTimeout(mode, restart) {
  assert.ok(mode === 'rehearsal' || mode === 'long', 'Unknown paired workload')
  const scene = pairedSchedule(mode).reduce((ms, phase) => ms + phase.durationMs, 0)
  return 180_000 + (restart ? 0 : 2 * scene)
}

// The signed artifact, not a concurrently advancing checkout, is the source for both launches.
async function identifyPackage(app, repositoryRoot) {
  assert.ok(isAbsolute(app) && app.endsWith('.app'), 'Pass the absolute packaged Application path')
  const canonical = await realpath(app)
  const pkg = await readPackageIdentity(canonical)
  assert.match(pkg.sourceCommit, /^[a-f0-9]{40}$/)
  const git = async (...args) => (await exec('git', args, { cwd: repositoryRoot })).stdout.trim()
  await git('merge-base', '--is-ancestor', pkg.sourceCommit, 'main')
  const resources = join(canonical, 'Contents/Resources/app')
  const executable = join(canonical, 'Contents/MacOS', PRODUCT_NAME)
  assert.equal(await realpath(executable), executable)
  const desktop = await json(join(resources, 'package.json'))
  assert.equal(desktop.main, 'out/main/launch.mjs', 'Expected packaged private bootstrap')
  assertPackageIdentity(pkg, { sourceCommit: pkg.sourceCommit, sourceTree: await git('rev-parse', pkg.sourceCommit + '^{tree}'),
    appVersion: desktop.version, platform: process.platform, arch: process.arch })
  await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', canonical], { timeout: 120_000 })
  const core = join(resources, 'node_modules/@agentmux/core')
  const manifestPath = join(core, 'vendor/ctxmux', process.platform + '-' + process.arch, 'manifest.json')
  const manifest = await json(manifestPath)
  const daemon = manifest.binaries.find(entry => entry.name === 'ctxmuxd')
  const artifact = join(core, 'vendor/ctxmux', process.platform + '-' + process.arch, daemon.path)
  const release = await json(join(resources, 'out/renderer/release.json'))
  const files = [executable, ...['package.json', desktop.main, 'out/main/index.js', 'out/main/agentmux-host.js', 'out/renderer/release.json',
    'package-identity.json'].map(file => join(resources, file)), manifestPath, artifact]
  const fingerprints = Object.fromEntries(await Promise.all(files.map(async path => [path, await digest(path)])))
  assert.equal(fingerprints[artifact], daemon.sha256)
  return { resources, executable, pkg, core, artifact: await realpath(artifact), daemonImage: await fileId(artifact),
    fingerprints, manifestSha256: fingerprints[manifestPath], renderer: { kind: 'bundled', id: release.id, identity: release.identity },
    identity: { agentmuxCommit: pkg.sourceCommit, platform: process.platform + '-' + process.arch,
      ctxmux: { sourceCommit: manifest.source.commit, sourceTree: manifest.source.tree, protocolVersion: manifest.product.protocol,
        artifactPlatform: manifest.support.platform + '-' + manifest.support.architecture, daemonSha256: daemon.sha256 } } }
}

function checkFixture(fixture, mode) {
  const { revision, tabs, runs, draft } = fixture
  assert.ok(revision > 0 && fixture.mode === mode && draft && runs[0].agentSessionId)
  assert.equal(tabs.length, PAIRED_TAB_COUNT)
  assert.equal(runs.length, PAIRED_RUN_COUNT)
  for (const [entries, property] of [[tabs, 'id'], [tabs, 'regionId'], [runs, 'pid'], [runs, 'runId'], [runs, 'regionId']]) {
    assert.equal(new Set(entries.map(item => item[property])).size, entries.length, 'Duplicate original ' + property)
  }
  const projects = [...new Set(tabs.map(tab => tab.workspaceId))]
  assert.deepEqual(projects.map(id => ({ tabs: tabs.filter(row => row.workspaceId === id).length,
    runs: runs.filter(row => row.workspaceId === id).length })), representativeDistribution(mode), 'Incorrect private workspace distribution')
  assert.equal(runs.filter(row => row.agentSessionId).length, 1)
  for (const run of runs) {
    assert.ok(run.pid > 1 && run.runId && run.seededOutputBytes >= REPRESENTATIVE_HISTORY_BYTES)
    assert.ok(tabs.some(tab => tab.workspaceId === run.workspaceId && tab.regionId === run.regionId))
  }
}

function checkNative(candidate, scope, observation) {
  const { native, owner, receipt } = observation
  assert.equal(native.socketPath, scope.socketPath)
  assert.equal(native.state.path, join(scope.stateDirectory, 'state.lock'))
  assert.ok(native.state.device && native.state.inode && native.pid > 1 && native.birth && native.uid === process.getuid())
  assert.equal(native.executable, candidate.artifact)
  assert.deepEqual(native.executableIdentity, candidate.daemonImage)
  assert.match(native.imageIdentity.cdHash, /^[a-f0-9]{40}$/)
  assert.equal(native.imageIdentity.kind, 'kernel-code-directory')
  assert.equal(native.imageIdentity.artifactSha256, candidate.identity.ctxmux.daemonSha256)
  assert.ok(owner.ctxmux?.instanceId && owner.ctxmux.buildIdentity && owner.runtimeId && owner.ownerInstanceId)
  assert.equal(owner.ctxmux.protocolVersion, candidate.identity.ctxmux.protocolVersion)
  if (owner.ctxmux.processId != null) assert.equal(native.pid, owner.ctxmux.processId)
  assert.equal(receipt.schema, 'agentmux.ctxmux-owner.v1')
  assert.ok(receipt.runtimeId)
  assert.equal(receipt.sourceCommit, candidate.identity.ctxmux.sourceCommit)
  assert.equal(receipt.sourceTree, candidate.identity.ctxmux.sourceTree)
  assert.equal(receipt.daemonInstanceId, owner.ctxmux.instanceId)
  assert.equal(receipt.runtimeBuildId, owner.ctxmux.buildIdentity)
  assert.equal(receipt.daemonSha256, native.imageIdentity.artifactSha256)
  assert.equal(receipt.manifestSha256, candidate.manifestSha256)
  assert.equal(receipt.socketPath, scope.socketPath)
  assert.equal(receipt.stateDirectory, scope.stateDirectory)
  assert.equal(receipt.daemonPath, candidate.artifact)
}

function checkGui({ mode, candidate, userData, sameLocalService, hostMemoryBytes }, original, fixture, result, restart) {
  const { launch, ready, report, inputs } = result
  assert.ok(launch.originalPid > 1 && !report.error)
  assert.equal(launch.exitConfirmed, true)
  assert.ok(!launch.timedOut && !launch.interruption && launch.originalExitCode === 0 && !launch.exitSignal)
  assert.equal(ready.packaged, true)
  assert.equal(ready.executable, candidate.executable)
  assert.equal(ready.productName, PRODUCT_NAME)
  assert.equal(ready.version, candidate.pkg.appVersion)
  checkResourceIsolation(ready.isolation, userData, launch.originalPid)
  assert.equal(report.schema, 'agentmux.desktop-representative-resources.v1')
  assert.equal(report.mainPid, launch.originalPid)
  const { loadedIdentity: main, evidence, issue } = report.representative
  assert.equal(main.pid, launch.originalPid)
  assert.deepEqual(main.package, candidate.pkg)
  assert.deepEqual(main.renderer, candidate.renderer)
  assert.equal(main.storage.userState.path, join(userData, 'workbench-user-state.json'))
  assert.equal(main.storage.userState.availability, 'present')
  const owner = original.owner
  assert.ok(sameLocalService({ hostPid: owner.processId, runtimeId: owner.runtimeId,
    ownerInstanceId: owner.ownerInstanceId, servingOwner: owner }, main.runtimes, candidate.identity.ctxmux.protocolVersion))
  const local = main.runtimes.find(item => item.hostId === 'local').identity
  if (local.processId != null) assert.equal(local.processId, original.native.pid)
  assert.equal(evidence.hostMemoryBytes, hostMemoryBytes)
  assert.ok(evidence.rendererPid > 1 && evidence.rendererCreationTime > 0)
  assert.ok(evidence.fixtureRevision >= fixture.revision)
  assert.deepEqual(evidence.restoredRuns, fixture.runs)
  const first = fixture.tabs[0], agent = fixture.runs[0], read = evidence.continuity
  assert.equal(read.workspaceId, first.workspaceId)
  assert.equal(read.groupId, first.groupId)
  assert.equal(read.tabId, first.id)
  assert.equal(read.regionId, first.regionId)
  assert.equal(read.draft, fixture.draft)
  const expected = restart ? [evidence.restartInput] : evidence.scenes.flatMap(scene => scene.inputs)
  for (const key of expected) {
    const input = inputs[key.sequence - 1]
    assert.ok(input && input.flushedAt >= input.receivedAt && input.receivedAt > 0)
    assert.deepEqual([input.key, input.sequence, input.pid, input.agentSessionId],
      [key.key, key.sequence, agent.pid, agent.agentSessionId], 'Wrong original Agent input')
  }
  assert.equal(inputs.length, expected.at(-1).sequence)
  assert.ok(!issue, issue)
  const budget = evaluatePairedResources(mode, restart, evidence)
  for (const key of Object.keys(budget)) assert.deepEqual(report.representative[key], budget[key], 'Unbound paired budget ' + key)
  return budget
}

// Bind the two genuine Main reports to the single seed and independent Host/OS witnesses.
// The inner evaluator remains the only owner of cadence, progression and cost thresholds.
export async function measurePackagedPair(context, { seed, observe, launch, collect, stop, list }, record) {
  const { mode, candidate, scope } = context
  const fixture = record.fixture = await seed()
  checkFixture(fixture, mode)
  const observations = record.observations = []
  const launches = record.launches = []
  const budgets = []
  async function observeOriginal() {
    const observation = await observe(fixture)
    observations.push(observation)
    const { runs, ...pinned } = observation
    checkNative(candidate, scope, observation)
    if (observations.length > 1) {
      const { runs: initialRuns, ...original } = observations[0]
      assert.deepEqual(pinned, original, 'The serving owner, mapped Native or original profile changed')
      const previous = observations.length === 2 ? initialRuns : observations.at(-2).runs
      assert.ok(runs.every((run, i) => run.outputBytes > previous[i].outputBytes), 'Original Run output stalled')
    }
    assert.equal(runs.length, fixture.runs.length)
    for (const [index, row] of runs.entries()) {
      const expected = fixture.runs[index]
      assert.deepEqual([row.runId, row.pid, row.agentSessionId, row.state],
        [expected.runId, expected.pid, expected.agentSessionId, 'running'])
      assert.ok(row.outputBytes >= expected.seededOutputBytes)
    }
  }
  await observeOriginal()
  for (const restart of [false, true]) {
    const result = {}
    launches.push(result)
    // runProbeProcess observes the leader. Its detached helpers may outlive
    // it without a profile in argv. Retire this group while it is still fresh,
    // before reading reports, hashing assets, observing Native or reopening.
    let failure
    try { await launch(restart, pairTimeout(mode, restart), result) }
    catch (error) { result.launch = error.probe; failure = error }
    const pid = result.launch?.originalPid
    if (Number.isSafeInteger(pid) && pid > 1) {
      try {
        await stop(pid, '')
        assert.deepEqual(await list(pid, ''), [], 'Desktop helpers did not exit')
        result.releasedGroup = pid
      } catch (release) {
        if (failure) throw new AggregateError([failure, release], 'Desktop launch and group cleanup failed')
        throw release
      }
    }
    if (failure) throw failure
    assert.ok(result.releasedGroup && result.launch.exitConfirmed, 'Desktop group exit unconfirmed')
    await collect(restart, result)
    await observeOriginal()
    budgets.push(checkGui(context, observations[0], fixture, result, restart))
    const { scenes, restartInput } = result.report.representative.evidence
    const before = observations.at(-2).runs, after = observations.at(-1).runs
    const events = restart ? [restartInput] : scenes.flatMap(scene => scene.inputs)
    assert.ok(Number.isSafeInteger(before[0].acceptedInputBytes) && before[0].acceptedInputBytes >= 0 &&
      Number.isSafeInteger(after[0].acceptedInputBytes) && before[0].acceptedInputBytes <= events[0].inputBefore &&
      after[0].acceptedInputBytes >= events.at(-1).inputAfter, 'Host input cursor does not bracket the original Agent input')
    assert.ok(after[0].outputBytes - before[0].outputBytes >= events.reduce((n, key) => n + key.rawBytes, 0),
      'Host output cannot account for the observed Agent replay')
    // The immutable PTY offsets must belong to this GUI lifetime. Equal byte
    // counts alone would also accept a previous launch's replay.
    let cursor = before[0].outputBytes
    for (const { outputStart, outputEnd } of events) {
      assert.ok(Number.isSafeInteger(outputStart) && Number.isSafeInteger(outputEnd) &&
        cursor <= outputStart && outputStart < outputEnd && outputEnd <= after[0].outputBytes,
        'Agent replay is outside the current Desktop output interval')
      cursor = outputEnd
    }
    if (!restart) {
      const first = scenes[0].checkpoints[0].runs
      const last = scenes.at(-1).checkpoints.at(-1).runs
      assert.ok(before.every((run, i) => run.outputBytes <= first[i].outputBytes && last[i].outputBytes <= after[i].outputBytes),
        'Host output cursors do not bracket every original Run')
    }
    // A later restart fault cannot erase an authenticated threshold breach.
    // Publication follows both Main validation and the enclosing Host checks.
    record.exceededPhases = budgets.flatMap(value => value.exceededPhases)
    record.capacity = budgets[0].capacity
  }
  const [first, second] = launches
  const [prior, restored] = launches.map(value => value.report.representative.evidence)
  assert.notEqual(first.launch.originalPid, second.launch.originalPid)
  assert.notEqual(prior.rendererPid, restored.rendererPid)
  assert.ok(restored.rendererCreationTime > prior.rendererCreationTime)
  assert.ok(restored.fixtureRevision >= prior.fixtureRevision)
  assert.deepEqual(restored.continuity, prior.continuity, 'Original workface was not restored')
  assert.deepEqual(second.inputs.slice(0, -1), first.inputs)
  return budgets.some(value => value.coverage !== 'complete') ? 'coverage-missing'
    : record.exceededPhases.length ? 'budget-exceeded'
    : mode === 'rehearsal' ? 'rehearsed'
    : record.capacity.status === 'matched' ? 'passed' : 'capacity-unmatched'
}

export async function runPackagedPair({ args, repositoryRoot, directory, userData, workspaces,
  prepareStage, startResourceHost, loadResourceWorkbenchFixture, sameLocalService }) {
  const [, mode, app] = args
  const record = { schema: 'agentmux.desktop-packaged-pair.v1', mode, status: 'coverage-missing', failures: [] }
  let scope, service, status
  try {
    assert.ok(args.length === 3 && args[0] === '--paired', 'Usage: --paired rehearsal|long /path/to/AgentMux.app')
    pairTimeout(mode, false)
    const candidate = record.candidate = await identifyPackage(app, repositoryRoot)
    scope = await createPrivateRuntimeScope(candidate.core)
    const fixturePath = join(directory, 'workface.json')
    const { environment, configurationPath, workload } = await prepareStage({
      root: directory, runtimeRoot: scope.directory, userData, workspaces, mode })
    const storePath = environment.AGENTMUX_AGENT_SESSION_STORE
    for (const key of ['CODEX_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) {
      await mkdir(environment[key], { recursive: true, mode: 0o700 })
    }
    await symlink(join(candidate.resources, 'node_modules'), join(directory, 'node_modules'))
    const { initializeResourceWorkbench } = await loadResourceWorkbenchFixture(directory)
    service = startResourceHost({ root: candidate.resources, executable: candidate.executable, userData, environment, configurationPath })
    const ready = await service.readyIdentity()
    const connect = () => connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(scope.directory, 'control.sock') } })
    async function close(observer) {
      try { await observer?.dispose() } catch (error) { record.failures.push(inspect(error)) }
    }
    async function seed() {
      const rpc = await connect()
      try {
        const fixture = await seedRepresentativeWorkface({ rpc, storePath, directory, workspaces, fixturePath, mode, paired: workload })
        const { space, zone } = folderSpaceFacts(workspaces[0])
        const { id, groupId, regionId } = fixture.tabs[0]
        record.seededDocument = await initializeResourceWorkbench(userData, undefined, { sessionId: fixture.runs[0].agentSessionId,
          workspaceId: workspaces[0].id, workspacePath: workspaces[0].path, draft: fixture.draft,
          selection: { spaceId: space.spaceId, zoneId: zone.zoneId, tabId: id, groupId, regionId } })
        return fixture
      } finally { await close(rpc) }
    }
    async function observe(fixture) {
      assert.equal(service.host.exitCode, null)
      assert.equal(service.host.signalCode, null)
      const native = await scope.observeOwner()
      const receipt = await json(await scope.ownerReceiptPath())
      assert.deepEqual(await json(fixturePath), fixture)
      const profile = { userData, storePath, directory: await fileId(userData), fixture: await fileId(fixturePath),
        fixtureSha256: await digest(fixturePath) }
      const rpc = await connect()
      let client
      try {
        const { owner } = await rpc.call('runtime.owner.identity', { expectedRuntimeId: ready.runtimeId }, { signal: AbortSignal.timeout(4_000) })
        assert.deepEqual([owner.runtimeId, owner.ownerInstanceId, owner.processId], [ready.runtimeId, ready.ownerInstanceId, service.host.pid])
        client = await connectHostedAgentMux({ rpc, expectedRuntimeId: ready.runtimeId, expectedStorePath: storePath })
        const originals = await client.listRuns()
        const session = client.agentSession(fixture.runs[0].agentSessionId)
        assert.equal(session.run.runId, fixture.runs[0].runId)
        const runs = fixture.runs.map(({ runId }, i) => {
          const run = originals.find(item => item.runId === runId)
          return { runId: run.runId, pid: run.pid, state: run.state, outputBytes: run.latestOutputBytes,
            ...(i ? {} : { agentSessionId: session.agentSessionId, acceptedInputBytes: run.acceptedInputBytes }) }
        })
        return { native, receipt, profile, runs, owner: { runtimeId: owner.runtimeId, processId: owner.processId,
          ownerInstanceId: owner.ownerInstanceId, ctxmux: owner.ctxmux } }
      } finally {
        await close(client)
        await close(rpc)
      }
    }
    function paths(restart) {
      const prefix = join(directory, restart ? 'restart' : 'paired')
      return { readyPath: prefix + '-ready.json', reportPath: prefix + '-report.json' }
    }
    async function launch(restart, timeoutMs, result) {
      const { readyPath, reportPath } = paths(restart)
      result.launch = await runProbeProcess(candidate.executable, [], {
        cwd: candidate.resources, timeoutMs,
        env: { ...environment, AGENTMUX_DESKTOP_READY_FILE: readyPath,
          AGENTMUX_DESKTOP_RESOURCE_REPORT: reportPath, AGENTMUX_DESKTOP_RESOURCE_WORKFACE: fixturePath,
          ...(restart ? { AGENTMUX_DESKTOP_RESOURCE_RESTART: '1' } : {}),
          AGENTMUX_DESKTOP_RESOURCE_IDENTITY: JSON.stringify(candidate.identity),
          AGENTMUX_DESKTOP_SPAWNED_AT_MS: String(Date.now()) },
        onLine: line => { result.stderr = ((result.stderr ?? '') + line + '\n').slice(-32_768) }
      })
    }
    async function collect(restart, result) {
      const { readyPath, reportPath } = paths(restart)
      result.report = await json(reportPath)
      result.ready = await json(readyPath)
      result.inputs = (await readFile(workload.inputPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      for (const [path, expected] of Object.entries(candidate.fingerprints)) assert.equal(await digest(path), expected, path)
    }
    status = await measurePackagedPair({ mode, candidate, scope, userData, sameLocalService, hostMemoryBytes: totalmem() },
      { seed, observe, launch, collect, stop: stopProbeProcesses, list: listProbeProcesses }, record)
  } catch (error) {
    record.failures.push(inspect(error))
    if (service) record.hostLog = service.log()
  } finally {
    await releasePackagedPair({ directory, scope, host: service?.host }, record)
    if (!record.failures.length && status) record.status = status
    process.stdout.write('T017_DESKTOP_RESOURCE_RECEIPT=' + JSON.stringify(record) + '\n')
    if (!['passed', 'rehearsed'].includes(record.status)) process.exitCode = 1
  }
}

// All private owners get a release attempt. Directory removal depends on proof
// that those owners exited, and either directory may fail independently.
export async function releasePackagedPair({ directory, scope, host }, record,
  { stop = stopProbeProcesses, list = listProbeProcesses, remove = rm } = {}) {
  const errors = []
  async function attempt(name, action) {
    try { await action() } catch (error) { errors.push(name + ': ' + inspect(error)) }
  }
  // A previous group number may already have been recycled. Never signal it
  // from here. Missing immediate cleanup proof keeps both directories intact.
  for (const { launch, releasedGroup } of record.launches ?? []) {
    if (!launch?.exitConfirmed || !releasedGroup || releasedGroup !== launch.originalPid)
      errors.push('Unconfirmed Desktop group exit ' + launch?.originalPid)
  }
  if (host?.pid) {
    await attempt('Host', async () => {
      if (host.exitCode === null && host.signalCode === null) await stop(host.pid, '', 2_000)
      assert.deepEqual(await list(host.pid, ''), [], 'Private Host group is not empty')
    })
    await attempt('Native', async () => {
      // An obsolete or incompatible Host may exit before Native creation.
      if (!record.observations && host.exitCode !== null &&
          (await readdir(scope.directory)).join() === 'tmp' && !(await readdir(join(scope.directory, 'tmp'))).length) {
        record.cleanup = { status: 'not-started', directory: scope.directory }
      } else {
        record.cleanup = await scope.cleanup()
        assert.equal(record.cleanup.exitConfirmed, true)
      }
    })
    await attempt('Private workers', () => stop(undefined, directory))
    await attempt('Runtime processes', async () => assert.deepEqual(await list(undefined, scope.directory), []))
    await attempt('Profile processes', async () => assert.deepEqual(await list(undefined, directory), []))
  }
  const roots = scope ? [scope.directory, directory] : [directory]
  if (errors.length) record.retained = roots
  else for (const root of roots) {
    await attempt(root, async () => {
      try { await remove(root, { recursive: true }) }
      catch (error) { (record.retained ??= []).push(root); throw error }
    })
  }
  record.failures.push(...errors)
}
