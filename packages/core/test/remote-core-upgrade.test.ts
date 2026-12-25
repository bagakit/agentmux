import { PROTOCOL_VERSION } from '@ctxmux/sdk'
import { fixturePath } from './helpers/fixture-values.js'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ctxmuxOwnerReceiptPath } from '../src/runtime-paths.js'
import { CTXMUX_VERSION } from '../src/ctxmux-run-adapter.js'
import { RemoteCoreUpgradeManager, remoteCoreUpgradeTargetDigest, type RemoteCoreUpgradeHost } from '../src/remote-core-upgrade.js'
import { INSPECT_CORE_OWNER, READ_CORE_MAINTENANCE, READ_UPGRADE_AUTHORITY, OWNER_GONE, STAGE_CORE, START_CORE, SELECT_CORE_RELEASE, REPLACE_NATIVE } from '../src/remote-core-upgrade-programs.js'
import { parseRemoteCoreUpgradeCheck } from '../src/remote-core-upgrade-codec.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import type { AgentMuxAgentSession } from '../src/types.js'

const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true }))) })
const digest = 'a'.repeat(64), nativeDigest = 'b'.repeat(64)
const originalAuthority = { runtimeId: 'runtime', signer: '1'.repeat(64), creation: '2'.repeat(64), messages: '3'.repeat(64), devices: '4'.repeat(64), relay: '5'.repeat(64) }
const host: RemoteCoreUpgradeHost = { kind: 'ssh', id: 'original', label: 'Original', hostname: 'host.invalid', runtimeId: 'runtime', remoteCommand: fixturePath('original/bin/core-public'), remoteSocketPath: fixturePath("scope/runtime/control.sock") }
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'core-upgrade-')); directories.push(root)
  const archivePath = join(root, 'archive.tar.gz'); await writeFile(archivePath, 'offline-candidate')
  const effects: string[] = []
  const authority = vi.fn((): unknown => originalAuthority)
  const native = { instanceId: 'native-original', processId: 202, buildIdentity: `ctxmuxd/${CTXMUX_VERSION}`, protocolVersion: PROTOCOL_VERSION }
  let owner = { runtimeId: 'runtime', ownerInstanceId: 'original', protocolVersion: 2 as const, processId: 101, ctxmux: native, availability: 'connected' as const }
  let launch = { node: fixturePath("original/bin/node"), cli: fixturePath("original/core/dist/headless-runtime-cli.js"), cwd: fixturePath("original/work"), processId: 101, startTicks: '1234',
    env: { HOME: fixturePath("scope/home"), PATH: fixturePath("original/bin:/usr/bin"), AGENTMUX_STATE_DIRECTORY: fixturePath("scope/state"), AGENTMUX_RUNTIME_DIRECTORY: fixturePath("scope/runtime"), AGENTMUX_AGENT_SESSION_STORE: fixturePath("scope/state/sessions.json") },
    stateDirectory: fixturePath("scope/state"), runtimeDirectory: fixturePath("scope/runtime"), storePath: fixturePath("scope/state/sessions.json"), nativeSha256: nativeDigest, nativeProcessId: 202, nativeStartTicks: '4321',
    nativeArtifactDirectory: fixturePath('original/core/vendor/ctxmux/linux-x64'), nativeManifestSha256: 'e'.repeat(64), nativeInstanceId: native.instanceId,
    nativeRuntimeId: 'native-runtime', nativeBuildId: native.buildIdentity, platform: 'linux-x64', deploymentDigest: 'd'.repeat(64), version: '0.1.0', sourceCommit: 'old-source' }
  const sessions = [{ agentSessionId: 'original-session', run: { runId: 'original-run' } }] as AgentMuxAgentSession[]
  let receiptStatus = 'matching', physicalDrift = false
  const physical = () => { const { nativeInstanceId, nativeRuntimeId, nativeBuildId, ...value } = launch; return value }
  let shutdownUnknown = false, startUnknown = false, selectUnknown = false, changedWhileStaging = false, changedTerminal = false, naturalExit = false, savedRunMissing = false
  let replacementOutcome: 'replaced' | 'lost' | 'copy-failed' | 'no-copy' | 'refused' = 'replaced', replacementSpace: 'enough' | 'short' | 'unconfirmed' = 'enough', replaced = false, extraRunning = false
  // What the replaced Native reports, so verification can be shown wrong in each way.
  let afterReplacement: 'kept' | 'new-runtime' | 'still-running' | 'history-lost' = 'kept'
  let stageCommand = fixturePath("scope/state/core-releases/") + digest + '/launcher/amux'
  // Every Run of the serving Native, as its own SDK reports it.
  const inventory = () => replaced
    // After a cold replacement the new Native reports the retained history, ended.
    ? [...(savedRunMissing ? [] : [{ runId: 'original-run', pid: afterReplacement === 'still-running' ? 404 : null, state: afterReplacement === 'still-running' ? 'running' : 'interrupted',
        outputBytes: afterReplacement === 'history-lost' ? 40 : 100, durableOutputBytes: afterReplacement === 'history-lost' ? 40 : 100, inputBytes: null }]),
      { runId: 'ordinary-terminal', pid: null, state: 'interrupted', outputBytes: 50, durableOutputBytes: 50, inputBytes: null }]
    : [...(savedRunMissing ? [] : [{ runId: 'original-run', pid: 404, state: 'running', outputBytes: owner.processId === 101 ? 100 : 120, durableOutputBytes: 100, inputBytes: 3 }]),
      { runId: 'ordinary-terminal', pid: owner.processId !== 101 && naturalExit ? null : owner.processId !== 101 && changedTerminal ? 506 : 505,
        state: owner.processId !== 101 && naturalExit ? 'exited' : 'running', outputBytes: 50, durableOutputBytes: 50, inputBytes: owner.processId !== 101 && naturalExit ? null : 6 },
      ...(extraRunning ? [{ runId: 'started-after-review', pid: 707, state: 'running', outputBytes: 0, durableOutputBytes: 0, inputBytes: 0 }] : [])]
  let stagePause: Promise<void> | undefined, resumeStage: (() => void) | undefined
  const compatibility = { daemonInstanceId: native.instanceId, runtimeId: launch.nativeRuntimeId, protocolGeneration: PROTOCOL_VERSION,
    runtimeIdPersistence: 'state_dir', buildId: native.buildIdentity, platform: 'linux', arch: 'x86_64',
    capabilities: { 'native.start': 1, 'native.recoverable_input': 1, 'native.recoverable_stop': 1, 'services.persistent_state': 1, 'services.planned_exec_upgrade_continuity': 1 } }
  const maintenance = vi.fn(async params => {
    expect(params.runtimeId).toBe('runtime'); expect(params.socket).toBe(host.remoteSocketPath)
    const projectedOwner = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId, processId: owner.processId, protocolVersion: owner.protocolVersion, ctxmux: native }
    if (params.shutdown) {
      expect(params.shutdown).toMatchObject({ ownerInstanceId: owner.ownerInstanceId, processId: owner.processId, sourceDigest: launch.deploymentDigest })
      effects.push('stop-original-core'); if (shutdownUnknown) throw new Error('shutdown response lost')
      return { owner: projectedOwner, accepted: true }
    }
    return { owner: projectedOwner, bootstrap: { storePath: launch.storePath, hostProcessId: owner.processId, sessions },
      nativeRuns: inventory(), nativeRuntime: { ...compatibility, protocolGeneration: native.protocolVersion } }
  })
  const run = vi.fn(async (_command, args, options) => {
    const p = JSON.parse(options.input)
    let output: unknown
    if (args[1] === INSPECT_CORE_OWNER) {
      expect(p.socket).toBe(host.remoteSocketPath); expect(p.runtimeId).toBe('runtime'); if (p.pid) expect(p.pid).toBe(owner.processId)
      if (p.receipt) {
        expect(maintenance).toHaveBeenCalled()
        expect(p.receipt.identity).toEqual({ ...compatibility, protocolGeneration: native.protocolVersion })
        expect(p.receipt.path).toBe(ctxmuxOwnerReceiptPath(join(launch.runtimeDirectory, 'ctxmux.sock'), compatibility, launch.nativeManifestSha256))
      }
      output = { ...physical(), ...(p.receipt ? { nativeStartTicks: physicalDrift ? 'changed' : launch.nativeStartTicks, ownerReceipt: { status: receiptStatus, path: p.receipt.path } } : {}) }
    }
    else if (args[1] === READ_CORE_MAINTENANCE) { expect(_command).toBe(launch.node); expect(p.launch).toEqual(p.shutdown ? launch : physical()); output = await maintenance(p) }
    else if (args[1] === READ_UPGRADE_AUTHORITY) {
      expect(_command).toBe(launch.node)
      expect(p).toEqual({ stateDirectory: launch.stateDirectory, storePath: launch.storePath, env: launch.env, digest })
      output = authority()
    }
    else if (args[1] === OWNER_GONE) output = { gone: true }
    else if (args[1] === STAGE_CORE) {
      effects.push('stage-offline-candidate'); expect(p.stateDirectory).toBe(fixturePath("scope/state")); expect(p.node).toBe(fixturePath("original/bin/node"))
      await stagePause
      if (changedWhileStaging) owner = { ...owner, ownerInstanceId: 'replacement' }
      output = { releaseDirectory: fixturePath("scope/state/core-releases/") + digest, remoteCommand: stageCommand, digest }
    } else if (args[1] === START_CORE) {
      expect(p.env).toEqual(launch.env); expect(p.cwd).toBe(fixturePath("original/work"))
      if (p.releaseDirectory === fixturePath('original/core')) {
        // The original release starts again with its own deployment.
        effects.push('restart-original-core'); owner = { ...owner, ownerInstanceId: 'restored', processId: 404 }
        launch = { ...launch, processId: owner.processId, startTicks: '6666' }
        output = { processId: owner.processId }
        return { stdout: JSON.stringify(output), stderr: '', exitCode: 0 }
      }
      effects.push('start-new-core')
      owner = { ...owner, ownerInstanceId: 'updated', processId: 303 }
      launch = { ...launch, cli: fixturePath("scope/state/core-releases/") + digest + '/dist/headless-runtime-cli.js', processId: owner.processId, startTicks: '5555', deploymentDigest: digest }
      if (startUnknown) throw new Error('start response lost')
      output = { processId: owner.processId }
    } else if (args[1] === REPLACE_NATIVE) {
      expect(p.pid).toBe(launch.nativeProcessId); expect(p.startTicks).toBe(launch.nativeStartTicks); expect(p.nativeStateDirectory).toBe(fixturePath('scope/state/ctxmux'))
      if (!p.stop) { if (replacementSpace === 'short') throw new Error('Keeping a copy of the Native state needs more free space.'); output = replacementSpace === 'unconfirmed' ? {} : { ready: true } }
      else {
        effects.push('replace-native')
        if (replacementOutcome === 'lost') throw new Error('replace response lost')
        if (replacementOutcome === 'copy-failed') output = { outcome: 'copy-failed', detail: 'The Native state copy differs from state.sqlite3' }
        else if (replacementOutcome === 'refused') output = { outcome: 'refused', detail: 'Keeping a copy of the Native state needs more free space.' }
        else if (replacementOutcome === 'no-copy') output = { outcome: 'replaced', stateCopy: fixturePath('elsewhere'), survivingProcessIds: [] }
        else {
          // The replaced Native keeps the durable Runtime; its running Runs end without an owner.
          native.instanceId = 'native-replacement'; native.protocolVersion = PROTOCOL_VERSION; compatibility.daemonInstanceId = 'native-replacement'
          if (afterReplacement === 'new-runtime') compatibility.runtimeId = 'another-native-runtime'
          launch = { ...launch, nativeProcessId: 909, nativeStartTicks: '9090', nativeInstanceId: 'native-replacement' }
          replaced = true
          output = { outcome: 'replaced', stateCopy: p.copyDirectory, survivingProcessIds: [] }
        }
      }
    } else if (args[1] === SELECT_CORE_RELEASE) {
      effects.push('select-current-release'); expect(_command).toBe(fixturePath("original/bin/node")); expect(p.stateDirectory).toBe(fixturePath("scope/state")); expect(p.digest).toBe(digest)
      if (selectUnknown) throw new Error('select response lost')
      output = { current: digest }
    } else throw new Error('Unexpected program')
    return { stdout: JSON.stringify(output), stderr: '', exitCode: 0 }
  })
  const options = { stateDirectory: root, artifact: async () => ({ digest, sourceCommit: 'source', version: '0.1.0', ownerProtocolVersion: 2, requiredNativeProtocolVersion: PROTOCOL_VERSION, nativeBuild: 'native-source', nativeDigest, archivePath,
    archiveDigest: createHash('sha256').update(await readFile(archivePath)).digest('hex'), files: [] }),
    executionHost: () => ({ id: 'original', kind: 'ssh' as const, label: 'Original', run, dispose: async () => {} }) }
  const manager = new RemoteCoreUpgradeManager(options)
  return { root, manager, options, effects, native, run, maintenance, sessions, compatibility, authority,
    setReceiptStatus: (status: string) => { receiptStatus = status }, setPhysicalDrift: () => { physicalDrift = true },
    setOwnerProtocol: (version: number) => { owner = { ...owner, protocolVersion: version as 2 } },
    setCurrentDigest: (value: string) => { launch = { ...launch, deploymentDigest: value } },
    setStore: (storePath: string) => { launch = { ...launch, storePath } },
    setStageCommand: (command: string) => { stageCommand = command },
    setShutdownUnknown: () => { shutdownUnknown = true }, setStartUnknown: () => { startUnknown = true }, setSelectUnknown: (value = true) => { selectUnknown = value }, setChangedWhileStaging: () => { changedWhileStaging = true },
    setChangedTerminal: () => { changedTerminal = true }, setNaturalExit: () => { naturalExit = true },
    setSavedRunMissing: () => { savedRunMissing = true },
    setReplacementOutcome: (value: 'replaced' | 'lost' | 'copy-failed' | 'no-copy' | 'refused') => { replacementOutcome = value },
    setAfterReplacement: (value: 'new-runtime' | 'still-running' | 'history-lost') => { afterReplacement = value },
    setReplacementSpaceShort: () => { replacementSpace = 'short' }, setReplacementSpace: (value: 'enough' | 'short' | 'unconfirmed') => { replacementSpace = value },
    setExtraRunning: () => { extraRunning = true },
    pauseStage: () => { stagePause = new Promise(resolve => { resumeStage = resolve }) }, resumeStage: () => resumeStage?.() }
}

