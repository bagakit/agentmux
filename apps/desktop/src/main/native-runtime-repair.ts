import { execFile } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { app, dialog, type BrowserWindow } from 'electron'
import { defaultCtxmuxSocketPath, durableWriteFile, mintObjectId, probeSocketLiveness } from '@agentmux/core'
import type { NativeRuntimeRepairTarget, NativeRuntimeRepairView } from '../shared/native-runtime-repair.js'

const execute = promisify(execFile)
const targetFields = ['tabId', 'regionId', 'agentSessionId'] as const
type OriginalOperation = { operationId: string; reviewFile: string; target: NativeRuntimeRepairTarget | null; reviewDigest?: string }
type Eligibility = Extract<NativeRuntimeRepairView, { state: 'available' | 'unavailable' }>
type Review = { digest: string; sourceSchema: number; targetSchema: number; originalRuns: number }
let preparing = false

function parseTarget(value: unknown): NativeRuntimeRepairTarget {
  const target = value as Partial<NativeRuntimeRepairTarget> | null
  if (!target || typeof target !== 'object' || Object.keys(target).length !== targetFields.length ||
    targetFields.some(field => {
      const id = target[field]
      return typeof id !== 'string' || id.length === 0 || id.length > 200
    })) throw new Error('Select the original local Agent Region.')
  return target as NativeRuntimeRepairTarget
}

export function installedAppPath(): string | null {
  if (!app.isPackaged || process.platform !== 'darwin') return null
  const path = resolve(app.getAppPath(), '../../..')
  return (path === join(homedir(), 'Applications', 'AgentMux.app') || path === '/Applications/AgentMux.app') &&
    process.execPath === join(path, 'Contents', 'MacOS', 'AgentMux') ? path : null
}

async function callRepairWorker(args: string[]) {
  const worker = join(app.getAppPath(), 'out', 'main', 'repair-installed-runtime.mjs')
  const { stdout } = await execute(process.execPath, [worker, ...args], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, maxBuffer: 64 * 1024
  }).catch(error => {
    let detail
    try { detail = JSON.parse(error.stdout).error } catch {}
    throw new Error(typeof detail === 'string' ? detail : 'The installed Runtime maintenance worker did not confirm this request.')
  })
  const result = JSON.parse(stdout) as { ok: boolean; result?: unknown }
  if (!result.ok) throw new Error('The installed Runtime maintenance worker did not confirm this request.')
  return result.result
}

const operationPath = () => join(app.getPath('userData'), 'native-runtime-repair.json')

