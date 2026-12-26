import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SegmentedControl } from '@agentmux/client-ui/components/SegmentedControl'
import { NativeSelect, TextInput } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { supportsPersonalChecks } from '@agentmux/core/context-capabilities'
import type { ContextCapability, ContextSource, HumanSource } from '@agentmux/core'
import type { PendingSourceSetup } from '../../../../../shared/source-setup-draft'
import { api } from '../../../lib/api'
import { useSettingsSave } from '../SettingsSaveBar'
import { ContextScene } from './ContextScene'
import { ConversationPicker, useConversationPicker, type Conversation } from './ConversationPicker'
import { collectionTiming, sourceKey } from '../../../lib/context-source'
import { grantSelection } from './grantReview'
import { documentSourceFor, humanConnectorName, sourceCapabilities, validChannelId } from './HumanConnectorCatalog'
import { AccountPicker, creationCapabilities, useHumanConnectors } from './HumanConnectors'
import './SourceSetup.css'

export type Policy = Pick<HumanSource, 'enabled' | 'retention' | 'continuous'>
type NewSourcePolicy = Policy & { initialHistory?: 'all' | 'recent' }
export const defaultPolicy: NewSourcePolicy = { enabled: true, retention: 'full' }

function offersFullHistory(capabilities: readonly ContextCapability[] | undefined) {
  return capabilities?.includes('history') && capabilities.includes('all-history')
}

// Only the original Host can enable defaults. Preserve explicit choices,
// including on-demand schedules and recent history from older drafts.
export function newSourcePolicy(value: NewSourcePolicy, capabilities: readonly ContextCapability[] | undefined) {
  const { enabled, retention } = value
  const declared = capabilities?.includes('history') || capabilities?.includes('document')
  return {
    enabled, retention,
    continuous: enabled && supportsPersonalChecks(capabilities) && (value.continuous ?? !!declared),
    ...(enabled && offersFullHistory(capabilities) && value.initialHistory !== 'recent' && { initialHistory: 'all' as const })
  }
}

export const retentionTitles = { metadata: 'Details only', full: 'Full message' }

const PolicyCatalog = createContext<(ReturnType<typeof useHumanConnectors> & { observe(): () => void }) | null>(null)

/** All open policy editors on this page share one capability read and retry. */
export function SourcePolicies({ children }: { children: ReactNode }) {
  const readers = useRef(0)
  const [active, setActive] = useState(false)
  const catalog = useHumanConnectors(active, creationCapabilities)
  const observe = useCallback(() => {
    if (++readers.current === 1) setActive(true)
    return () => { if (--readers.current === 0) setActive(false) }
  }, [])
  return <PolicyCatalog.Provider value={{ ...catalog, observe }}>{children}</PolicyCatalog.Provider>
}

export const automaticCheckHelp = 'While running, this Host checks about once a minute, more often in active chats where supported. Rate limits apply. It may miss messages withdrawn between checks.'

export function PolicyFields({ adapterId, value, onChange, reported }: {
  reported?: readonly ContextCapability[] | undefined
  adapterId: string
  value: Policy
  onChange(value: Policy): void
}) {
  const { connectors, error, reload, observe } = useContext(PolicyCatalog)!
  useEffect(observe, [observe])
  const current = connectors?.find(item => item.adapterId === adapterId)
  // Only Host responses can offer automatic collection. Local descriptions are labels only.
  const capabilities = current?.capabilities ?? reported
  return <PolicyControls document={sourceCapabilities(adapterId, capabilities).document}
    confirmed={capabilities} value={value} onChange={onChange}>
    {error && <p role="alert">{error} <Button onClick={reload}>Retry connectors</Button></p>}
  </PolicyControls>
}

