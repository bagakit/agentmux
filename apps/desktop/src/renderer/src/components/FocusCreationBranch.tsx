import type { CSSProperties } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { focusCreationIndentLimit, type FocusCreationRow, type FocusCreationPath } from '../lib/focus-agent-creations'
import type { FocusContext } from '../lib/focus-context'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import { FOCUS_BUCKET_PRESENTATION } from './FocusContextState'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'

const Link = semanticIconComponent('object.agent-creation')
const Disclosure = semanticIconComponent('navigation.disclosure')
const Forward = semanticIconComponent('navigation.forward')

export function focusCreationRowAttributes(branch: FocusCreationRow | undefined) {
  return {
    'data-focus-path-hops': branch?.path?.hops,
    'data-focus-creation-depth': branch?.depth || undefined,
    'data-focus-creation-parent': Boolean(branch?.childCount) || undefined,
    style: { '--focus-creation-depth': Math.min(branch?.depth ?? 0, focusCreationIndentLimit) } as CSSProperties
  }
}

function PathDetail({ path }: { path: FocusCreationPath }) {
  return <>{path.labels()}</>
}

function CreationPathMark({ path }: { path: FocusCreationPath }) {
  const indirect = path.hops > 1
  const title = indirect ? `创建路径 · ${path.hops} 跳` : '直接创建'
  const hint = useWorkbenchNameTooltip(title, <PathDetail path={path} />, false, { placement: 'top-start' })
  return <><span className="focus-creation-path" role="img" aria-label={title} tabIndex={0} {...hint.props}>
    {indirect ? `${path.hops} 跳` : <Link size={11} />}
  </span>{hint.content}</>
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
    {branch.path && <CreationPathMark path={branch.path} />}
    {guides && branch.guides.map(column => <span key={column} aria-hidden="true" className="focus-creation-guide"
      style={{ '--focus-creation-column': column } as CSSProperties} />)}
    {branch.childCount && onToggle ? <button type="button" className="focus-creation-disclosure"
      data-local-children={branch.expanded && branch.childCount > branch.references.length && branch.depth < focusCreationIndentLimit || undefined}
      aria-expanded={branch.expanded} aria-label={chinese ? `${branch.expanded ? '折叠' : '展开'} ${name} 创建的会话` : `${branch.expanded ? 'Collapse' : 'Expand'} agents created by ${name}`}
      title={chinese ? `${branch.childCount} 个下级分支` : `${branch.childCount} visible ${branch.childCount === 1 ? 'branch' : 'branches'}`}
      onClick={onToggle}><Disclosure size={12} /></button> : null}
    {branch.references.length && onOpenRelated ? <div className="focus-creation-references">
      {branch.references.map(reference => <BranchReference key={focusContextIdentityKey(reference.context.hostId, reference.context.id)}
        reference={reference} chinese={chinese} onOpen={onOpenRelated} />)}
    </div> : null}
  </>
}

function BranchReference({ reference, chinese, onOpen }: {
  reference: FocusCreationRow['references'][number]
  chinese: boolean
  onOpen(context: FocusContext, invoker: HTMLButtonElement): void
}) {
  const { context: child, label, path } = reference
  const title = chinese ? `打开 ${child.name} · ${label ?? child.workspaceName}` : `Open ${child.name} · ${child.workspaceName}`
  const hint = useWorkbenchNameTooltip(title, <PathDetail path={path} />, false)
  return <><button type="button" title={title} {...hint.props} onClick={event => onOpen(child, event.currentTarget)}>
    {path.hops > 1 && <small>{path.hops} 跳</small>}
    {chinese ? <>
      <small className="mote-internal-threads__reference-group">{label ?? '相关会话'}</small><Forward size={12} aria-hidden="true" />
      <span className="mote-internal-threads__reference-title">{child.name}</span>
    </> : <><strong>{child.name}</strong><small>{label ?? FOCUS_BUCKET_PRESENTATION[child.bucket].label}</small></>}
  </button>{hint.content}</>
}
