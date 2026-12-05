import { useCallback, useSyncExternalStore } from 'react'
import type { AppWindowDescriptor, AppWindowTarget } from '@agentmux/core/control'
import type { WorkbenchReturnContext, WorkbenchWindowDocument } from '../../../shared/workbench-windows'

export type WorkbenchSurface = Extract<AppWindowTarget, { kind: 'surface' }>['surface']
export type WorkbenchWindowPlacement = { destination: HTMLElement; window: WorkbenchWindowDocument; returnContext?: WorkbenchReturnContext | null }
export type WorkbenchHost = {
  target: AppWindowTarget
  host: HTMLElement
  getReturnContext?(): WorkbenchReturnContext | null
  place(placement: WorkbenchWindowPlacement | null): Promise<void>
}
const hosts = new Map<string, WorkbenchHost>()
// Main announces the window target before its request. Only its exact host can
// complete preparation. Registering a portal doesn't change window placement.
const hostWaiters = new Map<string, Set<(entry: WorkbenchHost) => void>>()
const placements = new Map<string, WorkbenchWindowPlacement>()
const placementRequests = new Map<string, object>()
const listeners = new Set<() => void>()
const surfaceListeners = { survey: new Set<() => void>(), recall: new Set<() => void>() }
function surfaceDocumentChanged(target: AppWindowTarget, previous: Document): void {
  if (target.kind === 'surface' && previous !== workbenchSurfaceDocument(target.surface)) {
    for (const listener of surfaceListeners[target.surface]) listener()
  }
}
const documents = new Map<Document, WorkbenchWindowDocument>()
const nativeVisibility = new Map<Document, boolean>()
const nativePlacementDocuments = new WeakMap<WorkbenchWindowPlacement, 'current' | 'retired'>()
const documentListeners = new Map<Document, Set<() => void>>()
const documentChanged = (doc: Document) => { for (const listener of documentListeners.get(doc) ?? []) listener() }
// One read-only callback to the original App's local workface-view owner.
let navigationStampReader: (() => object | undefined) | null = null
export function registerWorkbenchNavigationStamp(read: () => object | undefined): () => void {
  navigationStampReader = read
  return () => { if (navigationStampReader === read) navigationStampReader = null }
}
export function workbenchNavigationStamp(): object | null { return navigationStampReader?.() ?? null }
let revision = 0
export const workbenchTargetKey = (target: AppWindowTarget): string => JSON.stringify(target)
const changed = () => { revision++; for (const listener of listeners) listener() }
export function subscribeWorkbenchWindows(listener: () => void): () => void { listeners.add(listener); return () => listeners.delete(listener) }
export function useWorkbenchWindowRevision(): number { return useSyncExternalStore(subscribeWorkbenchWindows, () => revision) }
export function registerWorkbenchHost(entry: WorkbenchHost): () => void {
  const key = workbenchTargetKey(entry.target)
  const previous = hosts.get(key)
  if (previous && previous.host !== entry.host) throw new Error('Original workface host is ambiguous; no duplicate window was created.')
  hosts.set(key, entry)
  for (const ready of hostWaiters.get(key) ?? []) ready(entry)
  if (entry.target.kind === 'surface') surfaceDocumentChanged(entry.target, previous?.host.ownerDocument ?? document)
  return () => {
    if (hosts.get(key) !== entry) return
    hosts.delete(key)
    surfaceDocumentChanged(entry.target, entry.host.ownerDocument)
  }
}
export function originalWorkbenchHost(target: AppWindowTarget): WorkbenchHost | null { return hosts.get(workbenchTargetKey(target)) ?? null }
export function workbenchWindowPlacement(target: AppWindowTarget | null): WorkbenchWindowPlacement | null {
  return target ? placements.get(workbenchTargetKey(target)) ?? null : null
}
const surfaceTargets = { survey: { kind: 'surface', surface: 'survey' }, recall: { kind: 'surface', surface: 'recall' } } as const
/** The committed owner document, including while an opening or return is pending. */
export function workbenchSurfaceDocument(surface?: string): Document {
  if (surface === 'survey' || surface === 'recall') return originalWorkbenchHost(surfaceTargets[surface])?.host.ownerDocument ?? document
  return document
}
export function isWorkbenchSurfaceDetached(surface: WorkbenchSurface): boolean { return typeof document !== 'undefined' && workbenchSurfaceDocument(surface) !== document }
export function subscribeWorkbenchSurfaceDocument(surface: string | undefined, listener: () => void): () => void {
  if (surface !== 'survey' && surface !== 'recall') return () => {}
  const consumers = surfaceListeners[surface]
  consumers.add(listener)
  return () => { consumers.delete(listener) }
}
export function useWorkbenchSurfaceDocument(surface?: string): Document {
  const subscribe = useCallback((listener: () => void) => subscribeWorkbenchSurfaceDocument(surface, listener), [surface])
  return useSyncExternalStore(subscribe, () => workbenchSurfaceDocument(surface))
}
export function useWorkbenchSurfaceDetached(surface: WorkbenchSurface): boolean { return useWorkbenchSurfaceDocument(surface) !== document }

