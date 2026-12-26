import { useEffect, useId, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, Textarea } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { AutomationHookParamsMap, AutomationHookResultMap, AutomationIntakePolicy } from '@agentmux/core'
import { isDocumentOnlyChannel, supportsPersonalChecks } from '@agentmux/core/context-capabilities'
import { api } from '../../../lib/api'
import { hookLabels } from '../../../lib/mote-automation'
import { humanConnectorName } from '../context/HumanConnectorCatalog'
import { useHumanConnectors } from '../context/HumanConnectors'
import type { Home } from '../context/LocalMotePane'
import { useContextRead } from '../context/useContextRead'
import { useSettingsSave } from '../SettingsSaveBar'
import { HookTriage, followUpDuration, readTriage, triageDraft } from './HookTriage'

type Address = Omit<AutomationHookParamsMap['automation.intake'], 'policy'>
type Receipt = AutomationHookResultMap['automation.intake']
type Draft = Pick<AutomationIntakePolicy, 'prompt' | 'mode' | 'revision'> & { triage: ReturnType<typeof triageDraft> }
export type IntakeDrafts = { edits: Map<string, Draft>; writes: Map<string, Promise<Receipt>> }
type Options = { home: Home; drafts: IntakeDrafts }
type Selection = Pick<Address, 'adapterId' | 'accountId' | 'event'>
type Picker = { selected: Selection; choose(selection: Selection): void }
type Connection = Options & { allHistory: boolean; continuous: boolean }

const modes = {
  continuous: ['Keep collecting', 'Save all available history for yourself and keep collecting new messages after observation ends.'],
  snapshot: ['Import once', 'Save all available history for yourself once. Future collection is on demand.'],
  temporary: ['Temporary only', 'Skip history. Collect new messages only during observation.']
} satisfies Record<Draft['mode'], [string, string]>

