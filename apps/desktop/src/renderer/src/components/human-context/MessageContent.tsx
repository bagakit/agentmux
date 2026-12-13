import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { ContextMessagePart, ContextSource, UserContextResultMap } from '@agentmux/core'
import { parseHttpLinkUrl } from '@agentmux/client-ui/link-url'
import { terminalUriTokens } from '@agentmux/client-ui/terminal-path-link'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { api } from '../../lib/api'
import { terminalHttpLinkText } from '../../lib/terminal-http-link'
import { sourceKey } from '../settings/context/ContextConversation'

// Highlight text nodes after tokenization, without changing link targets,
// attachment labels, or the original message used for copying.
export const MatchTerm = createContext('')

export function MatchText({ text }: { text: string }) {
  const term = useContext(MatchTerm)
  if (!term) return text
  const at = text.toLowerCase().indexOf(term)
  if (at < 0) return text
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + term.length)}</mark>{text.slice(at + term.length)}</>
}

function MessageLink({ text, href }: { text: string; href: string }) {
  const [error, fail] = useState('')
  const url = parseHttpLinkUrl(href)
  if (!url) return text
  const { username, password } = new URL(url)
  if (username || password) return text
  return <>
    <button type="button" className="hi-url" role="link" title={url}
      onClick={() => {
        fail('')
        void api.ui.openExternal(url).catch(cause => fail(presentError(cause) || 'Could not open this link.'))
      }}><MatchText text={text || href} /></button>
    {error && <small role="alert">{error}</small>}
  </>
}

// Use the same boundaries as terminal prose but never turn a file path, object
// reference or an unfinished preview into a navigation action.
function linkText(text: string) {
  if (!/https?:\/\//iu.test(text)) return <MatchText text={text} />
  const parts: ReactNode[] = []
  let end = 0
  for (const token of terminalUriTokens(text)) {
    const href = terminalHttpLinkText(token.text)
    if (!href) continue
    parts.push(<MatchText key={end} text={text.slice(end, token.index)} />, <MessageLink key={'url-' + token.index} text={href} href={href} />)
    end = token.index + href.length
  }
  return [...parts, <MatchText key={end} text={text.slice(end)} />]
}

type ResourcePart = Extract<ContextMessagePart, { resourceId: string }>
type Resource = UserContextResultMap['context.resource']
type MessageRef = { source: ContextSource; sequence: number }
// The same attachment can be open in both the thread and the stream. Keep
// only a notification channel, never file data or an authorization cache.
export const PreviewRevocations = createContext<EventTarget | null>(null)
const media = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'], ['image/webp', 'webp'],
  ['audio/mpeg', 'mp3'], ['audio/ogg', 'ogg'], ['audio/wav', 'wav'], ['video/mp4', 'mp4']
])

function resourceUrl(file: Resource, type: string) {
  const decoded = atob(file.base64)
  const bytes = new Uint8Array(decoded.length)
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i)
  return URL.createObjectURL(new Blob([bytes], { type }))
}

function download(file: Resource, name: string) {
  const url = resourceUrl(file, 'application/octet-stream')
  try {
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = name
    anchor.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

function MediaPreview({ file, label, onError }: { file: Resource; label: string; onError(): void }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const src = resourceUrl(file, file.mimeType)
    setUrl(src)
    return () => URL.revokeObjectURL(src)
  }, [file])
  if (!url) return null
  if (file.mimeType.startsWith('image/')) return <img src={url} alt={label} onError={onError} />
  const Player = file.mimeType.startsWith('audio/') ? 'audio' : 'video'
  return <Player controls src={url} aria-label={label} onError={onError} />
}

function MessageResource({ part, source, sequence }: MessageRef & { part: ResourcePart }) {
  const [file, preview] = useState<Resource>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const name = part.name?.split(/[\\/]/u).pop()?.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().replace(/^\.+/u, '')
  const label = name || part.kind
  const revocations = useContext(PreviewRevocations)
  const key = JSON.stringify([sourceKey(source), sequence, part.resourceId])
  useEffect(() => {
    if (!file || !revocations) return
    const hide = () => preview(undefined)
    revocations.addEventListener(key, hide)
    return () => revocations.removeEventListener(key, hide)
  }, [file, revocations, key])
  async function open(button: HTMLButtonElement, action: 'preview' | 'save') {
    fail('')
    wait(true)
    try {
      // Each save has its own authorization and current-version check. The
      // preview is display-only and cannot be reused as a download receipt.
      const data = await api.userContext.call('context.resource', { source, sequence, resourceId: part.resourceId })
      if (!button.isConnected) return
      if (sourceKey(data.source) !== sourceKey(source) || data.sequence !== sequence || data.resourceId !== part.resourceId)
        throw Error('The attachment no longer matches this message. Refresh messages and try again.')
      const extension = media.get(data.mimeType)
      if (action === 'save') download(data, name || part.kind + '.' + (extension ?? 'bin'))
      else if (extension && data.mimeType.startsWith(part.kind + '/')) preview(data)
      else fail('Preview unavailable for this format.')
    } catch (cause) {
      if (!button.isConnected) return
      revocations?.dispatchEvent(new Event(key))
      preview(undefined)
      fail(presentError(cause) || 'Could not read the attachment.')
    } finally {
      wait(false)
    }
  }
  return <span className="hi-resource">
    <SemanticIcon name={part.kind === 'image' ? 'object.image' : 'object.file'} size={15} aria-hidden="true" />
    <bdi title={label}><MatchText text={label} /></bdi>
    {busy && <small role="status">Loading…</small>}
    {part.kind !== 'file' && <button className="hi-link" disabled={busy} aria-expanded={!!file}
      onClick={e => file ? preview(undefined) : void open(e.currentTarget, 'preview')}>{file ? 'Hide ' : 'View '}{part.kind}</button>}
    <button className="hi-link" disabled={busy} aria-label={'Save ' + label} onClick={e => void open(e.currentTarget, 'save')}>
      <SemanticIcon name="action.download" size={13} aria-hidden="true" />Save
    </button>
    {error && <small role="alert">{error}</small>}
    {file && <MediaPreview file={file} label={label}
      onError={() => { preview(undefined); fail('Could not display this attachment.') }} />}
  </span>
}

/** Parts are a connector projection, never provider HTML or an executable card. */
export function MessageContent({ source, sequence, text, parts }: MessageRef & { text: string; parts: ContextMessagePart[] | undefined }) {
  if (!parts?.length) return linkText(text)
  return parts.map((part, index) => {
    if (part.kind === 'text') return <span key={index}>{linkText(part.text)}</span>
    if (part.kind === 'link') return <MessageLink key={index} text={part.text} href={part.href} />
    return <MessageResource key={index + ':' + part.resourceId} source={source} sequence={sequence} part={part} />
  })
}