it('performs one fenced Core update and preserves the original namespace, Session and Native owner', async () => {
  const f = await fixture(), check = await f.manager.check(host)
  expect(check.eligible).toBe(true); expect(check.expected).toBeDefined(); expect(f.effects).toEqual([])
  const receipt = await f.manager.upgrade(host, check.expected!, 'once')
  expect(receipt.status).toBe('completed'); expect(receipt.operationId).toBe('once')
  expect(receipt.remoteCommand).toBe(fixturePath("scope/state/core-releases/") + digest + '/launcher/amux')
  expect(receipt.input).toEqual(host)
  expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'start-new-core', 'select-current-release'])
  const archive = Buffer.from('offline-candidate')
  const staged = f.run.mock.calls.filter(([, args]) => args[1] === STAGE_CORE).map(([, , options]) => JSON.parse(options.input))
  expect(staged).toEqual([expect.objectContaining({ digest, archive: archive.toString('base64'),
    archiveDigest: createHash('sha256').update(archive).digest('hex') })])
  const again = await f.manager.upgrade(host, check.expected!, 'once')
  expect(again).toEqual(receipt); expect(f.effects).toHaveLength(4)
  expect((await f.manager.inspect({ ...host, remoteCommand: receipt.remoteCommand! }, 'once'))?.status).toBe('completed')
})

