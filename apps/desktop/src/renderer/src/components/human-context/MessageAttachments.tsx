import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import type { ContextMessagePart, ContextSource, HumanSource, UserContextResultMap } from '@agentmux/core'
import { ConversationAttachment, type ConversationAttachmentGallery } from '@agentmux/client-ui/components/ConversationMessageCard'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../../lib/api'
import { sourceKey } from '../settings/context/ContextConversation'
import type { Message } from './inboxPages'

type Part = Extract<ContextMessagePart, { resourceId: string }>
type Attachment = { source: ContextSource; sequence: number; resourceId: string }
type Resource = UserContextResultMap['context.resource']
const media = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'], ['image/webp', 'webp'],
  ['audio/mpeg', 'mp3'], ['audio/ogg', 'ogg'], ['audio/wav', 'wav'], ['video/mp4', 'mp4']
])

export function attachmentName(part: Part) {
  return part.name?.split(/[\\/]/u).pop()?.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().replace(/^\.+/u, '') || part.kind
}

// Source revision also includes the pagination cursor and last check. Neither
// changes a displayed attachment. Host checks the actual generation and the
// exact saved version again on every read, including a save after preview.
export function mediaRevision(item: HumanSource) {
  return item.enabled && item.retention === 'full' && item.issue === null
    ? sourceKey(item.source) : JSON.stringify([sourceKey(item.source), item.enabled, item.retention, item.revision])
}

function identity({ source, sequence, resourceId }: Attachment) {
  return JSON.stringify([sourceKey(source), sequence, resourceId])
}

// The stream, thread and gallery share withdrawal notifications. There is
// deliberately no cache of bytes or authorization, including for a save.
function createReader() {
  const events = new EventTarget()
  function onWithdraw(key: string, hide: () => void) {
    events.addEventListener(key, hide)
    return () => events.removeEventListener(key, hide)
  }
  async function read(input: Attachment) {
    const key = identity(input)
    let withdrawn = false
    const stop = onWithdraw(key, () => { withdrawn = true })
    try {
      const file = await api.userContext.call('context.resource', input)
      if (withdrawn || identity(file) !== key)
        throw Error('The attachment no longer matches this message. Refresh messages and try again.')
      return file
    } catch (cause) {
      if (!withdrawn) events.dispatchEvent(new Event(key))
      throw Error(presentError(cause) || 'Could not read the attachment.')
    } finally { stop() }
  }
  return { onWithdraw, read }
}

function verifyMedia(file: Resource, kind: Part['kind']) {
  if (!media.has(file.mimeType) || !file.mimeType.startsWith(kind + '/')) throw Error('Preview unavailable for this format.')
}

function blob(file: Resource, type: string) {
  const decoded = atob(file.base64)
  const bytes = new Uint8Array(decoded.length)
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i)
  return new Blob([bytes], { type })
}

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
export function MessageMediaSession({ children }: { children: ReactNode }) {
  const [reader] = useState(createReader)
  return <Readers.Provider value={reader}>{children}</Readers.Provider>
}

const Media = createContext<{ reader: ReturnType<typeof createReader>; images: ConversationAttachmentGallery } | null>(null)

export function MessageMediaScope({ source, revision, rows, children }: {
  source: ContextSource; revision: string; rows: readonly Message[]; children: ReactNode
}) {
  const shared = useContext(Readers)
  const key = sourceKey(source)
  const reader = useMemo(() => shared ?? createReader(), [shared, revision])
  const scope = useMemo(() => {
    const inputs = new Map<string, Attachment>()
    const references: ConversationAttachmentGallery['references'][number][] = []
    for (const row of rows) {
      if (row.deleted || row.retained || row.truncated) continue
      for (const part of row.parts ?? []) {
        if (part.kind !== 'image') continue
        const input = { source, sequence: row.sequence, resourceId: part.resourceId }
        const path = identity(input)
        if (inputs.has(path)) continue
        inputs.set(path, input)
        const label = attachmentName(part)
        references.push({ path, text: label, label })
      }
    }
    const images: ConversationAttachmentGallery = {
      references, onWithdraw: reader.onWithdraw,
      async readImage(key) {
        const input = inputs.get(key)
        if (!input) throw Error('This image is no longer in this conversation.')
        const file = await reader.read(input)
        verifyMedia(file, 'image')
        return { dataUrl: 'data:' + file.mimeType + ';base64,' + file.base64 }
      }
    }
    return { reader, images }
  }, [reader, rows, key])
  return <Media.Provider value={scope}>{children}</Media.Provider>
}

export function MessageResource({ source, sequence, part, children }: {
  source: ContextSource; sequence: number; part: Part; children: ReactNode
}) {
  const scope = useContext(Media)
  const [file, preview] = useState<Blob>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const input = { source, sequence, resourceId: part.resourceId }
  const id = identity(input)
  const name = attachmentName(part)
  const reader = scope?.reader
  useLayoutEffect(() => {
    if (file) return reader?.onWithdraw(id, () => preview(undefined))
  }, [file, reader, id])

  async function open(button: HTMLButtonElement, action: 'preview' | 'save') {
    fail('')
    wait(true)
    try {
      if (!reader) throw Error('Reopen the conversation to read this attachment.')
      const data = await reader.read(input)
      if (!button.isConnected) return
      if (action === 'save') {
        download(data, name === part.kind ? name + '.' + (media.get(data.mimeType) ?? 'bin') : name)
      } else {
        verifyMedia(data, part.kind)
        preview(blob(data, data.mimeType))
      }
    } catch (cause) {
      if (button.isConnected) fail(presentError(cause) || 'Could not read the attachment.')
    } finally { wait(false) }
  }
  return <ConversationAttachment className="hi-resource" id={id} name={name} label={children} kind={part.kind}
    busy={busy} preview={file} error={error} images={scope?.images}
    onPreview={button => file ? preview(undefined) : void open(button, 'preview')}
    onSave={button => void open(button, 'save')}
    onError={() => { preview(undefined); fail('Could not display this attachment.') }} />
}
