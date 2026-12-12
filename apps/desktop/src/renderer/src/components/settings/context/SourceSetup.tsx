import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SegmentedControl } from '@agentmux/client-ui/components/SegmentedControl'
import { NativeSelect } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import type { ContextSource, HumanSource } from '@agentmux/core'
import { api } from '../../../lib/api'
import { useSettingsSave } from '../SettingsSaveBar'
import { ContextScene } from './ContextScene'
import { ConversationPicker, useConversationPicker, type Conversation } from './ConversationPicker'
import { validChannelId } from './HumanConnectorCatalog'
import { AccountPicker, useHumanConnectors } from './HumanConnectors'
import './SourceSetup.css'

export type Policy = Pick<HumanSource, 'enabled' | 'retention' | 'continuous'>
const defaultPolicy: Policy = { enabled: true, continuous: false, retention: 'metadata' }
export const retentionTitles = { metadata: 'Details only', full: 'Full message' }

const PolicyCatalog = createContext<(ReturnType<typeof useHumanConnectors> & { observe(): () => void }) | null>(null)

/** All open policy editors on this page share one capability read and retry. */
export function SourcePolicies({ children }: { children: ReactNode }) {
  const readers = useRef(0)
  const [active, setActive] = useState(false)
  const catalog = useHumanConnectors(active)
  const observe = useCallback(() => {
    if (++readers.current === 1) setActive(true)
    return () => { if (--readers.current === 0) setActive(false) }
  }, [])
  return <PolicyCatalog.Provider value={{ ...catalog, observe }}>{children}</PolicyCatalog.Provider>
}

export function PolicyFields({ adapterId, value, onChange }: { adapterId: string; value: Policy; onChange(value: Policy): void }) {
  const { connectors, error, reload, observe } = useContext(PolicyCatalog)!
  useEffect(observe, [observe])
  const connector = connectors?.find(item => item.adapterId === adapterId)
  const manual = connector?.capabilities.includes('on-demand')
  const timing = useId()
  return <div className="context-policy source-policy">
    <div className="source-policy__retention">
      <span>Keep from new messages</span>
      <SegmentedControl aria-label="Keep from new messages" value={value.retention}
        options={[{ value: 'metadata', label: retentionTitles.metadata }, { value: 'full', label: retentionTitles.full }]}
        onValueChange={retention => onChange({ ...value, retention })} />
      <small>{value.retention === 'metadata' ? 'Sender, time, ID and type. No message text.' :
        'Includes text and attachment references.'}</small>
    </div>
    <div className="source-policy__timing">
      <label htmlFor={timing}>When to collect</label>
      <NativeSelect id={timing} value={!value.enabled ? 'off' : value.continuous ? 'background' : 'on'}
        onChange={e => onChange({ ...value, enabled: e.target.value !== 'off', continuous: e.target.value === 'background' })}>
        <option value="on">On demand</option>
        {(value.continuous || connector && !manual) && <option value="background">In the background</option>}
        <option value="off">Off</option>
      </NativeSelect>
      <small>{!value.enabled ? 'Pause personal collection. Keep saved history.' :
        value.continuous ? 'This Host checks for new messages automatically.' :
          manual ? 'Use Collect now or the CLI. Background collection is unavailable.' :
            'Choose Collect now when you’re ready.'}</small>
    </div>
    <small className="source-policy__scope">
      {manual ? 'Share saved history by date only. No live sync or Hook runs.' :
        connector?.capabilities.includes('automation') ? 'Applies to new records for you, Motes and Hooks.' : 'Applies to new records only.'}
      {' '}Saved history stays unchanged.
    </small>
    {error && <p role="alert">{error} <Button onClick={reload}>Retry connectors</Button></p>}
  </div>
}

export type SavedSource = HumanSource & { existing?: true }
type Account = Omit<ContextSource, 'channelId'>
export type VerifiedAccount = { account: Account; fromFile: boolean }

