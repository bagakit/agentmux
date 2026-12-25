import { isWorkfaceHost } from './workface-host'
import { deviceId, draftPageIndex, readDraftPage } from './device-draft-index'
import { DEVICE_WORKFACE_KEY } from './device-storage-lock'
import type { DeviceWorkface } from './device-workface'

export const MAX_DEVICE_RECORD_BYTES = 2 * 1024 * 1024

// This hint permits early downloads and transport preparation. Keep the full device
// schema, validation, draft pages and current selection with DeviceWorkfaceStore.
export function hasConversationReference(raw: unknown): boolean {
  const value = raw as Partial<DeviceWorkface> | null
  if (value?.version !== 1) return false
  const id = value.selectedSessionId ?? value.presentation?.identity?.mote?.spaceId
  return typeof id === 'string' && id.length > 0
}

/** Passed only to the first device read. No other page or later read retains it. */
export class StartupWorkface {
  private constructor(private readonly bytes: string, private readonly decoded: unknown) {}
  /** A candidate for transport preparation only. The full store still owns admission. */
  returningHost() {
    const record = this.decoded as Partial<DeviceWorkface> | null
    if (record?.version !== 1 || record.recordId !== undefined && !deviceId(record.recordId)) return
    const host = record.host
    if (!isWorkfaceHost(host) || !host.runtimeId || !host.deviceKeyFingerprint || host.origin !== location.origin) return
    return { ...host, recordId: record.recordId ?? null }
  }
  get conversation() { return hasConversationReference(this.decoded) }
  decode(bytes: string): unknown { return this.bytes === bytes ? this.decoded : JSON.parse(bytes) }

  static read(): StartupWorkface | undefined {
    if (location.hash) return
    try {
      const head = localStorage.getItem(DEVICE_WORKFACE_KEY)
      if (!head || head.length > MAX_DEVICE_RECORD_BYTES) return
      const decoded: unknown = JSON.parse(head)
      const index = draftPageIndex(decoded)
      if (!index) return new StartupWorkface(head, decoded)
      // Text edits never change the base page's navigation.
      const raw = readDraftPage(localStorage, index.base)
      if (raw.length <= MAX_DEVICE_RECORD_BYTES) return new StartupWorkface(raw, JSON.parse(raw))
    } catch { /* The normal client reports unreadable storage and retains recovery. */ }
  }
}
