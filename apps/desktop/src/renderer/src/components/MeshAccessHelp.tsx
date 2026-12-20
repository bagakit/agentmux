import { useContext, useEffect, useState } from 'react'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { meshAccessReviewField, SettingsNavigation } from './SettingsNavigation'

/** Only the expanded denial reads the requesting client's public fingerprint.
 * The receiving Core owns candidate verification, confirmation and adoption. */
export function MeshAccessHelp({ deviceLabel, domain, runtimeId, hostId }: {
  deviceLabel: string; domain: string; runtimeId: string; hostId: string | undefined
}) {
  const navigation = useContext(SettingsNavigation)
  const saved = useAppStore(state => state.config?.hosts.find(host => host.id === hostId))
  const [fingerprint, setFingerprint] = useState<string | null>()
  const [copy, setCopy] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void api.spaceMounts.call('meshAccessFingerprint', {}, signal).then(value => {
      if (!signal.aborted) setFingerprint(value)
    }, () => { if (!signal.aborted) setFingerprint(null) })
    return () => controller.abort()
  }, [])
  if (fingerprint === undefined) return <span role="status">Reading this device’s access fingerprint…</span>
  const manual = <div className="mesh-access-help">
    <span>Ask the owner of {deviceLabel} to review access on {domain}.</span>
    <span>Settings → Node → Gateway → Device access to this Core</span>
    {fingerprint ? <>
      <button type="button" onClick={() => void api.ui.writeClipboardText(fingerprint).then(
        () => setCopy('Copied'), () => setCopy('Copy failed. Select the full fingerprint below.'))}>
        Copy access fingerprint
      </button>
      {copy && <span role="status">{copy}</span>}
      <code>{fingerprint}</code>
      <span>Paste this fingerprint there, verify the device and retry here once allowed.</span>
    </> : <span role="status">Cannot read the access fingerprint. Check this device’s key and reopen these details.</span>}
  </div>
  if (!navigation || !fingerprint || saved?.kind !== 'ssh' || saved.runtimeId !== runtimeId) return manual
  return <div className="mesh-access-help">
    <span>Review access to {deviceLabel} on {domain}, then retry here.</span>
    <button type="button" onClick={() => navigation.open('network-node', undefined,
      meshAccessReviewField(domain, { hostId: saved.id, runtimeId, fingerprint }), saved.id)}>
      Review via SSH · {saved.id}
    </button>
    <details><summary>Share fingerprint manually</summary>{manual}</details>
  </div>
}
