import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SegmentedControl } from '@agentmux/client-ui/components/SegmentedControl'
import { NativeSelect } from '@agentmux/client-ui/input'
import type { ContextSource, HumanSource } from '@agentmux/core'
import { api } from '../../../lib/api'
import { useSettingsSave } from '../SettingsSaveBar'
import { ContextScene } from './ContextScene'
import { conversationId, ConversationPicker, useConversationPicker, type ConversationChoice } from './ConversationPicker'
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

export function AddSource({ active, initialAdapter, initialAccountId, initialFile, onSaved, cancel }: {
  active: boolean; initialAdapter: string | undefined; initialAccountId: string | undefined; initialFile: true | undefined
  onSaved(value?: HumanSource & { existing?: true }, name?: string): void; cancel(): void
}) {
  const [account, setAccount] = useState<Omit<ContextSource, 'channelId'>>()
  const [chat, setChat] = useState<ConversationChoice>()
  const [policy, setPolicy] = useState(defaultPolicy)
  const action = useSettingsSave()
  const visit = useRef(0)
  useLayoutEffect(() => { if (!active) visit.current++ }, [active])
  function resetAccount() {
    setAccount(undefined)
    setChat(undefined)
    setPolicy(defaultPolicy)
    action.resolve()
  }
  const channelId = conversationId(chat)
  const { connectors } = useContext(PolicyCatalog)!
  const connector = connectors?.find(item => item.adapterId === account?.adapterId)
  const picker = useConversationPicker(active ? account : undefined, connector?.capabilities.includes('search-groups'))
  const canSave = active && account && !picker.open && validChannelId(account.adapterId, channelId)
  return <fieldset disabled={action.saving} className="source-setup">
    <ContextScene scene="addSource" />
    <AccountPicker active={active} initialAdapter={initialAdapter} initialAccountId={initialAccountId} initialFile={initialFile}
      initialAccount={account?.accountId} onReset={resetAccount}
      onVerified={(adapterId, accountId) => setAccount({ adapterId, accountId })} />
    {account && <>
      <ConversationPicker picker={picker} choice={chat} onSelect={item => { setChat(item); action.resolve() }} />
      <PolicyFields adapterId={account.adapterId} value={policy} onChange={value => { setPolicy(value); action.resolve() }} />
    </>}
    <div className="source-setup__actions">
      {canSave && <span>Existing sources keep their settings and progress.</span>}
      <Button onClick={cancel}>Cancel</Button>
      {canSave && <Button variant="primary" onClick={() => void action.run(async () => {
        const submitted = visit.current
        const saved = await api.userContext.call('context.source', { source: { ...account, channelId }, createOnly: true, ...policy })
        if (visit.current === submitted) onSaved(saved, typeof chat === 'object' ? chat.name : undefined)
        else onSaved() // A late success refreshes the list without pinning an obsolete revision.
      })}>{action.saving ? 'Saving…' : 'Save source'}</Button>}
    </div>
    {action.error && <p role="alert">{action.error}</p>}
  </fieldset>
}
