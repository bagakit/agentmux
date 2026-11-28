import { Fragment, type ReactNode } from 'react'
import { LiquidSelectionSurface } from './LiquidSelectionSurface'

/** Native local modes; the caller owns selection and the content being shown. */
export function SurfaceModeSwitch<Value extends string>({ value, options, onChange, active, ariaLabel, semantics = 'tabs', selectionMotion = 'slide', className }: {
  value: Value
  options: readonly { value: NoInfer<Value>; label: ReactNode; ariaLabel?: string; ariaDescription?: string; adjacentAction?: ReactNode }[]
  onChange(value: NoInfer<Value>): void
  active: boolean
  ariaLabel: string
  semantics?: 'tabs' | 'pressed'
  selectionMotion?: 'slide' | 'fade'
  className?: string
}) {
  return <div className={`surface-mode-switch${selectionMotion === 'fade' ? ' surface-mode-switch--fade' : ''}${className ? ` ${className}` : ''}`} role={semantics === 'tabs' ? 'tablist' : 'group'} aria-label={ariaLabel} onKeyDown={event => {
    if (semantics !== 'tabs') return
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    const index = tabs.indexOf(event.target as HTMLButtonElement)
    if (index < 0) return
    event.preventDefault()
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
    tabs[next]!.focus(); tabs[next]!.click()
  }}>
    {selectionMotion === 'slide' ? <LiquidSelectionSurface selected={value} active={active} targetAttribute="data-surface-mode" /> : null}
    {options.map(option => <Fragment key={option.value}><button type="button" role={semantics === 'tabs' ? 'tab' : undefined} data-surface-mode={option.value}
      aria-label={option.ariaLabel} aria-description={option.ariaDescription} aria-selected={semantics === 'tabs' ? value === option.value : undefined}
      aria-pressed={semantics === 'pressed' ? value === option.value : undefined} tabIndex={semantics === 'tabs' ? value === option.value ? 0 : -1 : undefined}
      className={value === option.value ? 'selected' : ''} onClick={() => onChange(option.value)}>{option.label}</button>{option.adjacentAction}</Fragment>)}
  </div>
}
