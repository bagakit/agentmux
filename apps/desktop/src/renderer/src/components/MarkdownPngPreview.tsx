import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { MarkdownPngRequest } from '@agentmux/client-ui/platform'
import { Button } from '@agentmux/client-ui/components/Button'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { useClientUiOverlayHost } from '@agentmux/client-ui/overlay-host'
import { CONVERSATION_IMAGE_TEMPLATES, IMAGE_TEMPLATE_NAMES, type ConversationImageTemplate as Template } from '../../../shared/conversation-image-template'
import type { BrowserPng } from '../../../shared/contracts'
import { api } from '../lib/api'
import { drawTemplateSwatch, type ImageStyle } from '../lib/markdown-png-style'
import { renderMarkdownPng } from '../lib/markdown-png'
import { composeScreenshot } from './image-annotation/compose'
import type { ImageAnnotationInput } from './image-annotation/types'
import './markdown-png-preview.css'

type Editor = typeof import('./image-annotation/ImageAnnotationEditor').ImageAnnotationEditor
type Marks = Pick<ImageAnnotationInput, 'shapes' | 'crop' | 'displayWidth' | 'displayHeight'>
type Preview = { template: Template; original: BrowserPng; output: BrowserPng }
type Destination = 'copy' | 'save'

function Swatch({ template }: { template: Template }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => { drawTemplateSwatch(canvas.current!, template) }, [template])
  return <canvas ref={canvas} width={144} height={60} aria-hidden="true" />
}

async function prepare(request: MarkdownPngRequest & { style: ImageStyle }, template: Template, signal: AbortSignal, marks?: Marks) {
  const document = request.trigger.ownerDocument
  const original = await renderMarkdownPng(request.block, document, signal, { ...request.style, template })
  const image = document.createElement('img')
  image.src = original.dataUrl
  await image.decode()
  signal.throwIfAborted()
  if (!marks) return { template, original, output: original }
  if (original.width !== marks.displayWidth || original.height !== marks.displayHeight) {
    throw new Error('Image size changed. Cannot restore annotations to this template.')
  }
  const output = await composeScreenshot({ ...marks, image, document, outputScale: 1 })
  return { template, original, output }
}

