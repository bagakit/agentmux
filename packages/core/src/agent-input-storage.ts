import { setTimeout as delay } from 'node:timers/promises'
import { AgentMuxError, storageCapacityFailure } from './errors.js'

const INPUT_STORAGE_RETRY_DELAYS = [150, 600, 2_400, 9_600] as const
export const INPUT_INTAKE_RETRY_DELAYS = [...INPUT_STORAGE_RETRY_DELAYS, 9_600, 9_600, 9_600] as const
export function isInputStorageFailure(error: unknown, depth = 0): boolean {
  if (depth > 4 || typeof error !== 'object' || error === null) return false
  const { code, cause } = error as { code?: unknown; cause?: unknown }
  return code === 'MESSAGE_QUEUE_UNAVAILABLE' || code === 'MESSAGE_QUEUE_BACKPRESSURE' ||
    code === 'AGENT_SESSION_STORE_UNAVAILABLE' || code === 'AGENT_SESSION_STORE_DURABILITY_UNCONFIRMED' ||
    code === 'AGENT_SESSION_STORE_BUSY' || code === 'AGENT_SESSION_STORE_LIMIT' ||
    isInputStorageFailure(cause, depth + 1)
}

export function canWaitForInputStorage(error: unknown): boolean {
  return Boolean(storageCapacityFailure(error)) || error instanceof AgentMuxError &&
    (error.storageFailure?.sqlitePrimaryCode === 5 || error.storageFailure?.sqlitePrimaryCode === 14 ||
      error.code === 'AGENT_SESSION_STORE_BUSY')
}

export function inputStorageRetryDelay(error: unknown, retries: number): number | undefined {
  if (canWaitForInputStorage(error)) return INPUT_STORAGE_RETRY_DELAYS[Math.min(retries, INPUT_STORAGE_RETRY_DELAYS.length - 1)]
  return isInputStorageFailure(error) ? INPUT_STORAGE_RETRY_DELAYS[retries] : undefined
}

export type InputIntakeRead = <T>(operation: () => Promise<T>) => Promise<T>

/** One budget for exact pre-effect reads and the original journal save. */
export function createInputIntakeRetry(signal?: AbortSignal): InputIntakeRead {
  let retries = 0
  return async operation => {
    for (;;) {
      signal?.throwIfAborted()
      try { return await operation() }
      catch (error) {
        const wait = INPUT_INTAKE_RETRY_DELAYS[retries]
        if (wait === undefined || !canWaitForInputStorage(error)) throw error
        retries++
        await delay(wait, undefined, { signal }).catch(error => { signal?.throwIfAborted(); throw error })
      }
    }
  }
}
