import { useEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect } from '@agentmux/client-ui/input'
import type { ConnectionRecord } from '@agentmux/core/connections'
import { CHANNEL_PRESENTATIONS } from '../../../../shared/channel-presentation'
import { api } from '../../lib/api'
import { linkPreviewIssue, listLinkPreviewApplications, managePersonalLinkPreview, usePersonalLinkPreviewStatus } from '../../lib/personal-link-preview'

export function LarkDocumentTitleSettings({ active }: { active: boolean }) {
  const status = usePersonalLinkPreviewStatus()
  const [apps, setApps] = useState<ConnectionRecord[] | null>(null)
  const [appId, setAppId] = useState('')
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const request = useRef(false)
  async function check() {
    setConfirmed(false)
    await managePersonalLinkPreview({ action: 'status' })
    setConfirmed(true)
  }
  async function run(action: () => Promise<unknown>) {
    if (request.current) return
    request.current = true
    setBusy(true)
    setIssue('')
    try { await action() } catch { setIssue('Could not confirm the preview request. Check its state and try again.') }
    finally { setBusy(false); request.current = false }
  }
  useEffect(() => {
    if (active) void run(check)
  }, [active])

  const original = apps?.find(app => app.config.connectionId === appId)
  const issueText = issue || (status.state === 'off' && status.issue ? linkPreviewIssue(status.issue) : '')
  return <section className="connector-service-control" aria-label="Document title previews" data-settings-field="document-title-previews">
    <div className="connector-service-control__heading">
      <div><h3>Document title previews</h3><p className="settings-group-note">Read titles on request with your personal account and a saved app on this device. Preview authorization is separate from bot access.</p></div>
      <div className="connector-service-control__setting"><span role="status">{!confirmed ? busy ? 'Checking…' : 'State unconfirmed' : status.state === 'enabled' ? 'On' : status.state === 'off' ? 'Off' : 'Authorizing'}</span></div>
    </div>
    {confirmed && status.state === 'off' && !apps ? <div className="connector-editor-actions">
      <Button type="button" disabled={busy} onClick={() => void run(async () => {
        setApps(await listLinkPreviewApplications(CHANNEL_PRESENTATIONS.lark.adapterId))
        setAppId('')
      })}>Turn on previews</Button>
    </div> : null}
    {confirmed && status.state === 'off' && apps ? <div className="connector-editor-actions">
      {apps.length ? <>
        <NativeSelect aria-label="Preview application" value={appId} onChange={event => setAppId(event.target.value)}>
          <option value="">Choose an application</option>
          {apps.map(app => <option key={app.config.connectionId} value={app.config.connectionId}>{app.config.label} · {app.config.application.appId}</option>)}
        </NativeSelect>
        <Button type="button" variant="primary" disabled={busy || !original} onClick={() => {
          if (original) void run(() => managePersonalLinkPreview({ action: 'authorize', connectionId: appId,
            expectedRevision: original.revision, authorizationId: crypto.randomUUID() }))
        }}>Connect my account</Button>
      </> : <p className="settings-group-note" role="status">Save an app hosted on this device, then try again.</p>}
      <Button type="button" disabled={busy} onClick={() => { setApps(null); setIssue('') }}>Cancel</Button>
    </div> : null}
    {status.state === 'pending' ? <>
      <p className="settings-group-note">Confirm this code on the authorization page <code>{status.userCode}</code></p>
      <div className="connector-editor-actions">
        <Button type="button" variant="primary" onClick={() => void run(() => api.ui.openExternal(status.verificationUrl))} disabled={busy}>Open authorization</Button>
        <Button type="button" onClick={() => void run(() => managePersonalLinkPreview({ action: 'confirm', authorizationId: status.authorizationId }))} disabled={busy}>Check authorization</Button>
      </div>
    </> : null}
    {status.state === 'enabled' ? <>
      <p className="settings-group-note"><strong>{status.account}</strong> · {status.tenant}</p>
      <p className="settings-group-note">Alt-click a draft link or press Alt+P with the cursor on it. In a conversation, choose Preview title.</p>
    </> : null}
    {status.state !== 'off' ? <div className="connector-editor-actions">
      <Button type="button" disabled={busy} onClick={() => void run(async () => {
        setApps(null)
        await managePersonalLinkPreview({ action: 'disable', authorizationId: status.authorizationId })
      })}>{status.state === 'enabled' ? 'Turn off previews' : 'Cancel authorization'}</Button>
    </div> : null}
    {issueText ? <p className="connector-issue" role="status">{issueText} <button className="small-button" type="button"
      disabled={busy} onClick={() => void run(check)}>Check state</button></p> : null}
  </section>
}
