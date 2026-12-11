import { InputGroup, TextInput } from '@agentmux/client-ui/input'
import { useEffect, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentMuxBrowserTarget, AgentMuxExternalBrowserPairing } from '@agentmux/core'
import { api } from '../../lib/api'
import { useAppStore } from '../../store'
import { presentError } from '@agentmux/client-ui/error-presentation'

const ThemeObjectFolderOpenIcon = semanticIconComponent('object.folder-open')
const ThemeObjectLinkIcon = semanticIconComponent('object.link')
const ThemeActionCopyIcon = semanticIconComponent('action.copy')
const ThemeActionUnlinkIcon = semanticIconComponent('action.unlink')


/** Person-only connection controls. Pairing never shares a tab or changes a workbench. */
export function ExternalBrowserConnections({ targets: catalog, observedIds, coverage }: {
  targets: readonly AgentMuxBrowserTarget[]
  observedIds: ReadonlySet<string>
  coverage: 'partial' | 'complete' | null
}) {
  const workspaceId = useAppStore(state => state.activeWorkspaceId)
  const workspaces = useAppStore(state => state.config?.workspaces)
  const targets = catalog
  const ready = targets.filter(row => observedIds.has(row.id) && row.status === 'ready').length
  const [pairing, setPairing] = useState<AgentMuxExternalBrowserPairing | null>(null)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setPairing(null)
  }, [workspaceId])
  async function perform(action: () => Promise<void>): Promise<void> {
    setBusy(true)
    try { await action() } catch (error) { setNotice(presentError(error)) }
    finally { setBusy(false) }
  }
  return <section className="settings-group external-browser-connections">
    <header><span>Share an external tab</span><small>{coverage === null ? 'Ready count unconfirmed' : coverage === 'partial' ? `Partial results · ${ready} confirmed ready` : `${ready} ready in latest query`}</small></header>
    <p className="settings-group-note">Keep your page in its own browser. Load the AgentMux extension, connect it here, then choose <strong>Share this tab</strong> in the extension. Other tabs stay outside the connection.</p>
    <div className="external-browser-connections__actions">
      <button className="small-button" disabled={busy} onClick={() => void perform(() => api.browser.revealExternalExtension())}><ThemeObjectFolderOpenIcon size={13} /> Extension folder</button>
      <button className="small-button" disabled={busy || !workspaceId} onClick={() => void perform(async () => {
        if (!workspaceId) return
        const result = await api.browser.createExternalPairing(workspaceId)
        if (useAppStore.getState().activeWorkspaceId !== workspaceId) return
        setPairing(result); setNotice('Paste this connection link in the extension. It expires in 10 minutes; no tab is shared yet.')
      })}><ThemeObjectLinkIcon size={13} /> Connect extension</button>
    </div>
    {!workspaceId ? <p className="settings-group-note">Choose a Workspace to connect an external tab.</p> : null}
    {pairing ? <InputGroup className="external-browser-connections__link">
      <TextInput type="password" aria-label="Private extension connection link" readOnly value={pairing.link} autoComplete="off" />
      <button className="small-button" disabled={busy} onClick={() => void perform(async () => { if (Date.now() >= pairing.expiresAt) { setPairing(null); setNotice('This connection link expired. Create another connection link.'); return } await api.ui.writeClipboardText(pairing.link); setNotice('Connection link copied. Paste it in the AgentMux extension.') })}><ThemeActionCopyIcon size={13} /> Copy</button>
    </InputGroup> : null}
    {targets.length ? <ul className="external-browser-connections__targets">{targets.map(row => <li key={row.id}>
      <div><strong>{row.title || 'Shared tab'}</strong><small>{observedIds.has(row.id) ? row.status : 'Previously observed'} · {row.id}</small>
        <small>{workspaces?.find(workspace => workspace.id === row.workspaceId)?.name || row.workspaceId || 'Workspace unconfirmed'}</small>{row.warning ? <p>{row.warning}</p> : null}</div>
      {row.status !== 'revoked' && row.status !== 'closed' ? <button className="small-button" disabled={busy} onClick={() => void perform(() => api.browser.stopSharingExternal(row.id))}><ThemeActionUnlinkIcon size={13} /> Stop sharing</button> : null}
    </li>)}</ul> : null}
    {notice ? <p className="settings-group-note" role="status">{notice}</p> : null}
  </section>
}
