import { createContext, useContext, useId, useLayoutEffect, useMemo, useState, type ComponentProps, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { SemanticIcon, type SemanticIconId } from '@agentmux/client-ui/icons'
import { SearchChoiceDialog } from '@agentmux/client-ui/widgets/search-choice'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'
import './composer-picker.css'

const composerBoundary = (button: HTMLButtonElement) => button.closest('[data-workbench-region-id]')

function composerGap(button: Element, placement: string) {
  const anchor = button.getBoundingClientRect()
  if (placement.startsWith('top')) {
    const composer = button.closest('.composer') ?? button.closest('.launcher-tools')?.previousElementSibling
    return composer ? anchor.top - composer.getBoundingClientRect().top + 4 : 4
  }
  // When Floating UI flips below the toolbar, keep the Launch and Mote actions clear.
  const actions = button.closest('.launch-surface')?.querySelector('.launch-surface__footer')
  return actions ? actions.getBoundingClientRect().bottom - anchor.bottom + 4 : 4
}

type SearchOwner = string | null
const ActiveSearch = createContext<[SearchOwner, Dispatch<SetStateAction<SearchOwner>>] | null>(null)

/** An explicit search keeps its query while the pointer crosses adjacent tools. */
export function ComposerPickerGroup({ children }: { children: ReactNode }) {
  const search = useState<SearchOwner>(null)
  return <ActiveSearch.Provider value={search}>{children}</ActiveSearch.Provider>
}

type Props = Omit<ComponentProps<typeof SearchChoiceDialog>, 'open' | 'trigger' | 'boundary' | 'anchorGap' | 'onMenuFocus'> & {
  icon: SemanticIconId
  action: string
  purpose: string
  prefix: string | null | undefined
  disabled: boolean
}

/** A preview already owns the space above the trigger. Show help there or in one tooltip. */
export function ComposerPicker({ icon, action, purpose, prefix, disabled, children, onOpenChange, ...dialog }: Props) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const [active, activate] = useContext(ActiveSearch)!
  const otherSearch = active !== null && active !== id
  useLayoutEffect(() => {
    if (open) return () => activate(owner => owner === id ? null : owner)
  }, [open, activate, id])
  const help = useMemo(() => <span className="composer-picker-help">
    <span>{purpose}</span>
    {prefix && <span>Type <kbd>{prefix}</kbd> in your draft to search</span>}
  </span>, [purpose, prefix])
  const tooltip = useWorkbenchNameTooltip(dialog.label, help, open || otherSearch || disabled || dialog.presented === false,
    { placement: 'top', gap: composerGap, pointerPassThrough: true, tabIndex: -1, className: 'composer-picker-tooltip' })
  return <>
    <SearchChoiceDialog {...dialog} anchorGap={composerGap} boundary={composerBoundary}
      previewOnHover={Boolean(dialog.previewOnHover && !otherSearch)} onMenuFocus={() => activate(id)}
      open={open} onOpenChange={next => { setOpen(next); onOpenChange?.(next) }}
      trigger={<button {...tooltip.props} type="button" className="composer-tool composer-picker-trigger" disabled={disabled} aria-label={action}>
        <SemanticIcon name={icon} size={14} /><span className="composer-tool__label">{dialog.label}</span>
      </button>}>
      {(query, choose, search) => <>
        {dialog.previewOnHover && help}
        {children(query, choose, search)}
      </>}
    </SearchChoiceDialog>
    {tooltip.content}
  </>
}
