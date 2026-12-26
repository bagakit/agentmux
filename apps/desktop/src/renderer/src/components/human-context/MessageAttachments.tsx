import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ContextMessagePart, ContextSource, HumanSource, UserContextResultMap } from '@agentmux/core'
import { ConversationAttachment, type ConversationAttachmentGallery } from '@agentmux/client-ui/components/ConversationMessageCard'
import { messageAttachmentName } from '@agentmux/client-ui/agent-markdown'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../../lib/api'
import { useWorkbenchWindowDocument } from '../../lib/workbench-document'
import { sourceKey } from '../../lib/context-source'
import type { Message } from './inboxPages'
import { filePreviewKind, originalBytes, readDocument } from './MessageFiles'
import { createImagePreviews } from './imagePreviews'

type Part = Extract<ContextMessagePart, { resourceId: string }>
type Attachment = { source: ContextSource; sequence: number; resourceId: string }
type Resource = UserContextResultMap['context.resource']
const media = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'], ['image/webp', 'webp'],
  ['audio/mpeg', 'mp3'], ['audio/ogg', 'ogg'], ['audio/wav', 'wav'], ['video/mp4', 'mp4']
])

// Source revision also includes the pagination cursor and last check. Neither
// changes a displayed attachment. Host checks the actual generation and the
// exact saved version again on every read, including a save after preview.
export function mediaRevision(item: HumanSource) {
  return item.enabled && item.retention === 'full'
    ? sourceKey(item.source) : JSON.stringify([sourceKey(item.source), item.enabled, item.retention, item.revision])
}

function identity({ source, sequence, resourceId }: Attachment) {
  return JSON.stringify([sourceKey(source), sequence, resourceId])
}

// Only an authoritative denial, retired version or mismatched response
// invalidates sibling views. A network failure leaves a valid preview alone.
function invalidates(cause: unknown) {
  return !!cause && typeof cause === 'object' && 'code' in cause &&
    (cause.code === 'CONTROL_PERMISSION_DENIED' || cause.code === 'INVALID_CONTROL_REQUEST')
}

const changed = 'The attachment no longer matches this message. Refresh messages and try again.'
function createReader(source?: string) {
  const events = new EventTarget()
  const previews = createImagePreviews()
  let policy: string | undefined
  let generation = 0
  function revise(revision: string) {
    if (policy === revision) return
    policy = revision
    generation++
    previews.reset()
  }
  function onWithdraw(key: string, hide: (reason: string) => void) {
    const listener = (event: Event) => hide((event as CustomEvent<string>).detail)
    events.addEventListener(key, listener)
    return () => events.removeEventListener(key, listener)
  }
  async function guarded<T>(input: Attachment, operation: () => Promise<T>, abort?: () => void) {
    const started = generation
    const key = identity(input)
    let withdrawn = false
    const stop = onWithdraw(key, () => { withdrawn = true; abort?.() })
    try {
      const result = await operation()
      if (withdrawn || started !== generation) throw Error(changed)
      return result
    } catch (cause) {
      const reason = presentError(cause) || 'Could not read the attachment.'
      if (!withdrawn && started === generation && invalidates(cause)) {
        previews.withdraw(key)
        events.dispatchEvent(new CustomEvent(key, { detail: reason }))
      }
      throw Error(reason)
    } finally { stop() }
  }
  function read(input: Attachment, purpose?: 'preview') {
    return guarded(input, async () => {
      const file = await api.userContext.call('context.resource', purpose ? { ...input, purpose } : input)
      if (identity(file) !== identity(input) || file.purpose !== purpose) throw Object.assign(Error(changed), { code: 'INVALID_CONTROL_REQUEST' })
      return file
    })
  }
  return { source, onWithdraw, read, guarded, previews, revise }
}

function verifyMedia(file: Resource, kind: Part['kind']) {
  if (!media.has(file.mimeType) || !file.mimeType.startsWith(kind + '/')) throw Error('Preview unavailable for this format.')
}

function blob(file: Resource, type: string) {
  return new Blob([originalBytes(file)], { type })
}

// Web readers without the desktop save bridge keep bounded inline downloads.
function download(file: Resource, name: string) {
  const url = URL.createObjectURL(blob(file, 'application/octet-stream'))
  try {
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = name
    anchor.click()
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000) }
}

// A conversation can keep a hidden timeline, a results page and a located
// message mounted together. Revocation follows the attachment across them.
const Readers = createContext<ReturnType<typeof createReader> | null>(null)
export function MessageMediaSession({ source, children }: { source?: ContextSource | undefined; children: ReactNode }) {
  const parent = useContext(Readers)
  const key = source && sourceKey(source)
  const reader = useMemo(() => parent && parent.source === key ? parent : createReader(key), [key, parent])
  return <Readers.Provider value={reader}>{children}</Readers.Provider>
}

