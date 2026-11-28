import { fileTypeIconId, SemanticIcon } from '../theme/icons.js'
import { getExtension } from '../theme/file-type-icons.js'

/** Names describe presentation only. Neither paths nor file bytes are resolved here. */
export function ConversationFileBadge({ name }: { name: string | undefined }) {
  const icon = fileTypeIconId(name)
  return <span className="conversation-file-badge" data-type={icon} data-format={name && getExtension(name)} aria-hidden="true">
    <SemanticIcon name={icon} size={20} />
  </span>
}