async function readOriginalOperation(): Promise<OriginalOperation | null> {
  let value
  try { value = JSON.parse(await readFile(operationPath(), 'utf8')) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
  if (!value || typeof value.operationId !== 'string' || typeof value.reviewFile !== 'string') {
    throw new Error('The original Runtime repair reference is unreadable.')
  }
  return { operationId: value.operationId, reviewFile: value.reviewFile, target: value.startup === true && value.target === null ? null : parseTarget(value.target),
    ...(typeof value.reviewDigest === 'string' && /^[a-f0-9]{64}$/u.test(value.reviewDigest) ? { reviewDigest: value.reviewDigest } : {}) }
}

async function observeOriginal(operation: OriginalOperation): Promise<Extract<NativeRuntimeRepairView, { state: 'operation' }>> {
  const fallback = { state: 'operation', operationId: operation.operationId, native: 'unknown', ui: 'unknown' } as const
  try {
    const result = await callRepairWorker(['inspect', operation.operationId, operation.reviewFile]) as {
      operationId?: string; status?: string; native?: { status?: string }; ui?: { status?: string; reason?: string }; issue?: string
    } | null
    if (result === null) return { ...fallback, canRetireUnstarted: true,
      detail: 'The installer has not recorded an original claim for this repair.' }
    if (result?.operationId !== operation.operationId) return fallback
    const detail = typeof result.issue === 'string' ? result.issue : result.ui?.reason
    const native = result.status === 'settled' && (result.native?.status === 'committed' || result.native?.status === 'unchanged')
      ? result.native.status : 'unknown'
    return { ...fallback, native, ui: result.ui?.status ?? 'unknown', ...(detail ? { detail } : {}) }
  } catch { return { ...fallback, detail: 'The original repair receipt could not be read.' } }
}

async function launchRepair(installation: string, target: NativeRuntimeRepairTarget | null, operationId: string,
  reviewFile: string, reviewDigest: string, onRecorded: () => void) {
  await durableWriteFile(operationPath(), JSON.stringify({ target, ...(target === null ? { startup: true } : {}),
    reviewFile, operationId, reviewDigest }), { requireDirectorySync: true })
  onRecorded()
  await callRepairWorker(['launch', operationId, reviewFile, installation, reviewDigest])
}

// This is a primary-instance startup action, independent of which Region is
// visible. Settings reads and Region observations never dispatch an upgrade.
export async function upgradeStoppedRuntimeAtStartup(): Promise<void> {
  const installation = installedAppPath()
  if (!installation || preparing) return
  preparing = true
  let prepared: (Review & { runtimeId: string; reviewFile: string }) | undefined
  let operationId: string | undefined
  let recorded = false
  try {
    const original = await readOriginalOperation()
    if (original && (await observeOriginal(original)).native !== 'committed') return
    const inspect = () => callRepairWorker(['eligibility', 'observe', installation]) as Promise<
      (Eligibility & { targetSchema?: number; runtimeId?: string }) | null>
    const current = await inspect()
    if (current?.state !== 'available' || !current.runtimeId || !current.targetSchema ||
        current.sourceSchema >= current.targetSchema) return
    operationId = mintObjectId()
    prepared = await callRepairWorker(['prepare', operationId, installation]) as Review & { runtimeId: string; reviewFile: string }
    const latest = await inspect()
    if (latest?.state !== 'available' || latest.runtimeId !== current.runtimeId || prepared.runtimeId !== current.runtimeId ||
        prepared.sourceSchema !== current.sourceSchema || prepared.targetSchema !== current.targetSchema ||
        latest.sourceSchema !== current.sourceSchema || latest.targetSchema !== current.targetSchema ||
        installedAppPath() !== installation || await probeSocketLiveness(defaultCtxmuxSocketPath()) !== 'dead') return
    await launchRepair(installation, null, operationId, prepared.reviewFile, prepared.digest, () => { recorded = true })
  } finally {
    try {
      if (prepared && operationId && !recorded) await callRepairWorker(['discard', operationId, prepared.reviewFile, prepared.digest])
    } finally { preparing = false }
  }
}

export function nativeRuntimeRepairForWindow(window: BrowserWindow, originalLocalRegion: (target: NativeRuntimeRepairTarget) => Promise<boolean>) {
  let sharedEligibility: Promise<Eligibility | null> | undefined
  async function eligibility(target: NativeRuntimeRepairTarget, fresh = false): Promise<Eligibility | null> {
    const installation = installedAppPath()
    if (!installation || !await originalLocalRegion(target) || await probeSocketLiveness(defaultCtxmuxSocketPath()) !== 'dead') return null
    const read = () => callRepairWorker(['eligibility', 'observe', installation]) as Promise<Eligibility | null>
    if (fresh) {
      await sharedEligibility?.catch(() => null)
      return read()
    }
    sharedEligibility ??= read().finally(() => { sharedEligibility = undefined })
    return sharedEligibility
  }
  async function matches(original: OriginalOperation, target: NativeRuntimeRepairTarget, receiptOnly = false) {
    const selected = original.target
    return selected ? targetFields.every(field => selected[field] === target[field]) : !receiptOnly && await originalLocalRegion(target)
  }
  async function observe(input: unknown, receiptOnly = false): Promise<NativeRuntimeRepairView | null> {
    const target = parseTarget(input)
    if (!installedAppPath()) return null
    const original = await readOriginalOperation()
    if (original && await matches(original, target, receiptOnly)) {
      const previous = await observeOriginal(original)
      if (receiptOnly || previous.native !== 'committed') return previous
      const current = await eligibility(target)
      return current ? { ...current, previousOperationId: previous.operationId } : previous
    }
    return receiptOnly ? null : eligibility(target)
  }
  async function request(input: unknown, chooseReview: boolean, assertCurrent: () => void): Promise<NativeRuntimeRepairView | null> {
    const target = parseTarget(input)
    if (preparing) return observe(target)
    preparing = true
    let prepared: (Review & { reviewFile: string }) | undefined
    let operationId: string | undefined
    let launchRequested = false
    try {
      const original = await readOriginalOperation()
      if (original) {
        const previous = await observeOriginal(original)
        if (previous.native === 'unknown') {
          if (await matches(original, target)) return previous
          throw new Error('Check the original Runtime repair before requesting another operation.')
        }
      }
      const installation = installedAppPath()
      const current = await eligibility(target, true)
      if (!installation || !current) throw new Error('The original local Runtime is not eligible for cold repair now.')
      operationId = mintObjectId()
      let review: Review, reviewFile: string
      if (current.state === 'available' && !chooseReview) {
        prepared = await callRepairWorker(['prepare', operationId, installation]) as Review & { reviewFile: string }
        review = prepared
        reviewFile = prepared.reviewFile
      } else {
        const selection = await dialog.showOpenDialog(window, { title: 'Select the reviewed Runtime conversion',
          properties: ['openFile'], filters: [{ name: 'Runtime conversion review', extensions: ['json'] }] })
        if (selection.canceled || !selection.filePaths[0]) return null
        assertCurrent()
        reviewFile = await realpath(selection.filePaths[0])
        review = await callRepairWorker(['review', operationId, reviewFile, installation]) as Review
      }
      assertCurrent()
      const decision = await dialog.showMessageBox(window, { type: 'question', title: 'Repair the local Runtime',
        message: `Convert Runtime state from schema ${review.sourceSchema} to ${review.targetSchema}?`,
        detail: `The verified copy contains ${review.originalRuns} original Runs. AgentMux saves this workbench, keeps the original state directory and reopens the App.`,
        buttons: ['Keep working', 'Repair and reopen'], defaultId: 0, cancelId: 0 })
      if (decision.response !== 1) return null
      assertCurrent()
      if (!await eligibility(target, true) || installation !== installedAppPath()) throw new Error('The original Runtime changed during review. Check it again.')
      assertCurrent()
      await launchRepair(installation, target, operationId, reviewFile, review.digest, () => { launchRequested = true })
      return { state: 'operation', operationId, native: 'unknown', ui: 'unknown' }
    } finally {
      try {
        if (prepared && operationId && !launchRequested) {
          await callRepairWorker(['discard', operationId, prepared.reviewFile, prepared.digest])
        }
      } finally { preparing = false }
    }
  }
  async function retireUnstarted(input: unknown, assertCurrent: () => void): Promise<NativeRuntimeRepairView | null> {
    const target = parseTarget(input)
    const installation = installedAppPath()
    const original = await readOriginalOperation()
    if (!installation || !original || !await matches(original, target)) return null
    const previous = await observeOriginal(original)
    if (!previous.canRetireUnstarted) return previous
    assertCurrent()
    try {
      await callRepairWorker(['retire-unstarted', original.operationId, original.reviewFile, installation,
        ...(original.reviewDigest ? [original.reviewDigest] : [])])
    } catch (error) {
      const current = await observeOriginal(original)
      if (current.canRetireUnstarted) throw error
      return current
    }
    return observeOriginal(original)
  }
  return { observe, request, retireUnstarted }
}
