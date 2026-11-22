import { SemanticIcon } from '../theme/icons.js'
import type { ConversationFile } from '../lib/conversation-files.js'
import { referenceRevealLocation } from '../lib/markdown-file-reference.js'
import type { OpenWorkspaceFile } from './AgentMarkdown.js'

export function ConversationFiles({ files, openFile, snapshot = false }: { files: readonly ConversationFile[]; openFile: OpenWorkspaceFile; snapshot?: boolean }) {
  function items(values: readonly ConversationFile[]) {
    return values.map(({ reference, name, kind }) => {
      const icon = kind === 'image' ? 'object.image' : kind === 'document' ? 'file.text' : 'object.file'
      const location = reference.line === undefined ? '' : `:${reference.line}${reference.column === undefined ? '' : `:${reference.column}`}`
      return <button type="button" className="conversation-file" key={JSON.stringify([reference.path, location])}
        title={`${reference.path}${location}`} aria-label={`Open ${reference.path}${location}`}
        onClick={event => openFile(reference.path, referenceRevealLocation(reference), event)}>
        <SemanticIcon name={icon} size={16} aria-hidden="true" />
        <span className="conversation-file__label"><span className="conversation-file__name">{name}</span>
          <span className="conversation-file__path">{reference.path}{location}</span></span>
      </button>
    })
  }
  const record = snapshot ? 'snapshot' : 'reply'
  return <div className="conversation-files" aria-label={`Files mentioned in this ${record}`}>
    <span className="conversation-files__caption">Files in this {record}</span>
    <div className="conversation-files__items">{items(files.slice(0, 6))}</div>
    {files.length > 6 ? <details className="conversation-files__more"><summary>{files.length - 6} more files</summary>
      <div className="conversation-files__items">{items(files.slice(6))}</div></details> : null}
  </div>
}
