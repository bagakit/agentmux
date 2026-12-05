import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { autoUpdate, computePosition, hide, offset, shift, size } from '@floating-ui/dom'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { NoteAuthorVisibility } from '@agentmux/client-ui/components/NoteBlockAuthors'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { NotebookActor } from '@agentmux/core/notebook-catalog'
import { api } from '../lib/api'
import { documentKey } from '../lib/workbench-tabs'
import { useAppStore } from '../store'
import { openRecallCardNote, type SavedReference } from '../lib/recall-card-navigation'
import { SavedRecallCardBody } from './SavedRecallCardBody'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import '../styles/recall-card-preview.css'

export type PreviewMode = 'peek' | 'pinned' | null

// Only an open external preview follows local edits. The reading-point list
// continues to use the published card, even while this preview is visible.
function PreviewCard({ link, observation, self, onOpen }: {
  link: SavedReference; observation: object; self: NotebookActor | null; onOpen(document: Document): void
}) {
  const { resource } = link.destination.page
  const key = documentKey(resource.workspaceId, resource.path)
  const draft = useAppStore(state => {
    if (!state.dirtyDocuments[key]) return
    if (state.documentIssues[key]) return 'unconfirmed'
    return state.documents[key] ?? 'unconfirmed'
  })
  const workspaces = useAppStore(state => draft ? state.config?.workspaces : undefined)
  const workspace = workspaces?.find(item => item.id === resource.workspaceId)
  const mapped = workspace?.hostId === resource.hostId && workspace.path === resource.workspacePath
  return <SavedRecallCardBody {...link} observation={observation} bookmark={undefined}
    preview={{ self, draft: draft && !mapped ? 'unconfirmed' : draft }} onOpen={onOpen} />
}

/** A non-modal external reference to one or more original cards. The anchor owns click/touch. */
export function RecallCardPreview({ id, anchor, avoid, links, mode, onMode }: {
  id: string; avoid?: Element | null
  anchor: HTMLButtonElement; links: readonly SavedReference[]; mode: PreviewMode; onMode(mode: PreviewMode): void
}) {
  const [panel, setPanel] = useState<HTMLDivElement | null>(null)
  const [issue, setIssue] = useState<string>()
  const restore = useRef(false)
  const [self, setSelf] = useState<NotebookActor | null>(null)
  const open = mode !== null
  // The same links can outlive a preview while Daily still holds its read.
  // Pinning keeps the current read, reopening starts a new one.
  const observation = useMemo(() => open ? { links } : null, [open, links])
  useEffect(() => {
    if (!open) return
    let reading = true
    // Only an exact match earns the personal label. The recorded actor remains
    // readable even when this window cannot identify its local Notebook user.
    void Promise.resolve().then(() => api.notebooks.actor()).then(actor => {
      if (reading) setSelf(actor)
    }, () => { if (reading) setSelf(null) })
    return () => { reading = false }
  }, [open])
  useEffect(() => {
    if (mode === 'pinned') return
    let timer: ReturnType<typeof setTimeout>
    const cancel = () => clearTimeout(timer)
    const enter = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      cancel()
      if (!mode) timer = setTimeout(() => onMode('peek'), 180)
    }
    const leave = () => {
      cancel()
      if (mode) timer = setTimeout(() => {
        if (!panel?.contains(anchor.ownerDocument.activeElement) && !anchor.matches(':focus-visible')) onMode(null)
      }, 240)
    }
    const focus = () => {
      if (!restore.current && anchor.matches(':focus-visible')) { cancel(); onMode('peek') }
    }
    anchor.addEventListener('pointerenter', enter)
    anchor.addEventListener('pointerleave', leave)
    anchor.addEventListener('focus', focus)
    anchor.addEventListener('blur', leave)
    panel?.addEventListener('pointerenter', cancel)
    panel?.addEventListener('pointerleave', leave)
    return () => {
      cancel()
      anchor.removeEventListener('pointerenter', enter)
      anchor.removeEventListener('pointerleave', leave)
      anchor.removeEventListener('focus', focus)
      anchor.removeEventListener('blur', leave)
      panel?.removeEventListener('pointerenter', cancel)
      panel?.removeEventListener('pointerleave', leave)
    }
  }, [anchor, mode, panel, onMode])

  useLayoutEffect(() => {
    if (!mode || !panel) return
    let version = 0, focused = false
    const release = autoUpdate(anchor, panel, async () => {
      const request = ++version
      // Keep a short source readable alongside its card. For a long source stay near
      // the trigger so the pointer can cross into the preview without losing it.
      const button = anchor.getBoundingClientRect()
      const source = avoid?.getBoundingClientRect() ?? button
      const viewport = anchor.ownerDocument.documentElement.clientHeight
      const top = Math.max(source.top, button.top - 12)
      const bottom = Math.min(source.bottom, button.bottom + 64)
      const above = top >= viewport - bottom
      const beside = Math.max(top, viewport - bottom) < 250 && source.left > panel.offsetWidth + 18 &&
        button.left - source.left < 150
      const gap = beside ? button.left - source.left : above ? button.top - top : bottom - button.bottom
      const position = await computePosition(anchor, panel, { strategy: 'fixed',
        placement: beside ? 'left' : above ? 'top-end' : 'bottom-end',
        middleware: [offset(6 + gap), shift({ padding: 10 }), size({ padding: 10,
          apply({ availableHeight }) { panel.style.maxHeight = Math.max(0, availableHeight) + 'px' }
        }), hide()] })
      if (request !== version) return
      if (position.middlewareData.hide?.referenceHidden && anchor.offsetWidth) { onMode(null); return }
      Object.assign(panel.style, { left: position.x + 'px', top: position.y + 'px', visibility: 'visible' })
      if (!focused && mode === 'pinned') { focused = true; panel.focus({ preventScroll: true }) }
    })
    return () => { version++; release() }
  }, [anchor, avoid, mode, panel, onMode])

  return <Dialog.Root modal={false} open={open} onOpenChange={next => { if (!next) onMode(null) }}>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Content ref={setPanel} className="recall-card-preview" id={id} aria-describedby={undefined}
        style={{ visibility: 'hidden' }} onOpenAutoFocus={event => event.preventDefault()}
        onInteractOutside={event => { if (anchor.contains(event.target as Node)) event.preventDefault() }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          if (restore.current && anchor.isConnected) anchor.focus({ preventScroll: true })
          restore.current = false
          setSelf(null)
          setIssue(undefined)
        }}
        onEscapeKeyDown={() => { restore.current = panel?.contains(anchor.ownerDocument.activeElement) ?? false }}>
        <header><Dialog.Title><SemanticIcon name="object.notebook" size={15} />Recall</Dialog.Title>
          <Dialog.Close aria-label="关闭卡片预览" className="icon-button" onClick={() => { restore.current = true }}>
            <SemanticIcon name="action.close" size={14} />
          </Dialog.Close>
        </header>
        <NoteAuthorVisibility.Provider value={false}>
          {observation?.links.map(link => <PreviewCard key={JSON.stringify([link.href, link.destination.page.noteId, link.destination.blockId])}
            link={link} observation={observation} self={self}
            onOpen={doc => { void openRecallCardNote(link.destination.page, link.destination.blockId, doc)
              .then(() => onMode(null), error => setIssue(presentError(error))) }} />)}
        </NoteAuthorVisibility.Provider>
        {issue && <p role="status">{issue}</p>}
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