export function MarkdownPngPreview({ request, onClose }: { request: MarkdownPngRequest & { style: ImageStyle }; onClose(): void }) {
  const host = useClientUiOverlayHost()
  const dialog = useRef<HTMLDialogElement>(null)
  const annotate = useRef<HTMLButtonElement>(null)
  const group = useId()
  const [preview, setPreview] = useState<Preview>()
  const [pending, setPending] = useState<Template | null>(request.style.template)
  const [retry, setRetry] = useState<Template>()
  const [Editor, setEditor] = useState<Editor>()
  const [issue, setIssue] = useState('')
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState('')
  const [actual, setActual] = useState(false)
  const [discard, setDiscard] = useState(false)
  // Only retain vector edits across template changes. Never cache six full-resolution canvases.
  const drafts = useRef(new Map<Template, Marks>())
  const unsaved = useRef(new Set<Template>())
  const owner = request.trigger.ownerDocument
  const showError = useCallback((error: unknown) => setIssue(presentError(error)), [])
  const unavailable = !!pending || busy || !preview
  const selected = pending ?? preview?.template
  useLayoutEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    modal.querySelector<HTMLInputElement>('input:checked')?.focus({ preventScroll: true })
    return () => { modal.close(); if (request.trigger.isConnected) request.trigger.focus({ preventScroll: true }) }
  }, [request])
  useEffect(() => {
    if (!pending) return
    const lifetime = new AbortController()
    void prepare(request, pending, lifetime.signal, drafts.current.get(pending)).then(result => {
      if (lifetime.signal.aborted) return
      setPreview(result)
      setPending(null)
    }).catch(error => {
      if (lifetime.signal.aborted) return
      setPending(null)
      setRetry(pending)
      showError(error)
    })
    return () => lifetime.abort()
  }, [request, pending, showError])

  function resetFeedback() { setIssue(''); setReceipt(''); setRetry(undefined) }
  function choose(template: Template) {
    resetFeedback()
    setActual(false)
    setPending(template === preview?.template ? null : template)
  }
  function close() {
    if (busy || Editor) return
    if (discard) keepEditing()
    else if (unsaved.current.size) setDiscard(true)
    else onClose()
  }
  function keepEditing() {
    setDiscard(false)
    owner.defaultView?.requestAnimationFrame(() => dialog.current?.querySelector<HTMLInputElement>('input:checked')?.focus({ preventScroll: true }))
  }
  async function edit() {
    setBusy(true)
    resetFeedback()
    try {
      const { ImageAnnotationEditor } = await import('./image-annotation/ImageAnnotationEditor')
      setEditor(() => ImageAnnotationEditor)
    } catch (error) { showError(error) }
    finally { setBusy(false) }
  }
  function back() {
    setEditor(undefined)
    setActual(false)
    owner.defaultView?.requestAnimationFrame(() => annotate.current?.focus({ preventScroll: true }))
  }
  async function deliver(png: BrowserPng, destination: Destination) {
    if (destination === 'save') {
      const result = await api.ui.exportScreenshot({ image: png, capturedAt: Date.now() })
      if (result.status === 'cancelled') return false
      if (result.status !== 'saved') throw new Error(result.message)
      setReceipt('PNG saved · ' + result.path)
    } else {
      await api.ui.writeClipboardImage(png)
      setReceipt('PNG copied')
    }
    return true
  }
  async function finish(destination?: Destination, input?: ImageAnnotationInput) {
    if (!preview || unavailable || discard) return
    const { template, original } = preview
    setBusy(true)
    resetFeedback()
    try {
      const marked = input && (input.shapes.length || input.crop)
      const output = !input ? preview.output : marked
        ? await composeScreenshot({ ...input, document: owner, outputScale: 1 }) : original
      if (destination && !await deliver(output, destination)) return
      if (input) {
        if (marked) {
          const { shapes, crop, displayWidth, displayHeight } = input
          drafts.current.set(template, { shapes, crop, displayWidth, displayHeight })
          if (output.dataUrl !== preview.output.dataUrl) unsaved.current.add(template)
        } else {
          drafts.current.delete(template)
          unsaved.current.delete(template)
        }
        setPreview({ template, original, output })
        back()
      }
      if (destination) unsaved.current.delete(template)
    } catch (error) { showError(error) }
    finally { setBusy(false) }
  }

  return createPortal(<dialog ref={dialog} className="markdown-png-preview" aria-label="PNG preview"
    onCancel={event => { event.preventDefault(); close() }}
    onKeyDown={event => {
      if (Editor || event.defaultPrevented || isImeOwnedKeyboardEvent(event)) return
      // A repeated native dialog cancel can be non-cancelable. Keep the modal
      // open until close() resolves any unsaved template annotations.
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) close()
        return
      }
      if (discard) return
      const key = event.key.toLowerCase()
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && (key === 'c' || key === 's')) {
        event.preventDefault()
        if (!event.repeat) void finish(key === 'c' ? 'copy' : 'save')
      }
    }}>
    {Editor && preview ? <Editor image={preview.original} ownerDocument={owner} title="Annotate" initialTool="select"
      {...(drafts.current.has(preview.template) ? { initialState: drafts.current.get(preview.template)! } : {})}
      busy={busy} busyLabel="Preparing…" documentStatus={issue} onError={showError}
      onCancel={() => { if (!busy) { resetFeedback(); back() } }}
      onApply={input => finish(undefined, input)} onComplete={input => finish('copy', input)} onSavePng={input => finish('save', input)} />
      : <div className="png-export">
        <header inert={discard}>
          <strong>Export image</strong>
          {preview && <span>{preview.output.width} × {preview.output.height}</span>}
          <Button ref={annotate} disabled={unavailable} onClick={edit}><SemanticIcon name="action.edit" size={14} />Annotate</Button>
          <Button aria-label="Close preview" title="Close (Esc)" disabled={busy} onClick={close}><SemanticIcon name="action.close" size={16} /></Button>
        </header>
        <div className="png-export__stage" inert={discard} aria-busy={!!pending}>
          {preview && <button type="button" className="png-export__zoom" data-actual={actual} aria-label={actual ? 'Fit image' : 'Actual image size'}
            title={actual ? 'Fit image' : 'View at 100%'} disabled={unavailable} onClick={() => setActual(!actual)}>
            <img alt="PNG preview" draggable={false} src={preview.output.dataUrl} />
          </button>}
          {pending && <span role="status">Preparing {IMAGE_TEMPLATE_NAMES[pending]}…</span>}
        </div>
        {discard ? <div className="png-export__notice" role="alert">
          <span>Discard unsaved annotations on {[...unsaved.current].map(id => IMAGE_TEMPLATE_NAMES[id]).join(', ')}?</span>
          <Button autoFocus onClick={keepEditing}>Keep editing</Button>
          <Button variant="danger" onClick={onClose}>Discard &amp; close</Button>
        </div> : (issue || receipt) && <div className="png-export__notice" role={issue ? 'alert' : 'status'}>
          <span>{retry && IMAGE_TEMPLATE_NAMES[retry] + ' · '}{issue || receipt}</span>
          {retry && <Button onClick={() => choose(retry)}>Retry preview</Button>}
        </div>}
        <footer inert={discard}>
          <fieldset aria-label="Template for this export only" disabled={busy}>
            {CONVERSATION_IMAGE_TEMPLATES.map(id => <label key={id} title={IMAGE_TEMPLATE_NAMES[id] + (id === request.style.template ? ' · Default' : ' · This export only')}>
              <input type="radio" name={group} value={id} checked={selected === id} onChange={() => choose(id)} />
              <Swatch template={id} />
              <span>{IMAGE_TEMPLATE_NAMES[id]}</span>
              {drafts.current.has(id) && <SemanticIcon name="action.edit" size={11} aria-label="Annotated" />}
            </label>)}
          </fieldset>
          <div className="png-export__actions">
            <span>This export only</span>
            <Button disabled={unavailable} onClick={() => finish('copy')}><SemanticIcon name="action.copy" size={14} />Copy PNG</Button>
            <Button variant="primary" aria-label="Save PNG" disabled={unavailable} onClick={() => finish('save')}>
              <SemanticIcon name="action.save-image" size={15} />Save PNG
            </Button>
          </div>
        </footer>
      </div>}
  </dialog>, host?.overlayContainer() ?? owner.body)
}
