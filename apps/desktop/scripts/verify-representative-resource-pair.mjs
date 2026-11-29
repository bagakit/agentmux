import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { join } from 'node:path'
import { evaluatePairedResources, REPRESENTATIVE_CAPACITY_BYTES } from '../src/main/representative-resource-budget.ts'
import { PRODUCT_NAME } from './macos-application-brand.mjs'
import { measurePackagedPair, pairTimeout, releasePackagedPair } from './representative-resource-pair.mjs'
import { representativeDistribution } from './representative-resource-fixture.mjs'

// The caller supplies the real Main probe running on its controlled clock. Only OS,
// Host and packaged process boundaries are simulated here. No Desktop is launched.
export async function verifyRepresentativeResourcePair(measurePair) {
  assert.deepEqual(representativeDistribution('long'), [{ tabs: 160, runs: 12 }, { tabs: 159, runs: 11 }, { tabs: 159, runs: 11 }])
  assert.deepEqual(representativeDistribution(), [{ tabs: 144, runs: 2 }, { tabs: 143, runs: 2 }, { tabs: 143, runs: 2 }])
  assert.ok(pairTimeout('long', false) > 90 * 60_000)
  assert.ok(pairTimeout('rehearsal', false) > 40_000)
  assert.throws(() => pairTimeout('unknown', false))

  const run = async (mode, fault) => {
    const first = await measurePair({ mode, fault })
    const second = await measurePair({ mode, fault, restart: true })
    assert.deepEqual(second.fixture, first.fixture)
    const { renderer, runtimes } = first.representative.loadedIdentity
    const ctxmux = runtimes[0].identity
    const pkg = { sourceCommit: 'candidate', appVersion: '1.2.3' }
    const userData = 'private/profile'
    const isolation = { paths: { home: 'private/profile/home', appData: 'private/profile/appData', userData, sessionData: 'private/profile/sessionData' },
      store: 'private/profile/agent-sessions.json', config: 'private/profile/agentmux.config.json', scratch: 'private/profile/home/.agentmux/scratch',
      notes: 'private/profile/home/.agentmux/notes', motes: 'private/profile/home/.agentmux/motes', topics: 'private/profile/home/.agentmux/topics',
      connectors: 'private/profile/connectors' }
    const scope = { socketPath: 'private/runtime/ctxmux.sock', stateDirectory: 'private/runtime/state/ctxmux' }
    const candidate = { pkg, renderer, executable: 'private/app', artifact: 'private/ctxmuxd',
      manifestSha256: 'manifest', daemonImage: { device: '1', inode: '2' },
      identity: { ctxmux: { protocolVersion: ctxmux.protocolVersion, daemonSha256: 'daemon', sourceCommit: 'native', sourceTree: 'tree' } } }
    const owner = { processId: 40, ownerInstanceId: 'original-owner', runtimeId: 'original-runtime', ctxmux }
    const native = { pid: ctxmux.processId, uid: process.getuid(), birth: 'first', socketPath: scope.socketPath,
      executable: candidate.artifact, executableIdentity: candidate.daemonImage,
      imageIdentity: { artifactSha256: 'daemon', cdHash: 'c'.repeat(40), kind: 'kernel-code-directory' },
      state: { device: '1', inode: '3', path: join(scope.stateDirectory, 'state.lock') } }
    const receipt = { schema: 'agentmux.ctxmux-owner.v1', daemonPath: candidate.artifact, daemonInstanceId: ctxmux.instanceId,
      runtimeBuildId: ctxmux.buildIdentity, runtimeId: 'native-runtime', manifestSha256: 'manifest',
      ...candidate.identity.ctxmux, ...scope }
    const inputs = first.representative.evidence.scenes.flatMap(scene => scene.inputs)
      .concat(second.representative.evidence.restartInput).map(({ key, sequence }) => ({
        key, sequence, pid: first.fixture.runs[0].pid, agentSessionId: first.fixture.runs[0].agentSessionId,
        receivedAt: sequence, flushedAt: sequence }))
    const measured = first.representative.evidence.scenes.at(-1).checkpoints.at(-1).runs
    const restartKey = second.representative.evidence.restartInput
    // Each simulated Main has a fresh clock and starts at the seed. Give the
    // restart its original Run's cumulative cursor, retaining exact frame size.
    const advance = measured[0].outputBytes - first.fixture.runs[0].seededOutputBytes
    restartKey.outputStart += advance
    restartKey.outputEnd += advance
    const original = { fixture: first.fixture, launches: [first, second].map(({ representative }, index) => {
      representative.loadedIdentity = { pid: 42 + index, package: pkg, renderer, runtimes,
        storage: { userState: { path: join(userData, 'workbench-user-state.json'), availability: 'present' } } }
      representative.evidence.rendererPid += index
      representative.evidence.rendererCreationTime += index
      return { report: { mainPid: 42 + index, schema: 'agentmux.desktop-representative-resources.v1', representative },
        launch: { exitConfirmed: true, originalExitCode: 0, originalPid: 42 + index },
        ready: { isolation: { ...isolation, pid: 42 + index }, productName: PRODUCT_NAME, version: pkg.appVersion, packaged: true, executable: candidate.executable },
        inputs: inputs.slice(0, index === 0 ? -1 : undefined) }
    }), observations: [0, 1, 2].map(index => structuredClone({ owner, native, receipt, profile: { userData },
      runs: first.fixture.runs.map((run, i) => ({ ...run, state: 'running',
        outputBytes: index === 0 ? run.seededOutputBytes : measured[i].outputBytes + (index === 2 ? (i ? 1 : restartKey.rawBytes) : 0),
        ...(i ? {} : { acceptedInputBytes: [0, restartKey.inputBefore, restartKey.inputAfter][index] }) })) })) }

    return async (change, hostMemoryBytes = first.representative.evidence.hostMemoryBytes, calls = [], record = {}) => {
      const data = structuredClone(original)
      for (const { report: { representative } } of data.launches) {
        representative.evidence.hostMemoryBytes = hostMemoryBytes
        Object.assign(representative, evaluatePairedResources(mode, representative.scope === 'restart', representative.evidence))
      }
      change?.(data)
      const groups = new Set()
      const status = await measurePackagedPair({ mode, candidate, scope, userData, hostMemoryBytes,
        sameLocalService: (source, observed) => isDeepStrictEqual(source.servingOwner.ctxmux, observed[0]?.identity)
      }, {
        seed: async () => { calls.push('seed'); return data.fixture },
        observe: async () => { calls.push('observe'); return data.observations.shift() },
        launch: async (restart, timeoutMs, result) => {
          assert.equal(timeoutMs, pairTimeout(mode, restart))
          calls.push(restart ? 'restart' : 'paired')
          assert.equal(groups.size, 0, 'A prior Desktop helper survived into the next launch')
          result.launch = data.launches[0].launch
          groups.add(result.launch.originalPid)
          if (data.launchFailure) throw Object.assign(Error('launch fault'), { probe: result.launch })
        },
        stop: async (pid, root) => {
          assert.equal(root, '')
          calls.push('stop ' + pid)
          if (data.releaseFailure) throw Error('stop fault')
          if (pid !== data.held) groups.delete(pid)
        },
        list: async (pid, root) => {
          assert.equal(root, '')
          calls.push('list ' + pid)
          return groups.has(pid) ? [pid + 20] : []
        },
        collect: async (_, result) => {
          assert.equal(groups.size, 0, 'Cleanup must precede report processing')
          Object.assign(result, data.launches.shift())
        }
      }, record)
      assert.deepEqual(calls, ['seed', 'observe', 'paired', 'stop 42', 'list 42', 'observe', 'restart', 'stop 43', 'list 43', 'observe'])
      return status
    }
  }

  await verifyCleanup()
  const check = await run('rehearsal', 'in-budget')
  assert.equal(await check(), 'rehearsed')
  const held = []
  await assert.rejects(check(d => { d.held = 42 }, undefined, held), /Desktop helpers did not exit/)
  assert.deepEqual(held, ['seed', 'observe', 'paired', 'stop 42', 'list 42'])
  await assert.rejects(check(d => { d.held = 43 }), /Desktop helpers did not exit/)
  await assert.rejects(check(d => { d.launchFailure = d.releaseFailure = true }), error => {
    assert.deepEqual(error.errors.map(e => e.message), ['launch fault', 'stop fault'])
    return true
  })
  assert.equal(await check(null, REPRESENTATIVE_CAPACITY_BYTES), 'rehearsed')
  const over = await run('rehearsal')
  assert.equal(await over(), 'budget-exceeded')
  const failedRestart = {}
  await assert.rejects(over(d => { d.held = 43 }, undefined, [], failedRestart), /Desktop helpers did not exit/)
  assert.deepEqual(failedRestart.exceededPhases, ['focus.activity@5000'])
  assert.deepEqual(failedRestart.capacity, failedRestart.launches[0].report.representative.capacity)
  assert.equal(failedRestart.status, undefined)
  const incomplete = {}
  const stalled = await run('rehearsal', 'stall')
  assert.equal(await stalled(null, undefined, [], incomplete), 'coverage-missing')
  assert.deepEqual(incomplete.exceededPhases, failedRestart.exceededPhases)
  const wrongOwner = {}
  await assert.rejects(over(d => { d.launches[0].ready.packaged = false }, undefined, [], wrongOwner), { name: 'AssertionError' })
  assert.equal(wrongOwner.exceededPhases, undefined)
  assert.equal(wrongOwner.capacity, undefined)
  const long = await run('long', 'in-budget')
  assert.equal(await long(), 'capacity-unmatched')
  assert.equal(await long(null, REPRESENTATIVE_CAPACITY_BYTES), 'passed')
  const faults = {
    duplicate: d => { d.fixture.runs[3].pid = d.fixture.runs[2].pid },
    crossWorkspace: d => { d.fixture.runs[2].workspaceId = d.fixture.runs[1].workspaceId },
    replacedProfile: d => { d.observations[1].profile.userData += '-new' },
    replacedNative: d => { d.observations[2].native.birth = 'second' },
    replacedHost: d => { d.observations[1].owner.ownerInstanceId = 'second' },
    mappedImage: d => { for (const item of d.observations) item.native.executableIdentity.inode = 'other' },
    kernelImage: d => { for (const item of d.observations) item.native.imageIdentity.cdHash = '' },
    replacedLock: d => { d.observations[1].native.state.inode = 'other' },
    wrongReceipt: d => { for (const item of d.observations) item.receipt.daemonSha256 = 'other' },
    wrongSocket: d => { for (const item of d.observations) item.native.socketPath = 'other' },
    missingIsolation: d => { delete d.launches[1].ready.isolation },
    ...Object.fromEntries(['pid','store','config','scratch','notes','motes','topics','connectors'].map(key =>
      ['wrong-' + key, d => { d.launches[0].ready.isolation[key] = 'outside' }])),
    ...Object.fromEntries(['home','appData','userData','sessionData'].map(key =>
      ['wrong-' + key, d => { d.launches[1].ready.isolation.paths[key] = 'outside' }])),
    staleRestartReplay: d => {
      const r = d.launches[1].report.representative.evidence.restartInput
      r.outputEnd = d.observations[1].runs[0].outputBytes
      r.outputStart = r.outputEnd - r.rawBytes
    },
    futureRestartReplay: d => {
      const r = d.launches[1].report.representative.evidence.restartInput
      r.outputStart++
      r.outputEnd++
    },
    missingOutputTail: d => { d.observations[1].runs[33].outputBytes-- },
    missingOutputStart: d => { d.observations[0].runs[33].outputBytes = d.observations[1].runs[33].outputBytes - 1 },
    missingOutputEcho: d => { d.observations[2].runs[0].outputBytes-- },
    wrongInputStart: d => { d.observations[0].runs[0].acceptedInputBytes++ },
    wrongInputBetween: d => { d.observations[1].runs[0].acceptedInputBytes-- },
    wrongInputEnd: d => { d.observations[2].runs[0].acceptedInputBytes-- },
    stalled: d => { d.observations[2].runs[33].outputBytes-- },
    replacedRun: d => { d.observations[2].runs[0].runId = 'replacement' },
    changedAgent: d => { d.observations[2].runs[0].agentSessionId = 'replacement' },
    unpackaged: d => { d.launches[0].ready.packaged = false },
    wrongExecutable: d => { d.launches[1].ready.executable = 'other' },
    missingExit: d => { d.launches[0].launch.exitConfirmed = false },
    wrongMain: d => { d.launches[1].report.mainPid = 42 },
    staleRenderer: d => { d.launches[1].report.representative.evidence.rendererCreationTime-- },
    wrongCapacity: d => { d.launches[0].report.representative.evidence.hostMemoryBytes = REPRESENTATIVE_CAPACITY_BYTES },
    stalePackage: d => { d.launches[1].report.representative.loadedIdentity.package.sourceCommit = 'previous' },
    missingInput: d => { d.launches[1].inputs.pop() },
    staleInput: d => { d.launches[1].inputs[0].receivedAt = 0 },
    wrongInput: d => { d.launches[1].inputs.at(-1).pid++ },
    replacedDraft: d => { d.launches[1].report.representative.evidence.continuity.draft = 'other' },
    wrongReading: d => { d.launches[1].report.representative.evidence.continuity.topLine += 'different original line' }
  }
  for (const [name, change] of Object.entries(faults)) await assert.rejects(check(change), { name: 'AssertionError' }, name)
  console.log('Packaged resource pair orchestration verified with ' + Object.keys(faults).length + ' invalid receipts rejected.')
}

