import { SemanticIcon, type SemanticIconId } from '@agentmux/client-ui/icons'

/** Static label for a distinct set of actions. The enclosing menu owns grouping and focus. */
export function WorkbenchMenuHeading({ label, icon }: { label: string; icon: SemanticIconId }) {
  return <div className="tab-context-menu__heading">
    <span>{label}</span>
    <SemanticIcon name={icon} size={14} aria-hidden="true" />
  </div>
}