/** Remaining exact placements keep their original window's presentation in place. */
export function workbenchDocumentHasPlacement(doc: Document): boolean {
  return [...placements.values()].some(placement => placement.destination.ownerDocument === doc)
}
export async function placeWorkbenchWindow(target: AppWindowTarget, placement: WorkbenchWindowPlacement | null): Promise<void> {
  const entry = originalWorkbenchHost(target)
  if (!entry) throw new Error('The original workface host is not yet available. Its original Session and saved layout remain.')
  const key = workbenchTargetKey(target), previous = placements.get(key), request = {}
  placementRequests.set(key, request)
  if (placement) placements.set(key, placement); else placements.delete(key)
  const previousDocument = entry.host.ownerDocument
  changed()
  try { await entry.place(placement) }
  catch (error) {
    if (placementRequests.get(key) === request) {
      if (previous) placements.set(key, previous); else placements.delete(key)
      changed()
    }
    throw error
  } finally {
    if (placementRequests.get(key) === request) placementRequests.delete(key)
    // Observe the actual adoption, including when a transfer reply was lost.
    surfaceDocumentChanged(target, previousDocument)
  }
}
export function registerWorkbenchDocument(doc: Document, identity: WorkbenchWindowDocument): () => void {
  documents.set(doc, identity)
  const onVisibilityChanged = () => documentChanged(doc)
  doc.addEventListener('visibilitychange', onVisibilityChanged)
  documentChanged(doc); changed()
  return () => { if (documents.get(doc) === identity) { doc.removeEventListener('visibilitychange', onVisibilityChanged); documents.delete(doc); nativeVisibility.delete(doc); documentChanged(doc); changed() } }
}
/** Only Main can retire a previously observed native generation of the same window and target. */
export function observeWorkbenchNativeVisibility(windows: readonly AppWindowDescriptor[]): void {
  const observedById = new Map(windows.map(window => [window.windowId, window]))
  for (const [key, placement] of placements) {
    const observed = observedById.get(placement.window.windowId)
    if (observed?.documentGeneration === undefined || !observed.target || workbenchTargetKey(observed.target) !== key) continue
    const previous = nativePlacementDocuments.get(placement)
    if (previous === 'retired') continue
    if (observed.documentGeneration === placement.window.documentGeneration) nativePlacementDocuments.set(placement, 'current')
    else if (previous === 'current') {
      // Main sends null when this exact window has no current native document.
      nativePlacementDocuments.set(placement, 'retired')
      documentChanged(placement.destination.ownerDocument)
    }
  }
  for (const [doc, identity] of documents) {
    const observed = observedById.get(identity.windowId)
    if (!observed || observed.documentGeneration !== identity.documentGeneration || observed.presentation !== 'visible' && observed.presentation !== 'hidden') continue
    const visible = observed.presentation === 'visible'
    if (nativeVisibility.get(doc) !== visible) { nativeVisibility.set(doc, visible); documentChanged(doc) }
  }
}
export function workbenchDocumentVisible(doc: Document): boolean {
  return !doc.defaultView?.closed && doc.visibilityState !== 'hidden' && nativeVisibility.get(doc) !== false
}
/** A visibility update wakes only consumers of that actual document. */
function useDocumentSubscription(doc: Document) {
  return useCallback((listener: () => void) => {
    let consumers = documentListeners.get(doc)
    if (!consumers) { consumers = new Set(); documentListeners.set(doc, consumers) }
    consumers.add(listener)
    return () => { consumers.delete(listener); if (!consumers.size && documentListeners.get(doc) === consumers) documentListeners.delete(doc) }
  }, [doc])
}
export function useWorkbenchDocumentVisibility(doc: Document): boolean {
  return useSyncExternalStore(useDocumentSubscription(doc), () => workbenchDocumentVisible(doc))
}
export function useWorkbenchPlacementDocument(placement: WorkbenchWindowPlacement): 'connected' | 'unconfirmed' | 'retired' {
  const doc = placement.destination.ownerDocument
  return useSyncExternalStore(useDocumentSubscription(doc), () => {
    if (nativePlacementDocuments.get(placement) === 'retired') return 'retired'
    const identity = workbenchDocumentIdentity(doc)
    return identity?.windowId === placement.window.windowId && identity.documentGeneration === placement.window.documentGeneration
      ? 'connected' : 'unconfirmed'
  })
}
export function workbenchDocumentIdentity(doc: Document): WorkbenchWindowDocument | null { return documents.get(doc) ?? null }
export function workbenchDocuments(): readonly Document[] { return [...documents.keys()].filter(doc => !doc.defaultView?.closed) }
export function focusedWorkbenchDocument(): Document {
  return workbenchDocuments().find(doc => doc.hasFocus()) ?? document
}
export async function awaitOriginalWorkbenchHost(target: AppWindowTarget, signal?: AbortSignal): Promise<WorkbenchHost> {
  const current = originalWorkbenchHost(target)
  if (current) return current
  return new Promise((resolve, reject) => {
    const key = workbenchTargetKey(target)
    const waiting = hostWaiters.get(key) ?? new Set<(entry: WorkbenchHost) => void>()
    const cleanup = () => {
      signal?.removeEventListener('abort', aborted)
      waiting.delete(ready)
      if (!waiting.size) hostWaiters.delete(key)
    }
    const ready = (entry: WorkbenchHost) => { cleanup(); resolve(entry) }
    const aborted = () => { cleanup(); reject(new Error('Original workface observation ended; saved layout and Sessions remain.')) }
    waiting.add(ready)
    hostWaiters.set(key, waiting)
    signal?.addEventListener('abort', aborted, { once: true })
    if (signal?.aborted) aborted()
  })
}

const documentReturnListeners = new Set<(source: Document, destination: Document) => void>()
export function observeWorkbenchDocumentReturn(listener: (source: Document, destination: Document) => void): () => void {
  documentReturnListeners.add(listener); return () => documentReturnListeners.delete(listener)
}
/** A confirmed original host return, before its native shell can close. */
export function workbenchDocumentReturning(source: Document, destination: Document): void {
  for (const listener of documentReturnListeners) listener(source, destination)
}