describe('SSH upgrade authority', () => {
  it('saves the pre-upgrade authority before shutdown and reads it again only on the replacement', async () => {
    const f = await fixture(), check = await f.manager.check(host)
    const read = f.maintenance.getMockImplementation()!
    f.maintenance.mockImplementation(async (...args) => {
      if (args[0].shutdown) {
        const operation = JSON.parse(await readFile(join(f.root, 'operations', 'ordered.json'), 'utf8'))
        expect(operation.authority).toEqual(originalAuthority)
        expect(f.authority).toHaveBeenCalledTimes(1)
      }
      return read(...args)
    })
    const observations: string[][] = []
    f.authority.mockImplementation(() => { observations.push([...f.effects]); return originalAuthority })
    expect(await f.manager.upgrade(host, check.expected!, 'ordered')).toMatchObject({ status: 'completed' })
    expect(observations).toEqual([['stage-offline-candidate'], ['stage-offline-candidate', 'stop-original-core', 'start-new-core']])
  })

  it.each([
    { ...originalAuthority, runtimeId: null },
    { ...originalAuthority, runtimeId: 'another' },
    { ...originalAuthority, creation: 'malformed' },
    { ...originalAuthority, extra: 'unexpected' }
  ])('refuses an unconfirmed authority before stopping the original owner (%#)', async observation => {
    const f = await fixture(), check = await f.manager.check(host)
    f.authority.mockReturnValue(observation)
    const receipt = await f.manager.upgrade(host, check.expected!, 'preflight')
    expect(receipt).toMatchObject({ status: 'failed', stage: 'staged' })
    expect(f.effects).toEqual(['stage-offline-candidate'])
    expect(JSON.parse(await readFile(join(f.root, 'operations', 'preflight.json'), 'utf8'))).not.toHaveProperty('authority')
  })

  it.each(['signer', 'creation', 'messages', 'devices', 'relay'])('withholds selection while %s differs, even after reconnect', async field => {
    const f = await fixture(), check = await f.manager.check(host)
    f.authority.mockReturnValueOnce(originalAuthority).mockReturnValue({ ...originalAuthority, [field]: 'f'.repeat(64) })
    const receipt = await f.manager.upgrade(host, check.expected!, 'preserve')
    expect(receipt).toMatchObject({ status: 'unknown', stage: 'verifying' })
    expect(receipt).not.toHaveProperty('authority')
    expect(receipt.detail).toContain(field)
    const reader = new RemoteCoreUpgradeManager(f.options)
    expect(await reader.inspect(host, 'preserve')).toMatchObject({ status: 'unknown' })
    expect(f.authority).toHaveBeenCalledTimes(3)
    expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'start-new-core'])
    f.authority.mockReturnValue(originalAuthority)
    expect(await reader.inspect(host, 'preserve')).toMatchObject({ status: 'completed' })
    expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'start-new-core', 'select-current-release'])
  })

  it.each(['missing-baseline', 'different-store'])('never invents a pre-stop observation after a lost start reply (%s)', async shape => {
    const f = await fixture(), check = await f.manager.check(host)
    f.setStartUnknown()
    expect(await f.manager.upgrade(host, check.expected!, 'disconnect')).toMatchObject({ status: 'unknown' })
    const path = join(f.root, 'operations', 'disconnect.json'), record = JSON.parse(await readFile(path, 'utf8'))
    expect(record.authority).toEqual(originalAuthority)
    if (shape === 'missing-baseline') {
      delete record.authority
      await writeFile(path, JSON.stringify(record))
    } else f.setStore(fixturePath('scope/state/another-store.json'))
    expect(await new RemoteCoreUpgradeManager(f.options).inspect(host, 'disconnect')).toMatchObject({ status: 'unknown' })
    expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'start-new-core'])
  })
})

it.each(['native-pending', 'wrong-store'])('refuses only this unqualified remote update (%s) without stopping its owner or Runs', async shape => {
  const f = await fixture(), read = f.maintenance.getMockImplementation()!
  f.maintenance.mockImplementation(async (...args) => {
    const value = await read(...args)
    return shape === 'native-pending' ? { ...value, owner: { ...value.owner, ctxmux: null } }
      : { ...value, bootstrap: { ...value.bootstrap, storePath: fixturePath('another/store.json') } }
  })
  const check = await f.manager.check(host)
  expect(check).toMatchObject({ eligible: false, reason: 'unverified' })
  expect(check.expected).toBeUndefined()
  expect(f.effects).toEqual([])
  expect(f.maintenance).toHaveBeenCalledTimes(1)
  expect(f.run.mock.calls.every(([, args]) => args[1] === INSPECT_CORE_OWNER || args[1] === READ_CORE_MAINTENANCE)).toBe(true)
  expect(f.sessions).toMatchObject([{ agentSessionId: 'original-session', run: { runId: 'original-run' } }])
})

it('rejects a staging command outside the exact new launcher before stopping the owner', async () => {
  const f = await fixture(), check = await f.manager.check(host)
  f.setStageCommand(fixturePath("scope/state/core-releases/") + digest + '/bin/agentmux-public')
  const receipt = await f.manager.upgrade(host, check.expected!, 'wrong-launcher')
  expect(receipt).toMatchObject({ status: 'failed', stage: 'preparing' })
  expect(receipt.detail).toContain('staging receipt belongs to another artifact')
  expect(f.effects).toEqual(['stage-offline-candidate'])
})

it('inspects an old retained launcher path without migrating its receipt or repeating lifecycle', async () => {
  const f = await fixture(), check = await f.manager.check(host)
  await f.manager.upgrade(host, check.expected!, 'legacy-receipt')
  const path = join(f.root, 'operations', 'legacy-receipt.json')
  const retained = JSON.parse(await readFile(path, 'utf8'))
  const legacyCommand = fixturePath("scope/state/core-releases/") + digest + '/bin/agentmux-public'
  retained.receipt.remoteCommand = legacyCommand
  retained.receipt.status = 'unknown'
  await writeFile(path, JSON.stringify(retained))
  f.maintenance.mockClear()
  const restarted = new RemoteCoreUpgradeManager(f.options)
  const observed = await restarted.inspect(host, 'legacy-receipt')
  expect(observed).toMatchObject({ status: 'completed', remoteCommand: legacyCommand, input: host })
  expect(f.maintenance.mock.calls.length).toBeGreaterThan(0)
  expect(f.maintenance.mock.calls.every(([params]) => params.socket === host.remoteSocketPath)).toBe(true)
  // The original completion and its reconciliation each name the same confirmed release; nothing restarts.
  expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'start-new-core', 'select-current-release', 'select-current-release'])
  expect(JSON.parse(await readFile(path, 'utf8')).receipt.remoteCommand).toBe(legacyCommand)
})