function IntakeEditor({ home, drafts, address, allHistory, continuous }: Connection & { address: Address }) {
  const key = JSON.stringify(address)
  const { accountId, adapterId, event } = address
  const [draft, edit] = useState(() => drafts.edits.get(key))
  const [receipt, show] = useState<Receipt>()
  const [error, fail] = useState('')
  const [revision, refresh] = useState(0)
  const save = useSettingsSave()
  // The parent keys this editor by the entire address. A different account,
  // Home or event always needs its own capability and policy receipt.
  useEffect(() => {
    let current = true
    // A collapsed editor or a return to this account joins its pending write.
    // Never offer a second save against the pre-write revision.
    const pending = drafts.writes.get(key)
    void (pending ?? api.automation.call('automation.intake', address)).then(result => {
      if (!current) return
      if (pending) edit(drafts.edits.get(key))
      show(result)
    }, cause => {
      if (current) fail(presentError(cause) || 'Could not confirm discovery settings.')
    })
    return () => { current = false }
  }, [revision, key])
  function reload() {
    show(undefined)
    fail('')
    save.resolve()
    refresh(n => n + 1)
  }
  if (!receipt) return error ? <div role="alert">Discovery status unknown. {error} <Button onClick={reload}>Try again</Button></div>
    : <p role="status">Checking account discovery…</p>
  const { policy, checkedAt, supported } = receipt
  const saved: Draft = {
    revision: policy?.revision ?? 0, mode: policy?.mode ?? (event === 'command' && continuous ? 'continuous' : 'temporary'),
    prompt: policy?.prompt ?? '', triage: triageDraft(event, policy?.triage)
  }
  const current = draft ?? saved
  const stale = current.revision !== saved.revision
  const allowed = (mode: string) => mode === 'temporary' || (mode === 'continuous' ? continuous : allHistory)
  const collectionAvailable = allowed(current.mode)
  const parsed = readTriage(event, current.triage, true)
  const unchanged = !!policy?.enabled && current.mode === saved.mode && current.prompt === saved.prompt &&
    'value' in parsed && parsed.value.followUpMs === policy.triage.followUpMs &&
    JSON.stringify(parsed.value.shortcuts) === JSON.stringify(policy.triage.shortcuts) &&
    JSON.stringify(parsed.value.excludedSenderIds) === JSON.stringify(policy.triage.excludedSenderIds)
  const valid = collectionAvailable && 'value' in parsed && current.prompt.trim()
  function update(value?: Draft) {
    if (value) drafts.edits.set(key, value)
    else if (drafts.edits.get(key) === draft) drafts.edits.delete(key)
    edit(value)
  }
  function write(enabled: boolean) {
    const input = enabled ? supported && !home.archived && !stale && !unchanged && valid && 'value' in parsed &&
      { ...current, enabled, triage: parsed.value } : policy && { ...policy, enabled }
    if (!input || drafts.writes.has(key)) return
    void save.run(async () => {
      const pending = api.automation.call('automation.intake', { ...address, policy: input })
      drafts.writes.set(key, pending)
      try {
        const next = await pending
        show(next)
        if (enabled) update()
        // Pausing saves the original policy untouched. The user's unsaved
        // edits can continue on its new revision if they were current.
        else if (draft && !stale && next.policy) update({ ...draft, revision: next.policy.revision })
      } finally {
        drafts.writes.delete(key)
      }
    })
  }
  return <>
    <div className="context-line hook-intake-status">
      <div>
        <h4>{hookLabels[event]} · {policy?.enabled ? 'On' : 'Off'}{!supported && ' · Unavailable'}</h4>
        <p role="status">{receipt.active} active {receipt.active === 1 ? 'chat' : 'chats'}
          {checkedAt != null ? ' · Last checked ' + new Date(checkedAt).toLocaleString() : policy?.enabled && supported && ' · First search unconfirmed'}</p>
      </div>
      <div className="context-actions">
        {policy?.enabled && <Button disabled={save.saving} onClick={() => write(false)}>Pause discovery</Button>}
        <Button disabled={save.saving} onClick={reload}>Refresh discovery</Button>
      </div>
    </div>
    {policy?.enabled && <p>Pausing or saving changes ends observation of these chats. Private plans are unchanged. Personal history stays saved and continuous collection keeps running.</p>}
    {receipt.issue && <p role="alert">{receipt.issue}</p>}
    {save.error && <p role="alert">{save.error} Refresh discovery to check the saved settings. Your draft stays here.</p>}
    {!supported ? <p role="status">This account does not support discovery for {hookLabels[event].toLowerCase()}. You can still set up rules on supported subscriptions.</p> :
      <fieldset aria-label="Discovery settings" aria-busy={save.saving} disabled={save.saving || home.archived}>
        <label>Personal history for each new chat
          <NativeSelect aria-label="Discovery collection" value={current.mode}
            onChange={e => update({ ...current, mode: e.target.value as Draft['mode'] })}>
            {Object.entries(modes).map(([mode, [name]]) => <option key={mode} value={mode} disabled={!allowed(mode)}>{name}</option>)}
          </NativeSelect>
        </label>
        {!continuous && <p>{!allHistory ? 'Full history unavailable. Only temporary collection is supported.' : 'Continuous collection is unavailable.'}</p>}
        <label>What should private Main do?
          <Textarea rows={2} maxLength={8192} aria-label="Discovery prompt" placeholder={event === 'command' ? 'Describe how to handle your requests' : 'Describe which messages need your attention'} value={current.prompt}
            onChange={e => update({ ...current, prompt: e.target.value })} />
        </label>
        <HookTriage intake event={event} draft={current.triage} update={triage => update({ ...current, triage })} />
        {draft && collectionAvailable && !valid && <p role="status">{!current.prompt.trim() ? 'Enter a prompt for private Main.' :
          'issue' in parsed && parsed.issue}</p>}
        <div className="hook-edit-context hook-consent" aria-label="Discovery access" role="group">
          <strong>{humanConnectorName(adapterId)} · {accountId} → {home.name} · {hookLabels[event]}</strong>
          <dl>
            <dt>Personal history · {modes[current.mode][0]}</dt>
            <dd>{collectionAvailable ? modes[current.mode][1] : 'Select an available collection mode.'}</dd>
            <dt>Private Main{followUpDuration(current.triage.minutes, true) !== undefined && ' · ' + current.triage.minutes + ' min'}</dt>
            <dd>Allow account-wide search. {home.name} gets full message access in each new matching chat until observation ends. Sending replies requires separate permission.</dd>
          </dl>
        </div>
        {stale && <p role="alert">The saved policy changed. Your draft is still here. Reset it to review the current settings.</p>}
        <div className="context-actions">
          <Button variant="primary" disabled={save.saving || home.archived || stale || !valid || unchanged}
            onClick={() => write(true)}>{policy?.enabled ? 'Save discovery changes' : 'Enable account discovery'}</Button>
          {draft && <Button onClick={() => update()}>Reset draft</Button>}
          {save.saving && <span role="status">Saving discovery settings…</span>}
          {!draft && save.state === 'saved' && <span role="status">Saved</span>}
        </div>
      </fieldset>}
  </>
}

