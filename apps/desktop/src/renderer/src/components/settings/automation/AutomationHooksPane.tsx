import { useEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { Switch } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { AutomationHook, AutomationHookParamsMap, AutomationHookResultMap } from '@agentmux/core'
import { hookEvents } from '../../../lib/mote-automation'
import { HookRuleEditor } from './HookRuleEditor'
import { api } from '../../../lib/api'
import type { SettingsPaneProps } from '../settings-catalog'
import { LocalMotePane, type Home } from '../context/LocalMotePane'
import { useSettingsSave } from '../SettingsSaveBar'
import './automation-hooks.css'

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
    setIssue('')
    void api.automation.call('automation.hooks', { target: home.target, ...(after && { after }) }).then(
      result => { if (current) setPage(result) },
      error => { if (current) setIssue(presentError(error)) }
    )
    return () => { current = false }
  }, [active, key, after, revision])

  function refresh(cursor: string | null) {
    save.resolve()
    if (cursor !== after) setPage(undefined)
    setAfter(cursor)
    setRevision(value => value + 1)
  }

  function change(hook: AutomationHook, patch: Omit<AutomationHookParamsMap['automation.hook'], 'target' | 'subscriptionId'>) {
    return save.run(async () => {
      const saved = await api.automation.call('automation.hook', {
        target: home.target, subscriptionId: hook.subscriptionId, ...patch
      })
      setPage(previous => previous && { ...previous, hooks: previous.hooks.map(row => row.subscriptionId === saved.subscriptionId ? saved : row) })
      refresh(after)
    })
  }

  return <section>
    <div className="context-line">
      <h3>New chat activity</h3>
      <Button disabled={save.saving} onClick={() => refresh(after)}>Refresh</Button>
    </div>
    <p>Enabled hooks run this Mote on new incoming messages. Calendar records exclude message text. Neither action marks messages as reviewed.</p>
    <p>This Mote’s private Main can see the subscription ID, account, chat and calendar setting. Managing hooks grants no message access.</p>
    {save.error && <p role="alert">{save.error} Refresh to check the current rule.</p>}
    {issue && <p role="alert">{issue}</p>}
    {!page ? !issue && <p role="status">Loading hooks…</p> :
      page.hooks.length ? <ul>{page.hooks.map(hook => {
        const { subscriptionId, source, enabled, delegated, executable } = hook
        const chat = source.channelId + ' · ' + source.accountId
        const available = !home.archived && !!executable
        return <li className="hook-source" key={subscriptionId}>
          <div>
            <strong>{source.channelId}</strong>
            <p>{source.adapterId} · <code>{source.accountId}</code></p>
            <p className="context-home">Subscription <code>{subscriptionId}</code></p>
          </div>
          <div className="context-line">
            <div>Record at heartbeat<p>Calendar only. No separate run.</p></div>
            <Switch aria-label={'Calendar entries for ' + chat}
              checked={enabled} disabled={save.saving || (home.archived && !enabled)} onChange={() => void change(hook, { enabled: !enabled })} />
          </div>
          {(executable || delegated) && <div className="context-line">
            <div>Allow Main to manage hooks
              <p>{delegated
                ? 'Permission stays with this Mote when Main changes. Turning it off pauses hooks last saved by Main.'
                : 'Turn this on to let this Mote’s current and future private Main choose events and prompts for this chat.'}</p>
            </div>
            <Switch aria-label={'Allow Main to manage hooks for ' + chat}
              checked={!!delegated} disabled={save.saving || (!available && !delegated)} onChange={() => void change(hook, { enabled, delegated: !delegated })} />
          </div>}
          {!executable && <p>Event execution unavailable for this source.</p>}
          {hookEvents.map(event => {
            const rule = hook.rules?.find(item => item.event === event)
            return (available || rule) && <HookRuleEditor key={event} event={event} rule={rule} available={available} saving={save.saving}
              onSave={(enabled, input) => change(hook, { enabled, rule: input })} />
          })}
        </li>
      })}</ul> : <p>{after ? 'No more chats.' : 'Share a chat with this Mote to choose which activity to record or run.'}</p>}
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
