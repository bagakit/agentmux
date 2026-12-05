import { useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import recallReturn from '@agentmux/client-ui/brand/illustrations/concepts/recall-return.avif'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { revealInFileManagerLabel } from '../lib/host-platform'
import { SurfaceState } from './SurfaceState'
import '../styles/editor-unavailable.css'

type FailureProps = {
  fileName: string
  note: boolean
  source: 'Source' | 'Local' | 'Remote' | 'Unconfirmed'
  missing: boolean
  code?: string | undefined
  title?: string | undefined
  retryLabel?: string | undefined
  onRetry?: (() => void) | undefined
  onPreview?: (() => void) | undefined
  onReveal?: (() => void) | undefined
}

// Only known protocol categories can enter a shared report. Even an error code
// can contain a path or a provider's free-form diagnostic.
const explanations = new Map([
  ['WORKSPACE_FILE_HOST_UNCONFIRMED', 'Check the current SSH connection before reading this file.'],
  ['WORKSPACE_FILE_HOST_CHANGED', 'The original SSH connection changed. Restore it in Settings to check this file.'],
  ['WORKSPACE_FILE_WORKER_UNAVAILABLE', 'The file reader could not start. Check the installation and retry.'],
  ['WORKSPACE_FILE_IS_DIRECTORY', 'This location points to a folder. Check the original file name.'],
  ['WORKSPACE_FILE_READ_FAILED', 'The file reader could not finish. Try reading the original again.'],
  ['WORKSPACE_FILE_RESOURCE_UNAVAILABLE', 'Reconnect the original workspace and retry.'],
  ['FILE_SOURCE_MAPPING_CHANGED', 'The source folder changed. Check the original folder and retry.'],
  ['FILE_SOURCE_UNAVAILABLE', 'Reconnect the original source and retry.'],
  ['FILE_SOURCE_BINDING_CHANGED', 'The file source changed during the read. Retry to check the current source.'],
  ['EACCES', 'Check read access to this file and retry.'],
  ['EPERM', 'Check read access to this file and retry.'],
  ['ENOENT', 'Check that the original folder and file are still available.'],
  ['ENOSPC', 'Free up disk space and retry.'],
  ['EIO', 'Check the drive containing the original file and retry.']
])

export function EditorUnavailableState({
  fileName, note, source, missing, code, title, onRetry, retryLabel, onPreview, onReveal
}: FailureProps) {
  const [copy, setCopy] = useState<'idle' | 'pending' | 'copied' | 'manual'>('idle')
  const report = useRef<HTMLPreElement>(null)
  const object = note ? 'Recall note' : 'File'
  const explanation = code && explanations.get(code)
  const diagnostic = [
    'AgentMux · ' + object,
    'Operation: Read original file',
    'Source: ' + source,
    'Result: ' + (missing ? 'Not found at this location' : 'Read failed'),
    'Code: ' + (missing ? 'FILE_NOT_FOUND' : explanation ? code : 'UNCONFIRMED')
  ].join('\n')
  async function copyReport() {
    setCopy('pending')
    const copied = await copyTextToClipboard(diagnostic, () => {
      const details = report.current?.closest('details')
      if (details) details.open = true
      const text = report.current
      if (text) {
        text.focus()
        text.ownerDocument.getSelection()?.selectAllChildren(text)
      }
    })
    setCopy(copied ? 'copied' : 'manual')
  }
  return <SurfaceState className="editor-unavailable"
    identity={note ? <img className="editor-unavailable__art" alt="" src={recallReturn} /> : null}
    eyebrow={<span className="editor-unavailable__target"><strong>AgentMux</strong><span aria-hidden="true">/</span>{note && <>Recall<span aria-hidden="true">/</span></>}<bdi>{fileName}</bdi></span>}
    title={<span role="alert">{title ?? (note ? 'Couldn’t open this note' : 'Couldn’t open this file')}</span>}
    description={missing ? 'No file was found at this location. Check the original folder and retry.' : explanation || 'Check the original location and try reading the file again.'}
    actions={<>
      {onRetry && <Button variant="primary" onClick={onRetry}><SemanticIcon name="action.refresh" size={14} />{retryLabel ?? 'Retry'}</Button>}
      <Button onClick={() => void copyReport()} disabled={copy === 'pending'}>
        <SemanticIcon name={copy === 'copied' ? 'action.confirm' : 'action.copy'} size={14} />
        <span role="status">{copy === 'copied' ? 'Diagnostics copied' : 'Copy diagnostics'}</span>
      </Button>
      {onPreview && <Button onClick={onPreview}>Preview saved file</Button>}
      {onReveal && <Button onClick={onReveal}><SemanticIcon name="object.folder-open" size={14} />{revealInFileManagerLabel()}</Button>}
    </>}
    body={copy === 'manual' ? <span role="status">Couldn’t copy. Copy the selected diagnostics manually.</span> : undefined}
    details={{ summary: 'Diagnostics', content: <pre ref={report} tabIndex={0}>{diagnostic}</pre> }}
  />
}
