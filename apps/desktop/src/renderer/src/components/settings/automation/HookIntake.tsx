import { useEffect, useState } from 'react'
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
import { HookTriage, readTriage, triageDraft } from './HookTriage'

type Address = Omit<AutomationHookParamsMap['automation.intake'], 'policy'>
type Receipt = AutomationHookResultMap['automation.intake']
type Draft = Pick<AutomationIntakePolicy, 'prompt' | 'mode' | 'revision'> & { triage: ReturnType<typeof triageDraft> }
export type IntakeDrafts = Map<string, Draft>
type Options = { home: Home; drafts: IntakeDrafts }
type Connection = Options & { allHistory: boolean; continuous: boolean }

const modes = {
  continuous: ['Keep collecting', 'Save all available history for yourself and keep collecting new messages after follow-up ends.'],
  snapshot: ['Import once', 'Save all available history for yourself once. Future collection is on demand.'],
  temporary: ['Temporary only', 'Skip history. Collect new messages only during follow-up.']
} satisfies Record<Draft['mode'], [string, string]>

function IntakeEditor({ home, drafts, address, allHistory, continuous }: Connection & { address: Address }) {
  const key = JSON.stringify(address)
  const { accountId, adapterId, event } = address
  const [draft, edit] = useState(() => drafts.get(key))
  const [receipt, show] = useState<Receipt>()
  const [error, fail] = useState('')
  const [revision, refresh] = useState(0)
  const save = useSettingsSave()
  // The parent keys this editor by the entire address. A different account,
  // Home or event always needs its own capability and policy receipt.
  useEffect(() => {
    let current = true
    void api.automation.call('automation.intake', address).then(result => {
      if (current) show(result)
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
  const current: Draft = draft ?? {
    revision: policy?.revision ?? 0, mode: policy?.mode ?? (event === 'command' && continuous ? 'continuous' : 'temporary'),
    prompt: policy?.prompt ?? '', triage: triageDraft(event, policy?.triage)
  }
  const stale = current.revision !== (policy?.revision ?? 0)
  const allowed = (mode: string) => mode === 'temporary' || (mode === 'continuous' ? continuous : allHistory)
  const collectionAvailable = allowed(current.mode)
  const parsed = readTriage(event, current.triage, true)
  const valid = collectionAvailable && 'value' in parsed && current.prompt.trim()
  function update(value?: Draft) {
    if (value) drafts.set(key, value)
    else if (drafts.get(key) === draft) drafts.delete(key)
    edit(value)
  }
  function write(enabled: boolean) {
    const input = enabled ? supported && !home.archived && !stale && valid && 'value' in parsed &&
      { ...current, enabled, triage: parsed.value } : policy && { ...policy, enabled }
    if (!input) return
    void save.run(async () => {
      const next = await api.automation.call('automation.intake', { ...address, policy: input })
      show(next)
      if (enabled) update()
    })
  }
  return <>
    <div className="context-line">
      <div>
        <h3>{hookLabels[event]} · {policy?.enabled ? 'On' : 'Off'}</h3>
        <p role="status">{receipt.active} active {receipt.active === 1 ? 'chat' : 'chats'}
          {checkedAt != null && ' · Last checked ' + new Date(checkedAt).toLocaleString()}</p>
      </div>
      <div className="context-actions">
        {policy?.enabled && <Button disabled={save.saving} onClick={() => write(false)}>Pause discovery</Button>}
        <Button disabled={save.saving} onClick={reload}>Refresh discovery</Button>
      </div>
    </div>
    {policy?.enabled && <p>Pausing or saving changes ends current follow-ups. Your saved history stays, and any ongoing personal collection continues.</p>}
    {receipt.issue && <p role="alert">{receipt.issue}</p>}
    {save.error && <p role="alert">{save.error} Refresh discovery to check the saved settings. Your draft stays here.</p>}
    {!supported ? <p role="status">This account does not support discovery for {hookLabels[event].toLowerCase()}.</p> :
      <fieldset disabled={save.saving || home.archived}>
        <label>How to collect new chats
          <NativeSelect aria-label="Discovery collection" value={current.mode}
            onChange={e => update({ ...current, mode: e.target.value as Draft['mode'] })}>
            {Object.entries(modes).map(([mode, [name]]) => <option key={mode} value={mode} disabled={!allowed(mode)}>{name}</option>)}
          </NativeSelect>
        </label>
        <p>{!allHistory ? 'Full history unavailable. Only temporary collection is supported. ' : !continuous && 'Continuous collection is unavailable. '}{collectionAvailable && modes[current.mode][1]}</p>
        <label>Prompt for private Main
          <Textarea rows={2} maxLength={8192} aria-label="Discovery prompt" value={current.prompt}
            onChange={e => update({ ...current, prompt: e.target.value })} />
        </label>
        <HookTriage intake event={event} draft={current.triage} update={triage => update({ ...current, triage })} />
        {draft && collectionAvailable && !valid && <p role="status">{!current.prompt.trim() ? 'Enter a prompt for private Main.' :
          'issue' in parsed && parsed.issue}</p>}
        <div className="hook-edit-context">
          <strong>{humanConnectorName(adapterId)} · {accountId} → {home.name} · {hookLabels[event]}</strong>
          <p><strong>Personal history · {modes[current.mode][0]}</strong> {collectionAvailable && modes[current.mode][1]}</p>
          <p><strong>Private Main{current.triage.minutes && ' · ' + current.triage.minutes + ' min'}</strong> Allow account-wide search and full message access for this Mote in each new matching chat. Access ends with follow-up. This grants no permission to send replies.</p>
        </div>
        {stale && <p role="alert">The saved policy changed. Your draft is still here. Reset it to review the current settings.</p>}
        <div className="context-actions">
          <Button variant="primary" disabled={stale || !valid || !!policy?.enabled && !draft}
            onClick={() => write(true)}>{policy?.enabled ? 'Save discovery changes' : 'Enable account discovery'}</Button>
          {draft && <Button onClick={() => update()}>Reset draft</Button>}
          {!draft && save.state === 'saved' && <span role="status">Saved</span>}
        </div>
      </fieldset>}
  </>
}

function IntakeAccount({ adapterId, home, drafts, allHistory, continuous }: Connection & { adapterId: string }) {
  const { page, error, reload } = useContextRead(true, 'context.accounts', { adapterId })
  const [selected, choose] = useState('')
  const [verified, bind] = useState('')
  const check = useSettingsSave()
  const [event, select] = useState<Address['event']>('command')
  if (!page) return error ? <div role="alert">{error} <Button onClick={reload}>Retry accounts</Button></div>
    : <p role="status">Loading accounts…</p>
  const ids = [...new Set([...page.accountIds, ...(verified ? [verified] : [])])]
  const file = page.hasDefault || page.custom
  const accountId = ids.includes(selected) ? selected : !file && ids.length === 1 ? ids[0] : ''
  const address = accountId && { target: home.target, adapterId, accountId, event }
  return <>
    {!!page.unconfirmed && <p role="alert">Some accounts could not be confirmed. <Button onClick={reload}>Reload accounts</Button></p>}
    {file && <div className="context-actions">
      <Button disabled={check.saving} onClick={() => void check.run(async () => {
        const account = await api.userContext.call('context.account', { adapterId })
        bind(account.accountId)
        choose(account.accountId)
      })}>Check token file account</Button>
      {check.error && <span role="alert">{check.error}</span>}
    </div>}
    {ids.length ? <div className="context-range">
      <label>Account<NativeSelect aria-label="Discovery account" value={accountId} disabled={check.saving} onChange={e => choose(e.target.value)}>
        <option value="" disabled>Choose an account</option>
        {ids.map(id => <option key={id} value={id}>{id}</option>)}
      </NativeSelect></label>
      <label>Find new chats by<NativeSelect aria-label="Discovery event" value={event} onChange={e => select(e.target.value as Address['event'])}>
        <option value="command">{hookLabels.command}</option><option value="direct">{hookLabels.direct}</option>
      </NativeSelect></label>
    </div> : !file && !page.unconfirmed && <p>No saved account. Add a personal account in Connections.</p>}
    {address && <IntakeEditor key={JSON.stringify(address)} address={address} home={home} drafts={drafts} allHistory={allHistory} continuous={continuous} />}
  </>
}

function IntakeConnections(props: Options) {
  const { connectors, error, reload } = useHumanConnectors(true, ['all-history', 'scheduled-history'])
  const [selected, choose] = useState('')
  const eligible = connectors?.filter(item => item.capabilities.includes('automation') && !isDocumentOnlyChannel(item.capabilities))
  if (!eligible) return error ? <div role="alert">{error} <Button onClick={reload}>Retry connections</Button></div>
    : <p role="status">Loading personal connections…</p>
  if (!eligible.length) return <p role="status">No personal connection reports automation support.</p>
  const adapterId = eligible.length === 1 ? eligible[0]!.adapterId : selected
  const connector = eligible.find(item => item.adapterId === adapterId)
  const allHistory = !!connector?.capabilities.includes('all-history')
  return <>
    <label>Personal connection
      <NativeSelect aria-label="Discovery connection" value={adapterId} onChange={e => choose(e.target.value)}>
        <option value="" disabled>Choose a connection</option>
        {eligible.map(item => <option key={item.adapterId} value={item.adapterId}>{humanConnectorName(item.adapterId)}</option>)}
      </NativeSelect>
    </label>
    {connector && <IntakeAccount key={adapterId} adapterId={adapterId} allHistory={allHistory}
      continuous={allHistory && supportsPersonalChecks(connector.capabilities)} {...props} />}
  </>
}

export function HookIntake({ active, ...props }: Options & { active: boolean }) {
  const [open, expand] = useState(false)
  return <section className="hook-intake" aria-label="Account discovery">
    <div className="context-line">
      <div><h3>Account discovery</h3><p>Find new chats beyond existing subscriptions.</p></div>
      <Button aria-expanded={open} onClick={() => expand(!open)}>{open ? 'Hide discovery' : 'Set up discovery'}</Button>
    </div>
    {open && active && <>
      <p>Only you can enable account-wide search. It may miss or delay matches. Existing chats, revoked access and manual limits stay unchanged.</p>
      <IntakeConnections {...props} />
    </>}
  </section>
}
