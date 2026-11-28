import { SemanticIcon } from '../theme/icons.js'
import type { ConversationFile } from '../lib/conversation-files.js'
import { referenceRevealLocation } from '../lib/markdown-file-reference.js'
import type { OpenWorkspaceFile } from './AgentMarkdown.js'
import { ContentCopyButton } from './ContentCopyButton.js'
import { ConversationFileVisual } from './ConversationFileVisual.js'

export function ConversationFiles({ files, openFile, active, snapshot = false }: { files: readonly ConversationFile[]; openFile: OpenWorkspaceFile; active: boolean; snapshot?: boolean }) {
  function items(values: readonly ConversationFile[]) {
    return values.map(({ reference, name, source }) => {
      const location = reference.line === undefined ? '' : `:${reference.line}${reference.column === undefined ? '' : `:${reference.column}`}`
      const directory = reference.path.slice(0, reference.path.lastIndexOf('/') + 1)
      return <div className="conversation-files__item" key={JSON.stringify([reference.path, location])}>
        <button type="button" className="conversation-file"
          title={`Open ${reference.path}${location}`} aria-label={`Open ${reference.path}${location}`}
          onClick={event => openFile(reference.path, referenceRevealLocation(reference), event)}>
          <ConversationFileVisual name={name} path={reference.path}
            renderThumbnail={active && source === 'markdown' ? openFile.renderThumbnail : undefined} />
          <span className="conversation-file__label">
            <span className="conversation-file__heading"><bdi className="conversation-file__name">{name}{location}</bdi>
              <SemanticIcon name="navigation.next" size={12} aria-hidden="true" /></span>
            <bdi className="conversation-file__path" dir="ltr">{directory || './'}</bdi>
          </span>
        </button>
        <ContentCopyButton text={reference.path} identity={reference.path} label={`Copy path ${reference.path}`}
          title="Copy path" className="conversation-file__copy" />
      </div>
    })
  }
  const record = snapshot ? 'snapshot' : 'reply'
  return <div className="conversation-files" aria-label={`Files mentioned in this ${record}`}>
    <span className="conversation-files__caption"><SemanticIcon name="action.attach" size={13} aria-hidden="true" />
      Files in this {record} · {files.length}</span>
    <div className="conversation-files__items">{items(files.slice(0, 6))}</div>
    {files.length > 6 ? <details className="conversation-files__more"><summary>{files.length - 6} more files</summary>
      <div className="conversation-files__items">{items(files.slice(6))}</div></details> : null}
  </div>
}