type MediaPolicy = {
  autoImages: boolean
  previewRevision: string | undefined
  reader: ReturnType<typeof createReader>
}
type GalleryRow = Pick<Message, 'sequence' | 'parts' | 'deleted' | 'retained' | 'truncated'>
const Media = createContext<MediaPolicy & {
  rows: readonly GalleryRow[]
  sourceId: string
  gallery(id: string, index: number, input: Attachment, name: string): { path: string; images: ConversationAttachmentGallery }
} | null>(null)

export function MessageMediaScope({ source, revision, rows, children, previewRevision, autoImages = false }: {
  autoImages?: boolean; previewRevision?: string; source: ContextSource; revision: string; rows: readonly Message[]; children: ReactNode
}) {
  const shared = useContext(Readers)
  const reader = useMemo(() => shared ?? createReader(), [shared, revision])
  useLayoutEffect(() => reader.revise(revision), [reader, revision])
  return <GalleryScope source={source} rows={rows} reader={reader} autoImages={autoImages} previewRevision={previewRevision}>
    {children}
  </GalleryScope>
}

export function ExpandedMessageGallery({ source, sequence, parts, children }: {
  source: ContextSource; sequence: number; parts: Message['parts']; children: ReactNode
}) {
  const scope = useContext(Media)
  const rows = useMemo(() => {
    if (!parts?.some(part => part.kind === 'image')) return
    const full = { sequence, parts, truncated: false }
    // Only splice into a list which actually owns this exact preview.
    // Search results and separate conversations keep their original bounds.
    if (!scope || scope.sourceId !== sourceKey(source)) return [full]
    const index = scope.rows.findIndex(row => row.sequence === sequence && row.truncated && !row.deleted && !row.retained)
    if (index < 0) return [full]
    const visible = scope.rows.slice()
    visible[index] = full
    return visible
  }, [sequence, parts, scope, source])
  if (!scope || !rows) return children
  return <GalleryScope {...scope} source={source} rows={rows}>{children}</GalleryScope>
}

function GalleryScope({ source, rows, reader, autoImages, previewRevision, children }: MediaPolicy & {
  source: ContextSource; rows: readonly GalleryRow[]; children: ReactNode
}) {
  const key = sourceKey(source)
  const scope = useMemo(() => {
    const inputs = new Map<string, Attachment>()
    const aliases = new Map<string, string>()
    const references: ConversationAttachmentGallery['references'][number][] = []
    for (const row of rows) {
      if (row.deleted || row.retained || row.truncated) continue
      let previous: { id: string; index: number; path: string } | undefined
      for (const [index, part] of (row.parts ?? []).entries()) {
        if (part.kind !== 'image') continue
        const input = { source, sequence: row.sequence, resourceId: part.resourceId }
        // A, B, A has three reading positions and two underlying resources.
        // Preserve the existing single stop for adjacent duplicate references.
        const id = identity(input)
        const path = id + ':' + index
        if (inputs.has(path) || aliases.has(path)) continue
        if (previous?.id === id && previous.index === index - 1) {
          aliases.set(path, previous.path)
          previous.index = index
          continue
        }
        previous = { id, index, path }
        inputs.set(path, input)
        const label = messageAttachmentName(part)
        references.push({ path, text: label, label })
      }
    }
    async function original(input: Attachment) {
      const file = await reader.read(input)
      verifyMedia(file, 'image')
      return { dataUrl: 'data:' + file.mimeType + ';base64,' + file.base64 }
    }
    const images: ConversationAttachmentGallery = {
      references, onWithdraw(path, hide) {
        const input = inputs.get(path)
        return input ? reader.onWithdraw(identity(input), hide) : () => {}
      },
      async readImage(key) {
        const input = inputs.get(key)
        if (!input) throw Error('This image is no longer in this conversation.')
        return original(input)
      }
    }
    function gallery(id: string, index: number, input: Attachment, name: string) {
      const key = id + ':' + index
      const path = aliases.get(key) ?? key
      if (inputs.has(path)) return {path, images}
      return { path: id, images: {references: [{ path: id, text: name, label: name }],
        onWithdraw: reader.onWithdraw, readImage: () => original(input) } }
    }
    return { reader, gallery, autoImages, previewRevision, rows, sourceId: key }
  }, [reader, autoImages, previewRevision, rows, key])
  return <Media.Provider value={scope}>{children}</Media.Provider>
}

