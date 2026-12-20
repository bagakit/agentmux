import { EventEmitter } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { hashRuntimeArtifact } from '../scripts/update-identity.mjs'
import { hashRuntimePayload } from '../scripts/runtime-application-payload.mjs'

const boundary = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), spawn: boundary.spawn
}))
// No live application or listener. Stop at the first Runtime check selected
// by the real installer after it stages and verifies the private candidate.
vi.mock('../scripts/package-process-scope.mjs', () => ({ observeApplicationProcesses: async () => ({ serving: [] }) }))
vi.mock('../scripts/package-semantic-host.mjs', async original => ({
  ...await original<object>(), prepareSemanticHostReload: async () => null
}))
vi.mock('../scripts/package-toolkit-readers.mjs', () => ({ prepareToolkitReaders: async () => ({ report: { candidate: 'ready' } }) }))
vi.mock('../scripts/package-runtime-upgrade.mjs', async original => ({
  ...await original<object>(),
  inspectInstalledRuntimeImage: async () => { throw new Error('inspect installed image') },
  prepareRuntimeUpgrade: async () => { throw new Error('prepare Native upgrade') },
  prepareUiRuntime: async () => { throw new Error('prepare UI only') },
  closeRuntimeUpgrade: async () => {}
}))
const roots: string[] = []
const selected = `${process.platform}-${process.arch}`
const foreign = process.platform === 'linux' ? 'darwin-arm64' : 'linux-x64'
const runtimeRelative = 'Contents/Resources/app/node_modules/@agentmux/core/vendor/ctxmux'
afterEach(async () => {
  vi.clearAllMocks()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})
async function file(path: string, bytes: string) {
  await mkdir(dirname(path), { recursive: true }); await writeFile(path, bytes)
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'agentmux-artifact-identity-')); roots.push(root)
  const source = join(root, 'source'), home = join(root, 'home')
  const current = join(home, 'Applications/AgentMux.app'), candidate = join(root, 'candidate.app')
  for (const name of ['apps/desktop/out/main/index.js', 'packages/core/dist/index.js', 'packages/git/dist/index.js']) await file(join(source, name), 'original runtime bytes')
  const copies = [
    { source: join(source, 'apps/desktop/out'), target: 'out', clone: true },
    { source: join(source, 'packages/core/dist'), target: 'node_modules/@agentmux/core/dist', clone: true },
    { source: join(source, 'packages/core/vendor'), target: 'node_modules/@agentmux/core/vendor', clone: true },
    { source: join(source, 'packages/git/dist'), target: 'node_modules/@agentmux/git/dist', clone: true }
  ]
  const payload = { copies, generated: [], links: [], modes: [],
    avatar: { destination: 'runtime-dependencies/static-avatar', publication: { packages: [], links: [] } },
    packageIdentity: { target: 'package-identity.json', compatibility: { schema: 'agentmux.package-identity.v1', appVersion: '0.1.0', platform: process.platform, arch: process.arch } },
    coreRelease: 'node_modules/@agentmux/core/release.json' }
  const identity = async () => ({ shell: await hashRuntimePayload(payload), ctxmux: await hashRuntimeArtifact(source, 'packages/core/vendor/ctxmux') })
  for (const directory of [join(source, 'packages/core/vendor/ctxmux'), join(current, runtimeRelative), join(candidate, runtimeRelative)]) {
    await file(join(directory, selected, 'manifest.json'), 'current host manifest')
    await file(join(directory, selected, 'bin/ctxmuxd'), 'current host daemon')
    await file(join(directory, foreign, 'manifest.json'), 'other host manifest')
  }
  return { root, source, home, current, candidate, identity }
}

it('payload Native identity ignores foreign artifacts while retaining actual Core changes', async () => {
  const f = await fixture(), before = await f.identity()
  await file(join(f.source, 'packages/core/vendor/ctxmux', foreign, 'bin/ctxmuxd'), 'new foreign daemon')
  expect(await f.identity(), 'Foreign artifacts must not change the current host release identity').toEqual(before)
  await file(join(f.source, 'packages/core/dist/runtime-client.js'), 'actual Core change')
  const after = await f.identity()
  expect(after.ctxmux).toBe(before.ctxmux); expect(after.shell).not.toBe(before.shell)
})

it('compiled Git changes alter the shell identity without changing the native runtime', async () => {
  const f = await fixture(), before = await f.identity()
  await file(join(f.source, 'packages/git/dist/git-repository.js'), 'actual Git capability change')
  const after = await f.identity()
  expect(after.shell).not.toBe(before.shell)
  expect(after.ctxmux).toBe(before.ctxmux)
})

it('payload Native identity changes for each current host artifact and rejects missing host facts', async () => {
  const f = await fixture()
  let before = await f.identity()
  for (const name of ['manifest.json', 'bin/ctxmuxd', 'bin/ctxmux', 'ctxmux-sdk.tgz']) {
    await file(join(f.source, 'packages/core/vendor/ctxmux', selected, name), `changed current ${name}`)
    const after = await f.identity()
    expect(after.ctxmux, `The current host ${name} must change its Native identity`).not.toBe(before.ctxmux)
    expect(after.shell).toBe(before.shell); before = after
  }
  await rm(join(f.source, 'packages/core/vendor/ctxmux', selected), { recursive: true })
  const missing = await f.identity().then(() => null, (error: unknown) => error)
  expect(missing, 'Missing current host facts must reject with their actual filesystem error').toMatchObject({ code: 'ENOENT' })
})

it.each([
  ['full', foreign, 'inspect installed image'],
  ['full', selected, 'prepare Native upgrade'],
  ['ui-only', selected, 'prepare UI only']
] as const)('%s install with changed %s artifact must %s before cutover', async (intent, platform, check) => {
  const f = await fixture()
  const daemon = join(runtimeRelative, platform, 'bin/ctxmuxd')
  await file(join(f.candidate, daemon), 'changed daemon')
  let stage: string
  boundary.spawn.mockImplementation((command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() })
    queueMicrotask(async () => {
      try {
        if (command === 'cp') {
          stage = args[2]!
          expect(args).toEqual(['-cRp', f.candidate + '/.', stage])
          expect(dirname(stage)).toBe(dirname(f.current))
          expect(stage).not.toBe(f.current)
          await cp(args[1]!, stage, { recursive: true })
        } else {
          expect(command).toBe('codesign')
          expect(args.at(-1)).toBe(stage)
          expect(await readFile(join(stage, daemon), 'utf8')).toBe('changed daemon')
        }
        child.emit('exit', 0, null)
      } catch (error) { child.emit('error', error) }
    })
    return child
  })
  const { installApplication } = await import('../scripts/package-macos.mjs')
  const quit = vi.fn(), launch = vi.fn()
  await expect(installApplication(f.candidate, { intent, homeDirectory: f.home, quit, launch })).rejects.toMatchObject({
    message: check, transaction: { ui: { status: 'not-started' }, native: { status: 'unchanged' } }
  })
  expect(boundary.spawn.mock.calls.map(([command]) => command)).toEqual(['cp', 'codesign'])
  expect(quit).not.toHaveBeenCalled(); expect(launch).not.toHaveBeenCalled()
})