export function PolicyControls({ confirmed, value, onChange, creating, document = false, children }: {
  confirmed: readonly ContextCapability[] | undefined
  value: NewSourcePolicy
  onChange(value: NewSourcePolicy): void
  creating?: 'find' | 'setup'
  children?: ReactNode
  document?: boolean
}) {
  const policy = creating ? newSourcePolicy(value, confirmed) : value
  const immediate = creating === 'find'
  const automatic = supportsPersonalChecks(confirmed)
  const archiveOnly = confirmed?.includes('on-demand')
  const timing = useId()
  const mode = collectionTiming(policy)
  return <div className="context-policy source-policy">
    {document ? <div className="source-policy__retention">
      <strong>Latest edit only</strong>
      <small>Editor and time. No document text or title. Several edits between checks can appear as one.</small>
    </div> : <div className="source-policy__retention">
      <span>Keep from new messages</span>
      <SegmentedControl aria-label="Keep from new messages" value={value.retention}
        options={[{ value: 'metadata', label: retentionTitles.metadata }, { value: 'full', label: retentionTitles.full }]}
        onValueChange={retention => onChange({ ...value, retention })} />
      <small>{value.retention === 'metadata' ? 'Sender, time, ID and type. No message text.' :
        'Includes text and attachment references.'}</small>
    </div>}
    <div className="source-policy__timing">
      <label htmlFor={timing}>When to collect</label>
      <NativeSelect id={timing} value={mode}
        onChange={e => onChange({ ...value, enabled: e.target.value !== 'off', continuous: e.target.value === 'background' })}>
        <option value="on">On demand</option>
        {(policy.continuous || automatic) && <option value="background">Automatic</option>}
        {!immediate && <option value="off">Paused</option>}
      </NativeSelect>
      <small>{mode === 'off' ? 'Pause personal collection. Keep saved history.' :
        mode === 'background' ? !automatic ? 'This Host has not confirmed automatic checks.' :
          document ? 'This Host checks the latest edit automatically.' : automaticCheckHelp :
        creating && !confirmed?.length ? 'Automatic checks are unconfirmed. Saving now uses On demand.' :
        immediate ? 'Collect once now. Use Collect now when you want an update.' :
        automatic ? 'Use Collect now, or choose Automatic for background checks while this Host runs.' :
          archiveOnly ? 'Use Collect now or the CLI. Automatic checks are unavailable on this Host.' :
            'Choose Collect now when you’re ready.'}</small>
    </div>
    {creating && !document && policy.enabled && offersFullHistory(confirmed) && <div className="source-policy__history">
      <span>First collection</span>
      <SegmentedControl aria-label="First collection" value={policy.initialHistory ?? 'recent'}
        options={[{ value: 'all', label: 'All available' }, { value: 'recent', label: 'Last 7 days' }]}
        onValueChange={initialHistory => onChange({ ...value, initialHistory })} />
      <small>{policy.initialHistory === 'all' ? 'The first import can take time. Only messages available to this account can be saved.' :
        'Start with the last 7 days, then collect new messages.'}</small>
    </div>}
    {!immediate && <small className="source-policy__scope">
      {archiveOnly ? 'Motes can read saved history only for dates you share. No live sync or Hook runs.' :
        confirmed?.includes('automation') ? 'Applies to new records for you, Motes and Hooks.' : 'Applies to new records only.'}
      {!creating && <> Saved history stays unchanged.{!document && ' Saving full messages does not change the schedule.'}</>}
    </small>}
    {children}
  </div>
}

export type SavedSource = HumanSource & { existing?: true }
// A receipt identifies what was confirmed. Only a current observation can drive row actions.
export type SavedReceipt = ReturnType<typeof grantSelection> & { existing?: true; current?: HumanSource }

export function savedReceipt(item: SavedSource, fresh = true): SavedReceipt {
  return { ...grantSelection(item), ...(item.existing && { existing: true }), ...(fresh && { current: item }) }
}

function unpin(receipts: Map<string, SavedReceipt>) {
  return new Map([...receipts].map(([key, { current: _, ...identity }]) => [key, identity] as const))
}

export function ConfirmedSources({ receipts }: { receipts: SavedReceipt[] }) {
  return <ul aria-label="Confirmed sources" className="source-confirmations">
    {receipts.map(({ source, displayName }) => <li key={sourceKey(source)}>
      {displayName && <><bdi>{displayName}</bdi> · </>}<code>{source.channelId}</code>
      {' · '}{humanConnectorName(source.adapterId)} · <code>{source.accountId}</code>
    </li>)}
  </ul>
}

