import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nativeRuntimeRepairForWindow, upgradeStoppedRuntimeAtStartup } from '../src/main/native-runtime-repair.js'

const app = vi.hoisted(() => ({
  home: '',
  readWorker: vi.fn<(args: string[]) => Promise<unknown>>(),
  confirm: vi.fn(),
  writeOriginal: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getAppPath: () => join(app.home, 'Applications/AgentMux.app/Contents/Resources/app'),
    getPath: () => app.home
  },
  dialog: { showMessageBox: app.confirm }
}))
vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), homedir: () => app.home }))
vi.mock('node:child_process', async original => ({
  ...await original<typeof import('node:child_process')>(),
  execFile: (_executable: string, args: string[], _options: unknown, complete: (error: Error | null, value?: unknown) => void) => {
    void app.readWorker(args.slice(1)).then(result => complete(null, { stdout: JSON.stringify({ ok: true, result }) }), complete)
  }
}))
vi.mock('@agentmux/core', () => ({
  defaultCtxmuxSocketPath: () => join(app.home, 'private.sock'),
  probeSocketLiveness: async () => 'dead',
  durableWriteFile: app.writeOriginal,
  mintObjectId: () => 'private-runtime-review'
}))

const target = { tabId: 'private-tab', regionId: 'private-region', agentSessionId: 'private-session' }
const recovered = { operationId: 'prior-repair', status: 'settled', native: { status: 'committed' }, ui: { status: 'committed' } }
const location = { state: 'available', sourceSchema: 6 }