it('allows an explicit check after local artifact assembly failed and retains the successful candidate', async () => {
  const f = await fixture()
  const assemble = vi.fn(f.options.artifact).mockRejectedValueOnce(new Error('temporary local assembly failure'))
  const manager = new RemoteCoreUpgradeManager({ ...f.options, artifact: assemble })
  expect(await manager.check(host)).toMatchObject({ candidate: null, candidateUnavailable: { code: 'CORE_ARTIFACT_UNAVAILABLE', detail: 'temporary local assembly failure' },
    current: { state: 'available', version: '0.1.0' }, eligible: false, reason: 'unverified' })
  expect(f.effects).toEqual([]); expect(f.maintenance).toHaveBeenCalledOnce()
  expect((await manager.check(host)).eligible).toBe(true)
  expect((await manager.check(host)).eligible).toBe(true)
  expect(assemble).toHaveBeenCalledTimes(2); expect(f.effects).toEqual([])
})

it('qualifies the exact observed Native process when the normal owner DTO has no Native PID', async () => {
  const f = await fixture()
  f.native.processId = null as unknown as number
  const check = await f.manager.check(host)
  expect(check.eligible).toBe(true); expect(check.expected?.nativeProcessId).toBe(202)
  expect(check.expected?.nativeStartTicks).toBe('4321'); expect(f.effects).toEqual([])
})

it('refuses Native mismatch and stale owner without stopping any Core or Run', async () => {
  // A newer Native than the candidate needs has no forward replacement.
  const f = await fixture(); f.native.protocolVersion = PROTOCOL_VERSION + 1
  const unavailable = await f.manager.check(host)
  expect(unavailable.eligible).toBe(false); expect(unavailable.expected).toBeUndefined(); expect(unavailable.reason).toBe('runtime-update-required'); expect(f.effects).toEqual([])
  f.native.protocolVersion = PROTOCOL_VERSION
  const differentNative = new RemoteCoreUpgradeManager({ ...f.options, artifact: async () => ({ ...await f.options.artifact(), nativeDigest: 'c'.repeat(64) }) })
  expect(await differentNative.check(host)).toMatchObject({ eligible: true, reason: 'ready' })
  expect(f.effects).toEqual([])
  const check = await f.manager.check(host); f.setChangedWhileStaging()
  const receipt = await f.manager.upgrade(host, check.expected!, 'stale')
  expect(receipt.status).toBe('failed'); expect(f.effects).toEqual(['stage-offline-candidate'])
})

it.each(['runtimeIdPersistence', 'buildId', 'platform', 'arch', 'capabilities'] as const)('uses the current single Native contract for %s rather than candidate binary equality', async key => {
  const f = await fixture()
  if (key === 'capabilities') f.compatibility.capabilities['native.recoverable_input'] = 2
  else f.compatibility[key] = 'unqualified'
  expect(await f.manager.check(host)).toMatchObject({ eligible: false })
  expect(f.effects).toEqual([])
})

it('preserves the original saved Session binding when its exact Native Run is physically absent', async () => {
  const f = await fixture(); f.setSavedRunMissing()
  const check = await f.manager.check(host)
  expect(check.eligible, check.detail).toBe(true)
  const receipt = await f.manager.upgrade(host, check.expected!, 'missing-saved-run')
  expect(receipt.status, receipt.detail).toBe('completed')
  const retained = JSON.parse(await readFile(join(f.root, 'operations', 'missing-saved-run.json'), 'utf8'))
  expect(retained.observed.bootstrap.sessions).toEqual([{ agentSessionId: 'original-session', run: { runId: 'original-run' } }])
  expect(retained.observed.nativeRuns).toMatchObject([{ runId: 'ordinary-terminal', pid: 505, state: 'running' }])
  expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'start-new-core', 'select-current-release'])
})

it('retains an unknown shutdown, reads it after owner restart and rejects any automatic replay', async () => {
  const f = await fixture(), check = await f.manager.check(host); f.setShutdownUnknown()
  const receipt = await f.manager.upgrade(host, check.expected!, 'unknown-stop')
  expect(receipt.status).toBe('unknown'); expect(receipt.stage).toBe('stopping')
  const restarted = new RemoteCoreUpgradeManager(f.options)
  expect((await restarted.check(host)).latestOperation?.operationId).toBe('unknown-stop')
  expect((await restarted.check(host)).eligible).toBe(false)
  await restarted.upgrade(host, check.expected!, 'unknown-stop')
  await expect(restarted.upgrade(host, check.expected!, 'new-operation')).rejects.toThrow('unconfirmed')
  expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core'])
})

it('reconciles a lost start response by reading the original deployed owner without starting it twice', async () => {
  const f = await fixture(), check = await f.manager.check(host); f.setStartUnknown()
  expect((await f.manager.upgrade(host, check.expected!, 'lost-start')).status).toBe('unknown')
  const restarted = new RemoteCoreUpgradeManager(f.options), inspected = await restarted.inspect(host, 'lost-start')
  expect(inspected?.status).toBe('completed'); expect(f.effects.filter(effect => effect === 'start-new-core')).toHaveLength(1)
})

it('binds the admission to its exact route while allowing a display-name edit', async () => {
  const f = await fixture(), check = await f.manager.check(host)
  expect(remoteCoreUpgradeTargetDigest({ ...host, label: 'Renamed' })).toBe(check.expected!.targetDigest)
  await expect(f.manager.upgrade({ ...host, hostname: 'another.invalid' }, check.expected!, 'wrong')).rejects.toThrow('changed')
  expect(f.effects).toEqual([])
})

it('two manager instances share one original admission and do not overwrite a running ledger', async () => {
  const f = await fixture(), check = await f.manager.check(host); f.pauseStage()
  const first = f.manager.upgrade(host, check.expected!, 'shared-admission')
  await vi.waitFor(() => expect(f.effects).toEqual(['stage-offline-candidate']))
  const other = new RemoteCoreUpgradeManager(f.options)
  expect((await other.inspect(host, 'shared-admission'))?.status).toBe('running')
  expect((await other.upgrade(host, check.expected!, 'shared-admission')).status).toBe('running')
  await expect(other.upgrade(host, check.expected!, 'second-operation')).rejects.toThrow('unconfirmed')
  expect((await f.manager.inspect(host, 'shared-admission'))?.status).toBe('running')
  f.resumeStage(); expect((await first).status).toBe('completed')
  expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'start-new-core', 'select-current-release'])
})

it('an unconfirmed operation remains discoverable even beside a newer closed observation', async () => {
  const f = await fixture(), check = await f.manager.check(host); f.setShutdownUnknown()
  const unknown = await f.manager.upgrade(host, check.expected!, 'unconfirmed')
  await writeFile(join(f.root, 'operations', 'closed.json'), JSON.stringify({ receipt: { ...unknown, operationId: 'closed', status: 'failed', updatedAt: unknown.updatedAt + 1000 } }))
  const other = new RemoteCoreUpgradeManager(f.options), next = await other.check(host)
  expect(next.latestOperation?.operationId).toBe('unconfirmed'); expect(next.eligible).toBe(false)
  await expect(other.upgrade(host, check.expected!, 'new-admission')).rejects.toThrow('unconfirmed')
  expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core'])
})

it('checks ordinary terminal process continuity while allowing a terminal to exit naturally', async () => {
  const changed = await fixture(), pinned = await changed.manager.check(host); changed.setChangedTerminal()
  expect((await changed.manager.upgrade(host, pinned.expected!, 'lost-terminal')).status).toBe('unknown')
  const exited = await fixture(), eligible = await exited.manager.check(host); exited.setNaturalExit()
  expect((await exited.manager.upgrade(host, eligible.expected!, 'natural-exit')).status).toBe('completed')
})

