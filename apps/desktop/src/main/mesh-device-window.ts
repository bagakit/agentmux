import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { AgentMuxError } from '@agentmux/core'
import { randomUUID } from 'node:crypto'
import { meshDevicePartition } from './mesh-device-partition.js'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { connectionOfferUrl, readPinnedConnectionOffer } from '@agentmux/relay/offer'
import { observeRead } from '@agentmux/core/observation-read'
import { readConnectionFailures, type ConnectionFailure } from '@agentmux/core/remote-transport-observation'
import type { RuntimeController } from './runtime-controller.js'
import { meshDeviceMapId, readMeshDeviceLink, readPinnedMeshDeviceLink,
  type RemoteViewCandidate, type RemoteViewConnectionFailure, type RemoteViewOpeningReceipt, type RemoteViewOpeningResult, type RemoteViewSelection } from '../shared/mesh-device-link.js'

type RemoteViewRuntime = Pick<RuntimeController, 'openRemoteHostView' | 'openRemoteRelayViews'>
type OpenRelayView = ReturnType<RemoteViewRuntime['openRemoteRelayViews']>
type HostedWindow = Awaited<ReturnType<OpenRelayView>> & { activeTransport?(): 'ssh' | 'tailcat' | null }
type HostedCarrier = Exclude<RemoteViewCandidate, { deviceLinks: string[] }>
type DeviceConnected = (link: string) => void
type DeviceOpening = { expectedRuntimeId?: string; links: string[] }
type DeviceWindow = {
  window: BrowserWindow; loaded: Promise<RemoteViewOpeningReceipt | undefined>; documentUrl: string
  origins: string[]; explicitLink?: string; admitted?: RemoteViewOpeningReceipt
  onDeviceConnected?: DeviceConnected
  hostedRuntimeId?: string
  currentReader?: () => string | undefined
  readerIssue?: HostedWindow['readerIssue']
}
type QualifiedWorkface = { record: DeviceWindow; receipt: RemoteViewOpeningReceipt }
type CarrierSelection = { signal: AbortSignal; claim(): void; beforeFresh(): Promise<void> }
type DefaultOpening = {
  intent: DeviceOpening; signal: AbortSignal; superseded: AbortSignal
  observeFailures(failures: ConnectionFailure<number>[]): void
  joinConfirmed(receipt: RemoteViewOpeningReceipt): Promise<QualifiedWorkface | null> | undefined
}
class RemoteViewOpeningUnavailable extends Error {
  constructor(message: string, readonly failures: RemoteViewConnectionFailure[]) { super(message) }
}
const windows = new Map<string, DeviceWindow>()
const deviceWindows = new Map<string, Set<DeviceWindow>>()
const deviceOpenings = new Map<string, Promise<RemoteViewOpeningReceipt | undefined>>()
const carrierOpenings = new Map<string, Promise<RemoteViewSelection>>()
// Shared wait for the packaged document and its original workface admission.
const WORKFACE_OPEN_WAIT_MS = 15_000
// Give the old reader the same short head start as the Core gives a preferred carrier.
const EXISTING_WORKFACE_HEAD_START_MS = 350
const openingTimeout = 'The saved device did not confirm workface access in time. Try an individual connection from Devices.'

export async function resolvePinnedMeshDeviceLink(input: string): Promise<string> {
  const pinned = readPinnedMeshDeviceLink(input)
  if (!pinned) throw new Error('Choose an original pinned access link.')
  const offer = await readPinnedConnectionOffer(pinned.url, pinned.pin, AbortSignal.timeout(WORKFACE_OPEN_WAIT_MS))
  return connectionOfferUrl(new URL(pinned.url).origin, offer)
}

export function existingMeshDeviceWindow(url: string): BrowserWindow | undefined {
  const window = windows.get(url)?.window
  return window && !window.isDestroyed() ? window : undefined
}