export function AddSource({ active, previous, initialAdapter, initialAccountId, initialFile, onSaved, cancel }: {
  active: boolean; initialAdapter: string | undefined; initialAccountId: string | undefined; initialFile: true | undefined
  previous: VerifiedAccount | undefined
  onSaved(values: SavedSource[], done: boolean, verified?: VerifiedAccount): void; cancel(): void
}) {
  const [verified, setVerified] = useState(previous)
  const account = verified?.account
  const [chats, setChats] = useState(new Map<string, Conversation>())
  const [manual, setManual] = useState<string>()
  const [policy, setPolicy] = useState(defaultPolicy)
  const [errors, setErrors] = useState(new Map<string, string>())
  const [savedCount, setSavedCount] = useState(0)
  const action = useSettingsSave()
  const visit = useRef(0)
  const draftOwner = useRef(previous?.account)
  useLayoutEffect(() => { if (!active) visit.current++ }, [active])
  function resetDraft() {
    setChats(new Map())
    setManual(undefined)
    setPolicy(defaultPolicy)
    setErrors(new Map())
    setSavedCount(0)
    draftOwner.current = undefined
  }
  const { connectors } = useContext(PolicyCatalog)!
  const connector = connectors?.find(item => item.adapterId === account?.adapterId)
  const picker = useConversationPicker(active ? account : undefined, connector?.capabilities)
  const id = manual?.trim()
  const valid = !id || account && validChannelId(account.adapterId, id)
  const count = chats.size + (id && !chats.has(id) ? 1 : 0)

  function toggle(chat: Conversation) {
    const next = new Map(chats)
    if (!next.delete(chat.channelId)) next.set(chat.channelId, chat)
    if (id === chat.channelId) setManual(undefined)
    setChats(next)
    if (errors.has(chat.channelId)) {
      const remaining = new Map(errors)
      remaining.delete(chat.channelId)
      setErrors(remaining)
    }
  }

  function save() {
    if (!account || !verified || !active || !count || !valid) return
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
            source: { ...account, channelId }, createOnly: true, ...policy, ...(name && { displayName: name })
          }))
        } catch (cause) { failures.set(channelId, presentError(cause)) }
      }
      setManual(undefined)
      setErrors(failures)
      setChats(new Map([...selection].filter(([key]) => failures.has(key))))
      setSavedCount(n => n + saved.length)
      // A late success refreshes the list without pinning obsolete revisions.
      if (visit.current === submitted) onSaved(saved, !failures.size, verified)
      else onSaved([], !failures.size)
    })
  }

  return <fieldset disabled={action.saving} className="source-setup">
    <ContextScene scene="addSource" />
    <AccountPicker active={active} initialAdapter={previous?.account.adapterId ?? initialAdapter}
      initialAccountId={previous?.account.accountId ?? initialAccountId} initialFile={previous ? previous.fromFile || undefined : initialFile}
      initialAccount={account?.accountId} onReset={reason => {
        if (reason === 'change') resetDraft()
        setVerified(undefined)
      }}
      onVerified={(adapterId, accountId, fromFile) => {
        const owner = draftOwner.current
        if (owner && (owner.adapterId !== adapterId || owner.accountId !== accountId)) resetDraft()
        draftOwner.current = { adapterId, accountId }
        setVerified({ account: draftOwner.current, fromFile })
      }} />
    {account && <>
      <ConversationPicker picker={picker} multiple={chats} choice={manual}
        onSelect={item => typeof item === 'object' ? toggle(item) : setManual(item)} />
      {chats.size > 0 && <div className="source-selection">
        <div className="context-line">
          <strong>{chats.size} selected</strong>
          <Button onClick={() => { setChats(new Map()); setManual(undefined); setErrors(new Map()) }}>Clear selection</Button>
        </div>
        <div className="source-selection__items">
          {[...chats.values()].map(chat => <button type="button" key={chat.channelId} title={chat.channelId}
            aria-label={'Remove ' + (chat.name ? chat.name + ' · ' : '') + chat.channelId} onClick={() => toggle(chat)}>
            {chat.name && <bdi>{chat.name}</bdi>}<code>{chat.channelId}</code>
            <SemanticIcon name="action.close" size={13} aria-hidden="true" />
          </button>)}
        </div>
      </div>}
      {savedCount > 0 && <p role="status">{savedCount} confirmed. Only the remaining selection will be saved.</p>}
      {errors.size > 0 && <div role="alert">{[...errors].map(([key, error]) =>
        <p key={key}><code>{key}</code> · {error}</p>)}</div>}
      <PolicyFields adapterId={account.adapterId} value={policy} onChange={setPolicy} />
    </>}
    <div className="source-setup__actions">
      {account && <span>Existing sources keep their settings and progress.</span>}
      <Button onClick={cancel}>{savedCount ? 'Done' : 'Cancel'}</Button>
      {account && <Button variant="primary" disabled={!active || !count || !valid} onClick={save}>
        {action.saving ? 'Saving…' : errors.size === count && count ? 'Retry failed' : count > 1 ? 'Save ' + count + ' sources' : 'Save source'}
      </Button>}
    </div>
    {action.error && <p role="alert">{action.error}</p>}
  </fieldset>
}
