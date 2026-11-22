import * as ContextMenu from '@radix-ui/react-context-menu'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useRef, useState, type ReactNode } from 'react'
import { notebookPageArchiveRoot, type NotebookPage } from '@agentmux/core/notebook-catalog'
import { TextInput } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { copyRecallLink } from '../lib/recall-object-links'
import { prepareRecallDuplicate } from '../lib/recall-file-copy'
import { sameNoteResource, useNotebookLibrary } from '../lib/notebook-library'
import { deleteRecallNoteFile, useAppStore } from '../store'
import { ConfirmationDialog } from './ConfirmationDialog'
import { NotebookOperationIssue, useNotebookOperation } from './NotebookOperation'
import { DocumentOverlayPortal } from './WindowOverlayHost'

const CopyIcon = semanticIconComponent('action.copy')
const LinkIcon = semanticIconComponent('object.link')
const ThemeObjectConversationIcon = semanticIconComponent('object.conversation')
const ArchiveIcon = semanticIconComponent('action.archive')
const RestoreIcon = semanticIconComponent('action.restore')
const RenameIcon = semanticIconComponent('action.edit-note')
const MoveIcon = semanticIconComponent('action.move-to-folder')
const DeleteIcon = semanticIconComponent('action.remove')

type DirectoryAction = 'rename' | 'move' | 'delete'
type MenuTarget = { page: NotebookPage; button: HTMLButtonElement }
type DirectoryDialog = MenuTarget & { action: DirectoryAction; id: symbol; operationId?: string | undefined; issue?: string | undefined }

export type NoteTalkHandler = (page: NotebookPage, returnFocus?: HTMLElement | null) => void

