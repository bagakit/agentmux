import { autoUpdate } from '@floating-ui/dom'
import { useCallback, useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { SemanticIcon, type SemanticIconId } from '@agentmux/client-ui/icons'
import { WorkbenchMenuHeading } from './WorkbenchMenuHeading'
import '../styles/derive-panel.css'

export const DERIVE_OFFICIAL_ICONS = { 'take-over': 'action.take-over', fork: 'action.fork-conversation', 'pass-on-experience': 'action.pass-on-experience' } as const
export const deriveTriggerProps = {
  'data-derive-trigger': '', 'aria-keyshortcuts': 'ArrowRight',
  onPointerLeave(event: PointerEvent<HTMLElement>) {
    // A compact popover covers its trigger. Keep Radix from moving focus
    // back to the menu when the pointer crosses into that same reader.
    if (event.currentTarget.closest('.derive-panel')?.querySelector('.derive-panel__preview:focus-within')) event.preventDefault()
  }
} as const

export function DeriveHeading() {
  return <WorkbenchMenuHeading label="Derive" icon="object.derived-actions" />
}

export type DerivePanelEntry = { id: string; label: string; control: ReactNode; preview(): ReactNode; previewOnly?: boolean }

const PREVIEW_EDGE = 8
const PREVIEW_MIN_WIDTH = 240
const PREVIEW_MAX_WIDTH = 360
const ACTION = '[data-derive-trigger]'
const READING_FOCUS = '[data-derive-preview-focus]:not(:disabled)'

function previewSide(rect: DOMRect, viewportWidth: number) {
  if (rect.right + PREVIEW_EDGE + PREVIEW_MIN_WIDTH <= viewportWidth) return 'right'
  if (rect.left >= PREVIEW_EDGE + PREVIEW_MIN_WIDTH) return 'left'
  return null
}

export function DerivePanel({ entries, footer, notice, lockedPreviewId, sampleId, label }: {
  entries: readonly DerivePanelEntry[]; footer?: ReactNode; notice?: ReactNode
  lockedPreviewId?: string | undefined; sampleId?: string | undefined; label?: string
}) {
  const [selection, setSelection] = useState<{ id: string; via: 'pointer' | 'focus' | 'reading' } | null>(null)
  const [side, setSide] = useState<ReturnType<typeof previewSide>>(null)
  const previewId = useId()
  const columns = useRef<HTMLDivElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const reading = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLElement>(null)
  const restoring = useRef(false)
  const isSample = sampleId !== undefined
  const canPreviewPassively = isSample || side !== null
  const requestedId = lockedPreviewId ?? (canPreviewPassively || selection?.via === 'reading' ? selection?.id : undefined)
  const active = entries.find(entry => entry.id === requestedId) ??
    (isSample ? entries.find(entry => entry.id === sampleId) ?? entries[0] : undefined)
  const compact = !isSample && side === null
  const livePreviewId = isSample ? undefined : active?.id

  useLayoutEffect(() => {
    const anchor = columns.current
    const pane = preview.current
    if (isSample || !anchor || typeof anchor.showPopover !== 'function') return
    const viewport = anchor.ownerDocument.documentElement
    const menu = anchor.closest<HTMLElement>('.tab-context-menu') ?? anchor
    const row = anchor.querySelector('[data-derive-previewing]')
    // Keep reading in the same menu's DOM. The top layer keeps it out of the
    // scrolling action list and lets the compact view cover that menu's viewport.
    return autoUpdate(menu, pane ?? anchor, () => {
      const rect = anchor.getBoundingClientRect()
      const side = previewSide(rect, viewport.clientWidth)
      setSide(side)
      if (!pane) return
      const menuRect = menu.getBoundingClientRect()
      const availableWidth = side === 'right' ? viewport.clientWidth - rect.right - PREVIEW_EDGE : rect.left - PREVIEW_EDGE
      const width = side ? Math.min(PREVIEW_MAX_WIDTH, availableWidth) : menuRect.width
      const left = side === 'right' ? rect.right : side === 'left' ? rect.left - width : menuRect.left
      pane.style.setProperty('--derive-preview-width', `${width}px`)
      pane.style.setProperty('--derive-preview-left', `${left}px`)
      if (!side) pane.style.setProperty('--derive-preview-height', `${menuRect.height}px`)
      if (!pane.hasAttribute('popover')) {
        pane.setAttribute('popover', 'manual')
        pane.showPopover()
      }
      const rowTop = row?.getBoundingClientRect().top ?? rect.top
      const top = side ? Math.max(PREVIEW_EDGE, Math.min(rowTop, viewport.clientHeight - pane.offsetHeight - PREVIEW_EDGE)) : menuRect.top
      pane.style.setProperty('--derive-preview-top', `${top}px`)
    })
  }, [isSample, livePreviewId])

  function leave(via: 'pointer' | 'focus') {
    setSelection(current => current?.via === via ? null : current)
  }

  function focusPreview(id: string, from: HTMLElement) {
    if (lockedPreviewId && lockedPreviewId !== id) return
    trigger.current = from
    flushSync(() => setSelection({ id, via: 'reading' }))
    const section = reading.current
    const first = section?.querySelector<HTMLElement>(READING_FOCUS) ?? section
    first?.focus({ preventScroll: true })
  }

  const returnToAction = useCallback(() => {
    restoring.current = true
    flushSync(() => setSelection(null))
    if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true })
    else columns.current?.closest<HTMLElement>('.tab-context-menu')?.focus({ preventScroll: true })
    restoring.current = false
  }, [])

  const activeId = active?.id
  useLayoutEffect(() => {
    const section = reading.current
    const win = section?.ownerDocument.defaultView
    if (activeId === undefined || !section || !win) return
    // Radix can consume Escape on document capture and Tab on menu capture.
    // Consume reader navigation before either, only while the reader has focus.
    function navigateReading(event: globalThis.KeyboardEvent) {
      const target = event.target as HTMLElement
      if (!target?.nodeType || !section?.contains(target)) return
      if (event.key === 'Tab') {
        event.preventDefault()
        event.stopPropagation()
        const targets = [...section.querySelectorAll<HTMLElement>(`${READING_FOCUS}, .derive-panel__back`)]
        const index = targets.indexOf(target)
        const next = targets[index + (event.shiftKey ? -1 : 1)]
        if (next) next.focus()
        else if (compact || lockedPreviewId) targets[event.shiftKey ? targets.length - 1 : 0]?.focus()
        else returnToAction()
      } else if (!lockedPreviewId && (event.key === 'ArrowLeft' || event.key === 'Escape')) {
        event.preventDefault()
        event.stopPropagation()
        returnToAction()
      }
    }
    win.addEventListener('keydown', navigateReading, true)
    return () => win.removeEventListener('keydown', navigateReading, true)
  }, [activeId, compact, lockedPreviewId, returnToAction])

  function actionKey(event: KeyboardEvent<HTMLElement>, id: string) {
    const target = event.target as HTMLElement
    if (!target.matches(ACTION)) return
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      event.stopPropagation()
      focusPreview(id, target)
    } else if (target.matches('button:not([role=menuitem])') && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      const actions = [...columns.current?.querySelectorAll<HTMLElement>(`.derive-panel__actions ${ACTION}:not(:disabled)`) ?? []]
      const next = actions[actions.indexOf(target) + (event.key === 'ArrowDown' ? 1 : -1)]
      if (next) {
        event.preventDefault()
        event.stopPropagation()
        next.focus()
      }
    }
  }

  return <div className="derive-panel" data-derive-sample={isSample ? '' : undefined} data-derive-compact={compact ? '' : undefined}
    role={label ? 'region' : undefined} aria-label={label}>
    <div ref={columns} className="derive-panel__columns" onPointerLeave={event => {
      if (event.pointerType === 'mouse') leave('pointer')
    }} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        setSelection(current => current?.via === 'pointer' ? current : null)
      }
    }}>
      <div className="derive-panel__actions">
        {notice ?? entries.map(entry => {
          const expanded = entry.id === active?.id
          return <div key={entry.id} className="derive-panel__action-row"
            onClickCapture={entry.previewOnly ? event => {
              const action = (event.target as HTMLElement).closest<HTMLElement>(ACTION)
              if (!action) return
              event.preventDefault()
              event.stopPropagation()
              focusPreview(entry.id, action)
            } : undefined}
            onPointerEnter={event => {
              if (event.pointerType !== 'mouse' || !canPreviewPassively || lockedPreviewId || selection?.via === 'reading') return
              trigger.current = event.currentTarget.querySelector<HTMLElement>(ACTION)
              setSelection({ id: entry.id, via: 'pointer' })
            }} onFocus={event => {
              if (lockedPreviewId || restoring.current || !event.target.matches(ACTION)) return
              trigger.current = event.target
              setSelection(current => !canPreviewPassively ? null : current?.id === entry.id ? current : { id: entry.id, via: 'focus' })
            }} onKeyDown={event => actionKey(event, entry.id)}>
            <div className="derive-panel__action-control" data-derive-previewing={expanded || undefined}>{entry.control}</div>
            {!entry.previewOnly ? <button type="button" className="derive-panel__touch-preview" aria-label={`Preview · ${entry.label}`} title="Preview"
              aria-controls={expanded ? previewId : undefined} aria-expanded={expanded} tabIndex={-1} disabled={Boolean(lockedPreviewId)}
              onClick={event => focusPreview(entry.id, event.currentTarget)}><SemanticIcon name="action.preview" size={15} /></button> : null}
          </div>
        })}
        {footer ? <div onFocus={() => leave('focus')} onPointerEnter={() => leave('pointer')}>{footer}</div> : null}
      </div>
      {active ? <div className="derive-panel__preview" ref={preview} data-derive-presentation={isSample ? undefined : side ?? 'compact'}>
        <DeriveReading key={active.id} ref={reading} id={previewId} title={active.label} aria-label="Action preview" data-derive-preview={active.id}
          role={compact ? 'dialog' : undefined} aria-modal={compact || undefined} tabIndex={-1}
          back={compact && !lockedPreviewId ? returnToAction : undefined}
          onFocus={() => {
            if (!lockedPreviewId) setSelection(current => current?.id === active.id && current.via === 'reading'
              ? current : { id: active.id, via: 'reading' })
          }}
          onBlur={event => {
            if (lockedPreviewId && (event.relatedTarget as HTMLElement | null)?.matches(ACTION)) {
              setSelection(side ? { id: active.id, via: 'focus' } : null)
            }
          }}
          onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation() }}>
          {active.preview()}
          {compact ? notice : null}
        </DeriveReading>
      </div> : null}
    </div>
  </div>
}

export function DeriveActionLabel({ icon, children }: { icon: SemanticIconId; children: ReactNode }) {
  return <><SemanticIcon name={icon} size={14} aria-hidden="true" /><span>{children}</span></>
}

function DeriveReading({ title, children, back, ...section }: ComponentProps<'section'> & { title: string; back?: (() => void) | undefined }) {
  return <section {...section} className="derive-panel__reading">
    {back ? <button type="button" className="tab-context-menu__item derive-panel__back" onClick={back}>
      <SemanticIcon name="navigation.back" size={13} aria-hidden="true" /><span>Back to actions</span>
    </button> : null}
    <strong className="derive-panel__title">{title}</strong>
    {children}
  </section>
}

export function DeriveInstruction({ className, ...element }: ComponentProps<'div'>) {
  return <div {...element} className={className ? `derive-panel__instruction ${className}` : 'derive-panel__instruction'} />
}
