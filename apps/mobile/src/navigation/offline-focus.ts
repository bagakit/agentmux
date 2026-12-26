import { deviceId } from '../recovery/device-draft-index'
import type { MobileAgentPresentation } from './mobile-agent-status'

// These are Source-local display references. A member needs its original route
// and cannot be represented by a bare Session ID, even on a matching device.
type Title = [agentSessionId: string, title: string]
const LIMIT = 40
const unsafe = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u
function validTitle(value: unknown): value is Title {
  return Array.isArray(value) && value.length === 2 &&
    deviceId(value[0]) && value[0].trim() === value[0] && value[0] !== 'self' && !value[0].startsWith('[') && !unsafe.test(value[0]) &&
    typeof value[1] === 'string' && value[1].length <= 256 && !!value[1].trim() && !unsafe.test(value[1])
}

export function focusTitles(rows: readonly MobileAgentPresentation[], local: (row: MobileAgentPresentation) => boolean) {
  const titles: Title[] = []
  const seen = new Set<string>()
  for (const row of rows.slice(0, LIMIT)) {
    const pair: Title = [row.agentSessionId, row.name]
    if (!row.hostId || seen.has(row.agentSessionId) || !validTitle(pair) || !local(row)) continue
    seen.add(row.agentSessionId)
    titles.push(pair)
  }
  return titles
}

export function readFocusTitles(value: unknown): Title[] {
  if (!Array.isArray(value) || value.length > LIMIT) return []
  const seen = new Set<string>()
  for (const pair of value) {
    if (!validTitle(pair) || seen.has(pair[0])) return []
    seen.add(pair[0])
  }
  return value
}