it('a stale inspector cannot roll a completed operation back to unknown', async () => {
  const f = await fixture(), check = await f.manager.check(host); f.pauseStage()
  const first = f.manager.upgrade(host, check.expected!, 'final-race')
  await vi.waitFor(() => expect(f.effects).toEqual(['stage-offline-candidate']))
  const other = new RemoteCoreUpgradeManager(f.options)
  type Reader = { read(id: string): Promise<unknown> }
  const reader = other as unknown as Reader, original = reader.read.bind(other)
  let readSnapshot!: () => void, continueInspect!: () => void
  const read = new Promise<void>(resolve => { readSnapshot = resolve }), resume = new Promise<void>(resolve => { continueInspect = resolve })
  vi.spyOn(reader, 'read').mockImplementationOnce(async id => { const value = await original(id); readSnapshot(); await resume; return value })
  const inspecting = other.inspect(host, 'final-race')
  await read; f.resumeStage(); expect((await first).status).toBe('completed'); continueInspect()
  expect((await inspecting)?.status).toBe('completed')
  expect(JSON.parse(await readFile(join(f.root, 'operations', 'final-race.json'), 'utf8')).receipt.status).toBe('completed')
})

it('a route alias cannot bypass an unconfirmed operation on the same physical Core', async () => {
  const f = await fixture(), check = await f.manager.check(host); f.setShutdownUnknown()
  await f.manager.upgrade(host, check.expected!, 'original-route')
  const alias = { ...host, id: 'second-route', hostname: 'dns-alias.invalid', user: 'another-ssh-account', port: 2222, identityFile: fixturePath("other/identity") }
  const other = new RemoteCoreUpgradeManager(f.options)
  expect((await other.check(alias)).eligible).toBe(false)
  expect((await other.check(alias)).latestOperation).toMatchObject({ operationId: 'original-route', input: { id: host.id } })
  expect((await other.check(alias)).detail).toContain('original-route')
  await expect(other.upgrade(alias, { ...check.expected!, targetDigest: remoteCoreUpgradeTargetDigest(alias) }, 'alias-admission')).rejects.toThrow('original-route')
  expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core'])
})

it.each(['missing', 'mismatch', 'unreadable'])('keeps qualified remote maintenance usable with %s product provenance', async status => {
  const f = await fixture(); f.setReceiptStatus(status)
  const check = await f.manager.check(host)
  expect(check.eligible).toBe(true); expect(check.detail).toContain('产品来源回执'); expect(f.effects).toEqual([])
  const receipt = await f.manager.upgrade(host, check.expected!, 'provenance-' + status)
  expect(receipt.status).toBe('completed')
  expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'start-new-core', 'select-current-release'])
})
it('refuses the exact remote maintenance when current process changes after public identity without touching Runs', async () => {
  const f = await fixture(); f.setPhysicalDrift()
  const check = await f.manager.check(host)
  expect(check.eligible).toBe(false); expect(check.detail).toContain('process or software changed'); expect(f.effects).toEqual([])
})

it('observes current version and separate owner/Native protocols despite incompatibility and an uncertain old operation', async () => {
  const f = await fixture(); f.setOwnerProtocol(1); f.native.protocolVersion = 21; f.compatibility.runtimeIdPersistence = 'process'
  const incompatible = await f.manager.check(host)
  expect(incompatible).toMatchObject({ eligible: false, reason: 'runtime-update-required',
    current: { state: 'available', version: '0.1.0', sourceCommit: 'old-source', deploymentDigest: 'd'.repeat(64), ownerProtocolVersion: 1, native: { protocolVersion: 21 } },
    candidate: { version: '0.1.0', sourceCommit: 'source', digest, ownerProtocolVersion: 2, requiredNativeProtocolVersion: PROTOCOL_VERSION } })
  expect(f.effects).toEqual([])
  f.native.protocolVersion = PROTOCOL_VERSION; f.compatibility.runtimeIdPersistence = 'state_dir'
  const ready = await f.manager.check(host); f.setShutdownUnknown()
  const original = await f.manager.upgrade(host, ready.expected!, 'old-uncertain')
  const reading = await f.manager.check(host)
  expect(reading.current).toMatchObject({ state: 'available', version: '0.1.0', ownerProtocolVersion: 1 })
  expect(reading.latestOperation).toMatchObject({ operationId: original.operationId, status: 'unknown', candidate: { digest, ownerProtocolVersion: 2 } })
  expect(reading.eligible).toBe(false)
  expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core'])
})

it('reports an identical content deployment as up-to-date and refuses mixed-owner check admissions', async () => {
  const f = await fixture(), ready = await f.manager.check(host)
  expect(parseRemoteCoreUpgradeCheck(ready)).toMatchObject({ eligible: true })
  for (const expected of [{ ...ready.expected!, ownerInstanceId: 'another-core' }, { ...ready.expected!, nativeInstanceId: 'another-native' }, { ...ready.expected!, runtimeId: 'another-runtime' }]) {
    expect(() => parseRemoteCoreUpgradeCheck({ ...ready, expected })).toThrow()
  }
  expect(() => parseRemoteCoreUpgradeCheck({ ...ready, current: { state: 'unavailable', observedAt: 1, code: 'UNAVAILABLE', detail: 'Unknown' } })).toThrow()
  f.setCurrentDigest(digest)
  expect(await f.manager.check(host)).toMatchObject({ eligible: false, reason: 'up-to-date', current: { state: 'available', deploymentDigest: digest } })
  expect(f.effects).toEqual([])
})

it('public SDK apply and original inspect retain a valid failed receipt when the reviewed candidate changed before admission', async () => {
  const f = await fixture(), checked = await f.manager.check(host)
  const replacement = new RemoteCoreUpgradeManager({ ...f.options, artifact: async () => ({ ...await f.options.artifact(), digest: 'f'.repeat(64) }) })
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'candidate-drift.sock'), coreClients: () => [], execute: async request => {
    if (request.operation === 'settings.hosts.upgrade') return { operation: request.operation, receipt: await replacement.upgrade(host, request.expected, request.requestId) }
    if (request.operation === 'settings.hosts.upgrade-inspect') return { operation: request.operation, receipt: await replacement.inspect(host, request.requestId) }
    throw new Error('Unexpected private operation')
  } })
  await server.start()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  try {
    const result = await rpc.call('settings.hosts.upgrade', { id: host.id, expected: checked.expected!, operationId: 'reviewed-candidate' })
    expect(result.receipt).toMatchObject({ status: 'failed', operationId: 'reviewed-candidate', expected: { candidateDigest: digest } })
    expect(result.receipt?.candidate).toBeUndefined()
    const original = await rpc.call('settings.hosts.upgrade-inspect', { id: host.id, operationId: 'reviewed-candidate' })
    expect(original.receipt).toEqual(result.receipt)
    expect(f.effects).toEqual([])
  } finally { await rpc.dispose(); await server.stop() }
})

