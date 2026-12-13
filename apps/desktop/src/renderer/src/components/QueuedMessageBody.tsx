import { useMemo, useState } from 'react'
import { ConversationImage } from '@agentmux/client-ui/components/ConversationImage'
import { markdownImageReferences } from '@agentmux/client-ui/conversation-image-references'
import type { ComposerQueuedMessage } from '../lib/queued-message'
import { api } from '../lib/api'

const previewCount = 4
const readPastedImage = (path: string) => path.startsWith('//') || path.includes('/../')
  ? Promise.resolve(null) : api.ui.readPastedImage(path)
type OriginalBody = Pick<ComposerQueuedMessage, 'id' | 'text' | 'localPastedImages' | 'inputImages' | 'inputOrigin'>

export function queuedImageReader(entry: OriginalBody) {
  return entry.localPastedImages && (!entry.inputOrigin || entry.inputOrigin.hostId === 'local') &&
    !entry.inputImages?.some(image => image.upload.hostId !== 'local') ? readPastedImage : undefined
}

/** Keep the exact selectable message, including Markdown, code and the original
 * path tokens. Only the pasted-image reader can turn a local token into bytes. */
export function QueuedMessageBody({ entry, active = true }: { entry: OriginalBody; active?: boolean }) {
  if (!active) return null
  return <OriginalMessage key={entry.id} entry={entry} />
}

function OriginalMessage({ entry }: { entry: OriginalBody }) {
  const { text, inputImages } = entry
  const local = queuedImageReader(entry)
  // Use the literal branch shared with AgentReadingBody. No Markdown parser,
  // link resolution, workspace file access or conversion of an upload name to a path.
  const pictures = useMemo(() => local ? markdownImageReferences(text, undefined, false, () => false)
    .filter(image => !image.path.startsWith('//') && !image.path.includes('/../')) : [], [local, text])
  const [first, setFirst] = useState(0)
  const start = first < pictures.length ? first : 0
  return <div className="queued-message-body">
    <div className="queued-message-body__text">{text}</div>
    {pictures.length > 0 ? <div className="queued-message-body__images">
      {pictures.slice(start, start + previewCount).map(image =>
        <ConversationImage key={image.path} pasted text={image.text} path={image.path}
          label={image.path.slice(image.path.lastIndexOf('/') + 1)} readImage={readPastedImage} />)}
      {pictures.length > previewCount ? <>
        <button type="button" disabled={!start} onClick={() => setFirst(start - previewCount)}>上一组图片</button>
        <span>{start + 1}–{Math.min(start + previewCount, pictures.length)} / {pictures.length}</span>
        <button type="button" disabled={start + previewCount >= pictures.length} onClick={() => setFirst(start + previewCount)}>下一组图片</button>
      </> : null}
    </div> : inputImages?.length ? <span className="queued-message-body__attachments">
      已保留 {inputImages.length} 张图片的引用。请在原会话查看。
    </span> : null}
  </div>
}