async function verifyCleanup() {
  for (const fault of ['none', 'owner', 'directory', 'unconfirmed', 'stale']) {
    const attempts = []
    const launches = [501, 502].map(pid => ({ launch: { originalPid: pid, exitConfirmed: true },
      releasedGroup: fault === 'stale' ? undefined : pid }))
    const record = { failures: ['original failure'], observations: [], launches }
    const host = { pid: 42, exitCode: null, signalCode: null }
    const scope = { directory: 'runtime', cleanup: async () => {
      attempts.push('native')
      if (fault === 'owner') throw Error('native fault')
      return { exitConfirmed: true }
    } }
    await releasePackagedPair({ directory: 'profile', host, scope }, record, {
      stop: async (pid, path) => {
        assert.equal(pid, path === '' ? host.pid : undefined)
        attempts.push(pid ? 'host' : 'workers')
        if (pid && fault === 'owner') throw Error('host fault')
      },
      list: async (pid, root) => {
        assert.equal(pid, root === '' ? host.pid : undefined)
        return fault === 'unconfirmed' && root === 'profile' ? [99] : []
      },
      remove: async root => {
        attempts.push(root)
        if (root === 'runtime' && fault === 'directory') throw Error('directory fault')
      }
    })
    assert.equal(record.failures[0], 'original failure')
    assert.deepEqual(attempts, ['host', 'native', 'workers',
      ...(['owner', 'unconfirmed', 'stale'].includes(fault) ? [] : ['runtime', 'profile'])])
    if (fault === 'stale') assert.deepEqual(record.failures.slice(1), ['Unconfirmed Desktop group exit 501', 'Unconfirmed Desktop group exit 502'])
    if (fault === 'owner') {
      assert.match(record.failures[1], /host fault/)
      assert.match(record.failures[2], /native fault/)
    }
    assert.deepEqual(record.retained, fault === 'none' ? undefined : fault === 'directory' ? ['runtime'] : ['runtime', 'profile'])
  }
}
