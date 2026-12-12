import { useLayoutEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextSubscription, HumanSource, UserContextResultMap } from '@agentmux/core'
import { sameMotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { api } from '../../../lib/api'
import { defaultPolicy, GrantLimits, GrantPolicy, levels, ReadingScope, subscribe } from './BatchGrantPolicy'
import { ConversationTitle, sourceKey } from './ContextConversation'
import { larkDocument } from './HumanConnectorCatalog'
import { parseRange } from './ContextRange'
import type { useHumanConnectors } from './HumanConnectors'
import type { Home } from './LocalMotePane'

export type SavedSelection = Pick<HumanSource, 'source' | 'retention' | 'displayName'>
type Entry = {
  key: string
  saved: SavedSelection
  request?: string
  result?: Awaited<ReturnType<typeof subscribe>>
}
type Draft = {
  selection: readonly SavedSelection[]
  entries: Entry[]
  policy: ReturnType<typeof defaultPolicy>
  pending?: Promise<Draft>
}
export type BatchDrafts = Map<string, Draft>

function restore(drafts: BatchDrafts, home: string, selection: readonly SavedSelection[]) {
  const sources = new Map(selection.map(item => [sourceKey(item.source), item]))
  const key = JSON.stringify([home, [...sources.keys()].sort()])
  const previous = drafts.get(key)
  if (previous && (previous.pending || previous.selection === selection)) return { key, draft: previous }
  const prior = new Map(previous?.entries.map(entry => [entry.key, entry]))
  const entries = Array.from(sources, ([key, saved]) => ({ ...prior.get(key), key, saved }))
  return { key, draft: { selection, entries, policy: previous?.policy ?? defaultPolicy() } }
}

function remember(drafts: BatchDrafts, key: string, draft: Draft) {
  // A completed batch is a receipt on this screen. A fresh visit must read current grants, including revocations.
  if (draft.entries.every(entry => entry.result?.item)) drafts.delete(key)
  else drafts.set(key, { ...draft, entries: draft.entries.map(entry => entry.result?.item
    ? { key: entry.key, saved: entry.saved } : entry) })
}

// Limit concurrent IPC calls, never the number of selected sources. Each reply belongs to its own row.
async function forSelected(entries: Entry[], run: (entry: Entry) => Promise<void>) {
  const queue = entries.values()
  await Promise.all(Array.from({ length: Math.min(4, entries.length) }, async () => {
    for (const entry of queue) await run(entry)
  }))
}

type Check = { current: HumanSource } | { error: string }

// Only when the visible grants are paginated, look up the selected conversations outside this page.
// Inventory is advisory. The Host also checks uniqueness when committing each subscription.
function useExistingGrants(home: Home, entries: Entry[], subscriptions: ContextSubscription[] | undefined, paginated: boolean) {
  const [other, setOther] = useState(new Map<string, ContextSubscription>())
  const [issue, setIssue] = useState('')
  const known = new Map(other)
  for (const item of subscriptions ?? []) if (item.active) known.set(sourceKey(item.source), item)
  useLayoutEffect(() => {
    if (!subscriptions) return
    let active = true
    setIssue('')
    setOther(new Map())
    if (!paginated) return
    const listed = new Set(subscriptions.map(item => sourceKey(item.source)))
    void forSelected(entries.filter(entry => !listed.has(entry.key) && !entry.result?.item), async ({ key, saved }) => {
      try {
        let after: string | null = null
        while (active) {
          const page: UserContextResultMap['context.sharing'] = await api.userContext.call('context.sharing', { source: saved.source, ...(after && { after }) })
          if (!active) return
          const match = page.items.find(({ subscription }) => sameMotePreferencesTarget(subscription.target, home.target))
          if (match) {
            setOther(previous => new Map(previous).set(key, match.subscription))
            return
          }
          if (!page.next || page.next === after) return
          after = page.next
        }
      } catch (cause) { if (active) setIssue(presentError(cause)) }
    })
    return () => { active = false }
  }, [subscriptions, paginated])
  return { known, issue }
}

export function BatchGrant({ home, selection, drafts, connectors, subscriptions, paginated, retryConnectors, reload, change, close }: {
  home: Home & { id: string }
  selection: readonly SavedSelection[]
  drafts: BatchDrafts
  connectors: ReturnType<typeof useHumanConnectors>['connectors']
  subscriptions: ContextSubscription[] | undefined
  paginated: boolean
  retryConnectors(): void
  reload(): void
  change(): void
  close(): void
}) {
  const [{ key, draft: initial }] = useState(() => restore(drafts, home.id, selection))
  const [draft, show] = useState<Draft>(initial)
  const { entries, policy, pending } = draft
  const [checks, update] = useState(new Map<string, Check>())
  const [revision, refresh] = useState(0)
  const saved = entries.filter(entry => entry.result?.item)
  const { known, issue } = useExistingGrants(home, entries, subscriptions, paginated)
  const capabilities = new Map(connectors?.map(item => [item.adapterId, item.capabilities]))
  const documents = entries.every(({ saved }) => saved.source.adapterId === larkDocument.id)
  const hasDocuments = entries.some(({ saved }) => saved.source.adapterId === larkDocument.id)
  const archiveOnly = entries.some(({ saved }) => capabilities.get(saved.source.adapterId)?.includes('on-demand'))
  const automation = entries.some(({ saved }) => capabilities.get(saved.source.adapterId)?.includes('automation'))
  const available = entries.some(({ saved }) => capabilities.has(saved.source.adapterId))
  const history = archiveOnly || policy.history
  const range = history ? parseRange(policy.draft) : undefined

  // A dated draft must stay dated if connector discovery changes on a subsequent visit.
  useLayoutEffect(() => {
    if (pending) return
    if (archiveOnly && !policy.history) show({ ...draft, policy: { ...policy, history: true } })
    else remember(drafts, key, draft)
  }, [draft, archiveOnly])

  // Review the specific sources again on entry or after a failed grant. Never reuse a prior Home's observation.
  useLayoutEffect(() => {
    let current = true
    const remaining = entries.filter(entry => !entry.result || 'error' in entry.result)
    if (!pending) void forSelected(remaining, async ({ key, saved }) => {
      if (!current) return
      let check: Check
      try {
        const page = await api.userContext.call('context.sources', { source: saved.source })
        const item = page.sources[0]
        check = item && sourceKey(item.source) === key ? { current: item } : { error: 'Saved source unavailable.' }
      } catch (cause) { check = { error: presentError(cause) } }
      if (current) update(previous => new Map(previous).set(key, check))
    })
    return () => { current = false }
  }, [revision, pending])

  useLayoutEffect(() => {
    if (!pending) return
    let mounted = true
    void pending.then(result => {
      if (!mounted) return
      update(new Map())
      show(result)
      reload()
    })
    return () => { mounted = false }
  }, [pending])

  const rows = entries.map(entry => {
    const { key, saved, result } = entry
    const check = checks.get(key)
    const item = check && 'current' in check ? check.current : undefined
    const granted = result?.item
    const prior = known.get(key)
    const supported = capabilities.has(saved.source.adapterId)
    const ready = !granted && !prior && supported && item?.retention === saved.retention
    return { entry, check, item, granted, prior, supported, ready }
  })
  const ready = rows.filter(row => row.ready).map(row => row.entry)
  const retry = ready.some(entry => entry.result)
  const confirmed = rows.filter(row => row.granted || row.prior).length
  const complete = confirmed === entries.length
  const disabled = !!pending || !ready.length || (history && !range)

  function submit() {
    if (disabled || drafts.get(key)?.pending) return
    const results = new Map<string, Entry>()
    const pending = forSelected(ready, async entry => {
      const { source, retention } = entry.saved
      const request = entry.request ?? crypto.randomUUID()
      const result = await subscribe({
        subscriptionId: request, target: home.target, userId: 'local', source, expectedRetention: retention,
        receiving: policy.receiving, scope: { read: source.adapterId === larkDocument.id ? 'metadata' : policy.read, ...(range && { range }) }
      })
      results.set(entry.key, { ...entry, request, result })
    }).then(() => {
      const settled = { selection, policy, entries: entries.map(entry => results.get(entry.key) ?? entry) }
      remember(drafts, key, settled)
      return settled
    })
    const submitting = { ...draft, pending }
    drafts.set(key, submitting)
    show(submitting)
  }

  return <section aria-label="Grant selected sources">
    <div className="context-line">
      <h3>{entries.length} sources for {home.name}</h3>
      <div className="context-actions">
        <Button onClick={change}>Change sources</Button>
        <Button onClick={close}>{complete ? 'Done' : 'Grant one source'}</Button>
      </div>
    </div>
    {issue && <p role="alert">Could not check all existing grants. {issue} Existing grants stay unchanged. <Button onClick={reload}>Retry check</Button></p>}
    <ul>{rows.map(({ entry, check, item, granted, prior, supported, ready }) => {
      const { key, saved, result } = entry
      const retention = item?.retention
      const shared = prior ?? granted
      return <li key={key}>
        <div className="context-line">
          <ConversationTitle source={saved.source} displayName={item ? item.displayName : saved.displayName} />
          <strong className="context-source-state" data-enabled={!!granted}>
            {granted ? 'Grant saved' : prior ? 'Already shared' : ready ? pending ? 'Granting…' : 'Ready' : ''}
          </strong>
        </div>
        <p>Account <code>{saved.source.accountId}</code>{retention && <> · New records · {levels[retention]}</>}</p>
        {shared ? <ReadingScope item={shared} /> : <>
          {!supported && connectors && <p role="alert">Connector unavailable. <Button onClick={retryConnectors}>Retry connectors</Button></p>}
          {!check ? <p role="status">{pending ? 'Waiting for the Host…' : 'Checking saved source…'}</p> : 'error' in check ?
            <p role="alert">{check.error} <Button disabled={!!pending} onClick={() => refresh(n => n + 1)}>Retry source</Button></p> :
            retention && retention !== saved.retention && <p role="alert">
              Retention changed from {levels[saved.retention].toLowerCase()} to {levels[retention].toLowerCase()}.
              <Button disabled={!!pending} onClick={() => show({ ...draft, entries: entries.map(row =>
                row === entry ? { ...row, saved: { ...saved, retention } } : row) })}>Use current retention</Button>
            </p>}
          {!pending && result?.error && <p role="alert">{result.error}</p>}
        </>}
      </li>
    })}</ul>
    {!!confirmed && <p role="status">{confirmed} of {entries.length} grants confirmed for {home.name}.</p>}
    {!complete && <>
      <fieldset disabled={!!pending || !!saved.length}>
        <GrantPolicy documents={documents} form={policy} available={available} archiveOnly={archiveOnly} automation={automation}
          edit={next => show({ ...draft, policy: { ...policy, ...next }, entries: entries.map(({ key, saved }) => ({ key, saved })) })} />
        <p className="context-policy-note">{!documents && 'Each chat keeps its own retention policy. Saved history may include text even when new records contain only metadata.'}
          {hasDocuments && (documents ? 'No document titles or text are shared.' : ' Documents share only the editor and time, regardless of the chat reading level.')}</p>
      </fieldset>
      <div className="context-line context-grant-review">
        <div>
          <p className="context-grant-target"><strong>{home.name}</strong> · {ready.length} of {entries.length} sources ready</p>
          <GrantLimits documents={documents} read={policy.read} available={available} history={history} />
        </div>
        <Button variant="primary" disabled={disabled} onClick={submit}>
          {pending ? 'Granting…' : !ready.length ? 'Grant read access' : (retry ? 'Retry ' : 'Grant access to ') + ready.length + (ready.length === 1 ? ' source' : ' sources')}
        </Button>
      </div>
    </>}
  </section>
}
