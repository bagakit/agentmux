import { conversationSourceKey, CONVERSATION_NATIVE_OBSERVATION_RESUMED } from '@agentmux/core/conversation'
import { focusRecordFacts, type FocusRecordFacts } from './focus-context'
import { readSourceConversationRecap, type SourceConversationPort } from './focus-source-conversation'

const MAX_RECONNECT_DELAY_MS = 30_000

export type SourceRecap = {
  reading?: FocusRecordFacts
  readingIssue?: string | undefined
  watchIssue?: string | undefined
}

/** One summary observation per original, shared only by its visible placements.
 * Opening history is an independent use of the same original port. */
export function createFocusRecapObservation({ agentSessionId, port, lifetime, retain, publish, checkOwner }: {
  agentSessionId: string
  port: SourceConversationPort
  lifetime: AbortSignal
  retain: ((signal: AbortSignal) => void) | undefined
  publish(update: SourceRecap): void
  checkOwner(): boolean
}) {
  let consumers = 0, recap: AbortController | undefined
  let resumed = false, retry: (() => void) | undefined

  function readConversation(consumer: AbortSignal) {
    if (consumer.aborted || lifetime.aborted) return
    consumer.addEventListener('abort', () => {
      // React can transfer demand to another placement in the same commit.
      if (--consumers === 0) queueMicrotask(() => {
        if (!consumers) { recap?.abort(); recap = undefined; retry = undefined }
      })
    }, { once: true })
    consumers++
    if (recap) return
    recap = new AbortController()
    const signal = AbortSignal.any([lifetime, recap.signal])
    retain?.(signal)
    const visible = () => consumers > 0 && !signal.aborted
    let pending = false, dirty = false
    const commit = (reading: Awaited<ReturnType<typeof readSourceConversationRecap>>) => {
      if (visible()) publish({ reading: focusRecordFacts(reading.records), readingIssue: undefined })
    }
    function read() {
      if (!visible()) return
      if (pending) { dirty = true; return }
      pending = true; dirty = false
      void readSourceConversationRecap(port, agentSessionId, signal, opening => {
        // A pending source cannot erase the last confirmed excerpt.
        if (opening.records.length) commit(opening)
      }).then(commit, cause => {
        if (visible()) publish({ readingIssue: String(cause instanceof Error ? cause.message : cause) })
      }).finally(() => { pending = false; if (dirty) read() })
    }
    // A successful handshake can close immediately. Recover the first loss
    // without delay, then back off until the same reader has stayed open.
    let delay = 0, timer: ReturnType<typeof setTimeout> | undefined
    const cancelRetry = () => { clearTimeout(timer); timer = undefined }
    signal.addEventListener('abort', cancelRetry, { once: true })
    function observe() {
      cancelRetry()
      if (!visible() || !checkOwner()) return
      // A recovery during the handshake matters only if that opening fails.
      resumed = false
      retry = undefined
      let failure: { source: string; changed: boolean } | undefined
      void port.observeConversation({ hostId: 'local', agentSessionId }, event => {
        if (!visible()) return
        if (event.kind === 'unavailable') {
          // A resumption does not certify rewritten native history.
          if (!failure?.changed) {
            const changed = event.code === 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' || event.code === 'AGENT_SESSION_HISTORY_REWRITTEN'
            failure = { source: conversationSourceKey(event.source), changed }
            publish({ watchIssue: event.message ?? 'Conversation updates are unavailable.' })
          }
        } else {
          if (event.code === CONVERSATION_NATIVE_OBSERVATION_RESUMED && failure && !failure.changed && failure.source === conversationSourceKey(event.source)) {
            failure = undefined
            publish({ watchIssue: undefined })
          }
          read()
        }
      }, { signal }).then(handle => {
        if (!visible()) return
        const opened = performance.now()
        const disconnected = () => {
          if (!visible()) return
          const wait = performance.now() - opened >= MAX_RECONNECT_DELAY_MS ? 0 : delay
          delay = Math.min(MAX_RECONNECT_DELAY_MS, wait ? wait * 2 : 1000)
          if (!wait) { observe(); return }
          if (!failure) publish({ watchIssue: 'Conversation updates disconnected. Keeping the last recap and retrying automatically.' })
          retry = observe
          timer = setTimeout(observe, wait)
        }
        if (handle.closed.aborted) disconnected()
        else {
          handle.closed.addEventListener('abort', disconnected, { once: true })
          if (!failure) publish({ watchIssue: undefined })
          read()
        }
      }).catch(cause => {
        if (!visible()) return
        publish({ watchIssue: String(cause instanceof Error ? cause.message : cause) })
        retry = observe
        if (resumed) observe()
      })
    }
    observe()
    read()
  }
  return {
    readConversation,
    onConnected() { retry?.() },
    onOwnerResumed() { resumed = true; retry?.() }
  }
}