describe.runIf(process.platform === 'darwin')('Desktop Main exact cold eligibility and unclaimed repair', () => {
  const originalExecutable = process.execPath
  beforeEach(async () => {
    app.home = await mkdtemp('/private/tmp/amx-repair-main-')
    process.execPath = join(app.home, 'Applications/AgentMux.app/Contents/MacOS/AgentMux')
    app.readWorker.mockReset()
    app.confirm.mockReset()
    app.writeOriginal.mockReset()
  })
  afterEach(async () => {
    process.execPath = originalExecutable
    await rm(app.home, { recursive: true })
  })

  async function storeOriginal() {
    await writeFile(join(app.home, 'native-runtime-repair.json'), JSON.stringify({
      operationId: recovered.operationId, reviewFile: join(app.home, 'review.json'), reviewDigest: 'a'.repeat(64), target
    }))
  }

  it('launches one silent upgrade with a durable receipt, without a Region, file selection or prompt', async () => {
    const current = { ...location, targetSchema: 12, runtimeId: 'original' }
    const review = { ...current, reviewFile: join(app.home, 'review.json'), digest: 'a'.repeat(64), originalRuns: 1 }
    app.readWorker.mockImplementation(async ([action]) => action === 'eligibility' ? current : action === 'prepare' ? review : {})
    await Promise.all([upgradeStoppedRuntimeAtStartup(), upgradeStoppedRuntimeAtStartup()])
    expect(app.readWorker.mock.calls.map(([args]) => args[0])).toEqual(['eligibility', 'prepare', 'eligibility', 'launch'])
    expect(app.writeOriginal).toHaveBeenCalledWith(join(app.home, 'native-runtime-repair.json'),
      expect.stringContaining('"startup":true'), { requireDirectorySync: true })
    expect(app.readWorker).toHaveBeenLastCalledWith(['launch', 'private-runtime-review', review.reviewFile,
      join(app.home, 'Applications/AgentMux.app'), review.digest])
    expect(app.confirm).not.toHaveBeenCalled()
  })

  it('does not launch on changed identity or replay an outstanding operation', async () => {
    const current = { ...location, targetSchema: 12, runtimeId: 'original' }
    app.readWorker.mockResolvedValueOnce(current)
      .mockResolvedValueOnce({ ...current, reviewFile: 'review.json', digest: 'a'.repeat(64) })
      .mockResolvedValueOnce({ ...current, runtimeId: 'different' })
      .mockResolvedValueOnce({})
    await upgradeStoppedRuntimeAtStartup()
    expect(app.readWorker.mock.calls.map(([args]) => args[0])).toEqual(['eligibility', 'prepare', 'eligibility', 'discard'])
    await storeOriginal()
    app.readWorker.mockReset().mockResolvedValue(null)
    await upgradeStoppedRuntimeAtStartup()
    expect(app.readWorker).toHaveBeenCalledOnce()
    expect(app.readWorker.mock.calls[0]?.[0][0]).toBe('inspect')
    expect(app.writeOriginal).not.toHaveBeenCalled()
  })

  it('shares one concurrent disk observation while independently checking each original Region', async () => {
    const eligibleOriginal = vi.fn(async () => true)
    const repair = nativeRuntimeRepairForWindow({} as BrowserWindow, eligibleOriginal)
    const other = { ...target, regionId: 'other-private-region' }
    let finish!: () => void
    const result = new Promise<void>(resolve => { finish = resolve })
    app.readWorker.mockImplementation(async () => { await result; return location })
    const observations = Promise.all([repair.observe(target), repair.observe(other)])
    try { await vi.waitFor(() => expect(eligibleOriginal).toHaveBeenCalledTimes(2)) }
    finally { finish() }
    expect(await observations).toEqual([location, location])
    expect(app.readWorker).toHaveBeenCalledOnce()
  })

  it('retains the earlier receipt while exposing currently eligible repair', async () => {
    await storeOriginal()
    app.readWorker.mockImplementation(async ([action]) => action === 'inspect' ? recovered : location)
    const repair = nativeRuntimeRepairForWindow({} as BrowserWindow, async () => true)
    expect(await repair.observe(target)).toEqual({ ...location, previousOperationId: recovered.operationId })
    expect(await repair.observe(target, true)).toMatchObject({ state: 'operation', operationId: recovered.operationId, native: 'committed' })
  })

  it('discards only the prepared review when the native confirmation returns Keep working', async () => {
    const review = { reviewFile: join(app.home, 'original-review.json'), digest: 'a'.repeat(64), sourceSchema: 6,
      targetSchema: 12, originalRuns: 1 }
    app.readWorker.mockImplementation(async ([action]) => action === 'eligibility' ? location : action === 'prepare' ? review : {})
    app.confirm.mockResolvedValue({ response: 0 })
    const repair = nativeRuntimeRepairForWindow({} as BrowserWindow, async () => true)
    await expect(repair.request(target, false, vi.fn())).resolves.toBeNull()
    expect(app.confirm).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      message: 'Convert Runtime state from schema 6 to 12?',
      buttons: ['Keep working', 'Repair and reopen'], defaultId: 0, cancelId: 0
    }))
    expect(app.readWorker.mock.calls.map(([args]) => args[0])).toEqual(['eligibility', 'prepare', 'discard'])
    expect(app.readWorker).toHaveBeenLastCalledWith(['discard', 'private-runtime-review', review.reviewFile, review.digest])
    expect(app.writeOriginal).not.toHaveBeenCalled()
  })

  it('requires an explicit trusted action before ending a claim that does not exist', async () => {
    await storeOriginal()
    let retired = false
    app.readWorker.mockImplementation(async ([action]) => {
      if (action === 'retire-unstarted') { retired = true; return {} }
      return retired ? { ...recovered, native: { status: 'unchanged' }, ui: { status: 'not-started' } } : null
    })
    const repair = nativeRuntimeRepairForWindow({} as BrowserWindow, async () => true)
    const authorize = vi.fn()
    expect(await repair.observe(target)).toMatchObject({ native: 'unknown', canRetireUnstarted: true })
    expect(retired).toBe(false)
    expect(await repair.retireUnstarted({ ...target, regionId: 'different-region' }, authorize)).toBeNull()
    expect(authorize).not.toHaveBeenCalled()
    expect(await repair.retireUnstarted(target, authorize)).toMatchObject({ native: 'unchanged', ui: 'not-started' })
    expect(authorize).toHaveBeenCalledOnce()
    expect(retired).toBe(true)
  })
})
