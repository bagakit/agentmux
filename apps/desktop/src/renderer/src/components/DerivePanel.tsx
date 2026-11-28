import type { ComponentProps, MouseEvent, ReactNode } from 'react'
import { SemanticIcon, type SemanticIconId } from '@agentmux/client-ui/icons'
import '../styles/derive-panel.css'

export const DERIVE_OFFICIAL_ICONS = { 'take-over': 'action.take-over', fork: 'action.fork-conversation', 'pass-on-experience': 'action.pass-on-experience' } as const

export function DeriveHeading({ children }: { children?: ReactNode }) {
  return <div className="derive-panel__heading">
    <span className="derive-panel__label"><SemanticIcon name="object.derived-actions" size={12} aria-hidden="true" />Derive</span>
    {children}
  </div>
}

export function DerivePanel({ actions, preview, label }: { actions: ReactNode; preview: ReactNode; label?: string }) {
  return <div className="derive-panel" role={label ? 'region' : undefined} aria-label={label}>
    <div className="derive-panel__columns">
      <div className="derive-panel__actions">{actions}</div>
      <div className="derive-panel__preview">{preview}</div>
    </div>
  </div>
}

export function DeriveActionLabel({ icon, children }: { icon: SemanticIconId; children: ReactNode }) {
  return <><SemanticIcon name={icon} size={14} aria-hidden="true" /><span>{children}</span></>
}

export function DeriveReading({ title, children, ...section }: ComponentProps<'section'> & { title: string }) {
  return <section {...section} className="derive-panel__reading">
    <strong className="derive-panel__title">{title}</strong>
    {children}
  </section>
}

export function DeriveInstruction({ className, ...element }: ComponentProps<'div'>) {
  return <div {...element} className={className ? `derive-panel__instruction ${className}` : 'derive-panel__instruction'} />
}

export function DerivePreviewButton({ label, previewId, expanded, onClick, disabled, tabIndex }: {
  label: string; previewId: string; expanded: boolean; onClick(event: MouseEvent<HTMLButtonElement>): void; disabled?: boolean; tabIndex?: number
}) {
  return <button type="button" className="derive-panel__touch-preview" aria-label={`Preview · ${label}`} aria-controls={previewId}
    aria-expanded={expanded} disabled={disabled} tabIndex={tabIndex} onClick={onClick}><SemanticIcon name="action.preview" size={15} /></button>
}
