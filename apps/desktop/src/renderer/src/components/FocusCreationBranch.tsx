import type { CSSProperties } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { focusCreationIndentLimit, type FocusCreationRow } from '../lib/focus-agent-creations'
import type { FocusContext } from '../lib/focus-context'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import { FOCUS_BUCKET_PRESENTATION } from './FocusContextState'

const Disclosure = semanticIconComponent('navigation.disclosure')
const Forward = semanticIconComponent('navigation.forward')

export function focusCreationRowAttributes(branch: FocusCreationRow | undefined) {
  return {
    'data-focus-creation-depth': branch?.depth || undefined,
    'data-focus-creation-parent': Boolean(branch?.childCount) || undefined,
    style: { '--focus-creation-depth': Math.min(branch?.depth ?? 0, focusCreationIndentLimit) } as CSSProperties
  }
}

export function FocusCreationBranch({ branch, name, guides, language = 'en', onToggle, onOpenRelated }: {
  branch: FocusCreationRow
  name: string
  guides: boolean
  language?: 'en' | 'zh'
  onToggle?: (() => void) | undefined
  onOpenRelated?: ((context: FocusContext, invoker: HTMLButtonElement) => void) | undefined
}) {
  const chinese = language === 'zh'
  return <>
    {guides && branch.guides.map(column => <span key={column} aria-hidden="true" className="focus-creation-guide"
      style={{ '--focus-creation-column': column } as CSSProperties} />)}
    {branch.childCount && onToggle ? <button type="button" className="focus-creation-disclosure"
      data-local-children={branch.expanded && branch.childCount > branch.references.length && branch.depth < focusCreationIndentLimit || undefined}
      aria-expanded={branch.expanded} aria-label={chinese ? `${branch.expanded ? '折叠' : '展开'} ${name} 创建的会话` : `${branch.expanded ? 'Collapse' : 'Expand'} agents created by ${name}`}
      title={chinese ? `${branch.childCount} 个直接子会话` : `${branch.childCount} direct child ${branch.childCount === 1 ? 'Agent' : 'Agents'}`}
      onClick={onToggle}><Disclosure size={12} /></button> : null}
    {branch.references.length && onOpenRelated ? <div className="focus-creation-references">
      {branch.references.map(({ context: child, label }) => <button key={focusContextIdentityKey(child.hostId, child.id)} type="button"
        title={chinese ? `打开 ${child.name} · ${label ?? child.workspaceName}` : `Open ${child.name} · ${child.workspaceName}`}
        onClick={event => onOpenRelated(child, event.currentTarget)}>{chinese ? <>
          <small className="mote-internal-threads__reference-group">{label ?? '相关会话'}</small><Forward size={12} aria-hidden="true" />
          <span className="mote-internal-threads__reference-title">{child.name}</span>
        </> : <><strong>{child.name}</strong><small>{label ?? FOCUS_BUCKET_PRESENTATION[child.bucket].label}</small></>}</button>)}
    </div> : null}
  </>
}