/** Each endpoint retains its original device credential and workface in this Desktop profile. */
export async function openMeshDeviceWindow(input: string, directory = join(import.meta.dirname, '../mobile'), onDeviceConnected?: DeviceConnected): Promise<void> {
  const { url, offer } = readMeshDeviceLink(input)
  const device = meshDeviceMapId(offer)
  if (!windows.get(url)?.explicitLink && deviceWindows.has(device)) {
    const records = [...deviceWindows.get(device) ?? []].filter(record => record.admitted || record.explicitLink)
    const original = await findDeviceWorkface(records, { links: [url] }, AbortSignal.timeout(6000))
    if (original && focusDeviceWorkface(original)) { onDeviceConnected?.(url); return }
  }
  await openDeviceWindow(url, offer.serverId, meshDevicePartition(offer), { link: url }, directory, { device, onDeviceConnected })
}

async function readDeviceAdmission(record: DeviceWindow, signal: AbortSignal) {
  const { window, documentUrl } = record
  if (window.isDestroyed()) return null
  const contents = window.webContents
  const isOriginal = () => !contents.isDestroyed() && contents.mainFrame?.url.split('#', 1)[0] === documentUrl
  const token = JSON.stringify(randomUUID())
  try {
    if (signal.aborted || !isOriginal()) return null
    const reply: { runtimeId?: unknown; relay?: { endpoint?: unknown; useTls?: unknown } } | null | undefined =
      await observeRead(contents.executeJavaScript('window.readOriginalDeviceWorkface?.(' + token + ')'), signal)
    if (!isOriginal() || typeof reply?.runtimeId !== 'string' || !reply.runtimeId ||
        typeof reply.relay?.endpoint !== 'string' || typeof reply.relay.useTls !== 'boolean') return null
    return { runtimeId: reply.runtimeId, origin: (reply.relay.useTls ? 'https://' : 'http://') + reply.relay.endpoint }
  } catch { return null }
  finally {
    if (signal.aborted && isOriginal()) void contents.executeJavaScript('window.cancelDeviceWorkfaceRead?.(' + token + ')').catch(() => {})
  }
}

async function findDeviceWorkface(records: readonly DeviceWindow[], opening: DeviceOpening, deadline: AbortSignal) {
  const links = new Map(opening.links.map(link => [new URL(link).origin, link]))
  const lifetime = new AbortController()
  const signal = AbortSignal.any([lifetime.signal, deadline])
  const candidates = records.filter(record =>
    (!opening.expectedRuntimeId || !record.admitted || record.admitted.runtimeId === opening.expectedRuntimeId) &&
    record.origins.some(origin => links.has(origin)))
  try {
    const checks = candidates.map(async record => {
      const confirmed = await readDeviceAdmission(record, signal)
      if (!confirmed) return null
      const { runtimeId, origin } = confirmed, link = links.get(origin)
      if (!link || opening.expectedRuntimeId && runtimeId !== opening.expectedRuntimeId ||
          record.admitted && runtimeId !== record.admitted.runtimeId || record.window.isDestroyed()) return null
      return { record, receipt: { runtimeId, link } }
    })
    // Keep the previously used default workface when there are also open explicit windows.
    for (const [index, candidate] of candidates.entries()) if (candidate.admitted) {
      const match = await checks[index]
      if (match) return match
    }
    return (await Promise.all(checks)).find(match => match !== null) ?? null
  } finally { lifetime.abort() }
}

function focusDeviceWorkface({ record, receipt }: QualifiedWorkface) {
  if (record.window.isDestroyed()) return false
  retainDeviceAdmission(record, receipt)
  record.window.show(); record.window.focus()
  return true
}

function retainDeviceAdmission(record: DeviceWindow, receipt: RemoteViewOpeningReceipt) {
  const previous = record.admitted?.link
  record.admitted = receipt
  if (record.explicitLink) return
  if (previous && previous !== receipt.link && windows.get(previous) === record) windows.delete(previous)
  if (!existingMeshDeviceWindow(receipt.link)) windows.set(receipt.link, record)
}

