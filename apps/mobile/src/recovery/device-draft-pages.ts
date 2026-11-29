import { randomClientRequestId } from '@agentmux/core/relay-hosted'
import { DEVICE_WORKFACE_KEY } from './device-storage-lock'

export type DeviceStorage = Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem' | 'key' | 'length'>>
export type TextBucket = 'drafts' | 'moteTextSources' | 'attachmentDrafts'
export type TextValue = { bucket: TextBucket; key: string; value: string | null; restoreBase?: boolean; added?: boolean }
type DraftPage = [TextBucket, string, string | null, number]
const format = 'agentmux.mobile-draft-pages.v1'
export type PreparedDraft = { recordId: string | null; text?: TextValue[]; raw?: string; confirmed?: () => void }
export type DraftPageIndex = { parent?: string; storage: typeof format; base: string; publication: string; revision: number; bytes: number; changes: DraftPage[] }
const prefix = DEVICE_WORKFACE_KEY + '/'
const uncertain = DEVICE_WORKFACE_KEY + '.unconfirmed/'
const token = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value)
const address = (bucket: TextBucket, key: string) => JSON.stringify([bucket, key])
export const isTextBucket = (bucket: unknown): bucket is TextBucket => bucket === 'drafts' || bucket === 'moteTextSources' || bucket === 'attachmentDrafts'
const validAddress = (bucket: unknown, key: unknown) => isTextBucket(bucket) && typeof key === 'string' && key.length > 0 && key.length <= 256
const unreadable = () => new Error('设备工作面的草稿索引或原始数据页暂不可读。')

export function draftPageIndex(value: unknown): DraftPageIndex | undefined {
  if (!value || typeof value !== 'object' || !('storage' in value) || value.storage !== format) return
  const index = value as DraftPageIndex
  if (!token(index.base) || index.parent !== undefined && !token(index.parent) || !token(index.publication) || !Number.isSafeInteger(index.bytes) || index.bytes < 0 || !Number.isSafeInteger(index.revision) || index.revision < 0 ||
      !Array.isArray(index.changes) || index.changes.length > 2) throw unreadable()
  const seen = new Set<string>()
  for (const entry of index.changes) {
    if (!Array.isArray(entry) || entry.length !== 4 || !Number.isSafeInteger(entry[3]) || entry[3] < 0 || !validAddress(entry[0], entry[1]) || entry[2] !== null && !token(entry[2])) throw unreadable()
    const id = address(entry[0], entry[1])
    if (seen.has(id)) throw unreadable()
    seen.add(id)
  }
  return index
}

function pointer(raw: string): [string, number] {
  const entry: unknown = JSON.parse(raw)
  if (!Array.isArray(entry) || entry.length !== 2 || !token(entry[0]) || !Number.isSafeInteger(entry[1]) || entry[1] < 0) throw unreadable()
  return [entry[0], entry[1]]
}

export function readDraftPage(storage: DeviceStorage, id: string): string {
  const page = storage.getItem(prefix + id)
  if (page === null) throw unreadable()
  return page
}

/** A cold open walks only this generation's stored draft pointers. The index decides its last transaction. */
export function storedDraftPages(storage: DeviceStorage, index: DraftPageIndex): DraftPage[] {
  if (!storage.key || storage.length === undefined) throw unreadable()
  const pages = new Map(index.changes.map(entry => [address(entry[0], entry[1]), entry]))
  const directory = prefix + index.base + '/'
  for (let i = 0; i < storage.length; i++) {
    const name = storage.key(i)
    if (!name?.startsWith(directory)) continue
    const id = name.slice(directory.length)
    if (pages.has(id)) continue
    const pair: unknown = JSON.parse(id), original = storage.getItem(name)
    if (!Array.isArray(pair) || pair.length !== 2 || !validAddress(pair[0], pair[1]) || original === null) throw unreadable()
    pages.set(id, [pair[0], pair[1], ...pointer(original)])
  }
  return [...pages.values()].sort((left, right) => left[3] - right[3])
}

/** Unacknowledged text remains exportable under its original device record even if a competing index wins. */
export function confirmDraftPublication(storage: DeviceStorage, publication: string): void {
  try { storage.removeItem?.(uncertain + publication) } catch { /* A later read of the same committed head can finish this cleanup. */ }
}

