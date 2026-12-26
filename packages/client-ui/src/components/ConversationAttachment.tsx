import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import type { ConversationImageReference } from '../lib/conversation-image-references.js'
import { SemanticIcon } from '../theme/icons.js'
import { useClientUiPlatform } from '../platform.js'
import { ConversationFileVisual } from './ConversationFileVisual.js'
import { ConversationImageGallery } from './ConversationImageGallery.js'
import * as Dialog from './Modal.js'

/** Opaque keys identify the exact attachments in reading order. The host
 * supplies originals for enlarged views independently of inline thumbnails. */
export type ConversationAttachmentGallery = {
  references: readonly ConversationImageReference[]
  readImage(key: string): Promise<{ dataUrl: string }>
  onWithdraw(key: string, hide: () => void): () => void
}

function Photo({ id, name, url, images, thumbnail, onError }: {
  id: string; name: string; url: string
  images: ConversationAttachmentGallery | undefined; thumbnail: boolean; onError(): void
}) {
  const platform = useClientUiPlatform()
  // Snapshot the sequence on open. Prepending history must not change which
  // image a position points at or repeat the selected sibling's read.
  const [gallery, show] = useState<ConversationAttachmentGallery>()
  const initial = useMemo(() => ({
    path: id, image: { dataUrl: url }, reader: gallery?.readImage ?? (async () => null)
  }), [gallery, id, url])
  return <Dialog.Root open={!!gallery} onOpenChange={open => {
    if (!open) return show(undefined)
    show(images?.references.some(ref => ref.path === id) ? images : {
      references: [{ path: id, label: name, text: name }],
      readImage: async () => initial.image, onWithdraw: () => () => {}
    })
  }}>
    <Dialog.Trigger asChild>
      <button type="button" className="md-conversation-image" title={'Enlarge ' + name}>
        <img src={url} alt={name} className="md-conversation-image__thumb" onError={onError} />
      </button>
    </Dialog.Trigger>
    <Dialog.Portal container={platform.overlayContainer() as HTMLElement}>
      <Dialog.Overlay className="md-conversation-image__overlay" />
      <Dialog.Content className="md-conversation-image__lightbox" aria-describedby={undefined}
        onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation() }}>
        {gallery && <ConversationImageGallery initial={initial} references={gallery.references}
          onInitialError={onError} onWithdraw={gallery.onWithdraw} readInitial={thumbnail} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

function Media({ file, kind, ...props }: {
  file: Blob; kind: 'image' | 'audio' | 'video'; id: string; name: string
  images: ConversationAttachmentGallery | undefined; thumbnail: boolean; onError(): void
}) {
  const [preview, setPreview] = useState<{ blob: Blob; url: string }>()
  useEffect(() => {
    const url = URL.createObjectURL(file)
    setPreview({ blob: file, url })
    return () => URL.revokeObjectURL(url)
  }, [file])
  if (preview?.blob !== file) return null
  if (kind === 'image') return <Photo {...props} url={preview.url} />
  const Player = kind
  return <Player controls src={preview.url} aria-label={props.name} onError={props.onError} />
}

function savedSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MiB'
}

type FilePreview = { format: string; content: ReactNode }

function AttachmentReader({ name, preview, onPreview, busy, save, feedback }: {
  name: string; preview: FilePreview | null; onPreview(button: HTMLButtonElement): void
  busy: boolean; save: ReactNode; feedback: ReactNode
}) {
  const platform = useClientUiPlatform()
  const trigger = useRef<HTMLButtonElement>(null)
  return <Dialog.Root open={!!preview} onOpenChange={next => {
    if (next !== !!preview && trigger.current) onPreview(trigger.current)
  }}>
    <Dialog.Trigger asChild>
      <button ref={trigger} type="button" disabled={busy} aria-label={'Preview ' + name}>Preview</button>
    </Dialog.Trigger>
    <Dialog.Portal container={platform.overlayContainer() as HTMLElement}>
      <Dialog.Overlay className="md-conversation-image__overlay" />
      <Dialog.Content className="md-conversation-image__lightbox conversation-file-reader" aria-describedby={undefined}
        onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation() }}>
        <header className="conversation-attachment__row">
          <ConversationFileVisual name={name} />
          <div>
            <Dialog.Title><bdi>{name}</bdi></Dialog.Title>
            <small>{preview?.format}</small>
          </div>
          {save}
          <Dialog.Close aria-label="Close preview"><SemanticIcon name="action.close" size={16} aria-hidden="true" /></Dialog.Close>
        </header>
        {feedback}
        {preview?.content}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

/** The host decides which bytes may be viewed or saved. A file name is a
 * label, never a filesystem path or a capability to acquire a thumbnail. */
export function ConversationAttachment({ id, name, label, kind, className = '', preview, images, filePreview,
  previewRef, thumbnail = false, busy, error, saving = false, savedBytes, saveError, onPreview, onSave, onCancelSave, onError }: {
  id: string; name: string; label?: ReactNode; kind: 'file' | 'image' | 'audio' | 'video'
  className?: string; preview?: Blob | undefined; images?: ConversationAttachmentGallery | undefined
  previewRef?: Ref<HTMLSpanElement> | undefined; thumbnail?: boolean
  /** Omit for download only. Null offers an explicit read. Clearing the result closes the reader. */
  filePreview?: FilePreview | null | undefined
  busy: false | 'thumbnail' | 'original'; error?: ReactNode
  saving?: boolean; savedBytes?: number | undefined; saveError?: ReactNode; onCancelSave?: (() => void) | undefined
  onPreview(button: HTMLButtonElement): void; onSave(button: HTMLButtonElement): void; onError(): void
}) {
  const commonFailure = typeof error === 'string' && !!error && error === saveError
  const save = saving && onCancelSave
        ? <button type="button" aria-label={'Cancel saving ' + name} onClick={onCancelSave}>Cancel</button>
        : <button type="button" disabled={saving} aria-label={'Save ' + name} title={'Save ' + name}
          onClick={event => onSave(event.currentTarget)}>
          <SemanticIcon name="action.download" size={14} aria-hidden="true" />Save
        </button>
  const feedback = <>
    {saving && <small role="status">Saving…{savedBytes !== undefined && ' ' + savedSize(savedBytes)}</small>}
    {!saving && savedBytes !== undefined && <small role="status">Saved · {savedSize(savedBytes)}</small>}
    {!commonFailure && saveError && <small role="alert">Could not save. {saveError}</small>}
  </>
  return <span ref={previewRef} className={'conversation-attachment ' + className} data-kind={kind} data-thumbnail={thumbnail || undefined}>
    <span className="conversation-attachment__row">
      <ConversationFileVisual name={name} />
      <bdi title={name}>{label ?? name}</bdi>
      {kind !== 'file' && <button type="button" disabled={busy === 'original'} aria-expanded={!!preview}
        onClick={event => onPreview(event.currentTarget)}>{preview ? 'Hide ' : 'View '}{kind}</button>}
      {kind === 'file' && filePreview !== undefined && <AttachmentReader name={name} preview={filePreview}
        onPreview={onPreview} busy={!!busy} save={save} feedback={feedback} />}
      {save}
    </span>
    {busy && <small role="status">{busy === 'thumbnail' ? 'Loading preview…' : 'Loading original…'}</small>}
    {error && <small role="alert">{commonFailure ? 'Could not preview or save.' : 'Preview unavailable.'} {error}</small>}
    {filePreview ? null : feedback}
    {preview && kind !== 'file' && <Media file={preview} id={id} kind={kind} name={name} images={images} thumbnail={thumbnail} onError={onError} />}
  </span>
}