function openDefaultDevice(device: string, opening: DeviceOpening, title: string, partition: string, directory: string) {
  const key = JSON.stringify([device, opening.expectedRuntimeId, opening.links])
  const pending = deviceOpenings.get(key)
  if (pending) return pending
  const operation = (async () => {
    const deadline = new AbortController(), superseded = new AbortController()
    let failures: ConnectionFailure<number>[] = []
    const timer = setTimeout(() => deadline.abort(new RemoteViewOpeningUnavailable(openingTimeout, failures)), WORKFACE_OPEN_WAIT_MS)
    const signal = AbortSignal.any([deadline.signal, superseded.signal])
    const observed = [...deviceWindows.get(device) ?? []].filter(record => record.admitted || record.explicitLink)
    const reused = findDeviceWorkface(observed, opening, signal).catch(() => null).then(original =>
      original && !signal.aborted && focusDeviceWorkface(original) ? original.receipt : null)
    try {
      const original = await Promise.race([reused, wait(EXISTING_WORKFACE_HEAD_START_MS, null, { signal }).catch(() => null)])
      if (original) return original
      signal.throwIfAborted()
      const fresh = openDeviceWindow(undefined, title, partition, { opening: JSON.stringify(opening) }, directory, { device,
        opening: { intent: opening, signal, superseded: superseded.signal, observeFailures(value) { failures = value }, joinConfirmed(receipt) {
          // A different intent could have completed while this provisional window was dialing.
          const published = [...deviceWindows.get(device) ?? []].filter(record => record.admitted && !observed.includes(record))
          if (published.length) return findDeviceWorkface(published, { expectedRuntimeId: receipt.runtimeId, links: [receipt.link] }, signal).catch(() => null)
        } },
      }).catch(async error => {
        const original = await reused
        if (original) return original
        throw error
      })
      return await Promise.race([fresh, reused.then(receipt => receipt ?? fresh)])
    } finally { clearTimeout(timer); superseded.abort() }
  })().finally(() => deviceOpenings.delete(key))
  deviceOpenings.set(key, operation)
  return operation
}

function deviceLinks(input: unknown[]) {
  if (input.some(value => typeof value !== 'string')) throw new Error('Choose original saved device access links.')
  const links = [...new Set(input as string[])].map(readMeshDeviceLink)
  const { offer } = links[0]!
  const device = meshDeviceMapId(offer)
  if (links.some(link => meshDeviceMapId(link.offer) !== device)) {
    throw new Error('The saved links must identify the same encrypted device endpoint.')
  }
  return { offer, device, links: links.map(link => link.url) }
}

function hostWindowId(runtimeId: string, hostId: string) { return 'host:' + JSON.stringify([runtimeId, hostId]) }

async function openHostedCarrier(runtime: RemoteViewRuntime, target: HostedCarrier, expectedRuntimeId: string | undefined,
  directory: string, signal: AbortSignal, candidate: number, selection?: CarrierSelection, openRelay?: OpenRelayView): Promise<RemoteViewSelection> {
  const host: HostedWindow = 'hostId' in target
    ? await runtime.openRemoteHostView(target.hostId, expectedRuntimeId, signal)
    : await (openRelay ?? runtime.openRemoteRelayViews(signal))(target.relayEdgeId, expectedRuntimeId!)
  const signed = host.signed
  const id = signed ? 'route:' + signed.key : hostWindowId(host.runtimeId, 'hostId' in target ? target.hostId : '')
  const partition = signed ? 'persist:amux-remote-route-' + signed.key : 'persist:amux-remote-host-' + encodeURIComponent(host.runtimeId)
  await openDeviceWindow(id, host.runtimeId, partition,
    { runtime: host.runtimeId, ...(signed ? { signed: '1' } : {}) }, directory, { host, signal, selection })
  const transport = host.activeTransport?.()
  return { candidate, runtimeId: host.runtimeId, ...(transport ? { transport } : {}) }
}

