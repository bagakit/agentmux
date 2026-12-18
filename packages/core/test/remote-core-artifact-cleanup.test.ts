import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
import { fixturePath } from './helpers/fixture-values.js'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { LINUX_NODE_ARCHIVE, LINUX_NODE_VERSION } from '../src/linux-node.js'
import { createPortableCoreArtifact, type PortableCoreArtifact } from '../src/portable-core-artifact.js'
import { runProcess } from '../src/process-runner.js'
import { RemoteCoreInstallManager } from '../src/remote-core-install.js'
import { INSTALL_NODE, INSTALL_SERVICE, PROBE_CORE_INSTALL, READ_INSTALLED_OWNER } from '../src/remote-core-install-programs.js'
import { RemoteCoreUpgradeManager, remoteCoreUpgradeTargetDigest, type RemoteCoreUpgradeHost } from '../src/remote-core-upgrade.js'
import { parseRemoteCoreUpgradeCheck } from '../src/remote-core-upgrade-codec.js'
import { SELECT_CORE_RELEASE, STAGE_CORE } from '../src/remote-core-upgrade-programs.js'

const partials = vi.hoisted(() => [] as { directory: string; copied: string; error: unknown }[])
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, mkdtemp: vi.fn(actual.mkdtemp), rm: vi.fn(actual.rm) }
})
vi.mock('../src/portable-core-artifact.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/portable-core-artifact.js')>()
  return { ...actual, createPortableCoreArtifact: vi.fn(async (...args: Parameters<typeof actual.createPortableCoreArtifact>) => {
    try { return await actual.createPortableCoreArtifact(...args) }
    catch (error) {
      // Observe actual partial production bytes before the assembly owner rolls back.
      partials.push({ directory: args[0], copied: await readFile(join(args[0], 'core', 'dist', 'agentmux.js'), 'utf8'), error })
      throw error
    }
  }) }
})

const actualFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
const roots: string[] = []
afterEach(async () => {
  vi.mocked(rm).mockReset().mockImplementation(actualFs.rm)
  vi.mocked(mkdtemp).mockReset().mockImplementation(actualFs.mkdtemp)
  vi.mocked(createPortableCoreArtifact).mockClear()
  partials.length = 0
  await Promise.all(roots.splice(0).map(root => actualFs.rm(root, { recursive: true, force: true })))
})
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const host: RemoteCoreUpgradeHost = { kind: 'ssh', id: 'private-host', label: 'Private fixture', hostname: 'fixture.invalid',
  runtimeId: 'private-runtime', remoteCommand: fixturePath("private/bin/amux"), remoteSocketPath: fixturePath("private/control.sock") }