it.each(['same', 'different', 'unavailable', 'historical-without-summary'] as const)('original public SDK and compiled CLI reconcile the retained operation independently of %s current candidate', async variant => {
  const f = await fixture(), checked = await f.manager.check(host)
  f.setStartUnknown()
  const original = await f.manager.upgrade(host, checked.expected!, 'original-review')
  expect(original.status).toBe('unknown')
  if (variant === 'historical-without-summary') {
    // Model an original older App's persisted observation, rather than admitting
    // an incompatible Native through today's new-upgrade contract.
    const path = join(f.root, 'operations', original.operationId + '.json')
    const retained = JSON.parse(await readFile(path, 'utf8'))
    delete retained.receipt.candidate
    retained.observed.nativeRuntime.protocolGeneration = 21
    retained.observed.owner.ctxmux.protocolVersion = 21
    await writeFile(path, JSON.stringify(retained))
    f.native.protocolVersion = 21
  }
  const assemble = vi.fn(async () => {
    if (variant === 'unavailable') throw new Error('Current App candidate assembly unavailable')
    return { ...await f.options.artifact(), ...(variant === 'different' ? { digest: 'f'.repeat(64), requiredNativeProtocolVersion: 26, version: '2.0.0' } : {}) }
  })
  const reader = new RemoteCoreUpgradeManager({ ...f.options, artifact: assemble })
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'original-review.sock'), coreClients: () => [], execute: async request => {
    if (request.operation === 'settings.hosts.upgrade-inspect') return { operation: request.operation, receipt: await reader.inspect(host, request.requestId) }
    if (request.operation === 'settings.hosts.upgrade-check') return { operation: request.operation, check: await reader.check(host) }
    throw new Error('Unexpected private review operation')
  } })
  await server.start()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  try {
    const inspected = await rpc.call('settings.hosts.upgrade-inspect', { id: host.id, operationId: original.operationId })
    expect(inspected.receipt).toMatchObject({ operationId: original.operationId, status: 'completed', expected: original.expected })
    expect(assemble).not.toHaveBeenCalled()
    expect(inspected.receipt?.candidate).toEqual(variant === 'historical-without-summary' ? undefined : original.candidate)
    const env = objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path })
    const checkedCli = await runCompiledObjectCli(['settings', 'hosts', 'upgrade-check', host.id], env)
    expect(checkedCli.code, checkedCli.stderr).toBe(0)
    const check = JSON.parse(checkedCli.stdout).result.check
    expect(check.current).toMatchObject({ state: 'available', runtimeId: 'runtime' })
    expect(check.latestOperation).toMatchObject({ operationId: original.operationId, status: 'completed', expected: original.expected })
    if (variant === 'unavailable') expect(check).toMatchObject({ candidate: null, candidateUnavailable: { code: 'CORE_ARTIFACT_UNAVAILABLE' }, eligible: false, reason: 'unverified' })
    if (variant === 'different') expect(check.candidate).toMatchObject({ digest: 'f'.repeat(64), requiredNativeProtocolVersion: 26 })
    const cli = await runCompiledObjectCli(['settings', 'hosts', 'upgrade-inspect', host.id, '--operation-id', original.operationId], env)
    expect(cli.code, cli.stderr).toBe(0)
    expect(JSON.parse(cli.stdout).result.receipt).toEqual(inspected.receipt)
    expect(assemble).toHaveBeenCalledOnce()
    expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'start-new-core', 'select-current-release'])
  } finally { await rpc.dispose(); await server.stop() }
}, 15_000)

it.each(['identity', 'native-contract', 'native-capability', 'candidate-contract', 'inventory-regressed', 'missing-inventory', 'run', 'missing-contract'] as const)('retained operation inspection keeps conflicting or insufficient %s evidence unknown without replay', async shape => {
  const f = await fixture(), checked = await f.manager.check(host)
  f.setStartUnknown(); await f.manager.upgrade(host, checked.expected!, 'uncertain-original')
  if (shape === 'identity') f.native.instanceId = 'another-native'
  if (shape === 'native-contract') f.native.protocolVersion = 21
  if (shape === 'native-capability') f.compatibility.capabilities['native.recoverable_input'] = 2
  if (shape === 'run') f.setChangedTerminal()
  if (shape === 'missing-inventory') {
    // A record without the original Native inventory cannot prove Run continuity.
    const path = join(f.root, 'operations', 'uncertain-original.json'), retained = JSON.parse(await readFile(path, 'utf8'))
    delete retained.observed.nativeRuns
    await writeFile(path, JSON.stringify(retained))
  }
  if (shape === 'missing-contract' || shape === 'candidate-contract') {
    const path = join(f.root, 'operations', 'uncertain-original.json'), retained = JSON.parse(await readFile(path, 'utf8'))
    if (shape === 'missing-contract') delete retained.observed.nativeRuntime
    else retained.receipt.candidate.requiredNativeProtocolVersion = 21
    await writeFile(path, JSON.stringify(retained))
  }
  if (shape === 'inventory-regressed') {
    // The same Native reports less retained output than before the stop.
    const read = f.maintenance.getMockImplementation()!
    f.maintenance.mockImplementation(async (...args) => {
      const value = await read(...args)
      return value.nativeRuns ? { ...value, nativeRuns: value.nativeRuns.map((run: { outputBytes: number }) => ({ ...run, outputBytes: 1, durableOutputBytes: 1 })) } : value
    })
  }
  const assemble = vi.fn(async () => { throw new Error('Must not assemble a new candidate to inspect the original') })
  const inspected = await new RemoteCoreUpgradeManager({ ...f.options, artifact: assemble }).inspect(host, 'uncertain-original')
  expect(inspected).toMatchObject({ operationId: 'uncertain-original', status: 'unknown', expected: checked.expected })
  expect(assemble).not.toHaveBeenCalled()
  expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'start-new-core'])
})

it('first public CLI check discovers an unresolved operation and current owner despite a failed local candidate, without inventing an admission', async () => {
  const f = await fixture(), checked = await f.manager.check(host)
  f.setShutdownUnknown(); const original = await f.manager.upgrade(host, checked.expected!, 'discover-original')
  const artifact = vi.fn(async () => { throw new Error('Local candidate cannot be assembled') })
  const reader = new RemoteCoreUpgradeManager({ ...f.options, artifact })
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'first-check.sock'), coreClients: () => [], execute: async request => {
    if (request.operation === 'settings.hosts.upgrade-check') return { operation: request.operation, check: await reader.check(host) }
    if (request.operation === 'settings.hosts.upgrade-inspect') return { operation: request.operation, receipt: await reader.inspect(host, request.requestId) }
    throw new Error('Unexpected private first-check operation')
  } })
  await server.start()
  try {
    const env = objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path })
    const result = await runCompiledObjectCli(['settings', 'hosts', 'upgrade-check', host.id], env)
    expect(result.code, result.stderr).toBe(0)
    const check = JSON.parse(result.stdout).result.check
    expect(check).toMatchObject({ candidate: null, candidateUnavailable: { code: 'CORE_ARTIFACT_UNAVAILABLE', detail: 'Local candidate cannot be assembled' },
      current: { state: 'available', ownerInstanceId: 'original' }, latestOperation: { operationId: original.operationId, status: 'unknown' }, eligible: false, reason: 'unverified' })
    expect(check.expected).toBeUndefined()
    const inspect = await runCompiledObjectCli(['settings', 'hosts', 'upgrade-inspect', host.id, '--operation-id', check.latestOperation.operationId], env)
    expect(inspect.code, inspect.stderr).toBe(0)
    expect(JSON.parse(inspect.stdout).result.receipt).toMatchObject({ operationId: original.operationId, status: 'unknown' })
    expect(artifact).toHaveBeenCalledOnce()
    expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core'])
  } finally { await server.stop() }
})

it('strict public check codec rejects mixed or admission-bearing unavailable candidate facts', async () => {
  const f = await fixture(), ready = await f.manager.check(host)
  const unavailable = { ...ready, candidate: null, candidateUnavailable: { code: 'CORE_ARTIFACT_UNAVAILABLE', detail: 'Unavailable local candidate' }, eligible: false, reason: 'unverified', expected: undefined }
  expect(parseRemoteCoreUpgradeCheck(unavailable)).toMatchObject({ candidate: null, current: { state: 'available' } })
  for (const invalid of [
    { ...unavailable, candidateUnavailable: undefined },
    { ...unavailable, candidateUnavailable: { detail: 'Missing code' } },
    { ...unavailable, eligible: true, reason: 'ready', expected: ready.expected },
    { ...unavailable, reason: 'up-to-date' },
    { ...unavailable, candidate: ready.candidate },
    { ...ready, candidateUnavailable: unavailable.candidateUnavailable }
  ]) expect(() => parseRemoteCoreUpgradeCheck(invalid)).toThrow()
})

