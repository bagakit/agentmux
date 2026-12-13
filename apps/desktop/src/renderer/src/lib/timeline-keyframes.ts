import { useCallback, useSyncExternalStore } from 'react'
import { forgetTimelineFrames, type TimelineFrame } from './timeline-film'

// Disposable, opt-in local previews. Only the small index is read on startup.
// A cache miss cannot change a timeline, report, Session or Run.
export type Keyframe = { key: string; owner: string; source: string; at: number; digest: string }
const PREFERENCE = 'agentmux.timeline.keyframes.v1'
const INVALIDATE = PREFERENCE + '.revision'
const MAX_AGE = 24 * 60 * 60 * 1000
const LIMIT = 96
const empty: readonly Keyframe[] = []
const watchers = new Map<string, Set<() => void>>()
const entries = new Map<string, readonly Keyframe[]>()
let expiry: ReturnType<typeof setTimeout> | undefined
let opening: Promise<IDBDatabase> | undefined
let generation = 0
let initialized = false
let consent: string | null = null
let state = { enabled: false, count: 0, issue: '' }
function emit(scope: string) { watchers.get(scope)?.forEach(callback => callback()) }
function subscribe(scope: string, callback: () => void) {
  const group = watchers.get(scope) ?? new Set()
  watchers.set(scope, group)
  group.add(callback)
  return () => {
    group.delete(callback)
    if (!group.size) watchers.delete(scope)
  }
}
function publish(all: readonly Keyframe[], issue = '') {
  clearTimeout(expiry)
  const removed = new Set<string>()
  for (const frames of entries.values()) for (const frame of frames) removed.add('auto:' + frame.key)
  for (const frame of all) removed.delete('auto:' + frame.key)
  if (removed.size && typeof document !== 'undefined') forgetTimelineFrames(document, removed)
  const next = new Map<string, Keyframe[]>()
  for (const frame of all) {
    const group = next.get(frame.owner) ?? []
    group.push(frame)
    next.set(frame.owner, group)
  }
  const changed = new Set<string>()
  for (const owner of entries.keys()) if (!next.has(owner)) { entries.delete(owner); changed.add(owner) }
  for (const [owner, frames] of next) {
    const old = entries.get(owner)
    if (old && old.length === frames.length && frames.every((frame, i) => old[i]?.key === frame.key)) continue
    entries.set(owner, frames)
    changed.add(owner)
  }
  if (all.length) expiry = setTimeout(refresh, Math.max(1, Math.min(MAX_AGE, all[0]!.at + MAX_AGE - Date.now() + 1)))
  state = { ...state, count: all.length, issue }
  changed.forEach(emit)
  emit('status')
}

