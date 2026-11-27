import type { ReactNode } from 'react'
import '../styles/derive-panel.css'

export function DerivePanel({ actions, preview }: { actions: ReactNode; preview: ReactNode }) {
  return <div className="derive-panel">
    <div className="derive-panel__columns">
      <div className="derive-panel__actions">{actions}</div>
      <div className="derive-panel__preview">{preview}</div>
    </div>
  </div>
}
