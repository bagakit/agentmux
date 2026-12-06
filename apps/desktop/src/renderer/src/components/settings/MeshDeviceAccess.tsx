import { useEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { TextInput } from '@agentmux/client-ui/input'
import { meshDeviceMapId, readMeshDeviceLink, readPinnedMeshDeviceLink, savedDeviceLinkTarget } from '../../../../shared/mesh-device-link'
import { api } from '../../lib/api'
import { checkpointMeshDeviceLinks, setAuthoredWorkbench, useAppStore } from '../../store'
import './mesh-settings.css'

export function MeshDeviceAccess() {
  const links = useAppStore(state => state.meshDeviceLinks)
  const [issue, setIssue] = useState(''), [opening, setOpening] = useState(false)
  const [confirmation, setNewIdentity] = useState<{ source: string; target: ReturnType<typeof readMeshDeviceLink> }>()
  const newIdentity = confirmation?.source === links.draft ? confirmation.target : undefined
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [])
  const [pasting, setPasting] = useState(false), [opened, setOpened] = useState<string>(), [saveIssue, setSaveIssue] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const saved = () => useAppStore.getState().meshDeviceLinks.saved.map(url => {
    try { return readMeshDeviceLink(url) } catch { return null }
  })
  let target: ReturnType<typeof readMeshDeviceLink> | undefined
  try { if (links.draft.trim()) target = readMeshDeviceLink(links.draft) } catch { /* The full link can still be pasted or entered. */ }
  let pinned: ReturnType<typeof readPinnedMeshDeviceLink>
  try { if (!target && links.draft.trim()) pinned = readPinnedMeshDeviceLink(links.draft) } catch { /* Keep the original input for correction. */ }
  function edit(draft: string) {
    generation.current++; setOpening(false)
    setIssue(''); setNewIdentity(undefined)
    setAuthoredWorkbench(state => ({ meshDeviceLinks: { ...state.meshDeviceLinks, draft } }))
  }
  async function paste() {
    setPasting(true); setIssue('')
    try {
      const text = (await api.ui.readClipboardText()).trim()
      if (!text) setIssue('Clipboard is empty. Copy the access link from the device owner.')
      else if (useAppStore.getState().meshDeviceLinks.draft === links.draft) edit(text)
    } catch { setIssue('Couldn’t read the clipboard. Paste the access link into the field.') }
    finally { setPasting(false); field.current?.focus() }
  }
  async function saveLink() {
    try { await checkpointMeshDeviceLinks(); setSaveIssue('') }
    catch { setSaveIssue('The access link is kept in this window and still needs to be saved.') }
  }
  async function open(source: string) {
    if (opening) return
    const request = ++generation.current
    setOpening(true); setIssue('')
    setOpened(undefined)
    try {
      const target = readMeshDeviceLink(readPinnedMeshDeviceLink(source) ? await api.ui.resolveMeshDeviceLink(source) : source)
      if (request !== generation.current || useAppStore.getState().meshDeviceLinks.draft !== source) return
      const matches = saved().filter(link => link?.offer.serverId === target.offer.serverId)
      const replacement = matches.length && !matches.some(link => link?.offer.daemonPublicKeyB64 === target.offer.daemonPublicKeyB64)
      if (newIdentity ? target.url !== newIdentity.url : replacement) {
        setNewIdentity({ source, target })
        setIssue(newIdentity ? 'The offer changed again. Check the new device identity before pairing.'
          : 'This device ID has a different encryption key. Open a separate workspace to pair with its new identity.')
        return
      }
      const runtimeId = useAppStore.getState().meshDeviceLinks.bindings?.[meshDeviceMapId(target.offer)]?.runtimeId
      setAuthoredWorkbench(state => {
        const current = state.meshDeviceLinks
        return { meshDeviceLinks: { ...current, saved: [...new Set([...current.saved, target.url])], draft: current.draft === source ? '' : current.draft } }
      })
      setNewIdentity(undefined)
      const durableSave = saveLink()
      try {
        const receipt = await api.ui.openMeshDevice(savedDeviceLinkTarget(target.url, runtimeId))
        if (request !== generation.current) return
        if (receipt && 'unavailable' in receipt) { setIssue(receipt.unavailable); return }
        setOpened(target.offer.serverId)
      } finally { await durableSave }
    } catch (cause) { if (request === generation.current) setIssue(cause instanceof Error ? cause.message : String(cause)) }
    finally { if (request === generation.current) setOpening(false) }
  }
  return <section className="mesh-network-section" aria-label="Use another device">
    <p className="field-hint">Paste the access link shared by the device owner.</p>
    <label className="mesh-form-field"><span>Device access link</span><TextInput ref={field} aria-label="Device access link" value={links.draft}
      onChange={event => edit(event.target.value)} /></label>
    {newIdentity ? <div className="mesh-network-note"><strong>{newIdentity.offer.serverId}</strong><p>Via {newIdentity.offer.relay.endpoint}</p>
      <p>Public key <code style={{ overflowWrap: 'anywhere' }}>{newIdentity.offer.daemonPublicKeyB64}</code></p></div> : target ? <div className="mesh-network-note"><strong>{target.offer.serverId}</strong><p>Via {target.offer.relay.endpoint}</p></div> :
      pinned ? <div className="mesh-network-note"><p>Direct connection via {pinned.endpoint}</p></div> : null}
    <div className="mesh-recovery-actions">
      {(target || pinned) && !newIdentity ? <Button type="button" variant="primary" disabled={opening} onClick={() => void open(links.draft)}>{opening ? 'Opening…' : 'Add and open Remote View'}</Button> : null}
      {!target && !pinned ? <Button type="button" variant="primary" disabled={opening || pasting} onClick={() => void paste()}>{pasting ? 'Reading clipboard…' : 'Paste access link'}</Button> : null}
      {newIdentity && <Button type="button" variant="primary" disabled={opening} onClick={() => void open(links.draft)}>Pair as a separate identity</Button>}
    </div>
    {!target && !pinned && links.draft.trim() && !issue ? <p role="status" className="field-hint">A complete device access link is needed. Copy it from the device owner.</p> : null}
    {issue && <p role="alert" className="settings-inline-error">{issue}</p>}
    {opened && <p role="status" className="field-hint">Opened {opened}. If its window asks for approval, copy the access key there and send it to the device owner.</p>}
    {saveIssue && <div className="mesh-recovery-actions"><p role="status">{saveIssue}</p><Button type="button" onClick={() => void saveLink()}>Save device link again</Button></div>}
  </section>
}