const runtime = 'export const privateArtifact = "retained"\n'
async function put(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}
async function fixture(contractState: 'valid' | 'mismatch' = 'valid') {
  const root = await mkdtemp(join(tmpdir(), 'amux-candidate-cleanup-')); roots.push(root)
  const packageRoot = join(root, 'package'), stateDirectory = join(root, 'state')
  await mkdir(join(packageRoot, 'bin'), { recursive: true })
  await put(join(packageRoot, 'package.json'), JSON.stringify({ name: '@agentmux/core', type: 'module', version: '0.0.0' }))
  await put(join(packageRoot, 'release.json'), JSON.stringify({ sourceCommit: 'private-source' }))
  await put(join(packageRoot, 'dist', 'agentmux.js'), runtime)
  const native = 'Private native bytes; never executed\n'
  const manifest = { source: { commit: 'private-native' }, product: { protocol: 1 }, binaries: [{ path: 'bin/ctxmuxd', sha256: sha(native) }] }
  const manifestBytes = JSON.stringify(manifest)
  await put(join(packageRoot, 'vendor', 'ctxmux', 'linux-x64', 'manifest.json'), manifestBytes)
  await put(join(packageRoot, 'vendor', 'ctxmux', 'linux-x64', 'bin', 'ctxmuxd'), native)
  const contractPath = join(packageRoot, 'dist', 'ctxmux-artifact-contract.json')
  const contract = { protocol: 1, manifests: { 'linux-x64': sha(manifestBytes) }, sources: { 'linux-x64': manifest.source } }
  await put(join(packageRoot, 'src', 'ctxmux-artifact-contract.json'), JSON.stringify(contract))
  await put(contractPath, JSON.stringify(contractState === 'valid' ? contract : { ...contract, protocol: 999 }))
  const retainedHost = { ...host, id: 'retained-host', hostname: 'retained.invalid', runtimeId: 'retained-runtime' }
  const nodePath = join(stateDirectory, 'linux-node', LINUX_NODE_ARCHIVE)
  const markers = {
    [nodePath]: 'private Linux Node archive\n',
    [join(stateDirectory, 'candidate-existing', 'core', 'dist', 'agentmux.js')]: 'another manager\n',
    [join(stateDirectory, 'candidate-existing', 'retained.txt')]: 'original-state\n',
    [join(stateDirectory, 'unrelated', 'retained.txt')]: 'original-state\n',
    [join(stateDirectory, 'operations', 'retained-operation.json')]: JSON.stringify({ receipt: {
      input: retainedHost, operationId: 'retained-operation', status: 'completed', stage: 'completed', updatedAt: _tailFixtureEpoch(0, 0, 1), detail: 'Original completed update',
      expected: { targetDigest: remoteCoreUpgradeTargetDigest(retainedHost), runtimeId: 'retained-runtime', ownerInstanceId: 'retained-owner',
        processId: 101, startTicks: '1', candidateDigest: 'retained-digest', nativeInstanceId: 'retained-native', nativeProcessId: 102, nativeStartTicks: '2' }
    } })
  }
  for (const [path, text] of Object.entries(markers)) await put(path, text)
  const executionHost = vi.fn(() => { throw new Error('No private remote process may be started') })
  const manager = new RemoteCoreUpgradeManager({ stateDirectory, packageRoot, executionHost })
  vi.mocked(rm).mockClear(); vi.mocked(mkdtemp).mockClear()
  return { root, packageRoot, stateDirectory, contractPath, contract, markers, manager, executionHost, nodePath }
}
async function preserved(markers: Record<string, string>) {
  for (const [path, text] of Object.entries(markers)) expect(await readFile(path, 'utf8')).toBe(text)
}

async function verifyArchive(artifact: PortableCoreArtifact) {
  expect(sha(await readFile(artifact.archivePath))).toBe(artifact.archiveDigest)
  expect(sha(JSON.stringify(artifact.files))).toBe(artifact.digest)
  expect(artifact.files).toContainEqual(expect.objectContaining({ path: 'dist/agentmux.js', sha256: sha(runtime) }))
  const unpacked = await runProcess('tar', ['-xOzf', artifact.archivePath, './dist/agentmux.js'])
  expect(unpacked.exitCode, unpacked.stderr).toBe(0)
  expect(unpacked.stdout).toBe(runtime)
}

