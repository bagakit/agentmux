import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FocusContext } from './focus-context'
import type { FocusQueryRound, QueryRecipient } from './focus-query-rounds'
import { type Reading, readQueryReply, updateQuery } from './focus-replies'

function rememberReply(recipient: QueryRecipient, reading: Reading) {
  return reading.state === 'reply' && recipient.reply?.revision !== reading.location.revision
    ? { ...recipient, reply: reading.location } : recipient
}

const readingKey = (item: QueryRecipient) => item.input?.operationId ?? (item.reply && 'original:' + item.reply.revision)

/** Only the open round has a reader. Bound concurrent reads and retire each resolved target. */
export function useFocusReplies(round: FocusQueryRound, sources: readonly FocusContext[]) {
  const [attempt, refresh] = useState(0)
  const [values, setValues] = useState<ReadonlyMap<string, Reading>>(new Map())
  const current = useRef({ round, sources })
  const resolved = useRef(new Set<string>())
  useLayoutEffect(() => { current.current = { round, sources } }, [round, sources])
  const summaryId = round.summary?.id
  useEffect(() => {
    const controller = new AbortController(), signal = controller.signal
    let timer: ReturnType<typeof setTimeout>, delay = 5000
    const finished = resolved.current
    async function read() {
      const { recipients, summary } = current.current.round
      const targets = summary ? [...recipients, summary.recipient] : recipients
      const pending = targets.filter(item => readingKey(item) && !finished.has(readingKey(item)!))
      const work = async () => {
        while (pending.length && !signal.aborted) {
          const item = pending.shift()!, key = readingKey(item)!
          const pinned = item === summary?.recipient && item.reply
          const reading = await readQueryReply(pinned ? { agent: item.agent, receipt: item.receipt, reply: pinned } : item, current.current.sources, signal)
            .catch(() => ({ state: 'unavailable' } as const))
          if (signal.aborted) return
          setValues(previous => new Map(previous).set(key, reading))
          if (['reply', 'interrupted', 'failed', 'ambiguous', 'no-answer'].includes(reading.state)) finished.add(key)
          if (item.input && !pinned && reading.state === 'reply') updateQuery(round.id, latest => {
            const i = latest.recipients.findIndex(r => r.input?.operationId === key)
            if (i >= 0) {
              const before = latest.recipients[i]!, after = rememberReply(before, reading)
              if (before === after) return latest
              const next = [...latest.recipients]; next[i] = after
              return { ...latest, recipients: next }
            }
            if (latest.summary?.recipient.input?.operationId !== key) {
              if (!latest.history?.some(step => step.recipient.input?.operationId === key)) return latest
              return { ...latest, history: latest.history.map(step => step.recipient.input?.operationId !== key ? step :
                { ...step, recipient: rememberReply(step.recipient, reading) }) }
            }
            const recipient = rememberReply(latest.summary.recipient, reading)
            return latest.summary.recipient === recipient ? latest : { ...latest, summary: { ...latest.summary, recipient } }
          })
        }
      }
      await Promise.all(Array.from({ length: Math.min(3, pending.length) }, work))
      if (!signal.aborted && targets.some(item => item.input && !finished.has(item.input.operationId))) {
        timer = setTimeout(() => { void read() }, delay)
        delay = Math.min(30000, delay * 2)
      }
    }
    void read()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [round.id, summaryId, attempt])
  function get(item: QueryRecipient): Reading {
    const key = readingKey(item)
    if (!key) return { state: item.receipt === 'Not queued' ? 'not-queued' : 'unknown' }
    return values.get(key) ?? { state: 'checking' }
  }
  return { get, refresh: () => { resolved.current = new Set(); setValues(new Map()); refresh(n => n + 1) } }
}
