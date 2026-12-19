import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ContextActionReceipt, ContextSource, ContextSubscription, UserContextParamsMap } from '@agentmux/core'
import { sourceKey } from '../../../lib/context-source'

type Approval = UserContextParamsMap['context.approve']
export type ApprovalDraft = {
  origin?: NonNullable<Approval['origin']> & { source: ContextSource }
  text: string
  request?: Approval
  result?: ContextActionReceipt
  saving?: boolean
  error?: string
}

type Destination = Pick<ContextSubscription, 'source' | 'subscriptionId' | 'target'>

export function destinationKey({ target, subscriptionId, source }: Destination) {
  return JSON.stringify([target, subscriptionId, sourceKey(source)])
}

export function draftKey(origin?: ApprovalDraft['origin']) {
  return origin ? JSON.stringify([origin.subscriptionId, origin.sequence]) : ''
}

// Only the writer's text and original reference survive navigation. Never keep
// copies of the source messages, or infer authority from the selected draft.
class Approvals {
  readonly destination: Destination
  constructor({ target, subscriptionId, source }: Destination) {
    this.destination = { target, subscriptionId, source }
  }
  drafts = new Map<string, ApprovalDraft>()
  source = ''
  current: ApprovalDraft | undefined
  private revision = 0
  private listeners = new Set<() => void>()
  subscribe = (notify: () => void) => {
    this.listeners.add(notify)
    return () => { this.listeners.delete(notify) }
  }
  snapshot = () => this.revision
  refresh = () => {
    this.revision++
    for (const notify of this.listeners) notify()
  }
  choose(source: string, draft?: ApprovalDraft) {
    this.source = source
    this.current = draft ?? (source ? undefined : this.drafts.get(''))
    this.refresh()
  }
  edit(draft: ApprovalDraft) {
    const { origin } = draft
    const key = draftKey(origin)
    if (draft.text) this.drafts.set(key, draft)
    else this.drafts.delete(key)
    this.choose(origin?.subscriptionId ?? '', draft)
  }
  discard(draft: ApprovalDraft) {
    const key = draftKey(draft.origin)
    if (draft.saving || this.drafts.get(key) !== draft) return
    this.drafts.delete(key)
    if (this.current === draft) this.choose('')
    else this.refresh()
  }
}

const Session = createContext<Map<string, Approvals> | null>(null)

export function ApprovalSessionProvider({ children }: { children: ReactNode }) {
  const [sessions] = useState(() => new Map<string, Approvals>())
  return <Session.Provider value={sessions}>{children}</Session.Provider>
}

export function useApprovalSessions() {
  return useContext(Session)!
}

export function useApprovals(destination: Destination) {
  const key = destinationKey(destination)
  const sessions = useApprovalSessions()
  const [approvals] = useState(() => sessions.get(key) ?? new Approvals(destination))
  useLayoutEffect(() => { sessions.set(key, approvals) }, [key, sessions, approvals])
  useSyncExternalStore(approvals.subscribe, approvals.snapshot)
  return approvals
}