export function MessageResource({ source, sequence, part, index, children }: {
  source: ContextSource; sequence: number; part: Part; index: number; children: ReactNode
}) {
  const scope = useContext(Media)
  const [view, preview] = useState<{ bytes?: Blob; file?: ReturnType<typeof readDocument>; thumbnail?: boolean; loading?: 'thumbnail' | 'original'; error?: string }>({})
  const document = useWorkbenchWindowDocument() ?? undefined
  const [save, setSave] = useState<{ busy?: boolean; error?: string; controller?: AbortController; bytes?: number }>({})
  const [manual, takeOver] = useState(false)
  const target = useRef<HTMLSpanElement>(null)
  const input = { source, sequence, resourceId: part.resourceId }
  const id = identity(input)
  const name = messageAttachmentName(part)
  const kind = part.kind === 'file' ? filePreviewKind(name) ?? 'file' : part.kind
  const reader = scope?.reader
  const previewRevision = scope?.previewRevision
  const auto = scope?.autoImages && part.kind === 'image' && !manual
  useLayoutEffect(() => reader?.onWithdraw(id, reason => {
    takeOver(true)
    preview(current => current.loading || current.bytes || current.file ? { error: reason } : {})
  }), [reader, id])
  useLayoutEffect(() => {
    const node = target.current
    if (!node || !reader || !auto || view.thumbnail) return
    const stop = reader.previews.observe(node, {
      key: id, revision: previewRevision,
      async load() {
        const data = await reader.read(input, 'preview')
        verifyMedia(data, 'image')
        return blob(data, data.mimeType)
      },
      receive(result) {
        if ('loading' in result) preview({ loading: 'thumbnail' })
        else if ('image' in result) preview({ bytes: result.image, thumbnail: true })
        else preview({ error: presentError(result.error) || 'Try opening the original.' })
      }
    })
    return () => {
      stop()
      preview(current => current.loading === 'thumbnail' ? {} : current)
    }
    // id includes the original source, message version and resource.
  }, [reader, id, auto, previewRevision])

  async function open(button: HTMLButtonElement, action: 'preview' | 'save') {
    if (action === 'save') setSave({ busy: true })
    else preview({ loading: 'original' })
    try {
      if (!reader) throw Error('Reopen the conversation to read this attachment.')
      // A virtual row may be recycled while saving. An explicit download
      // belongs to this request and the owning document, not the button.
      const saveResource = api.userContext.saveResource
      if (action === 'save' && saveResource) {
        const controller = new AbortController()
        setSave({ busy: true, controller })
        const progress = (bytes: number) => setSave({ busy: true, controller, bytes })
        // A thumbnail may be re-encoded. Only a verified original can
        // supply a missing suffix without an extra fetch or a format guess.
        const suffix = !part.name && !view.thumbnail && view.bytes && media.get(view.bytes.type)
        const result = await reader.guarded(input,
          () => saveResource(input, suffix ? name + '.' + suffix : name, progress, controller.signal, document), () => controller.abort())
        // A previous preview failure may recommend Save. Retire that prompt
        // only after a confirmed save. Cancellation and failure keep its retry.
        if (result.status === 'saved') preview(current => current.error ? {} : current)
        setSave(result.status === 'saved' ? { bytes: result.bytes } : {})
        return
      }
      const data = await reader.read(input)
      if (action === 'save') {
        download(data, name === part.kind ? name + '.' + (media.get(data.mimeType) ?? 'bin') : name)
        setSave({})
      } else if (button.isConnected) {
        if (kind === 'text' || kind === 'pdf') preview({ file: readDocument(data, kind, name) })
        else {
          verifyMedia(data, kind)
          preview({ bytes: blob(data, data.mimeType), thumbnail: false })
        }
      }
    } catch (cause) {
      if (!target.current?.isConnected) return
      const error = presentError(cause) || 'Could not read the attachment.'
      if (action === 'save') setSave({ error })
      else preview({ error })
    }
  }
  const image = part.kind === 'image' ? scope?.gallery(id, index, input, name) : undefined
  return <ConversationAttachment className="hi-resource" id={image?.path ?? id} name={name} label={children}
    kind={kind === 'text' || kind === 'pdf' ? 'file' : kind}
    filePreview={kind === 'text' || kind === 'pdf' ? view.file ?? null : undefined}
    savedBytes={save.bytes} onCancelSave={save.controller && (() => save.controller?.abort())}
    busy={view.loading ?? false} preview={view.bytes} error={save.controller ? undefined : view.error} saving={!!save.busy} saveError={save.error}
    images={image?.images} previewRef={target} thumbnail={!!view.thumbnail}
    onPreview={button => {
      takeOver(true)
      if (view.bytes || view.file) preview({})
      else void open(button, 'preview')
    }}
    onSave={button => void open(button, 'save')}
    onError={() => { takeOver(true); preview({ error: 'Could not display this attachment.' }) }} />
}
