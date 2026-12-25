import { deviceId } from './device-draft-index'
import { isWorkfaceOrigin } from './workface-origin'

export type DeviceWorkfaceHost = { origin: string; hostId: string; runtimeId?: string; deviceKeyFingerprint?: string }

/** The binding has its own schema. It never validates a draft or selects a Session. */
export function isWorkfaceHost(value: unknown): value is DeviceWorkfaceHost {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const host = value as Partial<DeviceWorkfaceHost>
  const keys = Object.keys(host)
  if (!keys.includes('origin') || !keys.includes('hostId') || !isWorkfaceOrigin(host.origin) || !deviceId(host.hostId)) return false
  return keys.length === 2 || keys.length === 4 && keys.includes('runtimeId') && keys.includes('deviceKeyFingerprint') &&
    deviceId(host.runtimeId) && typeof host.deviceKeyFingerprint === 'string' && /^sha256:[a-f0-9]{64}$/u.test(host.deviceKeyFingerprint)
}
