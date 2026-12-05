import type { CSSProperties } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { focusCreationIndentLimit, focusPathDetail, type FocusCreationRow, type FocusCreationPath } from '../lib/focus-agent-creations'
import type { FocusContext } from '../lib/focus-context'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import { FOCUS_BUCKET_PRESENTATION } from './FocusContextState'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'
import { FocusRelationSymbol } from './FocusRelationMark'
import { collaborationPathTitle } from '../lib/collaboration-relation-presentation'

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

function pathTitle(path: FocusCreationPath, chinese: boolean) {
  if (path.kind === 'path') return chinese ? `关系路径 · ${path.hops} 跳` : collaborationPathTitle(path.hops)
  if (chinese) return path.kind === 'creation' ? '直接创建' : '直接派生'
  return path.kind === 'creation' ? 'Direct creation' : 'Direct derivation'
}

function PathDetail({ path, chinese }: { path: FocusCreationPath; chinese: boolean }) {
  return <>{focusPathDetail(path, chinese)}</>
}

function CreationPathMark({ path, chinese }: { path: FocusCreationPath; chinese: boolean }) {
  const title = pathTitle(path, chinese)
  const hint = useWorkbenchNameTooltip(title, <PathDetail path={path} chinese={chinese} />, false, { placement: 'top-start' })
  return <><span className="focus-creation-path" role="img" aria-label={title} tabIndex={0} {...hint.props}>
    {path.kind === 'path' ? `${path.hops} 跳` : <FocusRelationSymbol kind={path.kind} />}
  </span>{hint.content}</>
}

function disclosureName(branch: FocusCreationRow, name: string, chinese: boolean) {
  if (chinese) return `${branch.expanded ? '折叠' : '展开'} ${name} ${branch.creationOnly ? '创建的会话' : '的下级任务'}`
  return `${branch.expanded ? 'Collapse' : 'Expand'} ${branch.creationOnly ? 'agents created by' : 'child tasks of'} ${name}`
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
    {branch.path && <CreationPathMark path={branch.path} chinese={chinese} />}
    {guides && branch.guides.map(column => <span key={column} aria-hidden="true" className="focus-creation-guide"
      style={{ '--focus-creation-column': column } as CSSProperties} />)}
    {branch.childCount && onToggle ? <button type="button" className="focus-creation-disclosure"
      data-local-children={branch.expanded && branch.childCount > branch.references.length && branch.depth < focusCreationIndentLimit || undefined}
      aria-expanded={branch.expanded} aria-label={disclosureName(branch, name, chinese)}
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
  const location = label ?? child.workspaceName
  const title = [`${chinese ? '打开' : 'Open'} ${child.name}`, location, pathTitle(path, chinese)].filter(Boolean).join(' · ')
  const hint = useWorkbenchNameTooltip(title, <PathDetail path={path} chinese={chinese} />, false)
  return <><button type="button" title={title} aria-label={title} {...hint.props} onClick={event => onOpen(child, event.currentTarget)}>
    {path.kind === 'path' ? <small>{path.hops} 跳</small> : <FocusRelationSymbol kind={path.kind} />}
    {chinese ? <>
      <small className="mote-internal-threads__reference-group">{label ?? '相关会话'}</small><Forward size={12} aria-hidden="true" />
      <span className="mote-internal-threads__reference-title">{child.name}</span>
    </> : <><strong>{child.name}</strong><small>{label ?? FOCUS_BUCKET_PRESENTATION[child.bucket].label}</small></>}
  </button>{hint.content}</>
}
