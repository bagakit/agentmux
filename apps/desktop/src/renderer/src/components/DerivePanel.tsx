import { autoUpdate } from '@floating-ui/dom'
import { useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { SemanticIcon, type SemanticIconId } from '@agentmux/client-ui/icons'
import '../styles/derive-panel.css'

export const DERIVE_OFFICIAL_ICONS = { 'take-over': 'action.take-over', fork: 'action.fork-conversation', 'pass-on-experience': 'action.pass-on-experience' } as const
export const deriveTriggerProps = { 'data-derive-trigger': '', 'aria-keyshortcuts': 'ArrowRight' } as const

export function DeriveHeading({ children }: { children?: ReactNode }) {
  return <div className="derive-panel__heading">
    <span className="derive-panel__label"><SemanticIcon name="object.derived-actions" size={12} aria-hidden="true" />Derive</span>
    {children}
  </div>
}

export type DerivePanelEntry = { id: string; label: string; control: ReactNode; preview(): ReactNode }

export function DerivePanel({ entries, footer, notice, lockedPreviewId, sampleId, label }: {
  entries: readonly DerivePanelEntry[]; footer?: ReactNode; notice?: ReactNode
  lockedPreviewId?: string | undefined; sampleId?: string | undefined; label?: string
}) {
  const [selection, setSelection] = useState<{ id: string; via: 'pointer' | 'focus' } | null>(null)
  const previewId = useId()
  const columns = useRef<HTMLDivElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const reading = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLElement>(null)
  const active = entries.find(entry => entry.id === (lockedPreviewId ?? (notice ? undefined : selection?.id))) ??
    (sampleId === undefined ? undefined : entries.find(entry => entry.id === sampleId) ?? entries[0])
  const livePreviewId = sampleId === undefined ? active?.id : undefined

  useLayoutEffect(() => {
    const anchor = columns.current
    const pane = preview.current
    if (livePreviewId === undefined || !anchor || !pane || typeof pane.showPopover !== 'function') return
    const viewport = anchor.ownerDocument.documentElement
    const row = anchor.querySelector('[data-derive-previewing]')
    // Keep the right reading pane in the menu's DOM so it retains menu focus ownership.
    // The native top layer avoids clipping it or moving the action list when it opens.
    return autoUpdate(anchor, pane, () => {
      const rect = anchor.getBoundingClientRect()
      const width = Math.min(360, viewport.clientWidth - rect.right - 8)
      if (width < 240) {
        if (pane.hasAttribute('popover')) {
          pane.hidePopover()
          pane.removeAttribute('popover')
        }
        return
      }
      pane.style.setProperty('--derive-preview-width', `${width}px`)
      pane.style.setProperty('--derive-preview-left', `${rect.right}px`)
      if (!pane.hasAttribute('popover')) {
        pane.setAttribute('popover', 'manual')
        pane.showPopover()
      }
      const rowTop = row?.getBoundingClientRect().top ?? rect.top
      const top = Math.max(8, Math.min(rowTop, viewport.clientHeight - pane.offsetHeight - 8))
      pane.style.setProperty('--derive-preview-top', `${top}px`)
    })
  }, [livePreviewId])

  function leave(via: 'pointer' | 'focus') {
    setSelection(current => current?.via === via ? null : current)
  }

  function focusPreview(id: string, from: HTMLElement) {
    if (lockedPreviewId && lockedPreviewId !== id) return
    trigger.current = from
    flushSync(() => setSelection({ id, via: 'focus' }))
    reading.current?.querySelector<HTMLElement>('[data-derive-preview-focus]')?.focus()
  }

  function previewKey(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') return
    event.stopPropagation()
    if (event.key === 'ArrowLeft' && (event.target as HTMLElement).classList.contains('derive-panel__instruction')) {
      event.preventDefault()
      trigger.current?.focus()
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      const targets = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-derive-preview-focus]:not(:disabled)')]
      const index = targets.indexOf(event.target as HTMLElement)
      const next = targets[index + (event.shiftKey ? -1 : 1)] ?? trigger.current
      next?.focus()
    }
  }

  return <div className="derive-panel" data-derive-sample={sampleId === undefined ? undefined : ''} role={label ? 'region' : undefined} aria-label={label}>
    <div ref={columns} className="derive-panel__columns" onPointerLeave={event => {
      if (event.pointerType === 'mouse') leave('pointer')
    }} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) leave('focus')
    }}>
      <div className="derive-panel__actions">
        {notice ?? entries.map(entry => {
          const expanded = entry.id === active?.id
          return <div key={entry.id} className="derive-panel__action-row" onPointerEnter={event => {
            if (event.pointerType !== 'mouse' || lockedPreviewId) return
            trigger.current = event.currentTarget.querySelector<HTMLElement>('[data-derive-trigger]')
            setSelection({ id: entry.id, via: 'pointer' })
          }} onFocus={event => {
            if (lockedPreviewId || !event.target.matches('[data-derive-trigger]')) return
            trigger.current = event.target
            setSelection(current => current?.id === entry.id ? current : { id: entry.id, via: 'focus' })
          }} onKeyDown={event => {
            if (event.key !== 'ArrowRight' || !(event.target as HTMLElement).matches('[data-derive-trigger]')) return
            event.preventDefault()
            event.stopPropagation()
            focusPreview(entry.id, event.target as HTMLElement)
          }}>
            <div className="derive-panel__action-control" data-derive-previewing={expanded || undefined}>{entry.control}</div>
            <button type="button" className="derive-panel__touch-preview" aria-label={`Preview · ${entry.label}`}
              aria-controls={expanded ? previewId : undefined} aria-expanded={expanded} tabIndex={-1} disabled={Boolean(lockedPreviewId)}
              onClick={event => focusPreview(entry.id, event.currentTarget)}><SemanticIcon name="action.preview" size={15} /></button>
          </div>
        })}
        {footer ? <div onFocus={() => leave('focus')} onPointerEnter={() => leave('pointer')}>{footer}</div> : null}
      </div>
      {active ? <div className="derive-panel__preview" ref={preview}>
        <DeriveReading key={active.id} ref={reading} id={previewId} title={active.label} aria-label="Action preview" data-derive-preview={active.id}
          onFocus={() => setSelection({ id: active.id, via: 'focus' })} onKeyDown={previewKey}>{active.preview()}</DeriveReading>
      </div> : null}
    </div>
  </div>
}

export function DeriveActionLabel({ icon, children }: { icon: SemanticIconId; children: ReactNode }) {
  return <><SemanticIcon name={icon} size={14} aria-hidden="true" /><span>{children}</span></>
}

function DeriveReading({ title, children, ...section }: ComponentProps<'section'> & { title: string }) {
  return <section {...section} className="derive-panel__reading">
    <strong className="derive-panel__title">{title}</strong>
    {children}
  </section>
}

export function DeriveInstruction({ className, ...element }: ComponentProps<'div'>) {
  return <div {...element} className={className ? `derive-panel__instruction ${className}` : 'derive-panel__instruction'} />
}
