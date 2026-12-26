import { SemanticIcon } from '@agentmux/client-ui/icons'
import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, TextInput } from '@agentmux/client-ui/input'
import { describeError } from '@agentmux/client-ui/error-presentation'
import type { UserContextResultMap } from '@agentmux/core'
import { api } from '../../../lib/api'
import { useContextRead } from './useContextRead'
import { humanProfileName } from '@agentmux/connectors/human-catalog'
import { HumanConnectorIcon, type HumanAdapter, TokenSetup, SetupHelp, tokenVariable } from './HumanConnectorCatalog'

type Account = UserContextResultMap['context.account']

function ProfileCommand({ command }: { command: string }) {
  return <code className="human-scope-check">{command.split(/(--[\w-]+)/u).map((part, index) =>
    index % 2 ? <span key={index}>{part}</span> : part)}</code>
}

export type Selection = {
  adapter: HumanAdapter
  accountId?: string
  file?: boolean
  expectedFileAccount?: string
  inventory?: UserContextResultMap['context.accounts']
}
export type AccountEvents = {
  initialAccount?: string | undefined
  onVerified(adapterId: string, accountId: string, fromFile: boolean): void
  onReset(reason: 'check' | 'change'): void
}

type EditorProps = Partial<AccountEvents> & { selection: Selection; active: boolean; original?: Account; openSources?(accountId: string, file: boolean): void; onChooseProfile?(): void; changeAccount?(): void }
export function AccountEditor({ selection, active, onReset, onVerified, original, openSources, initialAccount, onChooseProfile, changeAccount }: EditorProps) {
  const { adapter, file } = selection
  const profile = adapter.mode === 'CLI'
  const fixed = profile ? original?.accountId ?? selection.accountId : undefined
  const profileLabel = fixed && humanProfileName(adapter.id, fixed)
  // Never interpolate a shell metacharacter or a leading option into a copyable example.
  const profileArg = profileLabel && /^[A-Za-z0-9_][A-Za-z0-9._-]*$/u.test(profileLabel) ? profileLabel : undefined
  const [managed, bind] = useState(selection.accountId ?? (profile ? initialAccount : undefined))
  const [verified, setVerified] = useState<Account | undefined>(() => initialAccount ? { adapterId: adapter.id, accountId: initialAccount } : undefined)
  // Reuse the directory only to present this editor. Verification always asks
  // the Host about the selected identity, even when listing is still pending.
  const [inventory, forgetInventory] = useState(selection.inventory)
  const read = useContextRead(active && !verified && !fixed && !inventory, 'context.accounts', { adapterId: adapter.id })
  const page = inventory ?? read.page
  const error = read.error === undefined ? undefined : read.error.trim() || 'The Host returned no details.'
  const loading = !page && !error && !fixed
  function reload() {
    forgetInventory(undefined)
    read.reload()
  }
  const profiles = page?.accountIds ?? []
  const selected = managed ? profiles.find(id => id === managed) : profiles.length === 1 ? profiles[0] : undefined
  const accountId = profile ? fixed ?? verified?.accountId ?? selected : managed ?? (original && page?.accountIds.includes(original.accountId) ? original.accountId : undefined)
  const [failure, setFailure] = useState<ReturnType<typeof describeError> & { fileMismatch?: true }>()
  const [operation, setOperation] = useState<'check' | 'save'>()
  const pending = !!operation
  const [updating, setUpdating] = useState(false)
  const token = useRef<HTMLInputElement>(null)
  const generation = useRef(0)
  useLayoutEffect(() => {
    if (!active) {
      setOperation(undefined)
      forgetInventory(undefined)
    }
    return () => { generation.current++ }
  }, [active])

  async function check(save: boolean) {
    if (profile && (!accountId || save)) return
    const credential = save ? token.current?.value.trim() : undefined
    if (save && !credential) {
      token.current?.focus()
      setFailure(describeError(new Error('Enter a personal user token to connect.')))
      return
    }
    if (token.current) token.current.value = ''
    const request = ++generation.current
    onReset?.('check')
    setOperation(save ? 'save' : 'check')
    setVerified(undefined)
    setFailure(undefined)
    const identity = { adapterId: adapter.id, ...(accountId && { accountId }) }
    try {
      const account = credential ? await api.userContext.configureAccount({
        ...identity, token: credential, ...(original && !accountId && { expectedAccountId: original.accountId })
      }) :
        await api.userContext.call('context.account', original ? { ...identity, accountId: original.accountId } : identity)
      if (request !== generation.current) return
      if (!save && selection.expectedFileAccount && selection.expectedFileAccount !== account.accountId) {
        setFailure({
          ...describeError(new Error('The token file now identifies a different account. Choose Change account and select the file again to use the new identity.')),
          fileMismatch: true
        })
        return
      }
      if (original && original.accountId !== account.accountId) {
        setFailure(describeError(new Error('This account differs from the source. Choose the original account and try again.')))
        return
      }
      if (save || profile) bind(account.accountId)
      setVerified(account)
      setUpdating(false)
      onVerified?.(account.adapterId, account.accountId, !save && !profile && !managed)
    } catch (cause) {
      if (request === generation.current) setFailure(describeError(cause))
    } finally {
      if (request === generation.current) setOperation(undefined)
    }
  }

  const refreshProfiles = <Button disabled={pending} onClick={() => { bind(undefined); setFailure(undefined); reload() }}>Refresh profiles</Button>
  const custom = !profile && (page?.custom || failure?.detail === tokenVariable(adapter) || failure?.code === 'HUMAN_ACCOUNT_CUSTOM')
  const editing = !profile && !verified && !custom && (updating || !!page && !file && !accountId)
  const showFile = file || custom || !page || page.hasDefault && !accountId
  const checkButton = <Button onClick={() => check(false)} disabled={!active || pending || profile && !accountId}
    variant={verified || editing ? 'secondary' : 'primary'}>{pending ? 'Checking…' : editing ? 'Check token file' : verified || failure ? 'Check again' : 'Check account'}</Button>
  const change = changeAccount && <Button onClick={changeAccount}><SemanticIcon name="action.edit" size={13} aria-hidden="true" />Change account</Button>
  if (verified && changeAccount) return <div className="verified-account" data-account-editor={adapter.id}>
    <HumanConnectorIcon adapterId={adapter.id} size={27} />
    <details>
      <summary><strong>{adapter.name}</strong> · <bdi>{verified.accountId}</bdi> <span>Verified</span></summary>
      <div role="status">Verified user <code>{verified.accountId}</code> {checkButton}</div>
    </details>
    {change}
  </div>
  return <div className="context-account-picker" data-account-editor={adapter.id}>
    <div className="context-line">
      <div>
        <h3><HumanConnectorIcon adapterId={adapter.id} />Personal {adapter.name} account</h3>
        {verified ? <p role="status">Verified user <code>{verified.accountId}</code></p> :
          selection.expectedFileAccount && (!failure || failure.fileMismatch) ? <p>Check the token file for <code>{selection.expectedFileAccount}</code> again before choosing a conversation.</p> :
          profile && original ? <p>Verify this source’s original account. Saved messages and collection settings stay in place.</p> :
          profile && fixed ? <p>Check the selected profile on this Host.</p> :
          profile ? <p>Choose a local profile to read messages. Credentials stay with the CLI.</p> :
          accountId ? <p><code>{accountId}</code></p> : null}
      </div>
      {change}
      {verified && <div className="context-actions">
        {checkButton}
        {openSources && <Button variant="primary" onClick={() => openSources(verified.accountId, !profile && !managed)}>Open Sources</Button>}
      </div>}
    </div>
    {operation === 'check' && <div><Button onClick={() => {
      generation.current++
      setOperation(undefined)
    }}>Stop waiting</Button></div>}
    {failure && <p role="alert">{failure.message.trim() || 'Account verification failed. Check the original account and try again.'}</p>}
    {!verified && profile && <>
      {fixed ? profileLabel ? <details>
        <summary>{original ? 'Original profile' : 'Selected profile'} <code>{profileLabel}</code></summary>
        Account ID <code>{fixed}</code>
      </details> : <p>Account ID <code>{fixed}</code></p> : error ? <div className="context-line context-notice" role="alert">
        <div><strong>Could not load local profiles</strong><p>{error}</p></div>
        {refreshProfiles}
      </div> :
        loading ? <p role="status">Looking for local profiles on this Host…</p> :
        profiles.length ? <label>Local profile
          <NativeSelect disabled={pending} value={accountId ?? ''} onChange={e => { bind(e.target.value); setFailure(undefined) }}>
            {!accountId && <option value="">Choose a profile</option>}
            {profiles.map(id => <option key={id} value={id}>{id}</option>)}
          </NativeSelect>
        </label> : <p>No user profiles found. Sign in with <code>{adapter.command}</code> on this Host, then refresh.</p>}
      <SetupHelp title={fixed ? 'How do I check this sign-in?' : 'How do I sign in?'} guide={adapter.guide}
        text={<>{!profileArg && adapter.profileHelp}
          {fixed && <>Check the user identity on this Host. A working bot does not confirm user access.
            <ProfileCommand command={adapter.statusCheck.replace('NAME', profileArg ?? 'NAME')} />
          </>}
          <ProfileCommand command={adapter.scopeCheck.replace('NAME', profileArg ?? 'NAME')} />
          Only check contact access if you want to find direct chats by name.
          <ProfileCommand command={adapter.directCheck.replace('NAME', profileArg ?? 'NAME')} />
          {adapter.profileGrantHelp}</>} />
      <div className="context-actions">
        {(fixed || !!profiles.length) && checkButton}
        {fixed && failure && onChooseProfile && <Button onClick={onChooseProfile}>Choose another profile</Button>}
        {!fixed && !error && refreshProfiles}
      </div>
    </>}
    {!verified && !profile && <>
      {(loading || error) && <div className="context-line context-notice" role={error ? 'alert' : 'status'}>
        {error ? <div><strong>Could not load saved accounts</strong><p>{error}</p></div>
          : <span>Looking for saved accounts. You can check {accountId || file || original ? 'this account' : 'the token file'} now.</span>}
        <Button onClick={reload}>Refresh accounts</Button>
      </div>}
      {custom && <TokenSetup adapter={adapter} source={tokenVariable(adapter)} />}
      {!editing && <div className="context-actions">
        {checkButton}
        {!custom && <Button disabled={pending} onClick={() => setUpdating(true)}>{accountId ? 'Update token' : 'Connect with a token'}</Button>}
      </div>}
      {editing && active && <>
        <label>{adapter.token}
          <TextInput ref={token} type="password" aria-label="Personal user token" autoComplete="off" spellCheck={false}
            disabled={pending} placeholder="Paste your token" />
        </label>
        <div className="human-token-note">
          <p>This Host saves your token privately only after {adapter.name} verifies it.</p>
          <SetupHelp title="How do I get a personal token?" text={adapter.tokenHelp} guide={adapter.tokenGuide} />
        </div>
        <div className="context-actions">
          <Button variant="primary" onClick={() => check(true)} disabled={pending}>
            {pending ? 'Verifying…' : accountId ? 'Verify and update' : 'Verify and connect'}
          </Button>
          {updating && <Button disabled={pending} onClick={() => { setUpdating(false); setFailure(undefined) }}>Cancel update</Button>}
          {showFile && !updating && checkButton}
        </div>
      </>}
      {!custom && !accountId && <details className="human-setup-help">
        <summary>Use a token file</summary>
        <TokenSetup adapter={adapter} source={failure?.detail} />
        {!showFile && checkButton}
      </details>}
    </>}
  </div>
}
