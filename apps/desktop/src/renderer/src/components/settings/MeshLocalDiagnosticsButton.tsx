import { useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { api } from '../../lib/api'
import { copyTextToClipboard } from '../../lib/clipboard-copy'

export function MeshLocalDiagnosticsButton() {
  const [state, setState] = useState<'idle' | 'collecting' | 'copying' | 'copied' | 'read-error' | 'copy-error'>('idle')
  const busy = state === 'collecting' || state === 'copying'
  async function copy() {
    setState('collecting')
    try {
      const report = await api.ui.readMeshLocalDiagnostics()
      setState('copying')
      if (await copyTextToClipboard(report, () => setState('copy-error'))) setState('copied')
    } catch {
      setState('read-error')
    }
  }
  return <div className="cluster-local-diagnostics">
    <Button type="button" onClick={() => void copy()} disabled={busy}
      title="Copy this Mac’s Mesh and Node report" aria-busy={busy}>
      <SemanticIcon name="action.copy" size={14} />
      <span aria-live="polite">{state === 'collecting' ? 'Collecting diagnostics…' : state === 'copying' ? 'Copying diagnostics…'
        : state === 'copied' ? 'Diagnostics copied' : 'Copy local diagnostics'}</span>
    </Button>
    {state === 'read-error' || state === 'copy-error' ? <span className="field-hint" role="alert">
      {state === 'read-error' ? 'Couldn’t collect the report from this app. Try again.' : 'Couldn’t write to the clipboard. Try again.'}
    </span> : null}
  </div>
}
