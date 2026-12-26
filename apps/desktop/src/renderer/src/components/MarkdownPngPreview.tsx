import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { MarkdownPngRequest } from '@agentmux/client-ui/platform'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { useClientUiOverlayHost } from '@agentmux/client-ui/overlay-host'
import { api } from '../lib/api'
import type { ImageStyle } from '../lib/markdown-png-style'
import { renderMarkdownPng } from '../lib/markdown-png'
import { ImageAnnotationEditor } from './image-annotation/ImageAnnotationEditor'
import { composeScreenshot } from './image-annotation/compose'
import type { BrowserPng } from '../../../shared/contracts'
import type { ImageAnnotationInput } from './image-annotation/types'
import './markdown-png-preview.css'

export function MarkdownPngPreview({ request, onClose }: { request: MarkdownPngRequest & { style: ImageStyle }; onClose(): void }) {
  const host = useClientUiOverlayHost()
  const dialog = useRef<HTMLDialogElement>(null)
  const [image, setImage] = useState<BrowserPng | null>(null)
  const [issue, setIssue] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState('')
  const owner = request.trigger.ownerDocument
  const showError = useCallback((error: unknown) => setIssue(presentError(error)), [])
  useLayoutEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    return () => { modal.close(); if (request.trigger.isConnected) request.trigger.focus({ preventScroll: true }) }
  }, [request])
  useEffect(() => {
    const lifetime = new AbortController()
    setIssue(''); setImage(null); setReceipt('')
    void renderMarkdownPng(request.block, owner, lifetime.signal, request.style).then(result => {
      if (!lifetime.signal.aborted) setImage(result)
    }).catch(error => { if (!lifetime.signal.aborted) showError(error) })
    return () => lifetime.abort()
  }, [request, owner, attempt, showError])

  async function deliver(input: ImageAnnotationInput, output: 'copy' | 'save') {
    setBusy(true); setIssue(''); setReceipt('')
    try {
      const png = image && !input.shapes.length && !input.crop ? image : await composeScreenshot({ ...input, document: owner, outputScale: 1 })
      if (output === 'save') {
        const result = await api.ui.exportScreenshot({ image: png, capturedAt: Date.now() })
        if (result.status === 'cancelled') return false
        if (result.status !== 'saved') throw new Error(result.message)
        setReceipt('PNG saved · ' + result.path)
      } else {
        await api.ui.writeClipboardImage(png)
        setReceipt('PNG copied')
      }
      return true
    } catch (error) { showError(error); return false }
    finally { setBusy(false) }
  }
  return createPortal(<dialog ref={dialog} className="markdown-png-preview" aria-label="PNG preview"
    onCancel={event => { event.preventDefault(); if (!image) onClose() }}>
    {image ? <ImageAnnotationEditor image={image} ownerDocument={owner} title="PNG preview" initialTool="select"
      busy={busy} busyLabel="Preparing PNG…" copied={receipt} documentStatus={issue} onError={showError}
      onCancel={onClose} onComplete={input => deliver(input, 'copy')} onSavePng={input => deliver(input, 'save')} />
      : <div className="markdown-png-preview__loading">
        <p role={issue ? 'alert' : 'status'}>{issue || 'Preparing PNG preview…'}</p>
        <div>{issue ? <Button type="button" onClick={() => setAttempt(previous => previous + 1)}>Retry preview</Button> : null}
          <Button type="button" onClick={onClose}>Cancel</Button></div>
      </div>}
  </dialog>, host?.overlayContainer() ?? owner.body)
}
