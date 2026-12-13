import type { AgentInputSubmissionReceipt } from '@agentmux/core'

/** A live observer can still be parked. Only an explicit action may wake it.
 * Keep this narrower than resubmission, stop reversal or opening a new generation. */
export function canWakeOwnedInput(value: AgentInputSubmissionReceipt | undefined): boolean {
  return value?.status === 'waiting' && value.persistence === 'confirmed' && value.observation === 'owned' &&
    value.control.state === 'enabled' && !value.admission && !value.admissionFailure && value.nativeAdoption?.state !== 'observed'
}

/** A subsequent claim may not yet have its ACK. Keep reading this exact key,
 * even when it is no longer safe to request a wake. */
export function needsInputReceipt(value: AgentInputSubmissionReceipt | undefined): boolean {
  return !!value && value.nativeAdoption?.state !== 'observed' &&
    (value.status === 'unknown' || value.status === 'waiting' && value.observation === 'owned' ||
      value.persistence === 'observed')
}

type Reading = { views: number; changed(): void; close(): void }
const visible = new Map<string, Map<string, Reading>>()

/** One read loop per visible queue. Only another admission on the same Host and
 * Session is a hint. A silent stream still gets a delayed, low-frequency read. */
export function observeInputReceipts(owner: string, hostId: string, sessionId: string,
  inspect: (signal: AbortSignal) => void): () => void {
  const recipient = JSON.stringify([hostId, sessionId])
  const queues = visible.get(recipient) ?? new Map<string, Reading>()
  visible.set(recipient, queues)
  let reading = queues.get(owner)
  if (!reading) {
    const lifetime = new AbortController()
    let changed = false, first = true
    const refresh = () => {
      changed = false
      timer = setTimeout(refresh, first ? 15_000 : 60_000)
      first = false
      inspect(lifetime.signal)
    }
    let timer = setTimeout(refresh, 15_000)
    reading = { views: 0, changed() {
      if (changed) return
      changed = true
      clearTimeout(timer)
      timer = setTimeout(refresh, 250)
    }, close() { lifetime.abort(); clearTimeout(timer) } }
    queues.set(owner, reading)
  }
  reading.views++
  return () => {
    if (--reading.views) return
    reading.close()
    queues.delete(owner)
    if (!queues.size) visible.delete(recipient)
  }
}

export function noteRecipientAdmission(hostId: string, sessionId: string): void {
  if (!visible.size) return
  visible.get(JSON.stringify([hostId, sessionId]))?.forEach(reading => reading.changed())
}
