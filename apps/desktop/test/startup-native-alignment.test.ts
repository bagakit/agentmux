import { afterEach, expect, it, vi } from 'vitest'
import { checkStartupRuntime, readRuntimeVersion } from '../src/main/startup-native-alignment.js'

const hooks = vi.hoisted(() => ({ upgrade: vi.fn(), installed: vi.fn(() => 'AgentMux.app'), child: vi.fn() }))
vi.mock('../src/main/native-runtime-repair.js', () => ({ installedAppPath: hooks.installed, upgradeStoppedRuntimeAtStartup: hooks.upgrade }))
vi.mock('electron', () => ({ app: { getAppPath: () => 'Resources/app' } }))
vi.mock('node:child_process', async original => {
  const { promisify } = await import('node:util')
  return { ...await original<typeof import('node:child_process')>(),
    execFile: Object.assign(vi.fn(), { [promisify.custom]: hooks.child }) }
})

const stamp = { schema: 'agentmux.package-identity.v1' as const, sourceCommit: 'loaded-source',
  sourceTree: 'loaded-tree', appVersion: '1', platform: 'darwin', arch: 'arm64' }
const bundled = 'ba'.repeat(20)
const reply = (status: string) => ({ stdout: JSON.stringify({ status, bundled }) })
const calls = () => hooks.child.mock.calls.map(([, args]) => args.slice(1))
afterEach(() => { vi.restoreAllMocks(); hooks.child.mockReset(); hooks.upgrade.mockReset() })

it('starts only the installed owner and never grants handoff to the settings reader', async () => {
  hooks.child.mockResolvedValueOnce(reply('upgraded')).mockResolvedValueOnce(reply('current'))
    .mockResolvedValueOnce(reply('different'))
  await checkStartupRuntime(stamp)
  expect(await readRuntimeVersion(stamp)).toEqual({ image: 'current', bundled, startup: 'upgraded' })
  expect(await readRuntimeVersion(stamp)).toEqual({ image: 'different', bundled, startup: 'upgraded' })
  expect(calls()).toEqual(['--align-installed', '--check-installed', '--check-installed'].map(mode =>
    [mode, stamp.sourceCommit, stamp.sourceTree]))
})

it('leaves installer activation alone, including UI-only and rollback launches', async () => {
  const original = process.argv
  try {
    process.argv = [...original, '--agentmux-install-activation']
    hooks.child.mockResolvedValue(reply('different'))
    await checkStartupRuntime(stamp)
    expect(await readRuntimeVersion(stamp)).toEqual({ image: 'different', bundled, startup: 'installer' })
    expect(calls()).toEqual([['--check-installed', stamp.sourceCommit, stamp.sourceTree]])
  } finally { process.argv = original }
})

it('does not act on a development client, missing stamp or malformed proof', async () => {
  hooks.installed.mockReturnValueOnce('')
  await checkStartupRuntime(stamp)
  await checkStartupRuntime(null)
  expect(await readRuntimeVersion(null)).toEqual({ image: 'unknown', bundled: null, startup: 'unknown' })
  expect(calls()).toHaveLength(0)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  hooks.child.mockResolvedValue(reply('unrecognized'))
  await checkStartupRuntime(stamp)
  expect(await readRuntimeVersion(stamp)).toEqual({ image: 'unknown', bundled: null, startup: 'unknown' })
  expect(calls()).toHaveLength(2)
})

it('shares one pending image read across settings windows and checks again after settlement', async () => {
  hooks.child.mockResolvedValue(reply('current'))
  const batch = await Promise.all(Array.from({ length: 64 }, () => readRuntimeVersion(stamp)))
  expect(batch.every(value => value?.image === 'current')).toBe(true)
  expect(hooks.child).toHaveBeenCalledTimes(1)
  hooks.child.mockResolvedValue(reply('different'))
  expect((await readRuntimeVersion(stamp))?.image).toBe('different')
  expect(hooks.child).toHaveBeenCalledTimes(2)
})

it('only gives the primary startup owner a cold upgrade after confirmed absence', async () => {
  hooks.child.mockResolvedValue(reply('absent'))
  await readRuntimeVersion(stamp)
  expect(hooks.upgrade).not.toHaveBeenCalled()
  await checkStartupRuntime(stamp)
  expect(hooks.upgrade).toHaveBeenCalledOnce()
  for (const status of ['current', 'unknown', 'incompatible']) {
    hooks.child.mockResolvedValueOnce(reply(status))
    await checkStartupRuntime(stamp)
  }
  expect(hooks.upgrade).toHaveBeenCalledOnce()
})
