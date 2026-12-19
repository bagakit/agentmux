import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import { matchComposerShortcut } from '../lib/composer-keyboard.js'
import { composerPendingInsertion, pendingInsertion } from '../lib/composer-pending-insertion.js'
import { appendComposerSuffix, composerCompositionEnd, insertComposerContent, insertComposerLineBreak, mapComposerEdit, observeComposerEdits, pendingComposerReplacement,
  pasteComposerText, publishComposerEdit, replaceComposerDraft, replaceComposerChoice,
  type ComposerInsertionHandle, type ComposerPasteImage, type ComposerDropFiles } from '../lib/composer-insertion.js'
import { useEffect, useLayoutEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import type { Editor, EditorOptions } from '@tiptap/core'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state'
import type { ReadPastedImage } from './ConversationImage.js'
import { ComposerReferenceProvider, composerReferenceNodes } from './ComposerReferenceNodes.js'
import { composerClipboardText, copyComposerImages, pastedComposerDraft } from '../lib/composer-image-clipboard.js'
import { ComposerPreedit } from '../lib/composer-preedit.js'
import { draftDocument, documentDraft, projectComposerDocument } from '../lib/composer-document.js'
import { composerMarkdownExtension, keywordUnderlineExtension } from '../lib/composer-decorations.js'
import type { ComposerSemanticReference } from '../lib/composer-semantic-reference.js'
import { useLinkTitlePreview } from '../lib/link-title-preview.js'
import { useClientUiPlatform, usePersonalLinkTitleReader, type ClientUiPlatform } from '../platform.js'
import type { ConversationImageReference } from '../lib/conversation-image-references.js'
import { SemanticIcon } from '../theme/icons.js'
import { composerWordBefore, type ComposerCaret } from '../lib/composer-completion.js'
import { resolveComposerInputConfig, type ComposerInputConfig } from '../lib/composer-input-config.js'
import { parseHttpLinkUrl } from '../lib/link-url.js'
import { composerLongPastePlugin } from '../lib/composer-long-paste.js'

export { draftDocument, documentDraft, keywordUnderlineExtension }
const COMPOSER_LINK_CLICK_SLOP = 4

/** ProseMirror owns selection, composition and undo. Only our draft codec and reference node are custom. */
export function composerExtensions(
  onActivate?: (reference: ComposerSemanticReference) => void,
  keywords: () => readonly string[] = () => [],
  readPastedImage: ReadPastedImage = async () => null,
  config: () => ComposerInputConfig = () => resolveComposerInputConfig(),
  collapseLongPastes: () => boolean = () => true
) {
  return [StarterKit.configure({
    blockquote: false, bold: false, bulletList: false, code: false, codeBlock: false,
    dropcursor: false, gapcursor: false, heading: false, horizontalRule: false,
    italic: false, link: false, listItem: false, listKeymap: false, orderedList: false,
    strike: false, underline: false, trailingNode: false
  }), ...composerReferenceNodes(onActivate, readPastedImage), keywordUnderlineExtension(keywords, config), composerMarkdownExtension, composerPendingInsertion, composerLongPastePlugin.configure({ collapseLongPastes })]
}

export type InlineComposerProps = {
  /** Defer a never-presented editor; once presented its document and history stay mounted. */
  active?: boolean
  /** A host may decide after its sibling controls have committed their presentation. */
  autoFocus?: boolean | ((input: HTMLElement) => boolean)
  readPastedImage?: ReadPastedImage
  localImageSessionId?: string | undefined
  value: string
  historyNavigation?: 'browsing' | 'restored'
  onHistoryDraftChange?: (previous: string, next: string) => boolean
  onValueChange(value: string): void
  disabled: boolean
  placeholder: string
  'aria-label': string
  'aria-description'?: string
  onKeyDown(event: KeyboardEvent, caret: number, selectionEmpty: boolean): void
  onPasteImage?: ComposerPasteImage
  onDropFiles?: ComposerDropFiles
  preparingImage?: boolean
  insertionRef?: Ref<ComposerInsertionHandle>
  onActivateReference?: (reference: ComposerSemanticReference) => void
  onActivateLink?: ClientUiPlatform['activateComposerLink']
  previewLinks?: boolean
  // 要在正文里加下划线的识别词。每次渲染都可能是新数组，而扩展只装一次——所以下面读的是
  // `latest.current`，绝不把它捕进闭包（否则改了设置编辑器不跟着变）。
  keywords?: readonly string[]
  completionConfig?: ComposerInputConfig
  collapseLongPastes?: boolean
  /** Actual maintained editor coordinates, including a codec-independent text prefix. */
  onSelectionChange?: (caret: ComposerCaret) => void
  onCompositionActivity?: (active: boolean, interrupted?: { base: string; draft: string }) => void
}

export function InlineComposer(props: InlineComposerProps) {
  const active = props.active ?? true
  const [presented, setPresented] = useState(active)
  useLayoutEffect(() => { if (active) setPresented(true) }, [active])
  return active || presented ? <PresentedInlineComposer {...props} /> : <UnpresentedInlineComposer {...props} />
}

function unavailableEditor(): Error & { code: string } {
  return Object.assign(new Error('The message editor is unavailable. The saved draft was not changed.'), { code: 'COMPOSER_EDITOR_UNAVAILABLE' })
}

function UnpresentedInlineComposer(props: InlineComposerProps) {
  useImperativeHandle(props.insertionRef, () => ({
    replace: () => { throw unavailableEditor() },
    insert: async () => { throw unavailableEditor() },
    replaceRange: () => false
  }), [])
  return <div className="composer__editor" data-placeholder={props.placeholder} data-disabled={props.disabled} data-empty={props.value.length === 0 ? 'true' : 'false'}>
    {props.value ? <span className="composer__editor-fallback">{props.value}</span> : null}
  </div>
}

function PresentedInlineComposer(props: InlineComposerProps) {
  const platform = useClientUiPlatform()
  const [imageReferences, setImageReferences] = useState<readonly ConversationImageReference[]>([])
  const editorRef = useRef<Editor | null>(null)
  const composition = useRef<ComposerPreedit | null>(null)
  const historyOrigin = useRef<{ editor: Editor; state: EditorState; draft: string } | null>(null)
  const latest = useRef(props)
  latest.current = props
  const history = useMemo(() => ({
    state: () => historyOrigin.current?.state,
    update(state: EditorState, edit?: Transaction) {
      const origin = historyOrigin.current!
      if (origin.state.doc !== state.doc) {
        const draft = projectComposerDocument(state.doc).text
        if (!latest.current.onHistoryDraftChange?.(origin.draft, draft))
          throw new Error('The original draft changed while browsing history. The attachment was not added.')
        origin.draft = draft
      }
      origin.state = state
      if (edit) publishComposerEdit(latest.current.onPasteImage?.insertionScope, origin.editor, edit)
    }
  }), [])
  const titleReader = usePersonalLinkTitleReader()
  const linkPreview = useLinkTitlePreview(props.previewLinks ? titleReader : undefined, props.active !== false, props.value)
  const latestPreview = useRef(linkPreview.read)
  latestPreview.current = linkPreview.read
  const canPreview = useRef(Boolean(props.previewLinks && titleReader))
  canPreview.current = Boolean(props.previewLinks && titleReader)
  const pressedLink = useRef<{ link: Element; href: string; x: number; y: number } | null>(null)
  const extensions = useMemo(() => composerExtensions(
    (reference) => latest.current.onActivateReference?.(reference),
    () => latest.current.keywords ?? [],
    (path) => latest.current.readPastedImage?.(path) ?? Promise.resolve(null),
    () => resolveComposerInputConfig(latest.current.completionConfig),
    () => latest.current.collapseLongPastes !== false
  ), [])
  function updateImages(editor: Editor) {
    const images = projectComposerDocument(editor.state.doc).images
    setImageReferences(previous => images.length === previous.length && images.every((image, index) => image === previous[index]) ? previous : images)
  }
  function reportSelection(editor: Editor): void {
    if (editor.isDestroyed || !latest.current.onSelectionChange) return
    const { from, to, $from } = editor.state.selection
    const preceding = $from.textOffset ? $from.parent.child($from.index()) : $from.nodeBefore
    const before = preceding?.text ? composerWordBefore(preceding.text, $from.textOffset || preceding.text.length) : ''
    latest.current.onSelectionChange?.({ from, to, after: $from.parent.textBetween($from.parentOffset, Math.min($from.parent.content.size, $from.parentOffset + 1), '', '\ufffc'), before, composing: editor.view.composing })
  }
  const editorProps = useMemo<NonNullable<EditorOptions['editorProps']>>(() => ({
    attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': latest.current['aria-label'], 'data-placeholder': latest.current.placeholder,
      ...(latest.current['aria-description'] ? { 'aria-description': latest.current['aria-description'] } : {}) },
    handleKeyDown: (view, event: KeyboardEvent) => {
      if (view.composing || isImeOwnedKeyboardEvent(event)) return false
      if (canPreview.current && event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey &&
        event.code === 'KeyP' && view.state.selection.empty) {
        const position = view.state.selection.from
        const dom = view.domAtPos(position)
        const element = dom.node.nodeType === 1 ? dom.node.childNodes[dom.offset] ?? dom.node : dom.node
        const link = (element.nodeType === 1 ? element as Element : element.parentElement)?.closest('[data-composer-link]')
        const url = link && parseHttpLinkUrl(link.getAttribute('data-composer-link')!)
        if (url && view.dom.contains(link) && latestPreview.current(url)) {
          event.preventDefault()
          return true
        }
      }
      // Use the same paragraph boundaries as pasted and restored drafts. Chromium can
      // type on the wrong side of a <br> immediately before a non-editable inline node.
      const editor = editorRef.current
      if (event.shiftKey && editor?.isEditable && matchComposerShortcut(event) === 'message-tool.newline') {
        insertComposerLineBreak(editor)
        return true
      }
      const { doc, selection } = view.state
      latest.current.onKeyDown(event, projectComposerDocument(doc).offsetAt(selection.from), selection.empty)
      return event.defaultPrevented
    },
    handleDOMEvents: {
      copy: copyComposerImages, cut: copyComposerImages,
      paste: (view: Editor['view'], event: ClipboardEvent) => {
        const editor = editorRef.current
        const { active, disabled, onPasteImage, onDropFiles } = latest.current
        if (!editor || active === false || disabled || view.composing || (!onPasteImage && !onDropFiles)) return false
        const files: File[] = []
        let image: File | undefined
        for (const item of event.clipboardData?.items ?? []) {
          if (item.kind !== 'file') continue
          const isImage = item.type.startsWith('image/')
          if (!isImage && !onDropFiles) continue
          const file = item.getAsFile()
          if (!file) continue
          files.push(file)
          if (isImage) image ??= file
        }
        const insert: ComposerInsertionHandle['insert'] = (resolve, options) => insertComposerContent(editor, resolve, draftDocument, options, history)
        // Handle the original file before ProseMirror reads unrelated text or HTML.
        const isSingleNonImageFile = files.length === 1 && !image
        if (onDropFiles && (files.length > 1 || isSingleNonImageFile)) {
          event.preventDefault()
          onDropFiles(files, insert)
          return true
        }
        if (!image || !onPasteImage) return false
        event.preventDefault()
        onPasteImage(image, insert)
        return true
      },
      mousedown: (view: Editor['view'], event: MouseEvent) => {
        pressedLink.current = null
        if (event.button !== 0 || event.shiftKey || !(event.metaKey || event.ctrlKey || event.altKey)) return false
        const link = (event.target as Element | null)?.closest?.('[data-composer-link]')
        const href = link?.getAttribute('data-composer-link')
        if (link && href && view.dom.contains(link)) pressedLink.current = { link, href, x: event.clientX, y: event.clientY }
        return false
      },
      dragstart: () => { pressedLink.current = null; return false },
      click: (view: Editor['view'], event: MouseEvent) => {
        const press = pressedLink.current
        pressedLink.current = null
        const { active, onActivateLink } = latest.current
        const inspectTitle = event.altKey && !event.metaKey && !event.ctrlKey && latest.current.previewLinks
        const openLink = !event.altKey && Boolean(event.metaKey || event.ctrlKey) && onActivateLink
        // Chromium can create a text selection during a stationary Command click.
        if (!press || (!inspectTitle && !openLink) || active === false || event.button !== 0 || event.shiftKey ||
          view.composing || composition.current || Math.abs(event.clientX - press.x) > COMPOSER_LINK_CLICK_SLOP ||
          Math.abs(event.clientY - press.y) > COMPOSER_LINK_CLICK_SLOP) return false
        const link = (event.target as Element | null)?.closest?.('[data-composer-link]')
        if (link !== press.link || !view.dom.contains(link) || link.getAttribute('data-composer-link') !== press.href) return false
        const url = parseHttpLinkUrl(press.href)
        if (!url || !(inspectTitle ? latestPreview.current(url) : openLink && openLink(url, event))) return false
        event.preventDefault()
        return true
      },
      compositionstart: () => {
        const editor = editorRef.current
        if (editor) {
          const { doc, selection: { from, to } } = editor.state
          latest.current.onSelectionChange?.({ from, to, before: '', composing: true })
          composition.current = new ComposerPreedit(projectComposerDocument(doc), from, to)
          latest.current.onCompositionActivity?.(true)
        }
        return false
      },
      compositionupdate: (_view: unknown, event: CompositionEvent) => {
        if (composition.current) composition.current.text = event.data
        return false
      },
      dragover: (view, event: DragEvent) => {
        if (!latest.current.disabled && latest.current.onDropFiles && [...(event.dataTransfer?.types ?? [])].includes('Files')) {
          event.preventDefault(); view.dom.dataset.fileDropTarget = 'true'
        }
        return false
      },
      dragleave: (view, event: DragEvent) => {
        if (!view.dom.contains(event.relatedTarget as globalThis.Node | null)) delete view.dom.dataset.fileDropTarget
        return false
      },
      drop: (view) => { delete view.dom.dataset.fileDropTarget; return false },
      dragend: (view) => { delete view.dom.dataset.fileDropTarget; return false }
    },
    handlePaste: (_view, event: ClipboardEvent, slice) => {
      const editor = editorRef.current
      if (!editor || latest.current.disabled) return false
      const text = event.clipboardData && pastedComposerDraft(event.clipboardData, latest.current.localImageSessionId)
      if (text) {
        event.preventDefault()
        pasteComposerText(editor, text, event.clipboardData?.types?.includes('text/html') ? slice : undefined)
        return true
      }
      return false
    },
    handleDrop: (view, event: DragEvent, _slice: unknown, moved: boolean) => {
      // Internal text dragging stays with ProseMirror's original move transaction.
      if (moved) return false
      const files = [...(event.dataTransfer?.files ?? [])]
      if (!files.length || !latest.current.onDropFiles) return false
      event.preventDefault()
      const editor = editorRef.current
      if (!editor || latest.current.disabled || !editor.isEditable) return true
      const point = view.posAtCoords({ left: event.clientX, top: event.clientY })
      if (point && !view.composing) editor.commands.setTextSelection(point.pos)
      latest.current.onDropFiles(files, (resolve, options) => insertComposerContent(editor, resolve, draftDocument, options, history))
      return true
    },
    clipboardTextSerializer: composerClipboardText
  }), [props.placeholder, props['aria-label'], props['aria-description']])
  const onUpdate = useMemo<NonNullable<EditorOptions['onUpdate']>>(() => ({ editor, transaction, appendedTransactions }) => {
    const value = projectComposerDocument(editor.state.doc).text
    if (composition.current && !composition.current.publish(value)) return
    if (value === latest.current.value) return
    const target = historyOrigin.current ? 'preview' : 'draft'
    latest.current.onValueChange(value)
    if (!pendingInsertion.isReset(transaction))
      publishComposerEdit(latest.current.onPasteImage?.insertionScope, editor, transaction, appendedTransactions, target)
  }, [])
  const editor = useEditor({
    immediatelyRender: false,
    extensions,
    // Tiptap creates the document after this callback, with the latest committed options.
    // Keep `content` out of its changing React options so edits don't reapply the editor view options.
    onBeforeCreate: ({ editor }) => {
      if (props.historyNavigation !== 'browsing') editor.setOptions({ content: draftDocument(props.value) })
    },
    onMount: ({ editor }) => {
      if (editor.isInitialized || editor.isEmpty) return
      const { state } = editor
      const end = TextSelection.create(state.doc, state.doc.content.size - 1)
      // Initial caret belongs to the seeded document. Do not focus the detached view.
      if (!end.eq(state.selection)) editor.view.updateState(state.apply(state.tr.setSelection(end)))
    },
    editable: !props.disabled,
    onUpdate,
    onTransaction: ({ editor, transaction }) => {
      if (pendingInsertion.isReset(transaction) && !transaction.getMeta('preventUpdate'))
        publishComposerEdit(latest.current.onPasteImage?.insertionScope, editor, transaction, [], historyOrigin.current ? 'preview' : 'draft')
      if (transaction.docChanged) updateImages(editor)
      if (transaction.docChanged || transaction.selectionSet) reportSelection(editor)
    },
    onFocus: ({ editor }) => reportSelection(editor),
    editorProps
  })
  editorRef.current = editor
  const insertionScope = props.onPasteImage?.insertionScope
  useLayoutEffect(() => {
    if (!editor || !insertionScope) return
    return observeComposerEdits(insertionScope, editor, (transaction, appended, target) => {
      if (editor.isDestroyed || composition.current) return
      // A preview edit adopts the visible document. An earlier upload still belongs to
      // the parked draft, even when both documents contain the same text.
      if (target === 'preview' && !historyOrigin.current) return
      const origin = target === 'draft' ? historyOrigin.current : null
      const edit = mapComposerEdit(origin?.state ?? editor.state, transaction, appended)
      if (!edit) return
      if (origin) {
        origin.state = origin.state.apply(edit)
        origin.draft = projectComposerDocument(origin.state.doc).text
      } else editor.view.dispatch(edit)
    }, () => !!historyOrigin.current)
  }, [editor, insertionScope])
  useLayoutEffect(() => () => {
    const interrupted = composition.current
    if (!interrupted) return
    composition.current = null
    latest.current.onCompositionActivity?.(false, interrupted.interrupted())
  }, [])
  useLayoutEffect(() => { composition.current?.observe(props.value) }, [props.value])
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return
    // Listen after ProseMirror, which can queue a final DOM flush on compositionend.
    const input = editor.view.dom
    const finish = () => {
      const original = composition.current
      queueMicrotask(() => {
        if (!original || composition.current !== original || editor.isDestroyed) return
        composition.current = null
        const pending = original.pending
        if (pending?.kind === 'append') appendComposerSuffix(editor, pending.suffix)
        else if (pending) syncDraft(editor)
        reportSelection(editor)
        latest.current.onCompositionActivity?.(false)
      })
    }
    input.addEventListener('compositionend', finish)
    return () => input.removeEventListener('compositionend', finish)
  }, [editor])
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return
    updateImages(editor)
    reportSelection(editor)
    const updateRoot = () => { if (!editor.isDestroyed) editor.view.updateRoot() }
    updateRoot()
    editor.on('mount', updateRoot)
    return () => { editor.off('mount', updateRoot) }
  }, [editor, platform.ownerDocument])
  useEffect(() => {
    if (editor && !editor.isDestroyed) { editor.setEditable(!props.disabled, false); if (props.disabled || props.active === false) delete editor.view.dom.dataset.fileDropTarget }
  }, [editor, props.disabled, props.active])
  useEffect(() => {
    if (!editor || editor.isDestroyed || props.disabled) return
    return platform.bindComposerFocus(editor.view.dom, () => {
      if (editor.isDestroyed || !editor.isEditable) return false
      editor.view.focus()
      editor.commands.scrollIntoView()
      const target = editor.view.dom
      return target === target.ownerDocument.activeElement || target.contains(target.ownerDocument.activeElement)
    })
  }, [editor, props.disabled, platform])
  useImperativeHandle(props.insertionRef, () => ({
    pendingReplacement() {
      if (editor) return pendingComposerReplacement(editor, latest.current.onPasteImage?.insertionScope)
    },
    compositionEnd() {
      if (editor) return composerCompositionEnd(editor, latest.current.onPasteImage?.insertionScope)
    },
    atFirstVisualLine: () => {
      if (!editor || editor.isDestroyed) return false
      // Layout can reflow without an editor transaction. Read the two caret boxes on this keypress.
      const { $head } = editor.state.selection
      const first = editor.view.coordsAtPos($head.start()), caret = editor.view.coordsAtPos($head.pos)
      return (caret.top + caret.bottom) / 2 <= first.bottom
    },
    replaceRange: (range, value, separate = false) => {
      if (!editor || editor.isDestroyed || !editor.isEditable || latest.current.disabled || !editor.view.dom.isConnected || editor.view.composing) return false
      return replaceComposerChoice(editor, range, value, separate)
    },
    replace: (value) => {
      if (!editor || editor.isDestroyed || !editor.view.dom.isConnected) throw unavailableEditor()
      replaceComposerDraft(editor, draftDocument(value))
    },
    insert: async (resolve, options) => {
      if (editor && !editor.isDestroyed) await insertComposerContent(editor, resolve, draftDocument, options, history)
    }
  }), [editor])
  useEffect(() => {
    if (props.autoFocus && editor && !editor.isDestroyed) {
      if (typeof props.autoFocus === 'function' && !props.autoFocus(editor.view.dom)) return
      editor.commands.focus()
    }
  }, [editor, props.autoFocus])
  function syncDraft(editor: Editor) {
    const props = latest.current
    const current = projectComposerDocument(editor.state.doc).text
    if (props.historyNavigation === 'browsing') {
      const entering = !historyOrigin.current
      historyOrigin.current ??= { editor, state: editor.state, draft: current }
      if (entering || current !== props.value) {
        const doc = editor.schema.nodeFromJSON(draftDocument(props.value))
        // Preview through the maintained editor, with no prompt replacements in its undo stack.
        editor.view.updateState(EditorState.create({ schema: editor.schema, doc,
          selection: TextSelection.atEnd(doc), plugins: editor.state.plugins }))
        if (editor.view.hasFocus()) editor.commands.scrollIntoView()
      }
      updateImages(editor)
      reportSelection(editor)
      return
    }
    const origin = historyOrigin.current
    historyOrigin.current = null
    if (props.historyNavigation === 'restored' && origin?.editor === editor && origin.draft === props.value) {
      editor.view.updateState(origin.state)
      if (editor.view.hasFocus()) editor.commands.scrollIntoView()
      updateImages(editor)
      reportSelection(editor)
    } else if (current !== props.value) {
      const wasEmpty = editor.isEmpty
      editor.chain().command(({ tr }) => { pendingInsertion.reset(tr); return true })
        .setMeta('addToHistory', false).setContent(draftDocument(props.value), { emitUpdate: false })
        .command(({ tr }) => {
          if (wasEmpty) tr.setSelection(TextSelection.atEnd(tr.doc))
          if (editor.view.hasFocus()) tr.scrollIntoView()
          return true
        }).run()
    } else if (origin) {
      // The first edit already changed the document while the host was still browsing.
      reportSelection(editor)
    }
  }
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    // React node views flush synchronously. Apply external drafts after this effect has committed.
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled || editor.isDestroyed) return
      if (composition.current) {
        // The host can accept an edit before compositionend. Retire the preview snapshot
        // without replacing the native preedit DOM. compositionend reports the final caret.
        if (!props.historyNavigation) historyOrigin.current = null
        return
      }
      syncDraft(editor)
    })
    return () => { cancelled = true }
  }, [editor, props.value, props.historyNavigation])
  // Configuration changes also invalidate decorations when the document is unchanged.
  const keywordKey = (props.keywords ?? []).join('\n')
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.commands.updateDecorations('promptKeywordUnderline')
  }, [editor, keywordKey, props.completionConfig?.keywords, props.completionConfig?.reference, props.completionConfig?.material, props.completionConfig?.command, props.completionConfig?.skill])
  return <div className="composer__editor" data-placeholder={props.placeholder} data-disabled={props.disabled} data-empty={props.value.length === 0 ? 'true' : 'false'}>
    <ComposerReferenceProvider activate={props.onActivateReference} editable={!props.disabled} readImage={props.readPastedImage} images={imageReferences}>
      <EditorContent editor={editor} />
    </ComposerReferenceProvider>
    {props.onPasteImage ? <div className="composer-paste-progress" role="status">{props.active !== false && props.preparingImage ? 'Preparing image attachment…' : ''}</div> : null}
    {linkPreview.reading ? <div className="composer-link-title" role="status">
      <span title={linkPreview.reading.url}>{'pending' in linkPreview.reading ? 'Reading document title…' : 'title' in linkPreview.reading ? linkPreview.reading.title : linkPreview.reading.issue}</span>
      <button type="button" className="small-button" aria-label="Dismiss document title" onClick={linkPreview.dismiss}><SemanticIcon name="action.close" size={12} /></button>
    </div> : null}
    {!editor && props.value ? <span className="composer__editor-fallback">{props.value}</span> : null}
  </div>
}
