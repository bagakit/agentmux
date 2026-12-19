import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, Textarea, TextInput } from '@agentmux/client-ui/input'
import type { ContextActionReceipt, ContextSource, ContextSubscription, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import { sameMotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { sourceKey } from '../../../lib/context-source'
import { destinationKey, draftKey, useApprovalSessions, useApprovals, type ApprovalDraft } from './ApprovalSession'
import { api } from '../../../lib/api'
import { useSettingsSave } from '../SettingsSaveBar'
import { humanConnectorName } from './HumanConnectorCatalog'
import type { Home } from './LocalMotePane'
import { MessageBody } from './ContextConversation'
import { useDeliveryPage } from './useDeliveryPage'
import { useContextRead } from './useContextRead'

type Approval = UserContextParamsMap['context.approve']
type ReceiptRef = UserContextParamsMap['context.inspect']
type Original = UserContextResultMap['context.read']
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

function Receipt({ request, result, error }: { request: Approval; result: ContextActionReceipt | undefined; error?: string }) {
  return <div className="context-receipt">
    {error && <p role="alert">{error}</p>}
    {(!error || result) && <h3 role="status">{result ? statuses[result.status] : 'Confirmation pending · check the original receipt'}</h3>}
    <p>To <code>{address(request.source)}</code></p>
    {request.origin && <p>From subscription <code>{request.origin.subscriptionId}</code> · #{request.origin.sequence}</p>}
    <p className="context-exact-message" dir="auto">{request.text}</p>
    <p>Subscription <code>{request.subscriptionId}</code></p>
    <p>Operation <code>{request.operationId}</code></p>
    {result?.messageId && <p>Message <code>{result.messageId}</code></p>}
  </div>
}

export function ReceiptLookup({ receipts }: { receipts: ReceiptRef[] }) {
  const initial = receipts[0]
  const [id, setId] = useState(initial?.subscriptionId ?? '')
  const [operation, setOperation] = useState(initial?.operationId ?? '')
  const selected = receipts.find(entry => entry.operationId === operation && entry.subscriptionId === id)
  const [result, setResult] = useState<ContextActionReceipt>()
  const action = useSettingsSave()
  return <section>
    <details className="context-lookup">
      <summary>Look up a message receipt</summary>
      <p>Use the original IDs, even after access is revoked. Looking up a receipt never sends a message.</p>
      <fieldset disabled={action.saving} onChange={() => { setResult(undefined); action.resolve() }}>
        {receipts.length > 0 && <label>Operations in this session
          <NativeSelect aria-label="Operations in this session" value={selected?.operationId ?? ''} onChange={e => {
            const entry = receipts.find(item => item.operationId === e.target.value)
            setId(entry?.subscriptionId ?? '')
            setOperation(entry?.operationId ?? '')
          }}>
            {receipts.map((entry, index) => <option key={entry.operationId} value={entry.operationId}>
              #{receipts.length - index} · {entry.subscriptionId} · {entry.operationId}
            </option>)}
            <option value="">Enter IDs manually</option>
          </NativeSelect>
        </label>}
        <div className="context-policy">
          <label>Subscription ID<TextInput value={id} spellCheck={false} onChange={e => setId(e.target.value)} /></label>
          <label>Operation ID<TextInput value={operation} spellCheck={false} onChange={e => setOperation(e.target.value)} /></label>
        </div>
        <div><Button disabled={!id.trim() || !operation.trim()} onClick={() => void action.run(async () => {
          setResult(undefined)
          setResult(await api.userContext.call('context.inspect', { subscriptionId: id, operationId: operation }))
        })}>{action.saving ? 'Checking…' : 'Look up receipt'}</Button></div>
        {action.error && <p role="alert">{action.error}</p>}
        {result && <Receipt request={result} result={result} />}
      </fieldset>
    </details>
  </section>
}

function Originals({ subscriptionId, onChoose }: { subscriptionId: string; onChoose(item: Original): void }) {
  const [after, move] = useState(0)
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const { page, error, reload } = useContextRead(true, 'context.events', { subscriptionId, after })
  const action = useSettingsSave()
  if (error) return <p role="alert">{error} <Button onClick={reload}>Try again</Button></p>
  if (!page) return <p role="status">Loading messages…</p>
  return <fieldset disabled={action.saving}>
    {!page.events.length ? <p>No messages in this reading range.</p> :
      <ol className="context-history">{page.events.map(event =>
        <li key={event.sequence}>
          <div className="context-line">
            <strong>#{event.sequence}</strong>
            {!event.deleted && !event.retained && <Button data-original={event.sequence} onClick={() => void action.run(async () => {
              const item = await api.userContext.call('context.read', { subscriptionId, sequence: event.sequence })
              if (item.event.deleted || item.event.retained) throw new Error('The original message is no longer available.')
              if (active.current) onChoose(item)
            })}>Use original</Button>}
          </div>
          <MessageBody event={event} truncated={event.truncated} />
        </li>)}</ol>}
    {action.error && <p role="alert">{action.error}</p>}
    <div className="context-actions">
      {after > 0 && <Button onClick={() => move(0)}>First messages</Button>}
      {page.next && <Button onClick={() => move(page.next!)}>Next messages</Button>}
    </div>
  </fieldset>
}

type DraftProps = { destination: ContextSubscription; home: Home; remember(ref: ReceiptRef): void }

type Session = ReturnType<typeof useApprovals>

function Discard({ draft, remove }: { draft: ApprovalDraft; remove(): void }) {
  const [pending, confirm] = useState<ApprovalDraft>()
  return pending === draft ? <>
    <p>Remove this draft from this window?{draft.request && ' Permissions stay unchanged. You can still look up the receipt.'}</p>
    <Button onClick={() => confirm(undefined)}>Keep draft</Button>
    <Button variant="danger" onClick={remove}>Discard local draft</Button>
  </> : <Button onClick={() => confirm(draft)}>Discard draft…</Button>
}

// If the destination leaves the list, the writer can still recover their own
// text. Never offer approval or transfer the draft to a replacement grant.
export function UnsubmittedMessages({ home, visible }: { home: Home; visible: ContextSubscription[] | undefined }) {
  const sessions = useApprovalSessions()
  const [, refresh] = useState(0)
  if (!sessions.size) return null
  const listed = new Set(visible?.map(destinationKey))
  const messages = [...sessions].flatMap(([id, session]) => {
    const { destination } = session
    if (!sameMotePreferencesTarget(destination.target, home.target) || !home.archived && listed.has(id)) return []
    return [...session.drafts].flatMap(([key, draft]) => draft.request ? [] : [
      <details className="context-lookup" key={JSON.stringify([id, key])}>
        <summary>Draft to {address(destination.source)}{draft.origin && ' · Original #' + draft.origin.sequence}</summary>
        <p>Subscription <code>{destination.subscriptionId}</code></p>
        {draft.origin && <p>From subscription <code>{draft.origin.subscriptionId}</code> · #{draft.origin.sequence}</p>}
        <p className="context-exact-message" dir="auto">{draft.text}</p>
        <div className="context-actions">
          <Discard draft={draft} remove={() => { session.discard(draft); refresh(n => n + 1) }} />
        </div>
      </details>
    ])
  })
  return messages.length ? <section aria-label="Unsubmitted messages">
    <h3>Unsubmitted messages</h3>
    <p>These destinations are outside the current list. Copy your text here before closing Settings.</p>
    {messages}
  </section> : null
}

/** A request stays frozen across dismissal, a lost reply and both explicit approvals. */
function Draft({ destination, home, remember, session, source }: DraftProps & {
  session: Session; source: ContextSubscription | undefined
}) {
  const [browse, setBrowse] = useState(false)
  const [original, setOriginal] = useState<Original>()
  const draft: ApprovalDraft = session.current ?? { text: '' }
  const { text, request, result, origin, saving } = draft
  const { subscriptionId } = destination
  const disclose = !!origin && !result
  const unavailable = session.source && (!source || source.receiving === false)

  useLayoutEffect(() => {
    if (unavailable || original?.sequence !== origin?.sequence) setOriginal(undefined)
  }, [unavailable, origin, original])

  function choose(item: Original) {
    const { subscriptionId, sequence, source } = item
    setOriginal(item)
    const reference = { subscriptionId, sequence, source }
    session.choose(subscriptionId, session.drafts.get(draftKey(reference)) ?? { origin: reference, text: '' })
  }

  async function submit(inspect: boolean) {
    if (draft.saving || !inspect && unavailable) return
    const input = request ?? {
      subscriptionId, operationId: crypto.randomUUID(), source: destination.source, text,
      ...(origin && { origin: { subscriptionId: origin.subscriptionId, sequence: origin.sequence } })
    }
    if (!request) {
      draft.request = input
      remember({ subscriptionId, operationId: input.operationId })
    }
    draft.saving = true
    delete draft.error
    session.refresh()
    try {
      const receipt = inspect
        ? await api.userContext.call('context.inspect', { subscriptionId, operationId: input.operationId })
        : disclose && input.origin
          ? await api.userContext.call('context.disclose', { ...input, origin: input.origin })
          : await api.userContext.call('context.approve', input)
      if (receipt.text !== input.text || sourceKey(receipt.source) !== sourceKey(input.source) ||
          receipt.origin?.subscriptionId !== input.origin?.subscriptionId || receipt.origin?.sequence !== input.origin?.sequence)
        throw new Error('The receipt does not match this message. Check the original operation.')
      draft.result = receipt
    } catch (cause) {
      draft.error = !inspect && input.origin && cause instanceof Error && 'code' in cause && cause.code === 'CONTROL_PERMISSION_DENIED'
        ? 'Permission denied. Check both grants and the original message. If the original conversation is paused, resume it in Subscriptions and retry this request.'
        : presentError(cause)
    } finally {
      draft.saving = false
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
        {!unavailable && original?.sequence === origin.sequence && <MessageBody event={original.event} />}
        {!request && source && <Button onClick={() => { setOriginal(undefined); setBrowse(true); session.choose(session.source) }}>
          Choose another message
        </Button>}
      </> : source && !unavailable && (browse ? <Originals subscriptionId={source.subscriptionId} onChoose={choose} />
        : <Button onClick={() => setBrowse(true)}>Browse messages</Button>)}
    </div>}
    {(!session.source || origin) && <>
      {request ? <Receipt request={request} result={result} error={draft.error ?? ''} /> : <>
        <p>To <code>{address(destination.source)}</code></p>
        <label>Exact message
          <Textarea aria-label="Exact message" value={text} rows={3} maxLength={4096} onChange={event => session.edit({ ...draft, text: event.target.value })} />
        </label>
      </>}
      {(!result || result.status === 'disclosed') && <div className="context-line">
        <p>{disclose ? 'Allow this exact text to be shared with the destination. Approve sending separately.'
          : <>Allow <strong>{home.name}</strong> to send this exact message once as you. Approval alone does not send it.</>}</p>
        <Button variant="primary" disabled={!!unavailable || !text.trim() || text.includes('\0')} onClick={() => void submit(false)}>
          {disclose ? 'Allow disclosure' : 'Approve this message'}
        </Button>
      </div>}
      <div className="context-actions">
        {request && <Button onClick={() => void submit(true)}>Check receipt</Button>}
        {text && <Discard draft={draft} remove={() => session.discard(draft)} />}
      </div>
    </>}
  </fieldset>
}

type MessageProps = DraftProps & { inventory: { page: Grants | undefined; error: string | undefined }; after: string | null; focused: boolean; review: number }

export function MessageApproval(props: MessageProps) {
  return <MessageEditor key={destinationKey(props.destination)} {...props} />
}

function MessageEditor({ destination, home, inventory, after, focused, review, remember }: MessageProps) {
  const session = useApprovals(destination)
  const { source: origin, current } = session
  const [cursor, move] = useState(focused ? null : after)
  const other = useDeliveryPage(focused || cursor !== after, 'context.ls', { target: home.target, ...(cursor && { after: cursor }) }, review)
  const { page: grants, error } = focused || cursor !== after ? other : inventory
  const options = grants?.subscriptions.filter(item =>
    item.active && item.subscriptionId !== destination.subscriptionId && (!item.scope || item.scope.read === 'full'))
  const listed = options?.find(item => item.subscriptionId === origin)
  const needsCheck = !!origin && !listed && !!(grants || error)
  const exact = useDeliveryPage(needsCheck, 'context.ls', { target: home.target, subscriptionId: origin }, review)
  const candidate = needsCheck ? exact.page?.subscriptions.find(item => item.subscriptionId === origin &&
    item.active && (!item.scope || item.scope.read === 'full')) : listed
  const source = current?.origin && candidate && sourceKey(current.origin.source) !== sourceKey(candidate.source) ? undefined : candidate
  const saved = [...session.drafts.values()].filter(draft => draft !== current && draft.origin)
  return <div className="context-detail context-approval">
    <h3>One message for {home.name}</h3>
    {saved.map(draft => <Button key={JSON.stringify(draft.origin)} onClick={() => session.choose(draft.origin!.subscriptionId, draft)}>
      Continue draft · {address(draft.origin!.source)} · #{draft.origin!.sequence}
    </Button>)}
    <label>Message source
      <NativeSelect aria-label="Message source" value={origin} onChange={e => session.choose(e.target.value)}>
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
    <Draft key={origin} destination={destination} home={home} remember={remember} session={session} source={source} />
  </div>
}