/** One menu per directory keeps unrelated keyboard input independent of its row count. */
export function NotebookDirectoryContextMenu({ pages, onTalk, children }: {
  pages: NotebookPage[]; onTalk?: NoteTalkHandler | undefined; children: ReactNode
}) {
  const container = useRef<HTMLSpanElement>(null)
  const target = useRef<MenuTarget | null>(null), returnFocus = useRef<HTMLElement | null>(null)
  const handoff = useRef(false), outside = useRef(false)
  const [active, setActive] = useState<MenuTarget | null>(null)
  const [dialog, setDialog] = useState<DirectoryDialog | null>(null)
  const [value, setValue] = useState('')
  const [deleteAttempts, setDeleteAttempts] = useState<DirectoryDialog[]>([])
  const library = useNotebookLibrary(state => state.state)
  const pending = useAppStore(state => state.sourceFilesInputs.pending)
  const operation = useNotebookOperation()
  const [preparingCopy, setPreparingCopy] = useState(false)
  const archiveRoot = active && library ? notebookPageArchiveRoot(library.pages, active.page.noteId) : undefined
  const otherBooks = dialog?.action === 'move' ? Object.values(library?.notebooks ?? {}).filter(book => book.notebookId !== dialog.page.notebookId) : []
  const retainedDelete = (page: NotebookPage) => Object.values(pending).find(held =>
    held.exactFile && held.action === 'delete' && sameNoteResource(held.request.expectedResource, page.resource))
  const checking = dialog?.action === 'delete' && dialog.operationId !== undefined
  const waiting = dialog?.action === 'delete' && deleteAttempts.some(attempt =>
    attempt.id === dialog.id || !checking && sameNoteResource(attempt.page.resource, dialog.page.resource))
  const deleteTitle = checking ? 'Check Note deletion' : 'Delete Note file?'
  const waitingTitle = checking ? 'Checking Note deletion…' : 'Deleting Note file…'
  async function duplicate(page: NotebookPage) {
    setPreparingCopy(true)
    try { await operation.run(await prepareRecallDuplicate(page)) }
    catch (error) { useAppStore.getState().reportError(error) }
    finally { setPreparingCopy(false) }
  }
  function chooseAction(action: DirectoryAction) {
    const original = target.current
    if (!original) return
    handoff.current = true
    returnFocus.current = original.button
    setValue(action === 'rename' ? original.page.title : '')
    const operationId = action === 'delete' ? retainedDelete(original.page)?.request.operationId : undefined
    requestAnimationFrame(() => { if (original.button.isConnected) setDialog({ ...original, action, operationId, id: Symbol() }) })
  }
  async function confirm() {
    if (!dialog) return
    const page = dialog.page
    if (dialog.action === 'rename' || dialog.action === 'move') {
      const name = value.trim()
      if (!name) return
      await operation.run(dialog.action === 'rename' ? { kind: 'rename-page', noteId: page.noteId, title: name }
        : { kind: 'move', noteId: page.noteId, notebookId: name, parentNoteId: null }, () => {
        const state = useAppStore.getState()
        if (dialog.action === 'move' && state.recallNoteId === page.noteId) state.setRecallNotebook(name, page.noteId)
        setDialog(null)
      })
      return
    }
    if (waiting) return
    setDeleteAttempts(attempts => [...attempts, dialog])
    const update = (change: (current: DirectoryDialog) => DirectoryDialog | null) =>
      setDialog(current => current?.id === dialog.id ? change(current) : current)
    update(current => ({ ...current, issue: undefined }))
    try {
      const operationId = dialog.operationId ?? retainedDelete(page)?.request.operationId
      if (operationId) {
        const result = await useAppStore.getState().inspectFilesMutation(operationId)
        if (result?.result.filesystem === 'not-applied' && result.result.durability === 'confirmed') {
          update(current => ({ ...current, issue: result.result.message ?? 'The original deletion did not remove the file.' }))
          return
        }
        if (useAppStore.getState().sourceFilesInputs.pending[operationId]) {
          update(current => ({ ...current, issue: result?.result.message ?? 'The original deletion is still unconfirmed. The saved request was kept.' }))
          return
        }
      } else {
        await deleteRecallNoteFile(page)
      }
      update(() => null)
    } catch (error) { update(current => ({ ...current, issue: presentError(error) })) }
    finally { setDeleteAttempts(attempts => attempts.filter(attempt => attempt.id !== dialog.id)) }
  }
  function noteButton(node: EventTarget | null) {
    const button = node instanceof Element ? node.closest<HTMLButtonElement>('button[data-note-id]') : null
    return button && container.current?.contains(button) ? button : null
  }
  if (!pages.length && !dialog && !operation.issue) return children
  return <><ContextMenu.Root>
    <ContextMenu.Trigger asChild ref={container} onContextMenu={event => {
      const button = noteButton(event.target), page = button && pages.find(page => page.noteId === button.dataset.noteId)
      if (!button || !page) { event.preventDefault(); return }
      target.current = { page, button }; setActive(target.current); handoff.current = false; outside.current = false
    }} onKeyDown={event => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
      const button = noteButton(event.target)
      if (!button) return
      event.preventDefault()
      const bounds = button.getBoundingClientRect()
      button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true,
        clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2 }))
    }}>{children}</ContextMenu.Trigger>
    <DocumentOverlayPortal component={ContextMenu.Portal}>
      <ContextMenu.Content className="tab-context-menu" shiftCrossAxis sticky="always" collisionPadding={8}
        onInteractOutside={() => { outside.current = true }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          if (!handoff.current && !outside.current && target.current?.button.isConnected) target.current.button.focus()
        }}
        onPointerUpCapture={event => { if (event.button === 2) { event.preventDefault(); event.stopPropagation() } }}>
        {onTalk && <ContextMenu.Item className="tab-context-menu__item" onSelect={() => {
          const original = target.current
          if (!original) return
          handoff.current = true
          requestAnimationFrame(() => {
            if (original.button.isConnected) onTalk(original.page, original.button)
          })
        }}>
          <ThemeObjectConversationIcon size={14} /><span>Talk with Agent</span>
        </ContextMenu.Item>}
        <ContextMenu.Item className="tab-context-menu__item" onSelect={() => {
          const page = target.current?.page
          if (page) void copyRecallLink(page.noteId, undefined, page.resource)
        }}><LinkIcon size={14} /><span>Copy Note link</span></ContextMenu.Item>
        <ContextMenu.Separator className="tab-context-menu__separator" />
        <ContextMenu.Item className="tab-context-menu__item" disabled={preparingCopy || operation.busy || Boolean(operation.pending)} onSelect={() => {
          const page = target.current?.page
          if (page) void duplicate(page)
        }}><CopyIcon size={14} /><span>Duplicate Note</span></ContextMenu.Item>
        <ContextMenu.Item className="tab-context-menu__item" disabled={operation.busy || Boolean(operation.pending)} onSelect={() => chooseAction('rename')}><RenameIcon size={14} /><span>Rename page…</span></ContextMenu.Item>
        {Object.keys(library?.notebooks ?? {}).length > 1 ? <ContextMenu.Item className="tab-context-menu__item" disabled={operation.busy || Boolean(operation.pending)} onSelect={() => chooseAction('move')}><MoveIcon size={14} /><span>Move to Notebook…</span></ContextMenu.Item> : null}
        <ContextMenu.Item className="tab-context-menu__item" disabled={operation.busy || Boolean(operation.pending)} onSelect={() => {
          const page = target.current?.page, catalog = useNotebookLibrary.getState().state
          if (!page) return
          const root = catalog && notebookPageArchiveRoot(catalog.pages, page.noteId)
          void operation.run({ kind: root ? 'restore' : 'archive', noteId: root?.noteId ?? page.noteId })
        }}>{archiveRoot ? <RestoreIcon size={14} /> : <ArchiveIcon size={14} />}<span>{archiveRoot ? archiveRoot.noteId === active?.page.noteId ? 'Restore page' : 'Restore parent page' : 'Archive page'}</span></ContextMenu.Item>
        <ContextMenu.Separator className="tab-context-menu__separator" />
        <ContextMenu.Item className={active && retainedDelete(active.page) ? 'tab-context-menu__item' : 'tab-context-menu__item file-context-menu__danger'} onSelect={() => chooseAction('delete')}><DeleteIcon size={14} /><span>{active && retainedDelete(active.page) ? 'Check deletion…' : 'Delete Note file…'}</span></ContextMenu.Item>
      </ContextMenu.Content>
    </DocumentOverlayPortal>
  </ContextMenu.Root>
    {dialog ? <ConfirmationDialog open title={dialog.action === 'rename' ? 'Rename page' : dialog.action === 'move' ? 'Move to Notebook'
      : waiting ? waitingTitle : deleteTitle}
      subject={dialog.page.title}
      description={dialog.action === 'rename' ? 'Set the title of this Note.' : dialog.action === 'move' ? 'Move this page and its subpages to the top level of the selected Notebook.'
        : waiting ? 'You can close this window and check the original request from the Note menu.'
          : checking ? 'Check the saved deletion request for this Note.'
          : 'Delete the original Markdown file. Its history, directory entry and subpages will remain available.'}
      intent={dialog.action === 'delete' && !checking ? 'danger' : 'neutral'} returnFocusRef={returnFocus}
      confirmLabel={dialog.action === 'rename' ? 'Rename' : dialog.action === 'move' ? 'Move' : checking ? 'Check deletion' : 'Delete file'}
      cancelLabel={waiting || checking ? 'Close' : 'Cancel'} dismissWhileBusy={dialog.action === 'delete'}
      busy={dialog.action === 'delete' ? waiting : operation.busy}
      confirmDisabled={dialog.action !== 'delete' && (!value.trim() || Boolean(operation.pending))}
      onCancel={() => setDialog(null)} onConfirm={() => void confirm()}
      feedback={<>{dialog.action === 'rename' ? <TextInput aria-label="New page title" value={value} onChange={event => setValue(event.target.value)} />
        : dialog.action === 'move' ? <select aria-label="Destination Notebook" value={value} onChange={event => setValue(event.target.value)}>
          <option value="">Choose a Notebook</option>{otherBooks.map(book => <option key={book.notebookId} value={book.notebookId}>{book.name}</option>)}</select> : null}
        {dialog.issue ? <p className="confirmation-dialog__description" role="status">{dialog.issue}</p> : null}
        <NotebookOperationIssue operation={operation} /></>} /> : <NotebookOperationIssue operation={operation} />}
  </>
}
