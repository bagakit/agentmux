import { useState, useSyncExternalStore } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, Textarea, TextInput } from '@agentmux/client-ui/input'
import type { ContextActionReceipt, ContextSource, ContextSubscription, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import { sameMotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { sourceKey } from '../../../lib/context-source'
import { destinationKey, linkedSubmission, useApprovalSessions, useApprovals, type ApprovalDraft, type ReceiptEntry } from './ApprovalSession'
import { api } from '../../../lib/api'
import { useSettingsSave } from '../SettingsSaveBar'
import { humanConnectorName } from './HumanConnectorCatalog'
import type { Home } from './LocalMotePane'
import { MessageBody } from './ContextConversation'
import { useDeliveryPage } from './useDeliveryPage'
import { useContextRead } from './useContextRead'

type Approval = UserContextParamsMap['context.approve']
type ReceiptRef = UserContextParamsMap['context.inspect']
type Grants = UserContextResultMap['context.ls']

const statuses = {
  disclosed: 'Disclosure allowed. Sending still needs approval.',
  approved: 'Approved for one send. Delivery has not been confirmed.',
  unknown: 'Delivery unknown. Check the original conversation before taking any further action.',
  sent: 'Sent',
  revoked: 'Permission revoked'
}

function address(source: ContextSource) {
  return [humanConnectorName(source.adapterId), source.accountId, source.channelId].join(' · ')
}

function Receipt({ request, result, error, inspectError }: {
  request: Approval; result: ContextActionReceipt | undefined; error?: string; inspectError?: string
}) {
  return <div className="context-receipt">
    {error && <p role="alert">{error}</p>}
    {inspectError && <p role="alert">{inspectError}</p>}
    {(!error || result) && <h3 role="status">{result ? statuses[result.status] : 'Confirmation pending · check the original receipt'}</h3>}
    <p>To <code>{address(request.source)}</code></p>
    {request.origin && <p>From subscription <code>{request.origin.subscriptionId}</code> · #{request.origin.sequence}</p>}
    <p className="context-exact-message" dir="auto">{request.text}</p>
    <p>Subscription <code>{request.subscriptionId}</code></p>
    <p>Operation <code>{request.operationId}</code></p>
    {result?.messageId && <p>Message <code>{result.messageId}</code></p>}
  </div>
}

function CheckedReceipt({ entry }: { entry: ReceiptEntry }) {
  useSyncExternalStore(entry.editor.subscribe, entry.editor.snapshot)
  const result = linkedSubmission(entry)?.result
  return result && <Receipt request={result} result={result} />
}

export function ReceiptLookup() {
  const { receipts } = useApprovalSessions()
  const [selection, select] = useState<ReceiptRef>()
  const { subscriptionId: id = '', operationId: operation = '' } = selection ?? receipts[0] ?? {}
  const selected = receipts.find(entry => entry.operationId === operation && entry.subscriptionId === id)
  const [result, setResult] = useState<ContextActionReceipt | ReceiptEntry>()
  const action = useSettingsSave()
  return <section>
    <details className="context-lookup">
      <summary>Look up a message receipt</summary>
      <p>Use the original IDs, even after access is revoked. Looking up a receipt never sends a message.</p>
      <fieldset disabled={action.saving} onChange={() => { setResult(undefined); action.resolve() }}>
        {receipts.length > 0 && <label>Operations in this session
          <NativeSelect aria-label="Operations in this session" value={selected?.operationId ?? ''} onChange={e => {
            const entry = receipts.find(item => item.operationId === e.target.value)
            select({ subscriptionId: entry?.subscriptionId ?? '', operationId: entry?.operationId ?? '' })
          }}>
            {receipts.map((entry, index) => <option key={entry.operationId} value={entry.operationId}>
              #{receipts.length - index} · {entry.subscriptionId} · {entry.operationId}
            </option>)}
            <option value="">Enter IDs manually</option>
          </NativeSelect>
        </label>}
        <div className="context-policy">
          <label>Subscription ID<TextInput value={id} spellCheck={false} onChange={e => select({ subscriptionId: e.target.value, operationId: operation })} /></label>
          <label>Operation ID<TextInput value={operation} spellCheck={false} onChange={e => select({ subscriptionId: id, operationId: e.target.value })} /></label>
        </div>
        <div><Button disabled={!id.trim() || !operation.trim()} onClick={() => void action.run(async () => {
          setResult(undefined)
          const ref = { subscriptionId: id, operationId: operation }
          select(ref)
          const linked = selected && linkedSubmission(selected)
          const receipt = await api.userContext.call('context.inspect', ref)
          if (!selected || !linked) return setResult(receipt)
          // The original editor may have advanced and moved to another
          // message during this lookup. Never follow the replacement draft.
          linked.accept(receipt)
          // Reconfirming the same receipt resolves a check, not a pending write.
          if (linked.result?.status === receipt.status) delete linked.inspection
          if (linkedSubmission(selected) !== linked) return setResult(linked.result)
          selected.editor.refresh()
          setResult(selected)
        })}>{action.saving ? 'Checking…' : 'Look up receipt'}</Button></div>
        {action.error && <p role="alert">{action.error}</p>}
        {result && ('editor' in result ? <CheckedReceipt entry={result} /> : <Receipt request={result} result={result} />)}
      </fieldset>
    </details>
  </section>
}

function Originals({ grant, onChoose }: { grant: ContextSubscription; onChoose(sequence: number): void }) {
  const [after, move] = useState(0)
  const { page, error, reload } = useContextRead(true, 'context.events', { subscriptionId: grant.subscriptionId, after }, grant)
  if (error) return <p role="alert">{error} <Button onClick={reload}>Try again</Button></p>
  if (!page) return <p role="status">Loading messages…</p>
  return <fieldset>
    {!page.events.length ? <p>No messages in this reading range.</p> :
      <ol className="context-history">{page.events.map(event =>
        <li key={event.sequence}>
          <div className="context-line">
            <strong>#{event.sequence}</strong>
            {!event.deleted && !event.retained && <Button data-original={event.sequence} onClick={() => onChoose(event.sequence)}>Use original</Button>}
          </div>
          <MessageBody event={event} truncated={event.truncated} />
        </li>)}</ol>}
    <div className="context-actions">
      {after > 0 && <Button onClick={() => move(0)}>First messages</Button>}
      {page.next && <Button onClick={() => move(page.next!)}>Next messages</Button>}
    </div>
  </fieldset>
}

type DraftProps = { destination: ContextSubscription; home: Home }

type Session = ReturnType<typeof useApprovals>

function Discard({ draft, remove }: { draft: ApprovalDraft; remove(): void }) {
  const [pending, confirm] = useState<ApprovalDraft>()
  return pending === draft ? <>
    <p>Remove this draft from this window?{typeof draft.content !== 'string' && ' Permissions stay unchanged. You can still look up the receipt.'}</p>
    <Button onClick={() => confirm(undefined)}>Keep draft</Button>
    <Button variant="danger" onClick={remove}>Discard local draft</Button>
  </> : <Button onClick={() => confirm(draft)}>Discard draft…</Button>
}

// A missing destination or connector must not hide the only copy of the
// writer's text. A rejected write may have an operation ID and no receipt.
export function UnsubmittedMessages({ home, visible }: { home: Home; visible: ContextSubscription[] | undefined }) {
  const { editors } = useApprovalSessions()
  const listed = new Set(visible?.map(destinationKey))
  const hidden = [...editors].filter(([id, session]) => !listed.has(id) &&
    sameMotePreferencesTarget(session.destination.target, home.target) && session.drafts.size)
  useSyncExternalStore(notify => {
    const release = hidden.map(([, session]) => session.subscribe(notify))
    return () => release.forEach(stop => stop())
  }, () => hidden.map(([, session]) => session.snapshot()).join(','))
  const messages = hidden.flatMap(([id, session]) => {
    const { destination } = session
    return [...session.drafts].flatMap(([key, draft]) => {
      const { content, origin } = draft
      if (typeof content !== 'string' && content.result && content.result.status !== 'disclosed') return []
      return <details className="context-lookup" key={JSON.stringify([id, key])}>
        <summary>Draft to {address(destination.source)}{origin && ' · Original #' + origin.sequence}</summary>
        <p>Subscription <code>{destination.subscriptionId}</code></p>
        {origin && <p>From subscription <code>{origin.subscriptionId}</code> · #{origin.sequence}</p>}
        {typeof content !== 'string' && <p>{content.result ? 'Disclosure confirmed · Approval unconfirmed' : 'Receipt unconfirmed'}
          {' · Operation '}<code>{content.request.operationId}</code></p>}
        <p className="context-exact-message" dir="auto">{typeof content === 'string' ? content : content.request.text}</p>
        {(typeof content === 'string' || !content.saving) && <div className="context-actions">
          <Discard draft={draft} remove={() => session.discard(draft)} />
        </div>}
      </details>
    })
  })
  return messages.length ? <section aria-label="Unsubmitted messages">
    <h3>Unsubmitted messages</h3>
    <p>These message editors are unavailable. You can copy your text here until you close this window.</p>
    {messages}
  </section> : null
}

/** A request stays frozen across dismissal, a lost reply and both explicit approvals. */
function Draft({ destination, home, session, source, expanded, expand }: DraftProps & {
  session: Session; source: ContextSubscription | undefined
  expanded: boolean; expand(value: boolean): void
}) {
  const { origin, current: draft } = session
  const content = draft?.content ?? ''
  const submission = typeof content === 'string' ? undefined : content
  const text = typeof content === 'string' ? content : content.request.text
  const request = submission?.request, result = submission?.result, saving = submission?.saving
  const disclose = !!origin && !result
  const unavailable = session.source && (!source || source.receiving === false)

  // Fetch the exact version before either approval, even when the writer
  // returns to a collapsed original. Never substitute a later revision.
  const actionable = !result || result.status === 'disclosed'
  const reference = !unavailable && origin && (expanded || actionable)
    ? { subscriptionId: origin.subscriptionId, sequence: origin.sequence } : undefined
  const original = useContextRead(!!reference, 'context.read', reference, origin)
  const event = origin && original.page && sourceKey(original.page.source) === sourceKey(origin.source)
    ? original.page.event : undefined
  const missing = !!reference && (!event || !!event.deleted || !!event.retained)

  async function checkReceipt() {
    if (!submission || submission.checking) return
    const { subscriptionId, operationId } = submission.request
    const inspection: { error?: string } = {}
    submission.inspection = inspection
    session.refresh()
    try {
      submission.accept(await api.userContext.call('context.inspect', { subscriptionId, operationId }))
      if (submission.inspection === inspection) delete submission.inspection
    } catch (cause) {
      // A confirmed receipt may already have retired this check.
      inspection.error = presentError(cause)
    } finally {
      session.refresh()
    }
  }

  async function submit() {
    if (!draft || saving || unavailable || missing || !actionable) return
    const operation = session.freeze(draft)
    if (operation.saving || operation.result?.status !== result?.status) return
    const input = operation.request
    operation.saving = true
    delete operation.writeError
    session.refresh()
    try {
      const receipt = disclose && input.origin
        ? await api.userContext.call('context.disclose', { ...input, origin: input.origin })
        : await api.userContext.call('context.approve', input)
      operation.accept(receipt)
    } catch (cause) {
      if (operation.result?.status !== result?.status) return
      operation.writeError = input.origin && cause instanceof Error && 'code' in cause && cause.code === 'CONTROL_PERMISSION_DENIED'
        ? 'Permission denied. Check both grants and the original message. If the original conversation is paused, resume it in Subscriptions and retry this request.'
        : presentError(cause)
    } finally {
      // The next step may already be in flight on the same operation.
      if (operation.result?.status === result?.status) operation.saving = false
      session.refresh()
    }
  }

  return <fieldset disabled={saving}>
    {session.source && <div>
      {source && <p>From <code>{address(source.source)}</code></p>}
      {unavailable && <p role="status">{source ? 'Receiving paused. Resume this source in Subscriptions.'
        : 'Original access unconfirmed. Refresh access or choose another source.'}</p>}
      {origin ? <>
        <p>Original #{origin.sequence} · <code>{origin.subscriptionId}</code></p>
        {missing && (original.error || original.page ? <p role="alert">
          {original.error || 'The original message is no longer available.'} <Button onClick={original.reload}>Check original</Button>
        </p> : <p role="status">Checking original…</p>)}
        {expanded && !missing && event && <MessageBody event={event} />}
        {source && !unavailable && <div className="context-actions">
          {!missing && <Button aria-expanded={expanded} onClick={() => expand(!expanded)}>{expanded ? 'Hide original' : 'Show original'}</Button>}
          <Button onClick={() => { expand(true); session.choose(session.source) }}>Choose another message</Button>
        </div>}
      </> : source && !unavailable && (expanded ? <Originals grant={source} onChoose={sequence =>
        session.choose({ subscriptionId: source.subscriptionId, sequence, source: source.source })} />
        : <Button onClick={() => expand(true)}>Browse messages</Button>)}
    </div>}
    {(!session.source || origin) && <>
      {request ? <Receipt request={request} result={result} error={submission?.writeError ?? ''} inspectError={submission?.inspection?.error ?? ''} /> : <>
        <p>To <code>{address(destination.source)}</code></p>
        <label>Exact message
          <Textarea aria-label="Exact message" value={text} rows={3} maxLength={4096} onChange={event => session.edit(event.target.value)} />
        </label>
      </>}
      {actionable && <div className="context-line">
        <p>{disclose ? 'Allow this exact text to be shared with the destination. Approve sending separately.'
          : <>Allow <strong>{home.name}</strong> to send this exact message once as you. Approval alone does not send it.</>}</p>
        <Button variant="primary" disabled={!!unavailable || missing || !text.trim() || text.includes('\0')} onClick={() => void submit()}>
          {disclose ? 'Allow disclosure' : 'Approve this message'}
        </Button>
      </div>}
      <div className="context-actions">
        {submission && <Button disabled={submission.checking} onClick={() => void checkReceipt()}>Check receipt</Button>}
        {draft && (!actionable && result.status !== 'unknown'
          ? <Button onClick={() => session.discard(draft)}>{origin && session.drafts.has('') ? 'Return to standalone message' : 'New message'}</Button>
          : <Discard draft={draft} remove={() => session.discard(draft)} />)}
      </div>
    </>}
  </fieldset>
}

type MessageProps = DraftProps & { inventory: { page: Grants | undefined; error: string | undefined }; after: string | null; focused: boolean; review: number }

export function MessageApproval(props: MessageProps) {
  return <MessageEditor key={destinationKey(props.destination)} {...props} />
}

function MessageEditor({ destination, home, inventory, after, focused, review }: MessageProps) {
  const session = useApprovals(destination)
  const { source: origin, current, origin: original } = session
  const [expanded, expand] = useState(false)
  function select(choice: Parameters<Session['choose']>[0]) {
    expand(false)
    session.choose(choice)
  }
  const [cursor, move] = useState(focused ? null : after)
  const other = useDeliveryPage(focused || cursor !== after, 'context.ls', { target: home.target, ...(cursor && { after: cursor }) }, { refreshKey: review })
  const { page: grants, error } = focused || cursor !== after ? other : inventory
  const options = grants?.subscriptions.filter(item =>
    item.active && item.subscriptionId !== destination.subscriptionId && (!item.scope || item.scope.read === 'full'))
  const listed = options?.find(item => item.subscriptionId === origin)
  const needsCheck = !!origin && !listed && !!(grants || error)
  const exact = useDeliveryPage(needsCheck, 'context.ls', { target: home.target, subscriptionId: origin }, { refreshKey: review })
  const candidate = needsCheck ? exact.page?.subscriptions.find(item => item.subscriptionId === origin &&
    item.active && (!item.scope || item.scope.read === 'full')) : listed
  const source = original && candidate && sourceKey(original.source) !== sourceKey(candidate.source) ? undefined : candidate
  const saved = [...session.drafts.values()].filter(draft => draft !== current && draft.origin)
  return <div className="context-detail context-approval">
    <h3>One message for {home.name}</h3>
    {saved.map(draft => <Button key={JSON.stringify(draft.origin)} onClick={() => select(draft.origin!)}>
      Continue draft · {address(draft.origin!.source)} · #{draft.origin!.sequence}
    </Button>)}
    <label>Message source
      <NativeSelect aria-label="Message source" value={origin} onChange={e => select(e.target.value)}>
        <option value="">New message · no shared content</option>
        {origin && !listed && <option disabled value={origin}>{source ? address(source.source) : origin}</option>}
        {options?.map(item => <option key={item.subscriptionId} value={item.subscriptionId} disabled={item.receiving === false}>
          {address(item.source)}{item.receiving === false && ' · Paused'}
        </option>)}
      </NativeSelect>
    </label>
    <p>Only other conversations with full reading access can supply an original.
      {options?.some(item => item.receiving === false) && ' Resume paused conversations in Subscriptions.'}</p>
    {other.error && <p role="alert">{other.error} <Button onClick={other.reload}>Try again</Button></p>}
    {exact.error && <p role="alert">{exact.error}</p>}
    {needsCheck && <Button onClick={exact.reload}>Check original access</Button>}
    <div className="context-actions">
      {cursor && <Button onClick={() => move(null)}>First sources</Button>}
      {grants?.next && <Button onClick={() => move(grants.next)}>More sources</Button>}
    </div>
    <Draft key={origin} destination={destination} home={home} session={session} source={source} expanded={expanded} expand={expand} />
  </div>
}