function database() {
  return opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(PREFERENCE, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('frames')
      request.result.createObjectStore('index', { keyPath: 'key' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }).catch(error => { opening = undefined; throw error })
}

export function trimKeyframes(rows: readonly Keyframe[], now: number) {
  return rows.filter(row => row.at > now - MAX_AGE && row.at <= now)
    .sort((a, b) => a.at - b.at).slice(-LIMIT)
}

function failure() {
  publish([], 'Local preview storage is unavailable. Retry or turn off capture to clear saved previews.')
}

// A single serialized transaction keeps pixels and index together across windows.
// Re-check consent after async steps so pending work cannot undo a clear.
async function update(clear: boolean, add?: { frame: Keyframe; image: Blob }) {
  const start = generation, grant = consent
  try {
    const db = await database()
    if (generation !== start || localStorage.getItem(PREFERENCE) !== grant) return
    const tx = db.transaction(['index', 'frames'], 'readwrite')
    const index = tx.objectStore('index'), frames = tx.objectStore('frames')
    let selected: Keyframe[] = [], changed = clear
    if (clear) {
      frames.clear()
      index.clear()
    } else {
      const request = index.getAll()
      request.onsuccess = () => {
        if (start !== generation || localStorage.getItem(PREFERENCE) !== grant) return
        const all = request.result as (Keyframe & { grant: string })[]
        const now = Date.now()
        selected = trimKeyframes(all.filter(row => row.grant === grant), now)
        if (add && start === generation && state.enabled && !selected.some(f => f.owner === add.frame.owner &&
            f.source === add.frame.source && (f.digest === add.frame.digest || f.at > add.frame.at - 12000))) {
          selected = trimKeyframes([...selected, add.frame], now)
          if (selected.includes(add.frame)) {
            index.put({ ...add.frame, grant })
            frames.put(add.image, add.frame.key)
            changed = true
          }
        }
        const keep = new Set(selected.map(row => row.key))
        for (const row of all) if (!keep.has(row.key)) {
          frames.delete(row.key)
          index.delete(row.key)
          changed = true
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
    })
    if (start === generation && localStorage.getItem(PREFERENCE) === grant) {
      if (clear) { localStorage.removeItem(PREFERENCE); consent = null }
      publish(selected)
    }
    if (changed) localStorage.setItem(INVALIDATE, crypto.randomUUID())
  } catch { if (start === generation) failure() }
}
function refresh() { if (state.enabled) void update(false) }
function applyPreference(value: string | null) {
  const enabled = !!value?.startsWith('on:')
  const changed = enabled !== state.enabled
  consent = value
  generation++
  state = { enabled, count: 0, issue: '' }
  publish([])
  if (changed) emit('enabled')
  refresh()
}
function initialize() {
  if (initialized || typeof window === 'undefined') return
  initialized = true
  try {
    const saved = localStorage.getItem(PREFERENCE)
    if (saved) applyPreference(saved)
    if (saved === 'clear') void update(true)
    window.addEventListener('storage', e => {
      if (e.key === PREFERENCE || e.key === null) applyPreference(localStorage.getItem(PREFERENCE))
      if (e.key === INVALIDATE) refresh()
    })
  } catch { /* No opt-in. Do not open a database. */ }
}
export function configureKeyframes(enabled: boolean) {
  initialize()
  try {
    const value = enabled ? 'on:' + crypto.randomUUID() : 'clear'
    localStorage.setItem(PREFERENCE, value)
    applyPreference(value)
    if (!enabled) void update(true)
  } catch { applyPreference(null); failure() }
}

const subscribeStatus = (cb: () => void) => { initialize(); return subscribe('status', cb) }
export function useKeyframeStatus() { return useSyncExternalStore(subscribeStatus, () => state) }
const subscribeEnabled = (cb: () => void) => { initialize(); return subscribe('enabled', cb) }
export function useKeyframesEnabled() { return useSyncExternalStore(subscribeEnabled, () => state.enabled) }
export function useKeyframes(owner: string | undefined) {
  return useSyncExternalStore(useCallback((cb: () => void) => {
    if (!owner) return () => {}
    initialize()
    return subscribe(owner, cb)
  }, [owner]), () => owner ? entries.get(owner) ?? empty : empty)
}

export function keyframeEpoch() {
  try { if (state.enabled && !state.issue && consent === localStorage.getItem(PREFERENCE)) return generation }
  catch { /* A missing preference never authorizes capture. */ }
  return null
}
export async function saveKeyframe(epoch: number, owner: string, source: string, at: number, bytes: Uint8Array) {
  if (epoch !== keyframeEpoch() || !bytes.byteLength || bytes.byteLength > 128 * 1024) return
  const pixels = bytes.slice()
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', pixels))).join('.')
  if (epoch !== keyframeEpoch()) return
  await update(false, { frame: { key: crypto.randomUUID(), owner, source, at, digest }, image: new Blob([pixels], { type: 'image/jpeg' }) })
}
export function storedTimelineFrame(row: Keyframe): TimelineFrame {
  const valid = () => keyframeEpoch() !== null && Date.now() - row.at < MAX_AGE && (entries.get(row.owner)?.some(f => f.key === row.key) ?? false)
  return {
    key: 'auto:' + row.key, label: 'Auto · ' + new Date(row.at).toLocaleTimeString(),
    async load() {
      if (!valid()) return null
      const db = await database()
      return new Promise<Blob | null>((resolve, reject) => {
        const request = db.transaction('frames').objectStore('frames').get(row.key)
        request.onsuccess = () => resolve(valid() ? request.result ?? null : null)
        request.onerror = () => reject(request.error)
      })
    }
  }
}
