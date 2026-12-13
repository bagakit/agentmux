import { Button, type ButtonProps } from '@agentmux/client-ui/components/Button'
import { useWorkbenchNameTooltip } from '../../WorkbenchNameTooltip'

function useHint(label: string, detail: string) {
  return useWorkbenchNameTooltip(label, detail, false, { placement: 'top', tabIndex: -1 })
}

export function SourceAction({ detail, children, ...button }: ButtonProps & { detail: string; children: string }) {
  const hint = useHint(children, detail)
  return <>
    <Button {...button} {...hint.props} onClick={event => { hint.hide(); button.onClick?.(event) }}>{children}</Button>
    {hint.content}
  </>
}

export function SourceHint({ label, detail }: { label: string; detail: string }) {
  const hint = useHint(label, detail)
  return <>
    <span className="source-hint" tabIndex={0} {...hint.props}>{label}</span>
    {hint.content}
  </>
}
