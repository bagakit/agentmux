import type { MouseEvent, ReactNode } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import '../styles/derive-panel.css'

export function DerivePanel({ actions, preview }: { actions: ReactNode; preview: ReactNode }) {
  return <div className="derive-panel">
    <div className="derive-panel__columns">
      <div className="derive-panel__actions">{actions}</div>
      <div className="derive-panel__preview">{preview}</div>
    </div>
  </div>
}

export function DerivePreviewButton({ label, previewId, expanded, onClick, disabled, tabIndex }: {
  label: string; previewId: string; expanded: boolean; onClick(event: MouseEvent<HTMLButtonElement>): void; disabled?: boolean; tabIndex?: number
}) {
  return <button type="button" className="derive-panel__touch-preview" aria-label={`Preview · ${label}`} aria-controls={previewId}
    aria-expanded={expanded} disabled={disabled} tabIndex={tabIndex} onClick={onClick}><SemanticIcon name="action.preview" size={15} /></button>
}