it('an empty or unattributable operation record is refused by its own ID without hiding current Core facts or blocking another Host', async () => {
  const f = await fixture(); await f.manager.check(host)
  const { mkdir } = await import('node:fs/promises'); await mkdir(join(f.root, 'operations'), { recursive: true })
  await writeFile(join(f.root, 'operations', 'interrupted.json'), '')
  await writeFile(join(f.root, 'operations', 'partial.json'), '{"receipt":')
  const checked = await f.manager.check(host)
  expect(checked).toMatchObject({ eligible: true, reason: 'ready', current: { state: 'available', ownerInstanceId: 'original' } })
  expect(checked.unreadableOperations).toEqual(['interrupted', 'partial'])
  expect(parseRemoteCoreUpgradeCheck(checked)).toMatchObject({ current: { state: 'available' }, unreadableOperations: ['interrupted', 'partial'] })
  expect(() => parseRemoteCoreUpgradeCheck({ ...checked, unreadableOperations: ['../outside'] })).toThrow('unreadable operation IDs')
  await expect(f.manager.inspect(host, 'interrupted')).rejects.toMatchObject({ code: 'CORE_UPGRADE_OPERATION_UNREADABLE' })
  expect((await f.manager.upgrade(host, checked.expected!, 'after-damage')).status).toBe('completed')
  expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'start-new-core', 'select-current-release'])
})

it('reserves an operation ID atomically, never leaving an empty record or a staging file', async () => {
  const f = await fixture(), check = await f.manager.check(host)
  const fs = await import('node:fs/promises')
  const probe = await fs.open(join(f.root, 'probe'), 'w'), handlePrototype = Object.getPrototypeOf(probe) as { writeFile: () => Promise<void> }; await probe.close()
  const empty = vi.spyOn(handlePrototype, 'writeFile')
  empty.mockRejectedValueOnce(new Error('interrupted before the reservation was written'))
  await expect(f.manager.upgrade(host, check.expected!, 'interrupted-reservation')).rejects.toThrow('interrupted before the reservation')
  empty.mockRestore()
  expect((await fs.readdir(join(f.root, 'operations'))).filter(name => name.startsWith('interrupted-reservation'))).toEqual([])
  expect(await f.manager.inspect(host, 'interrupted-reservation')).toBeNull()
  expect(f.effects).toEqual([])
  expect((await f.manager.check(host))).toMatchObject({ eligible: true, reason: 'ready' })
})

it('public CLI checks an SSH Host that keeps an unused empty Tailcat target, and still rejects an empty one in use', async () => {
  const f = await fixture()
  const residual: RemoteCoreUpgradeHost = { ...host, transport: 'ssh', tailcat: { address: '', keyFile: '' } }
  expect(parseRemoteCoreUpgradeCheck(await f.manager.check(residual)).input).toEqual(residual)
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'tailcat-check.sock'), coreClients: () => [], execute: async request => {
    if (request.operation === 'settings.hosts.upgrade-check') return { operation: request.operation, check: await f.manager.check(residual) }
    throw new Error('Unexpected residual Tailcat operation')
  } })
  await server.start()
  try {
    const result = await runCompiledObjectCli(['settings', 'hosts', 'upgrade-check', host.id], objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path }))
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout).result.check).toMatchObject({ input: { tailcat: { address: '', keyFile: '' } }, eligible: true, reason: 'ready', current: { state: 'available' } })
  } finally { await server.stop() }
  const used = await f.manager.check({ ...residual, transport: 'ssh-tailcat' })
  expect(() => parseRemoteCoreUpgradeCheck(used)).toThrow('Tailcat target is invalid')
})

it('a lost restart-release receipt leaves the confirmed upgrade unknown, and its reconciliation names the release once more', async () => {
  const f = await fixture(), check = await f.manager.check(host)
  f.setSelectUnknown()
  const receipt = await f.manager.upgrade(host, check.expected!, 'select-lost')
  expect(receipt).toMatchObject({ status: 'unknown' })
  expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'start-new-core', 'select-current-release'])
  f.setSelectUnknown(false)
  const inspected = await new RemoteCoreUpgradeManager(f.options).inspect(host, 'select-lost')
  expect(inspected).toMatchObject({ status: 'completed' })
  // Reconciliation only reads, then names the already-confirmed release; it never stops or starts a Core.
  expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'start-new-core', 'select-current-release', 'select-current-release'])
})

it('a failed upgrade never names its release for the next restart', async () => {
  const f = await fixture(), check = await f.manager.check(host)
  f.setStartUnknown()
  const receipt = await f.manager.upgrade(host, check.expected!, 'start-lost')
  expect(receipt.status).toBe('unknown')
  expect(f.effects).not.toContain('select-current-release')
})

it('keeps an upgrade unknown when the new Core no longer reports an original Session binding', async () => {
  const f = await fixture(), check = await f.manager.check(host)
  const read = f.maintenance.getMockImplementation()!
  f.maintenance.mockImplementation(async (...args) => {
    const value = await read(...args)
    // After the restart the updated owner reports no Session for the original Run.
    return value.bootstrap && args[0].launch.processId !== 101 ? { ...value, bootstrap: { ...value.bootstrap, sessions: [] } } : value
  })
  const receipt = await f.manager.upgrade(host, check.expected!, 'binding-lost')
  expect(receipt).toMatchObject({ status: 'unknown', stage: 'verifying' })
  expect(receipt.detail).toContain('Session/Run binding')
  expect(f.effects).not.toContain('select-current-release')
})

