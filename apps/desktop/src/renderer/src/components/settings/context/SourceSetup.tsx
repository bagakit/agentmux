import { useId, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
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
const retentionOptions = [
  { id: 'metadata', hint: 'Sender, time, ID and type. No message text.' },
  { id: 'full', hint: 'Also keep text and attachment references.' }
] as const

export function PolicyFields({ adapterId, value, onChange }: { adapterId: string; value: Policy; onChange(value: Policy): void }) {
  const { connectors, error, reload } = useHumanConnectors(true)
  const connector = connectors?.find(item => item.adapterId === adapterId)
  const manual = connector?.capabilities.includes('on-demand')
  const group = useId()
  return <div className="context-policy source-policy">
    <div role="radiogroup" aria-label="Keep from new messages">
      {retentionOptions.map(option => <label key={option.id}>
        <input type="radio" name={group} value={option.id} checked={value.retention === option.id}
          onChange={() => onChange({ ...value, retention: option.id })} />
        <span><strong>{retentionTitles[option.id]}</strong>{option.hint}</span>
      </label>)}
    </div>
    <span>Applies to new records, including those used by Motes and Hooks. Saved history stays unchanged.</span>
    <div className="source-policy__timing">
      <label>When to collect
        <NativeSelect value={!value.enabled ? 'off' : value.continuous ? 'background' : 'on'}
          onChange={e => onChange({ ...value, enabled: e.target.value !== 'off', continuous: e.target.value === 'background' })}>
          <option value="on">On demand</option>
          {(value.continuous || connector && !manual) && <option value="background">In the background</option>}
          <option value="off">Off</option>
        </NativeSelect>
      </label>
      <span>{!value.enabled ? 'Pause personal collection. Keep saved history.' :
        value.continuous ? 'This Host checks for new messages automatically.' :
          manual ? 'Use Collect now or the CLI. Background collection is unavailable.' :
            'Choose Collect now when you’re ready.'}</span>
    </div>
    {error && <p role="alert">{error} <Button onClick={reload}>Retry connectors</Button></p>}
  </div>
}

const steps = ['Account', 'Conversation', 'Collection']
export function AddSource({ active, initialAdapter, initialAccountId, initialFile, onSaved, cancel }: {
  active: boolean; initialAdapter: string | undefined; initialAccountId: string | undefined; initialFile: true | undefined
  onSaved(value: HumanSource & { existing?: true }, name?: string): void; cancel(): void
}) {
  const [account, setAccount] = useState<Omit<ContextSource, 'channelId'>>()
  const [chat, setChat] = useState<ConversationChoice>()
  const [policy, setPolicy] = useState(defaultPolicy)
  const action = useSettingsSave()
  function resetAccount() {
    setAccount(undefined)
    setChat(undefined)
    setPolicy(defaultPolicy)
    action.resolve()
  }
  const channelId = conversationId(chat)
  const valid = account && validChannelId(account.adapterId, channelId)
  const picker = useConversationPicker(active ? account : undefined)
  const step = !account ? 0 : !valid || picker.open ? 1 : 2
  return <fieldset disabled={action.saving} className="source-setup">
    <ContextScene scene={step === 0 ? 'chooseAccount' : step === 1 ? 'chooseConversation' : 'choosePolicy'} />
    <div className="source-setup__bar">
      <div className="source-setup__progress" aria-label="Add a conversation" role="group">
        {steps.map((label, index) => <span key={label} aria-current={index === step ? 'step' : undefined} data-done={index < step}>
          <b>{index < step ? <SemanticIcon name="control.checkbox-checked" size={12} aria-hidden="true" /> : index + 1}</b>
          {label}
        </span>)}
      </div>
      <Button onClick={cancel}>Cancel</Button>
    </div>
    <AccountPicker active={active} initialAdapter={initialAdapter} initialAccountId={initialAccountId} initialFile={initialFile}
      initialAccount={account?.accountId} onReset={resetAccount}
      onVerified={(adapterId, accountId) => setAccount({ adapterId, accountId })} />
    {account && <ConversationPicker picker={picker} choice={chat} onSelect={item => { setChat(item); action.resolve() }}>
      {valid && <>
        <PolicyFields adapterId={account.adapterId} value={policy} onChange={value => { setPolicy(value); action.resolve() }} />
        <div className="context-line source-setup__save">
          <p>Existing sources keep their settings and progress.</p>
          <Button variant="primary" onClick={() => void action.run(async () => {
            const saved = await api.userContext.call('context.source', { source: { ...account, channelId }, createOnly: true, ...policy })
            onSaved(saved, typeof chat === 'object' ? chat.name : undefined)
          })}>{action.saving ? 'Saving…' : 'Save source'}</Button>
        </div>
      </>}
    </ConversationPicker>}
    {action.error && <p role="alert">{action.error}</p>}
  </fieldset>
}
