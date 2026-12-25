import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'

/** Bytes are estimates of mapped blocks plus the unmapped allocation.
 * sharedBytes counts repeated allocations, never a deletion estimate. */
export interface StorageReading {
  bytes: number
  logicalBytes: number
  allocatedBytes: number
  sharedBytes: number
  fallbackBytes: number
  files: number
  complete: boolean
}

export interface StorageGroup extends StorageReading {
  id: string
  label: string
}

export interface StorageSnapshot extends StorageReading {
  observedAt: number
  groups: StorageGroup[]
}

export interface StorageObservation {
  latest: StorageSnapshot | null
  previous: StorageSnapshot | null
  scanning: boolean
  scannedFiles: number
  error: string | null
}

function invalid(): never { throw new AgentMuxError('Invalid storage observation.', 'CONTROL_PROTOCOL_ERROR') }
function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : invalid()
}
function text(value: unknown, limit = 256): string {
  return typeof value === 'string' && value.length <= limit && value.trim() && !value.includes('\0') ? value : invalid()
}
const counters = ['bytes', 'logicalBytes', 'allocatedBytes', 'sharedBytes', 'fallbackBytes', 'files'] as const
const readingFields = [...counters, 'complete']
function reading(value: Record<string, unknown>): StorageReading {
  if (typeof value.complete !== 'boolean') invalid()
  const bytes = count(value.bytes), allocatedBytes = count(value.allocatedBytes)
  const sharedBytes = count(value.sharedBytes), fallbackBytes = count(value.fallbackBytes)
  if (bytes + sharedBytes !== allocatedBytes || fallbackBytes > bytes) invalid()
  return { bytes, logicalBytes: count(value.logicalBytes), allocatedBytes, sharedBytes, fallbackBytes,
    files: count(value.files), complete: value.complete }
}
function snapshot(raw: unknown): StorageSnapshot | null {
  if (raw === null) return null
  const value = rpcRecord(raw, [...readingFields, 'observedAt', 'groups'], 'CONTROL_PROTOCOL_ERROR')
  const { groups } = value
  if (!Array.isArray(groups) || groups.length > 256) invalid()
  const ids = new Set<string>()
  const parsed = Array.from({ length: groups.length }, (_, index) => {
    const group = rpcRecord(Object.getOwnPropertyDescriptor(groups, index)?.value,
      [...readingFields, 'id', 'label'], 'CONTROL_PROTOCOL_ERROR')
    const id = text(group.id)
    if (ids.has(id)) invalid()
    ids.add(id)
    return { ...reading(group), id, label: text(group.label) }
  })
  const total = reading(value)
  if (total.complete !== parsed.every(group => group.complete)) invalid()
  for (const key of counters) {
    if (total[key] !== parsed.reduce((sum, group) => sum + group[key], 0)) invalid()
  }
  const observedAt = count(value.observedAt)
  if (!Number.isFinite(new Date(observedAt).getTime())) invalid()
  return { ...total, observedAt, groups: parsed }
}

export function parseStorageObservation(raw: unknown): StorageObservation {
  const value = rpcRecord(raw, ['latest', 'previous', 'scanning', 'scannedFiles', 'error'], 'CONTROL_PROTOCOL_ERROR')
  if (typeof value.scanning !== 'boolean' || value.latest === null && value.previous !== null) invalid()
  return { latest: snapshot(value.latest), previous: snapshot(value.previous), scanning: value.scanning,
    scannedFiles: count(value.scannedFiles), error: value.error === null ? null : text(value.error, 4096) }
}