describe('reviewed Native replacement', () => {
  async function older() { const f = await fixture(); f.native.protocolVersion = PROTOCOL_VERSION - 3; return f }

  it('requires the original authority after a reviewed Native replacement', async () => {
    const f = await older(), check = await f.manager.check(host)
    f.authority.mockReturnValueOnce(originalAuthority).mockReturnValue({ ...originalAuthority, messages: '9'.repeat(64) })
    expect(await f.manager.upgrade(host, check.expected!, 'replace-guard')).toMatchObject({ status: 'unknown', stage: 'verifying' })
    expect(await new RemoteCoreUpgradeManager(f.options).inspect(host, 'replace-guard')).toMatchObject({ status: 'unknown' })
    expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'replace-native', 'start-new-core'])
  })

  it('reviews what ends, replaces the Native on the same state and keeps the durable Runtime and Sessions', async () => {
    const f = await older(), check = await f.manager.check(host)
    expect(check).toMatchObject({ eligible: true, reason: 'native-replacement',
      nativeReplacement: { ending: [{ runId: 'original-run', agentSessionId: 'original-session' }, { runId: 'ordinary-terminal', agentSessionId: null }] },
      expected: { nativeReplacement: { endingRunIds: ['original-run', 'ordinary-terminal'] } } })
    expect(parseRemoteCoreUpgradeCheck(JSON.parse(JSON.stringify(check)))).toEqual(check)
    expect(f.effects).toEqual([])
    const receipt = await f.manager.upgrade(host, check.expected!, 'replace')
    expect(receipt, receipt.detail).toMatchObject({ status: 'completed', stage: 'completed',
      nativeReplacement: { stateCopy: fixturePath('scope/state/core-releases/replace.native-state'), endedRunIds: ['original-run', 'ordinary-terminal'], survivingProcessIds: [] } })
    expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'replace-native', 'start-new-core', 'select-current-release'])
    // The same operation ID only reads the original result.
    expect(await f.manager.upgrade(host, check.expected!, 'replace')).toEqual(receipt)
    expect(f.effects).toHaveLength(5)
  })

  it('refuses before stopping anything when a Run started after the review', async () => {
    const f = await older(), check = await f.manager.check(host); f.setExtraRunning()
    const receipt = await f.manager.upgrade(host, check.expected!, 'unreviewed')
    expect(receipt).toMatchObject({ status: 'failed', stage: 'preparing' })
    expect(receipt.detail).toContain('started after the review')
    expect(f.effects).toEqual([])
  })

  it('a reviewed Run that ended on its own does not block the replacement', async () => {
    const f = await older(), check = await f.manager.check(host)
    const pinned = { ...check.expected!, nativeReplacement: { endingRunIds: [...check.expected!.nativeReplacement!.endingRunIds, 'already-ended'] } }
    expect((await f.manager.upgrade(host, pinned, 'ended-alone')).status).toBe('completed')
  })

  it('restores the original Core when the state copy fails before the new Native starts', async () => {
    const f = await older(), check = await f.manager.check(host); f.setReplacementOutcome('copy-failed')
    const receipt = await f.manager.upgrade(host, check.expected!, 'copy-failed')
    expect(receipt).toMatchObject({ status: 'failed', stage: 'replacing-native' })
    expect(receipt.detail).toContain('原 Native 已停止')
    expect(receipt.detail).toContain('原 Core 已用原发行恢复服务')
    // The original Core starts again from its own release; the candidate never starts.
    expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'replace-native', 'restart-original-core'])
  })

  it('restores the original Core on the still-running original Native when the stop is refused', async () => {
    const f = await older(), check = await f.manager.check(host); f.setReplacementOutcome('refused')
    const receipt = await f.manager.upgrade(host, check.expected!, 'stop-refused')
    expect(receipt).toMatchObject({ status: 'failed', stage: 'replacing-native' })
    expect(receipt.detail).toContain('原 Native 未停止')
    expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'replace-native', 'restart-original-core'])
  })

  it('keeps a lost replacement reply unknown and never starts a new Native or replays the stop', async () => {
    const f = await older(), check = await f.manager.check(host); f.setReplacementOutcome('lost')
    const receipt = await f.manager.upgrade(host, check.expected!, 'replace-lost')
    expect(receipt).toMatchObject({ status: 'unknown', stage: 'replacing-native' })
    // The Core was stopped and nothing replaced it; the receipt says how to bring it back.
    expect(receipt.detail).toContain('原 Core 已停止；请在该 Host 上用原启动方式重新启动 Core')
    expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'replace-native'])
    expect(await new RemoteCoreUpgradeManager(f.options).inspect(host, 'replace-lost')).toMatchObject({ status: 'unknown' })
    expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'replace-native'])
  })

  it('refuses before stopping anything when the plan cannot confirm the Native or the room for a copy', async () => {
    const f = await older(), check = await f.manager.check(host); f.setReplacementSpaceShort()
    const receipt = await f.manager.upgrade(host, check.expected!, 'no-room')
    expect(receipt).toMatchObject({ status: 'failed', stage: 'staged' })
    expect(f.effects).toEqual(['stage-offline-candidate'])
  })

  it('offers no replacement when the remote plan does not confirm it is ready', async () => {
    const f = await older(); f.setReplacementSpace('unconfirmed')
    expect(await f.manager.check(host)).toMatchObject({ eligible: false, reason: 'unverified' })
    expect(f.effects).toEqual([])
  })

  it('offers no replacement when the state copy would not fit', async () => {
    const f = await older(); f.setReplacementSpaceShort()
    const check = await f.manager.check(host)
    expect(check).toMatchObject({ eligible: false, reason: 'unverified' })
    expect(check.detail).toContain('free space')
    expect(f.effects).toEqual([])
  })

  it('offers no replacement for a Native whose Runtime identity does not persist in its state', async () => {
    const f = await older(); f.compatibility.runtimeIdPersistence = 'process'
    expect(await f.manager.check(host)).toMatchObject({ eligible: false, reason: 'runtime-update-required' })
  })

  it.each(['new-runtime', 'still-running', 'history-lost'] as const)('keeps the replacement unknown when the new Native shows %s', async shape => {
    const f = await older(), check = await f.manager.check(host); f.setAfterReplacement(shape)
    const receipt = await f.manager.upgrade(host, check.expected!, `after-${shape}`)
    expect(receipt).toMatchObject({ status: 'unknown', stage: 'verifying' })
    expect(f.effects).not.toContain('select-current-release')
  })

  it('treats a stop reply without the exact state copy as unknown and starts no new Native', async () => {
    const f = await older(), check = await f.manager.check(host); f.setReplacementOutcome('no-copy')
    expect(await f.manager.upgrade(host, check.expected!, 'no-copy')).toMatchObject({ status: 'unknown', stage: 'replacing-native' })
    expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'replace-native'])
  })

  it('rejects a review whose ending Runs differ from its admission', async () => {
    const f = await older(), check = JSON.parse(JSON.stringify(await f.manager.check(host)))
    check.nativeReplacement.ending = check.nativeReplacement.ending.slice(1)
    expect(() => parseRemoteCoreUpgradeCheck(check)).toThrow('does not match its admission')
  })

  it('carries the review, its admission and the replacement receipt through the public RPC and compiled CLI', async () => {
    const f = await older()
    const server = new AgentMuxControlServer({ socketPath: join(f.root, 'replacement.sock'), coreClients: () => [], execute: async request => {
      if (request.operation === 'settings.hosts.upgrade-check') return { operation: request.operation, check: await f.manager.check(host) }
      if (request.operation === 'settings.hosts.upgrade') return { operation: request.operation, receipt: await f.manager.upgrade(host, request.expected, request.requestId) }
      if (request.operation === 'settings.hosts.upgrade-inspect') return { operation: request.operation, receipt: await f.manager.inspect(host, request.requestId) }
      throw new Error('Unexpected replacement operation')
    } })
    await server.start()
    try {
      const env = objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path })
      const checked = await runCompiledObjectCli(['settings', 'hosts', 'upgrade-check', host.id], env)
      expect(checked.code, checked.stderr).toBe(0)
      const check = JSON.parse(checked.stdout).result.check
      expect(check).toMatchObject({ reason: 'native-replacement', eligible: true,
        nativeReplacement: { ending: [{ runId: 'original-run', agentSessionId: 'original-session' }, { runId: 'ordinary-terminal', agentSessionId: null }] },
        expected: { nativeReplacement: { endingRunIds: ['original-run', 'ordinary-terminal'] } } })
      const admission = join(f.root, 'replacement-admission.json')
      await writeFile(admission, JSON.stringify({ operationId: 'public-replacement', expected: check.expected }))
      const upgraded = await runCompiledObjectCli(['settings', 'hosts', 'upgrade', host.id, '--input', admission], env, '', 60_000)
      expect(upgraded.code, upgraded.stderr).toBe(0)
      const receipt = JSON.parse(upgraded.stdout).result.receipt
      expect(receipt).toMatchObject({ operationId: 'public-replacement', status: 'completed', expected: check.expected,
        nativeReplacement: { endedRunIds: ['original-run', 'ordinary-terminal'], stateCopy: fixturePath('scope/state/core-releases/public-replacement.native-state') } })
      const inspected = await runCompiledObjectCli(['settings', 'hosts', 'upgrade-inspect', host.id, '--operation-id', 'public-replacement'], env)
      expect(JSON.parse(inspected.stdout).result.receipt).toEqual(receipt)
      expect(f.effects).toEqual(['stage-offline-candidate', 'stop-original-core', 'replace-native', 'start-new-core', 'select-current-release'])
    } finally { await server.stop() }
  }, 90_000)
})

