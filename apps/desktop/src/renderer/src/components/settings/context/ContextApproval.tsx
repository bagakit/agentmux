import { useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, Textarea, TextInput } from '@agentmux/client-ui/input'
import type { ContextActionReceipt, ContextSource, ContextSubscription, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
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
    {error ? <p role="alert">{error}</p> :
      <h3 role="status">{result ? statuses[result.status] : 'Confirmation pending · check the original receipt'}</h3>}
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
              onChoose(item)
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

/** Freeze the exact request on first use. A missing reply must not create a second approval. */
function Draft({ destination, home, remember, source }: DraftProps & { source: ContextSubscription | undefined }) {
  const [browse, setBrowse] = useState(false)
  const [original, setOriginal] = useState<Original>()
  const [text, setText] = useState('')
  const [request, setRequest] = useState<Approval>()
  const [result, setResult] = useState<ContextActionReceipt>()
  const action = useSettingsSave()
  const { subscriptionId } = destination

  function authorize() {
    void action.run(async () => {
      const input = request ?? {
        subscriptionId, operationId: crypto.randomUUID(), source: destination.source, text,
        ...(original && { origin: { subscriptionId: original.subscriptionId, sequence: original.sequence } })
      }
      if (!request) {
        setRequest(input)
        remember({ subscriptionId, operationId: input.operationId })
      }
      try {
        setResult(input.origin && result?.status !== 'disclosed'
          ? await api.userContext.call('context.disclose', { ...input, origin: input.origin })
          : await api.userContext.call('context.approve', input))
      } catch (cause) {
        if (input.origin && cause instanceof Error && 'code' in cause && cause.code === 'CONTROL_PERMISSION_DENIED')
          throw new Error('Permission denied. Check both grants. If the original conversation is paused, resume it in Subscriptions and retry this request.', { cause })
        throw cause
      }
    })
  }

  const disclose = source && !result
  return <fieldset disabled={action.saving}>
    {source && <div>
      <p>From <code>{address(source.source)}</code></p>
      {original ? <>
        <p>Original #{original.sequence} · <code>{original.event.id}</code></p>
        <MessageBody event={original.event} />
        {!request && <Button onClick={() => { setOriginal(undefined); setText('') }}>Choose another message</Button>}
      </> : browse ? <Originals subscriptionId={source.subscriptionId} onChoose={setOriginal} />
        : <Button onClick={() => setBrowse(true)}>Browse messages</Button>}
    </div>}
    {(!source || original) && <>
      {request ? <Receipt request={request} result={result} error={action.error} /> : <>
        <p>To <code>{address(destination.source)}</code></p>
        <label>Exact message
          <Textarea aria-label="Exact message" value={text} rows={3} maxLength={4096} onChange={event => setText(event.target.value)} />
        </label>
      </>}
      {(!result || result.status === 'disclosed') && <div className="context-line">
        <p>{disclose ? 'Allow this exact text to be shared with the destination. Approve sending separately.'
          : <>Allow <strong>{home.name}</strong> to send this exact message once as you. Approval alone does not send it.</>}</p>
        <Button variant="primary" disabled={source?.receiving === false || !text.trim() || text.includes('\0')} onClick={authorize}>
          {disclose ? 'Allow disclosure' : 'Approve this message'}
        </Button>
      </div>}
      {request && <div><Button onClick={() => void action.run(async () => {
        setResult(await api.userContext.call('context.inspect', { subscriptionId, operationId: request.operationId }))
      })}>Check receipt</Button></div>}
    </>}
  </fieldset>
}

export function MessageApproval({ destination, home, page, after, focused, remember }: DraftProps & { page: Grants; after: string | null; focused: boolean }) {
  const [origin, select] = useState('')
  const [cursor, move] = useState(focused ? null : after)
  const other = useDeliveryPage(focused || cursor !== after, 'context.ls', { target: home.target, ...(cursor && { after: cursor }) })
  const grants = !focused && cursor === after ? page : other.page
  const options = grants?.subscriptions.filter(item =>
    item.active && item.subscriptionId !== destination.subscriptionId && (!item.scope || item.scope.read === 'full'))
  function go(next: string | null) {
    select('')
    move(next)
  }
  return <div className="context-detail context-approval">
    <h3>One message for {home.name}</h3>
    <label>Message source
      <NativeSelect aria-label="Message source" value={origin} onChange={e => select(e.target.value)}>
        <option value="">New message · no shared content</option>
        {options?.map(item => <option key={item.subscriptionId} value={item.subscriptionId} disabled={item.receiving === false}>
          {address(item.source)}{item.receiving === false && ' · Paused'}
        </option>)}
      </NativeSelect>
    </label>
    <p>Only other conversations with full reading access can supply an original.
      {options?.some(item => item.receiving === false) && ' Resume paused conversations in Subscriptions.'}</p>
    {other.error && <p role="alert">{other.error} <Button onClick={other.reload}>Try again</Button></p>}
    <div className="context-actions">
      {cursor && <Button onClick={() => go(null)}>First sources</Button>}
      {grants?.next && <Button onClick={() => go(grants.next)}>More sources</Button>}
    </div>
    <Draft key={origin} destination={destination} home={home} remember={remember}
      source={options?.find(item => item.subscriptionId === origin)} />
  </div>
}
