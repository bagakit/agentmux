import type { SourceFileReadLocation } from '../../../shared/source-files'
import { getFileTypeIcon } from '../lib/file-type-icons'
import { FileNameText } from './FileNameText'

/** The same compact path hierarchy for Source, Diff and decoded file readers. */
export function FilePathLabel({ path, label, source }: { path: string; label?: string | undefined; source?: SourceFileReadLocation | undefined }) {
  const parts = path.split(/[\\/]/)
  const name = parts.pop() ?? path
  const parent = parts.join('/')
  const Icon = getFileTypeIcon(name)
  const sourceRoot = source && (source.resource.zonePath || source.resource.workspacePath)
  const sourceFolder = sourceRoot?.split(/[\\/]/).filter(Boolean).pop()
  const sourceName = source && [source.target.hostId === 'local' ? undefined : source.target.hostId, sourceFolder].filter(Boolean).join(' · ')
  const sourceTitle = source && [source.target.hostId, sourceRoot, 'reference' in source.target ? source.target.reference.runtimeId : source.target.expectedRuntimeId].join(' · ')
  return <span className="file-path-label editor-header__path" title={path}>
    <Icon size={13} aria-hidden="true" />
    {!label && parent ? <span className="file-path-label__parent">{parent}<span aria-hidden="true"> / </span></span> : null}
    <span className="file-path-label__name">{label ?? <FileNameText name={name} />}</span>
    {sourceName ? <span className="file-path-label__source" title={sourceTitle}>{sourceName}</span> : null}
  </span>
}
