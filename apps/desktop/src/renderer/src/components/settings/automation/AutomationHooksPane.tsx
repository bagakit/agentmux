import { useEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { Switch } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { AutomationHook, AutomationHookResultMap } from '@agentmux/core'
import { api } from '../../../lib/api'
import type { SettingsPaneProps } from '../settings-catalog'
import { LocalMotePane, type Home } from '../context/LocalMotePane'
import { useSettingsSave } from '../SettingsSaveBar'

function HookRules({ home, active }: { home: Home; active: boolean }) {
  const [page, setPage] = useState<AutomationHookResultMap['automation.hooks']>()
  const [after, setAfter] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [issue, setIssue] = useState('')
  const save = useSettingsSave()
  const key = JSON.stringify(home.target)
  useEffect(() => {
    if (!active) return
    let current = true
    setPage(undefined)
    setIssue('')
    void api.automation.call('automation.hooks', { target: home.target, ...(after && { after }) }).then(
      result => { if (current) setPage(result) },
      error => { if (current) setIssue(presentError(error)) }
    )
    return () => { current = false }
  }, [active, key, after, revision])

  function refresh(cursor: string | null) {
    save.resolve()
    setAfter(cursor)
    setRevision(value => value + 1)
  }

  function change(rule: AutomationHook) {
    void save.run(async () => {
      await api.automation.call('automation.hook', {
        target: home.target, subscriptionId: rule.subscriptionId, enabled: !rule.enabled
      })
      refresh(after)
    })
  }

  return <section>
    <div className="context-line">
      <h3>New chat activity</h3>
      <Button disabled={save.saving} onClick={() => refresh(after)}>Refresh</Button>
    </div>
    <p>At each heartbeat, record new, unreviewed messages together as one Calendar entry per chat. Only activity collected after you enable a hook counts.</p>
    <p>Hooks do not wake the Mote or mark messages as reviewed. Calendar entries exclude message text.</p>
    {save.error && <p role="alert">{save.error} Refresh to check the current rule.</p>}
    {issue ? <p role="alert">{issue}</p> : !page ? <p role="status">Loading hooks…</p> :
      page.hooks.length ? <ul>{page.hooks.map(rule => <li className="context-line" key={rule.subscriptionId}>
        <div>
          <strong>{rule.source.channelId}</strong>
          <p>{rule.source.adapterId} · <code>{rule.source.accountId}</code></p>
        </div>
        <Switch aria-label={`Calendar entries for ${rule.source.channelId} · ${rule.source.accountId}`}
          checked={rule.enabled} disabled={save.saving || (home.archived && !rule.enabled)} onChange={() => change(rule)} />
      </li>)}</ul> : <p>{after ? 'No more chats.' : 'Share a chat with this Mote to choose which activity to record.'}</p>}
    <div className="context-actions">
      {after && <Button disabled={save.saving} onClick={() => refresh(null)}>First page</Button>}
      {page?.next && <Button disabled={save.saving} onClick={() => refresh(page.next)}>Next page</Button>}
    </div>
  </section>
}

export function AutomationHooksPane({ active, onNavigate }: SettingsPaneProps) {
  return <LocalMotePane active={active} onNavigate={onNavigate}
    footer={<div><Button onClick={() => onNavigate('context-access')}>Access &amp; Permissions</Button></div>}>
    {home => <HookRules key={home.id} home={home} active={active} />}
  </LocalMotePane>
}