function IntakeAccount({ adapterId, home, drafts, allHistory, continuous, selected, choose }: Connection & Picker & { adapterId: string }) {
  const { page, error, reload } = useContextRead(true, 'context.accounts', { adapterId })
  const [verified, bind] = useState('')
  const check = useSettingsSave()
  const { event, accountId: requested } = selected
  if (!page) return error ? <div role="alert">{error} <Button onClick={reload}>Retry accounts</Button></div>
    : <p role="status">Loading accounts…</p>
  const ids = [...new Set([...page.accountIds, ...(verified ? [verified] : [])])]
  const file = page.hasDefault || page.custom
  const accountId = ids.includes(requested) ? requested : !requested && !file && ids.length === 1 ? ids[0]! : ''
  const address = accountId && { target: home.target, adapterId, accountId, event }
  return <>
    {!!page.unconfirmed && <p role="alert">Some accounts could not be confirmed. <Button onClick={reload}>Reload accounts</Button></p>}
    {file && <div className="context-actions">
      <Button disabled={check.saving} onClick={() => void check.run(async () => {
        const account = await api.userContext.call('context.account', { adapterId })
        bind(account.accountId)
        choose({ adapterId, event, accountId: account.accountId })
      })}>Check token file account</Button>
      {check.error && <span role="alert">{check.error}</span>}
    </div>}
    {ids.length ? <div className="context-range">
      <label>Account<NativeSelect aria-label="Discovery account" value={accountId} disabled={check.saving} onChange={e => choose({ adapterId, event, accountId: e.target.value })}>
        <option value="" disabled>Choose an account</option>
        {ids.map(id => <option key={id} value={id}>{id}</option>)}
      </NativeSelect></label>
      <label>Find new chats by<NativeSelect aria-label="Discovery event" value={event} disabled={check.saving} onChange={e => choose({ adapterId, accountId, event: e.target.value as Address['event'] })}>
        <option value="command">{hookLabels.command}</option><option value="direct">{hookLabels.direct}</option>
      </NativeSelect></label>
    </div> : !file && !page.unconfirmed && <p>No saved account. Add a personal account in Connections.</p>}
    {address && <IntakeEditor key={JSON.stringify(address)} address={address} home={home} drafts={drafts} allHistory={allHistory} continuous={continuous} />}
  </>
}

function IntakeConnections(props: Options & Picker) {
  const { connectors, error, reload } = useHumanConnectors(true, ['all-history', 'scheduled-history'])
  const selected = props.selected.adapterId
  const eligible = connectors?.filter(item => item.capabilities.includes('automation') && !isDocumentOnlyChannel(item.capabilities))
  if (!eligible) return error ? <div role="alert">{error} <Button onClick={reload}>Retry connections</Button></div>
    : <p role="status">Loading personal connections…</p>
  if (!eligible.length) return <p role="status">No personal connection reports automation support.</p>
  const adapterId = !selected && eligible.length === 1 ? eligible[0]!.adapterId :
    eligible.find(item => item.adapterId === selected)?.adapterId ?? ''
  const connector = eligible.find(item => item.adapterId === adapterId)
  const allHistory = !!connector?.capabilities.includes('all-history')
  return <>
    <label>Personal connection
      <NativeSelect aria-label="Discovery connection" value={adapterId}
        onChange={e => props.choose({ adapterId: e.target.value, accountId: '', event: 'command' })}>
        <option value="" disabled>Choose a connection</option>
        {eligible.map(item => <option key={item.adapterId} value={item.adapterId}>{humanConnectorName(item.adapterId)}</option>)}
      </NativeSelect>
    </label>
    {connector && <IntakeAccount key={adapterId} adapterId={adapterId} allHistory={allHistory}
      continuous={allHistory && supportsPersonalChecks(connector.capabilities)} {...props} />}
  </>
}

export function HookIntake({ active, ...props }: Options & { active: boolean }) {
  const id = useId()
  const [open, expand] = useState(false)
  const [selected, choose] = useState<Selection>({ adapterId: '', accountId: '', event: 'command' })
  return <section className="hook-intake" aria-label="Account discovery">
    <div className="context-line">
      <div>
        <h3>Discover new chats</h3>
        <p>Find your commands or incoming direct messages outside existing subscriptions. This needs separate permission to search your account.</p>
      </div>
      <Button aria-expanded={open} aria-controls={id} onClick={() => expand(!open)}>{open ? 'Hide discovery' : 'Set up discovery'}</Button>
    </div>
    <div className="hook-intake-form" id={id} hidden={!open}>
      {open && active && <>
        <p>Only you can enable account-wide search. It can miss or delay matches. Existing subscriptions, manual limits and revoked access stay unchanged.</p>
        <IntakeConnections selected={selected} choose={choose} {...props} />
      </>}
    </div>
  </section>
}
