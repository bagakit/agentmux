import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PastedImage } from '../lib/pasted-images.js'
import type { ConversationImageReference } from '../lib/conversation-image-references.js'
import type { ReadPastedImage } from './ConversationImage.js'
import { ConversationImageViewport } from './ConversationImageViewport.js'
import { SemanticIcon } from '../theme/icons.js'

type Loaded = { path: string; reader: ReadPastedImage; image: PastedImage }

/** One open collection. Only the selected sibling adds a read, through the original reader. */
export function ConversationImageGallery({ references, initial, onInitialError, onWithdraw, readInitial = false }: {
  /** A thumbnail is not a full-size image. Request the selected original on open. */
  readInitial?: boolean
  references: readonly ConversationImageReference[]; initial: Loaded; onInitialError(): void
  onWithdraw?(key: string, hide: () => void): () => void
}) {
  const [index, setIndex] = useState(() => Math.max(0, references.findIndex(reference => reference.path === initial.path)))
  const reference = references[index]!
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [failed, setFailed] = useState<Loaded | null>(null)
  const [error, setError] = useState<{ path: string; message: string } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const needsRead = readInitial || reference.path !== initial.path
  const current = !needsRead ? initial : loaded?.path === reference.path ? loaded : null
  const latest = useRef(current); latest.current = current
  const previousButton = useRef<HTMLButtonElement>(null), nextButton = useRef<HTMLButtonElement>(null)
  const focusDirection = useRef<-1 | 1 | null>(null)
  useEffect(() => {
    let alive = true
    setLoaded(null); setError(null); setFailed(null)
    if (needsRead) initial.reader(reference.path).then(image => {
      if (!alive) return
      if (image) setLoaded({ path: reference.path, reader: initial.reader, image })
      else setError({ path: reference.path, message: '暂时无法读取这张图片。' })
    }).catch((cause: unknown) => {
      if (alive) setError({ path: reference.path, message: cause instanceof Error ? cause.message : '暂时无法读取这张图片。' })
    })
    return () => { alive = false }
  }, [reference.path, initial, attempt, needsRead])
  useLayoutEffect(() => {
    if (!loaded || loaded.path !== reference.path) return
    return onWithdraw?.(loaded.path, () => {
      setLoaded(null)
      setError({ path: loaded.path, message: 'Image unavailable. Try reading it again.' })
    })
  }, [onWithdraw, loaded, reference.path])
  useLayoutEffect(() => {
    const direction = focusDirection.current
    if (!direction) return
    focusDirection.current = null
    const preferred = direction === 1 ? nextButton.current : previousButton.current
    const other = direction === 1 ? previousButton.current : nextButton.current
    const ownerDocument = (preferred ?? other)?.ownerDocument
    const active = ownerDocument?.activeElement
    if (active === ownerDocument?.body || !active?.isConnected) (preferred?.disabled ? other : preferred)?.focus({ preventScroll: true })
  }, [index])
  const move = (direction: -1 | 1) => {
    focusDirection.current = direction
    setIndex(previous => Math.max(0, Math.min(references.length - 1, previous + direction)))
  }
  const failure = failed === current && current ? '图片无法解码。' : error?.path === reference.path ? error.message : null
  return <ConversationImageViewport key={reference.path} src={current && !failure ? current.image.dataUrl : undefined}
    alt={reference.label ?? reference.path} name={reference.label ?? reference.path.split(/[\\/]/u).at(-1) ?? 'Image'}
    onError={() => {
      if (!current || latest.current !== current) return
      if (current === initial) onInitialError()
      else setFailed(current)
    }}
    fallback={<div className="md-conversation-image__state" role="status">
      <span className="md-conversation-image__reference">{reference.text}</span>
      <span>{failure ?? 'Loading image…'}</span>
      {failure ? <button type="button" className="md-conversation-image__control" aria-label="重新读取图片" title="重新读取图片" onClick={event => { event.currentTarget.closest<HTMLElement>('.md-conversation-image__viewport')?.focus({ preventScroll: true }); setAttempt(value => value + 1) }}><SemanticIcon name="action.retry" size={16} aria-hidden="true" /></button> : null}
    </div>}
    {...(references.length > 1 ? { navigation: { index, count: references.length, previous: () => move(-1), next: () => move(1), previousButton, nextButton } } : {})} />
}