export async function openRemoteView(runtime: RemoteViewRuntime, input: unknown, directory = join(import.meta.dirname, '../mobile'), onDeviceConnected?: DeviceConnected): Promise<RemoteViewOpeningReceipt | RemoteViewSelection | undefined> {
  if (typeof input === 'string') { await openMeshDeviceWindow(input, directory, onDeviceConnected); return }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Choose a saved device in Mesh.')
  const target = input as Record<string, unknown>
  const expected = typeof target.expectedRuntimeId === 'string' && target.expectedRuntimeId ? target.expectedRuntimeId : undefined
  if (Array.isArray(target.deviceLinks) && target.deviceLinks.length > 0 &&
      (target.expectedRuntimeId === undefined || expected) &&
      Object.keys(target).every(key => key === 'deviceLinks' || key === 'expectedRuntimeId')) {
    const { offer, device, links } = deviceLinks(target.deviceLinks)
    const opening = { ...(expected ? { expectedRuntimeId: expected } : {}), links }
    return await openDefaultDevice(device, opening, offer.serverId, meshDevicePartition(offer), directory)
  }
  if (typeof target.hostId === 'string' && Object.keys(target).every(key => key === 'hostId' || key === 'expectedRuntimeId') &&
    (target.expectedRuntimeId === undefined || expected)) {
    return await openHostedCarrier(runtime, { hostId: target.hostId }, expected, directory, AbortSignal.timeout(WORKFACE_OPEN_WAIT_MS), 0)
  }
  if (typeof target.relayEdgeId === 'string' && expected && Object.keys(target).every(key => key === 'relayEdgeId' || key === 'expectedRuntimeId')) {
    return await openHostedCarrier(runtime, { relayEdgeId: target.relayEdgeId }, expected, directory, AbortSignal.timeout(WORKFACE_OPEN_WAIT_MS), 0)
  }
  throw new Error('Choose a verified device connection in Mesh.')
}

function readCarrierSelection(input: unknown) {
  if (!input || typeof input !== 'object' || !Object.hasOwn(input, 'candidates')) return
  const { expectedRuntimeId, candidates, ...extra } = input as Record<string, unknown>
  if (typeof expectedRuntimeId !== 'string' || !expectedRuntimeId || Object.keys(extra).length ||
      !Array.isArray(candidates) || candidates.length < 2) throw new Error('Choose saved connections to the verified original Runtime.')
  const targets = candidates.map((value: unknown): RemoteViewCandidate => {
    if (value && typeof value === 'object' && Object.keys(value).length === 1) {
      const { hostId, relayEdgeId, deviceLinks: links } = value as Record<string, unknown>
      if (typeof hostId === 'string' && hostId) return { hostId }
      if (typeof relayEdgeId === 'string' && relayEdgeId) return { relayEdgeId }
      if (Array.isArray(links) && links.length) return { deviceLinks: deviceLinks(links).links }
    }
    throw new Error('Choose an exact saved connection to the original Runtime.')
  })
  return { expectedRuntimeId, targets }
}

