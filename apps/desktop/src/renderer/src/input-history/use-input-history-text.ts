import { useEffect, useMemo, useRef, useState } from 'react'
import { inputHistoryText } from '@agentmux/client-ui/input-history-text'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../lib/api'
import type { InputHistoryRecord } from './input-history-feed'

type CompleteText = Awaited<ReturnType<typeof inputHistoryText>>

export function useInputHistoryText(record: InputHistoryRecord, reading: boolean,
  onTextRead?: (original: InputHistoryRecord, text: string) => void) {
  const message = record.message
  const hostId = record.route?.hostId
  const sessionId = record.route?.agentSessionId
  const owner = useMemo(() => message?.source.kind === 'native' &&
    message.contentParts.some(part => part.kind === 'resource' && part.resourceType === 'text')
    ? { message, hostId, sessionId } : null, [message, hostId, sessionId])
  const [read, setRead] = useState<{ owner: NonNullable<typeof owner>; value?: CompleteText; error?: string } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const latest = useRef({ record, onTextRead })
  latest.current = { record, onTextRead }
  const completed = owner && read?.owner === owner ? read.value : undefined
  useEffect(() => {
    if (!owner || !reading || completed) return
    const original = latest.current.record
    const controller = new AbortController()
    setRead({ owner })
    void inputHistoryText(owner.message, async request => {
      if (!owner.hostId || owner.sessionId !== owner.message.agentSessionId) {
        throw new Error('The original Agent route is unavailable. Refresh input history to read this source.')
      }
      const receipt = await api.sessions.historyResource({ hostId: owner.hostId, agentSessionId: owner.sessionId }, request)
      if (receipt.agentSessionId !== owner.sessionId) throw new Error('The text response belongs to a different Agent.')
      return receipt
    }, controller.signal).then(value => {
      if (controller.signal.aborted) return
      setRead({ owner, value })
      latest.current.onTextRead?.(original, value.text)
    }, failure => {
      if (!controller.signal.aborted) setRead({ owner, error: presentError(failure) })
    })
    return () => controller.abort()
  }, [owner, reading, completed, attempt])
  return { deferred: owner !== null, completed, error: owner && read?.owner === owner ? read.error : undefined,
    retry: () => setAttempt(current => current + 1) }
}
