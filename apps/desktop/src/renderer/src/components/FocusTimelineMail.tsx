import { createContext, useCallback, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import type { FocusCommunicationStep } from '../lib/focus-communication-trace'
import { createTimelineMailIndex, NO_MAIL, type MailEdges } from '../lib/focus-timeline-mail'

const Mail = createContext<ReturnType<typeof createTimelineMailIndex> | null>(null)

export function FocusTimelineMailProvider({ children, now }: { children: ReactNode; now: number }) {
  const [index] = useState(createTimelineMailIndex)
  useLayoutEffect(() => index.advance(), [index, now])
  return <Mail.Provider value={index}>{children}</Mail.Provider>
}

export function useMailEdges(edges: MailEdges | undefined) {
  const index = useContext(Mail)
  useLayoutEffect(() => { index?.setEdges(edges ?? []) }, [index, edges])
  useLayoutEffect(() => () => index?.setEdges([]), [index])
}

export function useMailSource(key: string | undefined, hostId: string | undefined, sessionId: string, records: readonly ConversationRecord[]) {
  const index = useContext(Mail)
  useLayoutEffect(() => {
    if (key && hostId) return index?.register(key, { hostId, sessionId, records })
  }, [key, hostId, sessionId, records, index])
}

export function useTrackMail(key: string | undefined) {
  const index = useContext(Mail)
  const subscribe = useCallback((notify: () => void) => key && index ? index.subscribe(key, notify) : () => {}, [index, key])
  const read = () => key && index ? index.read(key) : NO_MAIL
  return useSyncExternalStore(subscribe, read, read)
}

export function useTraceExcerpt(step: FocusCommunicationStep | undefined) {
  const messages = useTrackMail(step?.to)
  return step && messages.find(item => item.direction === 'received' && item.key === step.message.key)?.excerpt
}