function openAcrossCarriers(runtime: RemoteViewRuntime, expectedRuntimeId: string, targets: RemoteViewCandidate[], directory: string) {
  const key = JSON.stringify([expectedRuntimeId, targets])
  const pending = carrierOpenings.get(key)
  if (pending) return pending
  const operation = (async () => {
    const settled = new AbortController()
    const deadline = AbortSignal.timeout(WORKFACE_OPEN_WAIT_MS)
    const signal = AbortSignal.any([deadline, settled.signal])
    const observations = new Map<string, RemoteViewConnectionFailure>()
    function reportDeviceFailures(candidate: number, links: readonly string[], failures: ConnectionFailure<number>[]) {
      for (const failure of failures) {
        const deviceLink = links[failure.candidate]
        if (deviceLink) observations.set(JSON.stringify([candidate, deviceLink, failure.phase]), { ...failure, candidate, deviceLink })
      }
    }
    const warm = targets.some(target => {
      if ('deviceLinks' in target) {
        const records = deviceWindows.get(deviceLinks(target.deviceLinks).device)
        return records && [...records].some(record => record.admitted || record.explicitLink)
      }
      if ('hostId' in target) return Boolean(existingMeshDeviceWindow(hostWindowId(expectedRuntimeId, target.hostId)))
      return [...windows].some(([key, record]) => key.startsWith('route:') && record.hostedRuntimeId === expectedRuntimeId)
    })
    const headStart = warm ? wait(EXISTING_WORKFACE_HEAD_START_MS, undefined, { signal }) : Promise.resolve()
    // Early admission cancels the warm-window head start even if no candidate is waiting on it.
    void headStart.catch(() => {})
    const selection: CarrierSelection = {
      signal,
      beforeFresh: () => headStart,
      claim() { signal.throwIfAborted(); settled.abort() },
    }
    let openRelay: OpenRelayView | undefined
    const opened = targets.map(async (target, candidate): Promise<RemoteViewSelection> => {
      let phase: ConnectionFailure<number>['phase'] = 'transport'
      try {
        if ('deviceLinks' in target) {
          const { offer, device, links } = deviceLinks(target.deviceLinks)
          const intent = { expectedRuntimeId, links }
          const records = [...deviceWindows.get(device) ?? []].filter(record => record.admitted || record.explicitLink)
          phase = 'initial-state'
          const reused = findDeviceWorkface(records, intent, signal).then(original => {
            if (!original || original.record.window.isDestroyed() || signal.aborted) return null
            selection.claim()
            focusDeviceWorkface(original)
            return { candidate, ...original.receipt }
          })
          const original = await Promise.race([reused, headStart.then(() => null)])
          if (original) return original
          signal.throwIfAborted()
          const fresh = openDeviceWindow(undefined, offer.serverId, meshDevicePartition(offer), { opening: JSON.stringify(intent) }, directory, {
            device, selection, opening: { intent, signal, superseded: signal, joinConfirmed(receipt) {
              const published = [...deviceWindows.get(device) ?? []].filter(record => record.admitted && !records.includes(record))
              if (published.length) return findDeviceWorkface(published, { expectedRuntimeId, links: [receipt.link] }, signal).catch(() => null)
            },
              observeFailures(failures) { reportDeviceFailures(candidate, links, failures) } },
          }).then(receipt => {
            reportDeviceFailures(candidate, links, receipt?.failures ?? [])
            return { candidate, link: receipt!.link, runtimeId: expectedRuntimeId }
          }).catch(async error => {
            const original = await reused
            if (original) return original
            throw error
          })
          return await Promise.race([fresh, reused.then(receipt => receipt ?? fresh)])
        }
        const relay = 'relayEdgeId' in target ? (openRelay ??= runtime.openRemoteRelayViews(signal)) : undefined
        return await openHostedCarrier(runtime, target, expectedRuntimeId, directory, signal, candidate,
          { ...selection, beforeFresh: () => { phase = 'initial-state'; return headStart } }, relay)
      } catch (cause) {
        if (!settled.signal.aborted) {
          const code = cause instanceof Error && 'code' in cause ? cause.code : undefined
          if ('deviceLinks' in target && cause instanceof RemoteViewOpeningUnavailable && cause.failures.length) {
            reportDeviceFailures(candidate, target.deviceLinks, cause.failures)
            throw cause
          }
          const stage = code === 'RUNTIME_OWNER_MISMATCH' ? 'identity'
            : code === 'HOST_ROUTE_NOT_DELEGATED' || code === 'HOST_ROUTE_UNKNOWN' ? 'workface-access' : phase
          const outcome = !deadline.aborted && (stage === 'identity' || stage === 'workface-access') ? 'failed' : 'unconfirmed'
          observations.set(String(candidate), { candidate, phase: stage, outcome })
        }
        throw cause
      }
    })
    try {
      const chosen = await Promise.any(opened)
      const failures = [...observations.values()].filter(failure => failure.candidate !== chosen.candidate || failure.deviceLink !== undefined)
      return { ...chosen, ...(failures.length ? { failures } : {}) }
    } catch {
      throw new RemoteViewOpeningUnavailable('The saved connections could not confirm the original workface. Try an individual connection from Devices.', [...observations.values()])
    } finally { settled.abort() }
  })().finally(() => carrierOpenings.delete(key))
  carrierOpenings.set(key, operation)
  return operation
}

