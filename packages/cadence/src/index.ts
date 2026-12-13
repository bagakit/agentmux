export type AutomationStatus = 'active' | 'paused' | 'stopped'

export type AutomationTiming = Readonly<{
  status: AutomationStatus
  nextCheckAt: number
}>

/** A stable contention scope selected by the destination owner. */
export type AutomationTarget = readonly [namespace: string, ...identity: string[]]

/** The current execution destination may change before an occurrence is claimed. */
export type AutomationAdmission<T> =
  | { state: 'ready'; destination: T }
  | { state: 'waiting'; reason: string }
  | { state: 'revoked'; reason: string }

export class AutomationClock {
  constructor(private readonly operationId: () => string) {}

  due<T extends AutomationTiming>(records: Iterable<T>, at: number,
    eligible: (record: T) => boolean, inspectPaused?: (record: T) => boolean): T[] {
    const due: T[] = []
    for (const record of records) {
      if (record.nextCheckAt <= at && (record.status === 'active' ||
          record.status === 'paused' && inspectPaused?.(record)) && eligible(record)) due.push(record)
    }
    return due
  }

  claim(timing: AutomationTiming, checkedAt: number, nextCheckAt: number) {
    if (timing.status !== 'active' || timing.nextCheckAt > checkedAt) return null
    return { lastTickId: this.operationId(), lastTickAt: checkedAt, nextCheckAt }
  }
}

/** The previous check remains a predecessor even if its current waiter is cancelled. */
export class AutomationQueue {
  private readonly tails = new Map<string, Promise<void>>()

  /** Admission hint for owners that can defer instead of holding a scarce slot. */
  busy(target: AutomationTarget): boolean {
    return this.tails.has(JSON.stringify(target))
  }

  enqueue<T>(target: AutomationTarget | undefined, check: () => Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
    const key = target === undefined ? undefined : JSON.stringify(target)
    const previous = key === undefined ? undefined : this.tails.get(key)
    const checking = Promise.resolve().then(async () => {
      if (previous && !signal?.aborted) {
        if (!signal) await previous
        else await new Promise<void>(resolve => {
          const release = () => { signal.removeEventListener('abort', release); resolve() }
          signal.addEventListener('abort', release, { once: true })
          void previous.then(release)
        })
      }
      if (!signal?.aborted) return await check()
    })
    if (key === undefined) return checking
    const tail = Promise.allSettled(previous ? [previous, checking] : [checking]).then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key)
    })
    this.tails.set(key, tail)
    return checking
  }
}

export function latestIntervalOccurrence(due: number, now: number, everyMs: number): number {
  return due > now ? due : due + Math.floor((now - due) / everyMs) * everyMs
}

export function nextIntervalOccurrence(due: number, now: number, everyMs: number): number | null {
  const next = latestIntervalOccurrence(due, now, everyMs) + everyMs
  return Number.isSafeInteger(next) && Number.isFinite(new Date(next).getTime()) ? next : null
}