it('removes partial candidates on failure and releases only the expanded Core after a successful retry', async () => {
  const f = await fixture('mismatch')
  for (let attempt = 0; attempt < 2; attempt++) {
    // A local candidate failure is reported beside the current Core, not thrown.
    const failed = await f.manager.check(host)
    const partial = partials[attempt]!
    expect(failed).toMatchObject({ candidate: null, eligible: false, reason: 'unverified',
      candidateUnavailable: { code: 'CORE_ARTIFACT_UNAVAILABLE', detail: (partial.error as Error).message } })
    expect(failed.candidateUnavailable!.detail).toContain('compiled Core Native contract')
    expect(partial.copied).toBe(runtime)
    await expect(readFile(join(partial.directory, 'core', 'dist', 'agentmux.js'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readdir(f.stateDirectory)).toEqual(expect.arrayContaining(['candidate-existing', 'operations', 'unrelated']))
    expect((await readdir(f.stateDirectory)).filter(name => name.startsWith('candidate-'))).toEqual(['candidate-existing'])
    await preserved(f.markers)
  }
  expect(partials[0]!.directory).not.toBe(partials[1]!.directory)
  await writeFile(f.contractPath, JSON.stringify(f.contract))
  const check = await f.manager.check(host)
  expect(f.executionHost).toHaveBeenCalledWith(host)
  expect(check).toMatchObject({ eligible: false, reason: 'unverified', detail: 'No private remote process may be started',
    candidate: { sourceCommit: 'private-source', requiredNativeProtocolVersion: 1 } })
  const successful = (await readdir(f.stateDirectory)).filter(name => name.startsWith('candidate-') && name !== 'candidate-existing')
  expect(successful).toHaveLength(1)
  const directory = join(f.stateDirectory, successful[0]!)
  expect(await readdir(directory)).toEqual(['core.tar.gz'])
  const artifact = await f.manager.artifact()
  expect(artifact.archivePath).toBe(join(directory, 'core.tar.gz'))
  expect(check.candidate?.digest).toBe(artifact.digest)
  await verifyArchive(artifact)
  expect((await f.manager.check(host)).candidate).toEqual(check.candidate)
  expect(vi.mocked(createPortableCoreArtifact)).toHaveBeenCalledTimes(3)
  expect(vi.mocked(mkdtemp)).toHaveBeenCalledTimes(3)
  expect(vi.mocked(rm).mock.calls.map(([path]) => path)).toEqual([...partials.map(value => value.directory), join(directory, 'core')])
  await preserved(f.markers)
})

it('discards the whole candidate when the archive digest read fails and shares the retry', async () => {
  const { manager, markers } = await fixture()
  const failure = Object.assign(new Error('archive read failed'), { code: 'EIO' })
  let packedBytes = 0
  const read = vi.spyOn(await import('node:fs/promises'), 'readFile').mockImplementation(async (path, options) => {
    const bytes = await actualFs.readFile(path, options)
    if (typeof path === 'string' && basename(path) === 'core.tar.gz') {
      packedBytes = bytes.length
      throw failure
    }
    return bytes
  })
  try {
    const results = await Promise.allSettled([manager.artifact(), manager.artifact()])
    expect(results).toEqual(Array(2).fill({ status: 'rejected', reason: failure }))
  } finally { read.mockRestore() }
  expect(packedBytes).toBeGreaterThan(0)
  expect(partials).toHaveLength(1)
  expect(partials[0]!.copied).toBe(runtime)
  await expect(readdir(partials[0]!.directory)).rejects.toMatchObject({ code: 'ENOENT' })
  const [first, second] = await Promise.all([manager.artifact(), manager.artifact()])
  expect(second).toBe(first)
  expect(createPortableCoreArtifact).toHaveBeenCalledTimes(2)
  expect(await readdir(dirname(first.archivePath))).toEqual(['core.tar.gz'])
  await verifyArchive(first)
  await preserved(markers)
})

it('shares one archive across concurrent checks and stages it for first install after cleanup', async () => {
  const { root, packageRoot, stateDirectory, manager, nodePath, markers } = await fixture()
  const home = join(root, 'remote'), prefix = join(home, 'server')
  const fresh = { kind: 'ssh' as const, id: 'fresh', hostname: 'fresh.invalid', label: 'Fresh fixture' }
  const node = join(prefix, 'node', LINUX_NODE_VERSION, 'bin', 'node')
  await mkdir(dirname(node), { recursive: true })
  await symlink(process.execPath, node)
  await put(join(packageRoot, 'dist', 'headless-runtime.js'), 'export {}\n')
  await put(join(packageRoot, 'dist', 'directory-write.js'), 'export function assertDirectoryWriteSupport() {}\n')
  const reply = (value: unknown) => ({ stdout: JSON.stringify(value), stderr: '', exitCode: 0 })
  const installer = new RemoteCoreInstallManager({
    stateDirectory, artifact: () => manager.artifact(),
    node: async () => ({ version: LINUX_NODE_VERSION, path: nodePath, sha256: sha(markers[nodePath]!) }),
    executionHost: () => ({ ...fresh, async dispose() {}, async run(command, args, options) {
      if (args[1] === PROBE_CORE_INSTALL) return reply({ platform: 'linux', machine: 'x86_64', glibc: '2.36', home, prefix,
        user: 'fixture', installed: false, socket: 'absent', availableBytes: 1024 ** 3, systemd: { user: false, linger: null, unitAvailable: false } })
      if (args[1] === INSTALL_NODE) {
        expect(Buffer.from(String(options?.input), 'base64').toString()).toBe(markers[nodePath])
        return reply({ node })
      }
      if (args[1] === STAGE_CORE) {
        expect(command).toBe(node)
        return runProcess(command, args, { ...options, cwd: home, env: { HOME: home } })
      }
      if (args[1] === SELECT_CORE_RELEASE) return reply({ current: JSON.parse(String(options?.input)).digest })
      if (args[1] === INSTALL_SERVICE) return reply({ remoteCommand: join(prefix, 'bin', 'amux'), remoteSocketPath: join(prefix, 'runtime', 'control.sock'),
        startScript: join(prefix, 'start.sh'), unit: null })
      if (args[1] === READ_INSTALLED_OWNER) return reply({ owner: { runtimeId: 'fresh-runtime', availability: 'connected' } })
      throw Error('Unexpected install step')
    } })
  })
  const [upgrade, install, artifact] = await Promise.all([manager.check(host), installer.check(fresh), manager.artifact()])
  expect(upgrade.candidate?.digest).toBe(artifact.digest)
  expect(install).toMatchObject({ eligible: true, expected: { candidateDigest: artifact.digest } })
  expect(await readdir(dirname(artifact.archivePath))).toEqual(['core.tar.gz'])
  const receipt = await installer.install(fresh, { ...install.expected!, keepRunning: 'start-script' }, 'shared-archive')
  expect(receipt.status, receipt.detail).toBe('completed')
  const release = join(prefix, 'state', 'core-releases', artifact.digest)
  expect(await readFile(join(release, 'dist', 'agentmux.js'), 'utf8')).toBe(runtime)
  expect(JSON.parse(await readFile(join(release, 'deployment.json'), 'utf8'))).toEqual({ digest: artifact.digest, files: artifact.files })
  expect((await manager.check(host)).candidate).toEqual(upgrade.candidate)
  expect(await installer.inspect(fresh, receipt.operationId)).toEqual(receipt)
  expect(createPortableCoreArtifact).toHaveBeenCalledTimes(1)
  expect(rm).toHaveBeenCalledExactlyOnceWith(join(dirname(artifact.archivePath), 'core'), { recursive: true, force: true })
  await verifyArchive(artifact)
  await preserved(markers)
})

it('warns once and keeps sharing the verified archive when expanded Core cleanup fails', async () => {
  const { manager, markers } = await fixture()
  vi.mocked(rm).mockRejectedValueOnce(Object.assign(new Error('expanded Core cleanup denied'), { code: 'EACCES' }))
  const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
  try {
    const check = await manager.check(host)
    expect(check.candidateUnavailable).toBeUndefined()
    const first = await manager.artifact()
    const expanded = join(dirname(first.archivePath), 'core')
    expect(check.candidate?.digest).toBe(first.digest)
    expect(await manager.artifact()).toBe(first)
    expect(createPortableCoreArtifact).toHaveBeenCalledTimes(1)
    expect(rm).toHaveBeenCalledExactlyOnceWith(expanded, { recursive: true, force: true })
    expect(warning).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('expanded Core cleanup denied'), { code: 'CORE_ARTIFACT_CLEANUP_FAILED' })
    expect(warning.mock.calls[0]![0]).toContain(expanded)
    expect(await readFile(join(expanded, 'dist', 'agentmux.js'), 'utf8')).toBe(runtime)
    await verifyArchive(first)
    await preserved(markers)
  } finally { warning.mockRestore() }
})

it('never cleans a directory when exclusive child creation failed', async () => {
  const f = await fixture(), error = Object.assign(new Error('exclusive child creation denied'), { code: 'EACCES' })
  vi.mocked(mkdtemp).mockRejectedValueOnce(error)
  expect(await f.manager.check(host)).toMatchObject({ candidate: null, candidateUnavailable: { detail: 'exclusive child creation denied' } })
  expect(vi.mocked(rm)).not.toHaveBeenCalled()
  expect(vi.mocked(createPortableCoreArtifact)).not.toHaveBeenCalled()
  await preserved(f.markers)
})

it('reports assembly and cleanup failure together in the check and through its strict codec', async () => {
  const f = await fixture('mismatch'), cleanup = Object.assign(new Error('private cleanup denied'), { code: 'EACCES' })
  vi.mocked(rm).mockRejectedValueOnce(cleanup)
  const check = await f.manager.check(host)
  expect(partials).toHaveLength(1)
  const partial = partials[0]!
  expect(partial.copied).toBe(runtime)
  expect(check).toMatchObject({ candidate: null, eligible: false, reason: 'unverified', candidateUnavailable: { code: 'CORE_ARTIFACT_UNAVAILABLE' } })
  const detail = check.candidateUnavailable!.detail
  expect(detail).toContain('compiled Core Native contract')
  expect(detail).toContain('private cleanup denied')
  expect(detail).toContain(partial.directory)
  expect(vi.mocked(rm)).toHaveBeenCalledExactlyOnceWith(partial.directory, { recursive: true, force: true })
  // The same facts survive the public check codec unchanged.
  expect(parseRemoteCoreUpgradeCheck(JSON.parse(JSON.stringify(check))).candidateUnavailable).toEqual(check.candidateUnavailable)
  // The partial candidate stays where cleanup failed, named by the detail.
  expect(await readFile(join(partial.directory, 'core', 'dist', 'agentmux.js'), 'utf8')).toBe(runtime)
  await preserved(f.markers)
})

it('preserves an injected successful candidate even under the same state directory', async () => {
  const { stateDirectory, packageRoot, executionHost, markers } = await fixture()
  const external = join(stateDirectory, 'candidate-external')
  const supplied = await createPortableCoreArtifact(external, packageRoot)
  const artifact = vi.fn(async () => supplied)
  const manager = new RemoteCoreUpgradeManager({ stateDirectory, artifact, executionHost })
  expect((await manager.check(host)).candidate?.digest).toBe(supplied.digest)
  expect(await manager.artifact()).toBe(supplied)
  expect(artifact).toHaveBeenCalledTimes(1)
  await expect(readFile(join(external, 'core', 'dist', 'agentmux.js'), 'utf8')).resolves.toBe(runtime)
  await verifyArchive(supplied)
  expect(rm).not.toHaveBeenCalled()
  await preserved(markers)
})

it('leaves externally supplied artifact paths and their failures with the caller', async () => {
  const f = await fixture(), external = join(f.root, 'external-artifact', 'retained.txt')
  await put(external, 'original-state\n')
  const error = new Error('external assembly failed'), artifact = vi.fn(async () => { throw error })
  const manager = new RemoteCoreUpgradeManager({ stateDirectory: f.stateDirectory, artifact, executionHost: f.executionHost })
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await manager.check(host)).toMatchObject({ candidate: null, candidateUnavailable: { code: 'CORE_ARTIFACT_UNAVAILABLE', detail: 'external assembly failed' } })
  }
  // A failed external assembly is not retained; each explicit check asks the caller again.
  expect(artifact).toHaveBeenCalledTimes(2)
  expect(vi.mocked(mkdtemp)).not.toHaveBeenCalled(); expect(vi.mocked(rm)).not.toHaveBeenCalled()
  expect(vi.mocked(createPortableCoreArtifact)).not.toHaveBeenCalled()
  await preserved({ ...f.markers, [external]: 'original-state\n' })
})
