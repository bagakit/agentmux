import { setTimeout as delay } from 'node:timers/promises'
import { act } from 'react'

/** Each turn lets React commit IPC and observer updates. A pending sibling read
 * must never be a prerequisite for observing the requested frame. */
export async function waitForConversation(check: () => void, timeout = 8000) {
  const deadline = performance.now() + timeout
  for (;;) {
    try {
      check()
      return
    } catch (error) {
      if (performance.now() >= deadline) throw error
    }
    await act(async () => { await delay(20) })
  }
}
