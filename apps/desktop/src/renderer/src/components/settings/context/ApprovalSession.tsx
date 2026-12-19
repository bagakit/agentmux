import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ContextActionReceipt, ContextSource, ContextSubscription, UserContextParamsMap } from '@agentmux/core'
import { grantIdentity } from '../../../lib/context-observation'
import { sourceKey } from '../../../lib/context-source'

type Approval = UserContextParamsMap['context.approve']
type Original = NonNullable<Approval['origin']> & { source: ContextSource }
type Destination = Pick<ContextSubscription, 'source' | 'subscriptionId' | 'target'>
type ReceiptRef = UserContextParamsMap['context.inspect']

// The lookup keeps a route to the editor, not a second copy of the request.
// After removal or reuse of the slot only the original IDs can retrieve it.
export type ReceiptEntry = ReceiptRef & { editor: Approvals; slot: string }
export type ApprovalDraft = { origin?: Original; content: string | Submission }

export function destinationKey(destination: Destination) {
  return JSON.stringify([grantIdentity(destination), sourceKey(destination.source)])
}

function draftKey(origin?: Original) {
  return origin ? JSON.stringify([origin.subscriptionId, origin.sequence]) : ''
}

class Submission {
  saving = false
  writeError?: string
  inspectError?: string
  result?: ContextActionReceipt
  constructor(readonly request: Approval) {}

  // Inspect only echoes the IDs from its input. Bind the returned payload to
  // the exact request before allowing the editor to advance to the next step.
  accept(receipt: ContextActionReceipt) {
    const input = this.request
    if (receipt.subscriptionId !== input.subscriptionId || receipt.operationId !== input.operationId ||
        receipt.text !== input.text || sourceKey(receipt.source) !== sourceKey(input.source) ||
        receipt.origin?.subscriptionId !== input.origin?.subscriptionId || receipt.origin?.sequence !== input.origin?.sequence)
      throw new Error('The receipt does not match this message. Check the original operation.')

    // Inspection can finish before the write reply. Only a confirmed send
    // supersedes an unknown delivery. Revocation affects unused permits only.
    const last = this.result?.status
    // Confirming disclosure again can resolve an inspection failure. It says
    // nothing about a separate approval attempt on this same operation.
    if (last === receipt.status) {
      delete this.inspectError
      return
    }
    if (last === 'sent' || last === 'revoked' || last === 'unknown' && receipt.status !== 'sent' ||
        last === 'approved' && receipt.status === 'disclosed') return
    this.result = receipt
    // An independent lookup can confirm this step even if the write never replies.
    this.saving = false
    delete this.writeError
    delete this.inspectError
  }
}

export function linkedSubmission({ editor, slot, operationId, subscriptionId }: ReceiptEntry) {
  const content = editor.drafts.get(slot)?.content
  if (content instanceof Submission && content.request.operationId === operationId &&
      content.request.subscriptionId === subscriptionId) return content
}

// Each destination has one selection: standalone, a source to browse, or
// a precise original. Only the writer's text and references survive navigation.
class Approvals {
  readonly destination: Destination
  constructor({ target, subscriptionId, source }: Destination, private remember: (entry: ReceiptEntry) => void) {
    this.destination = { target, subscriptionId, source }
  }
  readonly drafts = new Map<string, ApprovalDraft>()
  private selection: string | Original = ''
  get origin() { return typeof this.selection === 'string' ? undefined : this.selection }
  get source() { return typeof this.selection === 'string' ? this.selection : this.selection.subscriptionId }
  get current() { return this.source && !this.origin ? undefined : this.drafts.get(draftKey(this.origin)) }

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
  choose(selection: string | Original) {
    this.selection = selection
    this.refresh()
  }
  edit(text: string) {
    const origin = this.origin
    const key = draftKey(origin)
    if (text) this.drafts.set(key, { ...(origin && { origin }), content: text })
    else this.drafts.delete(key)
    this.refresh()
  }
  freeze(draft: ApprovalDraft) {
    if (typeof draft.content === 'string') {
      const { subscriptionId, source } = this.destination
      const operationId = crypto.randomUUID()
      const { origin } = draft
      draft.content = new Submission({ subscriptionId, operationId, source, text: draft.content,
        ...(origin && { origin: { subscriptionId: origin.subscriptionId, sequence: origin.sequence } }) })
      this.remember({ subscriptionId, operationId, editor: this, slot: draftKey(origin) })
    }
    return draft.content
  }
  discard(draft: ApprovalDraft) {
    const key = draftKey(draft.origin)
    if (draft.content instanceof Submission && draft.content.saving || this.drafts.get(key) !== draft) return
    const current = this.current === draft
    this.drafts.delete(key)
    if (current) this.selection = ''
    this.refresh()
  }
}

const Session = createContext<{
  editors: Map<string, Approvals>
  receipts: ReceiptEntry[]
  remember(entry: ReceiptEntry): void
} | null>(null)

export function ApprovalSessionProvider({ children }: { children: ReactNode }) {
  const [editors] = useState(() => new Map<string, Approvals>())
  const [receipts, setReceipts] = useState<ReceiptEntry[]>([])
  function remember(entry: ReceiptEntry) { setReceipts(previous => [entry, ...previous]) }
  return <Session.Provider value={{ editors, receipts, remember }}>{children}</Session.Provider>
}

export function useApprovalSessions() {
  return useContext(Session)!
}

export function useApprovals(destination: Destination) {
  const key = destinationKey(destination)
  const { editors, remember } = useApprovalSessions()
  const [approvals] = useState(() => editors.get(key) ?? new Approvals(destination, remember))
  useLayoutEffect(() => { editors.set(key, approvals) }, [key, editors, approvals])
  useSyncExternalStore(approvals.subscribe, approvals.snapshot)
  return approvals
}