export async function openRemoteViewForDevices(...args: Parameters<typeof openRemoteView>): Promise<RemoteViewOpeningResult | undefined> {
  try {
    const [runtime, input, directory = join(import.meta.dirname, '../mobile')] = args
    const selection = readCarrierSelection(input)
    return selection ? await openAcrossCarriers(runtime, selection.expectedRuntimeId, selection.targets, directory) : await openRemoteView(...args)
  }
  catch (error) {
    // Electron transmits only an exception message. Project the typed failure for the existing Devices caller.
    if (error instanceof RemoteViewOpeningUnavailable) return { unavailable: error.message, failures: error.failures }
    throw error
  }
}

async function openDeviceWindow(url: string | undefined, title: string, partition: string, input: Record<string, string>, directory: string,
  { host, device, opening, selection, signal, onDeviceConnected }: { host?: HostedWindow; device?: string; opening?: DefaultOpening; selection?: CarrierSelection | undefined; signal?: AbortSignal; onDeviceConnected?: DeviceConnected | undefined }): Promise<RemoteViewOpeningReceipt | undefined> {
  const existing = url ? windows.get(url) : undefined
  if (existing && (!device || existing.explicitLink) && !existing.window.isDestroyed()) {
    if (onDeviceConnected) existing.onDeviceConnected = onDeviceConnected
    const receipt = await observeRead(existing.loaded, selection?.signal ?? signal)
    if (host && existing.currentReader?.() !== host.originalOwnerInstanceId)
      throw existing.readerIssue?.() ?? new AgentMuxError('The original workface reader is reconnecting. Its window and draft are retained.', 'CONTROL_UNAVAILABLE')
    selection?.claim()
    existing.window.show(); existing.window.focus()
    return receipt
  }
  if (selection) {
    await selection.beforeFresh()
    selection.signal.throwIfAborted()
  }
  signal?.throwIfAborted()
  const window = new BrowserWindow({ title: 'Remote View · ' + title, width: 1060, height: 760, show: false,
    webPreferences: { partition, ...(host || opening || onDeviceConnected ? { preload: join(import.meta.dirname, '../preload/remote-view.cjs') } : {}), sandbox: true, contextIsolation: true, nodeIntegration: false } })
  let record: DeviceWindow | undefined
  window.once('closed', () => {
    if (url && windows.get(url)?.window === window) windows.delete(url)
    const adoptedLink = record?.admitted?.link
    if (adoptedLink && windows.get(adoptedLink)?.window === window) windows.delete(adoptedLink)
    if (device && record) {
      const entries = deviceWindows.get(device)
      entries?.delete(record)
      if (entries?.size === 0) deviceWindows.delete(device)
    }
  })
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('will-redirect', event => event.preventDefault())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  let notifyAdoption: ((adopted: boolean) => void) | undefined
  const adoption = selection ? new Promise<boolean>(resolve => { notifyAdoption = resolve }) : undefined
  try {
    const entry = join(directory, 'device.html')
    if (url && onDeviceConnected) {
      const contents = window.webContents
      const entryUrl = pathToFileURL(entry).href
      contents.ipc.handle('remote-view:device-connected', (event) => {
        if (event.sender !== contents || event.senderFrame !== contents.mainFrame || event.senderFrame?.url.split('#', 1)[0] !== entryUrl) return
        contents.ipc.removeHandler('remote-view:device-connected')
        const notify = record?.onDeviceConnected
        if (record) delete record.onDeviceConnected
        notify?.(url)
      })
    }
    const hostReady = host?.attach(window, entry, adoption)
    const admitted = opening ? readDeviceOpening(window, entry, opening, adoption) : Promise.resolve(undefined)
    const document = window.loadFile(entry, { hash: new URLSearchParams(input).toString() })
    const loaded = Promise.all([document, admitted, hostReady]).then(([, receipt]) => receipt)
    const links = opening?.intent.links ?? (device && url ? [url] : [])
    record = { window, loaded, documentUrl: pathToFileURL(entry).href, origins: links.map(link => new URL(link).origin),
      ...(host ? { hostedRuntimeId: host.runtimeId, currentReader: host.currentReader, readerIssue: host.readerIssue } : {}),
      ...(device && url ? { explicitLink: url } : {}), ...(onDeviceConnected ? { onDeviceConnected } : {}) }
    if (url && !selection) windows.set(url, record)
    if (device) {
      const entries = deviceWindows.get(device) ?? new Set<DeviceWindow>()
      entries.add(record)
      deviceWindows.set(device, entries)
    }
    const receipt = await observeRead(loaded, selection?.signal ?? opening?.signal ?? signal)
    if (opening && receipt) {
      opening.signal.throwIfAborted()
      const joining = opening.joinConfirmed(receipt)
      if (joining) {
        const original = await joining
        opening.superseded.throwIfAborted()
        if (original && !original.record.window.isDestroyed()) {
          selection?.claim()
          focusDeviceWorkface(original)
          notifyAdoption?.(false)
          window.destroy()
          return receipt
        }
      }
      // A completed admission can still be shown if an optional reuse read used the remaining budget.
    }
    const publishedHost = url && selection && host ? windows.get(url) : undefined
    selection?.claim()
    if (publishedHost && !publishedHost.window.isDestroyed() && publishedHost.currentReader?.() === host?.originalOwnerInstanceId) {
      publishedHost.window.show(); publishedHost.window.focus()
      notifyAdoption?.(false)
      window.destroy()
      return receipt
    }
    if (receipt) retainDeviceAdmission(record, receipt)
    if (url && selection) windows.set(url, record)
    window.show()
    notifyAdoption?.(true)
    return receipt
  } catch (cause) {
    notifyAdoption?.(false)
    if (!window.isDestroyed()) window.destroy()
    throw cause
  }
}