export function hasPreparedDrafts(storage: DeviceStorage): boolean {
  for (let i = 0; i < (storage.length ?? 0); i++) if (storage.key?.(i)?.startsWith(uncertain)) return true
  return false
}

export function unconfirmedDraftText(storage: DeviceStorage, recordId: string | null, publication?: string): TextValue[] {
  const retained: TextValue[] = []
  for (let i = 0; i < (storage.length ?? 0); i++) {
    const name = storage.key?.(i)
    if (!name?.startsWith(uncertain) || name === uncertain + publication) continue
    const raw = storage.getItem(name)
    if (!raw) continue
    const original = JSON.parse(raw) as { recordId: string | null; changes: TextValue[] }
    if (original.recordId !== recordId) continue
    if (!Array.isArray(original.changes) || original.changes.length > 2) throw unreadable()
    for (const edit of original.changes) {
      if (!validAddress(edit.bucket, edit.key) || edit.value !== null && typeof edit.value !== 'string') throw unreadable()
      if (edit.value !== null) retained.push(edit)
    }
  }
  return retained
}

/** Prepare the new bodies first. Publishing the bounded index commits both the draft and its Mote source. */
export function publishDraftPages(storage: DeviceStorage, previous: DraftPageIndex | undefined, base: string | undefined, bytes: number, changes: TextValue[], awaiting?: PreparedDraft): string {
  const written: string[] = [], superseded: string[] = []
  const store = (value: string) => {
    const id = randomClientRequestId()
    storage.setItem(prefix + id, value)
    written.push(id)
    return id
  }
  const remove = (name: string) => { try { storage.removeItem?.(name) } catch { /* Unreferenced pages can be collected after the next full save. */ } }
  let next: DraftPageIndex, raw: string, pending: string | undefined
  try {
    if (previous && base === undefined) for (const [bucket, key, id, order] of previous.changes) {
      const location = prefix + previous.base + '/' + address(bucket, key)
      const prior = storage.getItem(location)
      const committed = id === null ? null : JSON.stringify([id, order])
      if (prior === committed) continue
      if (committed === null) storage.removeItem!(location)
      else storage.setItem(location, committed)
      if (prior) superseded.push(pointer(prior)[0])
    }
    const generation = base === undefined ? previous!.base : store(base)
    const revision = (previous?.revision ?? 0) + 1
    next = { storage: format, base: generation, publication: randomClientRequestId(), ...(previous ? { parent: previous.publication } : {}), revision, bytes,
      changes: changes.map(({ bucket, key, value, restoreBase, added }) => {
        const prior = added || base !== undefined ? null : storage.getItem(prefix + generation + '/' + address(bucket, key))
        return [bucket, key, restoreBase ? null : store(JSON.stringify(value)), prior ? pointer(prior)[1] : revision]
      }) }
    raw = JSON.stringify(next)
    if (awaiting) {
      pending = uncertain + next.publication
      storage.setItem(pending, JSON.stringify({ recordId: awaiting.recordId, changes: (awaiting.text ?? []).map(({ bucket, key, value }) => ({ bucket, key, value })) }))
      awaiting.raw = raw
    } else storage.setItem(DEVICE_WORKFACE_KEY, raw)
  } catch (error) {
    if (pending) remove(pending)
    for (const id of written) remove(prefix + id)
    throw error
  }
  const collect = () => {
    if (pending) remove(pending)
    for (const id of superseded) remove(prefix + id)
  }
  if (awaiting) awaiting.confirmed = collect
  else collect()
  if (!awaiting && base !== undefined) collectDraftGeneration(storage, next)
  return raw
}

/** Only collect during serialized publication of the current confirmed generation. */
export function collectDraftGeneration(storage: DeviceStorage, current: DraftPageIndex): void {
  if (!storage.key) return
  try {
    const keep = new Set([current.base, ...storedDraftPages(storage, current).map(entry => entry[2])])
    const directory = prefix + current.base + '/'
    for (let i = (storage.length ?? 0) - 1; i >= 0; i--) {
      const name = storage.key(i)
      if (name?.startsWith(prefix) && !name.startsWith(directory) && !keep.has(name.slice(prefix.length))) storage.removeItem?.(name)
    }
  } catch { /* The committed data remains readable when optional collection fails. */ }
}