type Account = Omit<ContextSource, 'channelId'>
export type VerifiedAccount = { account: Account; fromFile: boolean }

export function AddSource({ active, previous, initialAdapter, initialAccountId, initialFile, onSaved, cancel, pending, edit }: {
  active: boolean; initialAdapter: string | undefined; initialAccountId: string | undefined; initialFile: true | undefined
  previous: VerifiedAccount | undefined
  pending: PendingSourceSetup | null
  edit(next: PendingSourceSetup | null, flush?: boolean): void
  onSaved(values: SavedReceipt[], verified?: VerifiedAccount): void; cancel(): void
}) {
  // A stored owner is only a hint for the verification form, never proof.
  const [original] = useState(pending)
  const [verified, setVerified] = useState(original ? undefined : previous)
  const account = verified?.account
  const [chats, setChats] = useState(() => new Map<string, Conversation>(original?.chats.map(item => [item.channelId, item])))
  const [document, setDocument] = useState(!!original?.document)
  const [manual, setManual] = useState(original?.manual)
  const [policy, setPolicy] = useState<NewSourcePolicy>(() => original
    ? { ...original.policy, initialHistory: original.policy.initialHistory ?? 'recent' } : defaultPolicy)
  const [errors, setErrors] = useState(new Map<string, string>())
  const [confirmed, setConfirmed] = useState(new Map<string, SavedReceipt>())
  const action = useSettingsSave()
  const visit = useRef(0)
  const draftOwner = useRef<VerifiedAccount | undefined>(original ?
    { account: { adapterId: original.adapterId, accountId: original.accountId }, fromFile: original.fromFile } : previous)
  const [mismatch, setMismatch] = useState(false)
  const editedDraft = useRef<PendingSourceSetup | null>(null)
  function retain(next: { document?: boolean; chats?: Map<string, Conversation>; manual?: string | undefined; policy?: NewSourcePolicy }, flush = false) {
    if (!verified) return
    const choices = next.chats ?? chats
    const input = 'manual' in next ? next.manual : manual
    const preferences = next.policy ?? policy
    const asDocument = next.document ?? document
    setDocument(asDocument)
    setChats(choices)
    setManual(input)
    setPolicy(preferences)
    const settings = newSourcePolicy(preferences, asDocument ? documentCapabilities : connector?.capabilities)
    const hasEdit = choices.size || !!input || asDocument || settings.retention !== defaultPolicy.retention ||
      !settings.enabled || preferences.continuous !== undefined || preferences.initialHistory !== undefined
    editedDraft.current = hasEdit ? { ...verified.account, fromFile: verified.fromFile, policy: settings,
      ...(asDocument && { document: true as const }), ...(input && { manual: input }),
      chats: Array.from(choices.values(), ({ channelId, name }) => ({ channelId, ...(name && { name }) })) } : null
    edit(editedDraft.current, flush)
  }
  useLayoutEffect(() => {
    if (active) return
    visit.current++
    // Keep this attempt's identities in memory only. The persistent draft holds failures.
    setConfirmed(unpin)
  }, [active])
  function resetDraft() {
    setChats(new Map())
    setDocument(false)
    setManual(undefined)
    setPolicy(defaultPolicy)
    setErrors(new Map())
    setConfirmed(new Map())
    setMismatch(false)
    draftOwner.current = undefined
    editedDraft.current = null
    edit(null, true)
  }
  const { connectors, error, reload, observe } = useContext(PolicyCatalog)!
  useEffect(() => account ? observe() : undefined, [account, observe])
  const connector = connectors?.find(item => item.adapterId === account?.adapterId)
  const picker = useConversationPicker(active ? account : undefined, connector?.capabilities)
  const id = manual?.trim()
  // A document draft keeps its account and kind while the Host is missing or
  // unconfirmed. Only the same document adapter can enable the write.
  const declaration = account && documentSourceFor(account.adapterId, undefined)
  const supportsDocuments = account && declaration && connectors &&
    documentSourceFor(account.adapterId, connectors)?.id === declaration.id
  const sourceAdapterId = document ? declaration?.id : account?.adapterId
  const documentCapabilities = supportsDocuments ? connectors?.find(item => item.adapterId === declaration?.id)?.capabilities : undefined
  const capabilities = document ? documentCapabilities : connector?.capabilities
  // An ID may be entered before the Host replies. Keep this editor's draft in
  // sync with the defaults it now shows, never a restored or superseding draft.
  useLayoutEffect(() => {
    if (!active || !verified || action.saving || !capabilities || !pending || pending !== editedDraft.current) return
    const settings = newSourcePolicy(policy, capabilities)
    if (settings.continuous === pending.policy.continuous && settings.initialHistory === pending.policy.initialHistory) return
    editedDraft.current = { ...pending, policy: settings }
    edit(editedDraft.current)
  }, [active, verified, action.saving, capabilities, pending, policy, edit])
  const valid = document ? supportsDocuments && (!id || declaration.channel.test(id)) &&
    [...chats.keys()].every(token => declaration.channel.test(token)) :
    !id || account && validChannelId(account.adapterId, id)
  const count = chats.size + (id && !chats.has(id) ? 1 : 0)

  function toggle(chat: Conversation) {
    const next = new Map(chats)
    if (!next.delete(chat.channelId)) next.set(chat.channelId, chat)
    retain({ chats: next, manual: id === chat.channelId ? '' : manual })
    if (errors.has(chat.channelId)) {
      const remaining = new Map(errors)
      remaining.delete(chat.channelId)
      setErrors(remaining)
    }
  }

  function save() {
    if (!account || !sourceAdapterId || !verified || !active || !count || !valid) return
    const submitted = visit.current
    const selection = new Map(chats)
    if (id && !selection.has(id)) selection.set(id, { channelId: id })
    void action.run(async () => {
      const saved: SavedSource[] = []
      const failures = new Map<string, string>()
      // Each original source is its own transaction. A lost reply can safely retry createOnly.
      for (const { channelId, name } of selection.values()) {
        try {
          saved.push(await api.userContext.call('context.source', {
            source: { adapterId: sourceAdapterId, accountId: account.accountId, channelId },
            createOnly: true, ...newSourcePolicy(policy, capabilities),
            ...(document && { retention: 'metadata' as const }), ...(name && { displayName: name })
          }))
        } catch (cause) { failures.set(channelId, presentError(cause)) }
      }
      const fresh = visit.current === submitted
      const receipts = fresh ? new Map(confirmed) : unpin(confirmed)
      for (const item of saved) {
        const key = sourceKey(item.source)
        if (!receipts.has(key)) receipts.set(key, savedReceipt(item, fresh))
      }
      if (failures.size) {
        setConfirmed(receipts)
        setErrors(failures)
        retain({ manual: undefined, chats: new Map([...selection].filter(([key]) => failures.has(key))) }, true)
      } else {
        edit(null, true)
        // A late success refreshes the list without pinning obsolete revisions.
        if (fresh) onSaved([...receipts.values()], verified)
        else onSaved(confirmed.size ? [...receipts.values()] : [])
      }
    })
  }

  return <fieldset disabled={action.saving} className="source-setup">
    <ContextScene scene="addSource" />
    {!account && original && !mismatch && pending && <p role="status">Check the original account to resume your source draft.</p>}
    {mismatch && <p role="alert">This account differs from the draft. Restore the original account or choose Change account to discard the draft.</p>}
    <AccountPicker active={active} initialAdapter={original?.adapterId ?? previous?.account.adapterId ?? initialAdapter}
      initialAccountId={original?.accountId ?? previous?.account.accountId ?? initialAccountId}
      initialFile={original ? original.fromFile || undefined : previous ? previous.fromFile || undefined : initialFile}
      initialAccount={account?.accountId} onReset={reason => {
        if (reason === 'change') resetDraft()
        setVerified(undefined)
      }}
      onVerified={(adapterId, accountId, fromFile) => {
        const owner = draftOwner.current
        if (owner && (owner.account.adapterId !== adapterId || owner.account.accountId !== accountId || owner.fromFile !== fromFile)) {
          setMismatch(true)
          return
        }
        setMismatch(false)
        draftOwner.current = { account: { adapterId, accountId }, fromFile }
        setVerified(draftOwner.current)
      }} />
    {account && <>
      {(supportsDocuments || document) && <div className="context-actions">
        <SegmentedControl aria-label="Source type" value={document ? 'document' : 'chat'}
          options={[{ value: 'chat', label: 'Chats', disabled: document && (!!chats.size || !!id) },
            { value: 'document', label: 'Documents', disabled: !document && (!!chats.size || !!id) }]}
          onValueChange={type => {
            if ((type === 'document') !== document) retain({ document: type === 'document', manual: undefined })
          }} />
        {(chats.size > 0 || id) && <small>Save or clear the current selection to switch source types.</small>}
      </div>}
      {document ? <div className="context-detail">
        <label>Document token
          <TextInput value={manual ?? ''} spellCheck={false} placeholder={declaration?.hint} aria-label="Document token"
            onChange={e => retain({ manual: e.target.value })} />
        </label>
        {declaration && <small>{declaration.help}</small>}
        {(!declaration || connectors && !supportsDocuments) && <p role="alert">Document checks are unavailable on this Host. Your draft is kept.
          {declaration && !error && <Button onClick={reload}>Retry connectors</Button>}</p>}
        {id && supportsDocuments && !valid && <p role="alert">Enter the document identifier only.</p>}
        <div><Button disabled={!id || !valid || chats.has(id)} onClick={() => id && toggle({ channelId: id })}>Add document</Button></div>
      </div> : <ConversationPicker picker={picker} multiple={chats} choice={manual}
        onSelect={item => typeof item === 'object' ? toggle(item) : retain({ manual: item })} />}
      {chats.size > 0 && <div className="source-selection">
        <div className="context-line">
          <strong>{chats.size} selected</strong>
          <Button onClick={() => { retain({ chats: new Map(), manual: undefined }); setErrors(new Map()) }}>Clear selection</Button>
        </div>
        <div className="source-selection__items">
          {[...chats.values()].map(chat => <button type="button" key={chat.channelId} title={chat.channelId}
            aria-label={'Remove ' + (chat.name ? chat.name + ' · ' : '') + chat.channelId} onClick={() => toggle(chat)}>
            {chat.name && <bdi>{chat.name}</bdi>}<code>{chat.channelId}</code>
            <SemanticIcon name="action.close" size={13} aria-hidden="true" />
          </button>)}
        </div>
      </div>}
      {confirmed.size > 0 && <div>
        <p role="status">{confirmed.size} confirmed. Only the remaining selection will be saved.</p>
        <ConfirmedSources receipts={[...confirmed.values()]} />
      </div>}
      {errors.size > 0 && <div role="alert">{[...errors].map(([key, error]) =>
        <p key={key}><code>{key}</code> · {error}</p>)}</div>}
      {sourceAdapterId && <PolicyControls creating="setup" confirmed={capabilities} document={document}
        value={policy} onChange={policy => retain({ policy })} />}
      {error && <p role="alert">{error} <Button onClick={reload}>Retry connectors</Button></p>}
    </>}
    <div className="source-setup__actions">
      {account && <span>Existing sources keep their settings and progress.</span>}
      {confirmed.size ? <Button onClick={() => { edit(null, true); onSaved([...confirmed.values()]) }}>Done</Button>
        : <Button onClick={cancel}>Cancel</Button>}
      {account && <Button variant="primary" disabled={!active || !count || !valid} onClick={save}>
        {action.saving ? 'Saving…' : errors.size === count && count ? 'Retry failed' : count > 1 ? 'Save ' + count + ' sources' : 'Save source'}
      </Button>}
    </div>
    {action.error && <p role="alert">{action.error}</p>}
  </fieldset>
}