function readDeviceOpening(window: BrowserWindow, entry: string, { intent: opening, signal, observeFailures }: DefaultOpening,
  adopted?: Promise<boolean>): Promise<RemoteViewOpeningReceipt> {
  const contents = window.webContents
  const entryUrl = pathToFileURL(entry).href
  const verifies = (event: IpcMainInvokeEvent) => event.sender === contents && event.senderFrame === contents.mainFrame &&
    event.senderFrame?.url.split('#', 1)[0] === entryUrl
  const readFailures = (observation: unknown) => readConnectionFailures(observation, (index): index is number =>
    typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 && index < opening.links.length, opening.links.length)
  return new Promise<RemoteViewOpeningReceipt>((resolve, reject) => {
    let observedFailures: ConnectionFailure<number>[] = []
    function dispose() {
      signal.removeEventListener('abort', aborted)
      window.removeListener('closed', closed)
      if (!contents.isDestroyed()) {
        contents.ipc.removeHandler('remote-view:admitted')
        contents.ipc.removeHandler('remote-view:opening-phases')
        contents.ipc.removeHandler('remote-view:opening-unavailable')
      }
    }
    function fail(message: string) { dispose(); reject(new Error(message)) }
    const closed = () => fail('This Remote View opening was cancelled. The saved device is retained.')
    const aborted = () => { dispose(); reject(signal.reason) }
    signal.addEventListener('abort', aborted, { once: true })
    window.once('closed', closed)
    contents.ipc.handle('remote-view:admitted', (event, runtimeId: unknown, link: unknown, observation: unknown) => {
      if (!verifies(event)) return false
      if (typeof runtimeId !== 'string' || !runtimeId || opening.expectedRuntimeId && runtimeId !== opening.expectedRuntimeId ||
          typeof link !== 'string' || !opening.links.includes(link)) {
        fail('The workface reply belongs to a different device or saved connection.')
        return false
      }
      const failures = readFailures(observation)
      dispose()
      resolve({ runtimeId, link, ...(failures?.length ? { failures } : {}) })
      return adopted ?? true
    })
    contents.ipc.handle('remote-view:opening-phases', (event, observation: unknown) => {
      if (!verifies(event)) return
      const failures = readFailures(observation)
      if (failures) observeFailures(observedFailures = failures)
    })
    contents.ipc.handle('remote-view:opening-unavailable', (event, message: unknown, observation: unknown) => {
      if (!verifies(event)) return
      dispose()
      reject(new RemoteViewOpeningUnavailable(
        typeof message === 'string' ? message : 'The saved connections could not open the original workface.',
        readFailures(observation) ?? observedFailures))
    })
  })
}
