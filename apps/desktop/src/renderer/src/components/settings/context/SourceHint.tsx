import { createContext, useContext } from 'react'
import { Button, type ButtonProps } from '@agentmux/client-ui/components/Button'
import { useWorkbenchNameTooltip } from '../../WorkbenchNameTooltip'

export const SourceHintScope = createContext('')

function useHint(label: string, detail: string, placement: 'top' | 'bottom-start') {
  const source = useContext(SourceHintScope)
  return useWorkbenchNameTooltip(source ? label + ' · ' + source : label, detail, false, { placement, tabIndex: -1 })
}

export function SourceAction({ detail, children, ...button }: ButtonProps & { detail: string; children: string }) {
  const hint = useHint(children, detail, 'bottom-start')
  return <>
    <Button {...button} {...hint.props} onClick={event => { hint.hide(); button.onClick?.(event) }}>{children}</Button>
    {hint.content}
  </>
}

export function SourceHint({ label, detail }: { label: string; detail: string }) {
  const hint = useHint(label, detail, 'top')
  return <>
    <span className="source-hint" tabIndex={0} {...hint.props}>{label}</span>
    {hint.content}
  </>
}
