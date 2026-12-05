import { matchComposerShortcut } from '../lib/composer-keyboard.js'
import { composerPendingInsertion, pendingInsertion } from '../lib/composer-pending-insertion.js'
import { insertComposerContent, replaceComposerDraft, replaceComposerRange, type ComposerInsertionHandle, type ComposerPasteImage, type ComposerDropFiles } from '../lib/composer-insertion.js'
import { createContext, useContext, useEffect, useLayoutEffect, useImperativeHandle, useMemo, useRef, useId, useState, type KeyboardEvent as ReactKeyboardEvent, type Ref } from 'react'
import { Decoration, Extension, Node, type Editor, type JSONContent } from '@tiptap/core'
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type NodeViewProps } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { closeHistory } from '@tiptap/pm/history'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Decoration as ProseMirrorDecoration } from '@tiptap/pm/view'
import { attachmentSize } from '../lib/attachment-size.js'
import { ConversationImage, type ReadPastedImage } from './ConversationImage.js'
import { splitPastedImageReferences } from '../lib/pasted-image-reference.js'
import { composerKeywordMatches } from '../lib/composer-keywords.js'
import { encodeSemanticReference, expandSemanticReferences, parseComposerDraft, selectedImageReference, type ComposerSemanticReference } from '../lib/composer-semantic-reference.js'
import { createSemanticIconElement } from '../theme/icon-sprite.js'
import { useLinkTitlePreview } from '../lib/link-title-preview.js'
import { useClientUiPlatform, usePersonalLinkTitleReader, type ClientUiPlatform } from '../platform.js'
import { ConversationImageCollection } from './ConversationImageCollection.js'
import { uniqueImageReferences, type ConversationImageReference } from '../lib/conversation-image-references.js'
import { SemanticIcon } from '../theme/icons.js'
import { composerWordBefore, hasExplicitComposerTrigger, type ComposerCaret } from '../lib/composer-completion.js'
import { resolveComposerInputConfig, type ComposerInputConfig } from '../lib/composer-input-config.js'
import { getMarkdownSourceHighlights } from '../lib/markdown-source-highlight.js'
import { parseHttpLinkUrl } from '../lib/link-url.js'

const ComposerImageReader = createContext<ReadPastedImage | undefined>(undefined)
const ComposerDraftEditable = createContext<boolean | undefined>(undefined)
const ComposerReferenceActivation = createContext<((reference: ComposerSemanticReference) => void) | undefined>(undefined)
const COMPOSER_LINK_CLICK_SLOP = 4

function useDraftNodeRemoval({ node, editor, getPos }: Pick<NodeViewProps, 'node' | 'editor' | 'getPos'>) {
  const editable = useContext(ComposerDraftEditable) ?? editor.isEditable
  const current = useRef({ node, editable }); current.current = { node, editable }
  const alive = useRef(true)
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  function remove() {
    if (!alive.current || !current.current.editable || !editor.isEditable || editor.isDestroyed || current.current.node !== node) return
    const position = getPos()
    if (typeof position !== 'number' || editor.state.doc.nodeAt(position) !== node) return
    editor.chain().command(({ tr }) => { closeHistory(tr); return true }).deleteRange({ from: position, to: position + node.nodeSize }).setTextSelection(position).run()
    editor.view.dispatch(closeHistory(editor.state.tr))
    editor.view.focus()
  }
  return { editable, remove }
}

function imageNumber(decorations: readonly ProseMirrorDecoration[]): number | undefined {
  return decorations.find(item => item.spec.imageNumber !== undefined)?.spec.imageNumber
}

function ComposerImage({ node, editor, getPos, decorations, readImage }: Pick<NodeViewProps, 'node' | 'editor' | 'getPos' | 'decorations'> & { readImage?: ReadPastedImage }) {
  const sourceReader = useContext(ComposerImageReader)
  const { editable, remove } = useDraftNodeRemoval({ node, editor, getPos })
  const ordinal = imageNumber(decorations)
  const number = ordinal === undefined ? '' : ' ' + ordinal
  const upload = !readImage && selectedImageReference(node.attrs as ComposerSemanticReference)?.upload
  const summary = upload && upload.mimeType.startsWith('image/')
    ? `${upload.mimeType.slice(6).toUpperCase()} · ${attachmentSize(upload.byteLength)}` : 'Details unavailable'
  const description = `Image${number} · ${summary}`
  const label = readImage ? 'Remove image from draft' : `Remove image${number} from draft · ${summary}`
  return <NodeViewWrapper as="span" className="composer-image" contentEditable={false}>
    {readImage ? <span className="composer-image__preview"><ConversationImage pasted path={node.attrs.path} text={expandSemanticReferences(node.attrs.text)} readImage={sourceReader ?? readImage} /></span>
      : <span className="composer-image__summary" role="img" aria-label={description} title={description}>
        <SemanticIcon name="object.image" size={12} aria-hidden="true" />{ordinal}<span>{summary}</span>
      </span>}
    {editable ? <button type="button" className="composer-image__remove" aria-label={label} title={label} onClick={remove}>
      <SemanticIcon name="action.close" size={12} aria-hidden="true" />
    </button> : null}
  </NodeViewWrapper>
}

function ComposerFile({ node, editor, getPos }: Pick<NodeViewProps, 'node' | 'editor' | 'getPos'>) {
  const reference = node.attrs as ComposerSemanticReference
  const activate = useContext(ComposerReferenceActivation)
  const isAgent = reference.kind === 'agent'
  const { editable, remove } = useDraftNodeRemoval({ node, editor, getPos })
  const [revealed, setRevealed] = useState<typeof node | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const contentId = useId()
  const detail = useRef<HTMLSpanElement>(null)
  const open = revealed === node
  useLayoutEffect(() => {
    if (!open || !detail.current) return
    const viewport = editor.view.dom, bounds = viewport.getBoundingClientRect(), referenceBounds = detail.current.getBoundingClientRect()
    if (referenceBounds.bottom > bounds.bottom) viewport.scrollTop += referenceBounds.bottom - bounds.bottom
    else if (referenceBounds.top < bounds.top) viewport.scrollTop += referenceBounds.top - bounds.top
  }, [open, editor])
  return <NodeViewWrapper as="span" className="composer-file" contentEditable={false} data-tool-reference={reference.kind}
    onKeyDown={(event: ReactKeyboardEvent) => { if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setRevealed(null); trigger.current?.focus() } }}>
    <button ref={trigger} type="button" className="composer-file__name" title={reference.reference}
      aria-label={(isAgent ? 'Agent reference: ' : 'File reference: ') + reference.reference} aria-expanded={open} aria-controls={contentId}
      onClick={() => setRevealed(open ? null : node)}>
      <SemanticIcon name={isAgent ? 'object.agent' : 'conversation.reference-file'} size={12} aria-hidden="true" /><span>{reference.label}</span>
    </button>
    {editable ? <button type="button" className="composer-file__remove" aria-label={isAgent ? 'Remove Agent from draft' : 'Remove file from draft'} title={isAgent ? 'Remove Agent from draft' : 'Remove file from draft'} onClick={remove}>
      <SemanticIcon name="action.close" size={8} aria-hidden="true" />
    </button> : null}
    {open ? <span ref={detail} id={contentId} className="composer-file__reference"><code>{reference.reference}</code>
      {activate && !isAgent ? <button type="button" onClick={() => activate(reference)}>Open file</button> : null}
    </span> : null}
  </NodeViewWrapper>
}

export function draftDocument(value: string): JSONContent {
  return { type: 'doc', content: value.split('\n').map((line) => ({
    type: 'paragraph', content: parseComposerDraft(line).flatMap((part): JSONContent[] => 'text' in part
      ? splitPastedImageReferences(part.text).map((segment) => segment.kind === 'image'
        ? { type: 'pastedImage', attrs: { text: segment.text, path: segment.path } }
        : { type: 'text', text: segment.text })
      : (() => { const image = selectedImageReference(part.reference), parsed = image && splitPastedImageReferences(image.text).find(segment => segment.kind === 'image'); return parsed?.kind === 'image' ? [{ type: 'pastedImage', attrs: { text: part.raw, path: parsed.path } }] : [{ type: 'toolReference', attrs: part.reference }] })())
  })) }
}

export function documentDraft(doc: JSONContent): string {
  if (doc.type === 'text') return doc.text ?? ''
  if (doc.type === 'pastedImage') return doc.attrs?.text ?? ''
  if (doc.type === 'toolReference') return encodeSemanticReference(doc.attrs as ComposerSemanticReference)
  if (doc.type === 'hardBreak') return '\n'
  return (doc.content ?? []).map(documentDraft).join(doc.type === 'doc' ? '\n' : '')
}

function composerDecorations(doc: ProseMirrorNode): Decoration[] {
  const decorations: Decoration[] = []
  let source = '', imageIndex = 0
  const textRuns: { start: number; end: number; position: number }[] = []
  doc.forEach((paragraph, paragraphOffset, index) => {
    if (index > 0) source += '\n'
    paragraph.forEach((node, offset) => {
      const start = source.length
      source += node.isText ? node.text! : documentDraft(node.toJSON())
      const position = paragraphOffset + 1 + offset
      if (node.isText) textRuns.push({ start, end: source.length, position })
      // Derive the display order in this existing pass, never in the stored token or undo history.
      else if (node.type.name === 'pastedImage') imageIndex++
      else if (node.attrs.kind === 'image') decorations.push(Decoration.Node(position, position + node.nodeSize, {}, { imageNumber: ++imageIndex }))
    })
  })

  // The source codec counts the full text of each atom. Only decorate actual editable text.
  let firstRun = 0
  for (const { start, end, kind, href } of getMarkdownSourceHighlights(source)) {
    while (firstRun < textRuns.length && textRuns[firstRun]!.end <= start) firstRun++
    for (let index = firstRun; index < textRuns.length; index++) {
      const run = textRuns[index]!
      if (run.start >= end) break
      const from = run.position + Math.max(0, start - run.start)
      const to = run.position + Math.min(run.end, end) - run.start
      decorations.push(Decoration.Inline(from, to, { 'data-markdown-token': kind, ...(href === undefined ? {} : { 'data-composer-link': href }) }))
    }
  }
  return decorations
}

const composerMarkdownExtension = Extension.create({
  name: 'composerMarkdownHighlight',
  addDecorations() {
    return { create: ({ state }) => composerDecorations(state.doc) }
  }
})

/**
 * 识别词的下划线。命中 keyword 的裸词在正文**原位**获得装饰，不改文档内容。
 *
 * `keywords` 是一个 **getter 而不是数组**：扩展只在编辑器构造时装一次（`useMemo(…, [])`），传数组等于
 * 把当时的配置冻在闭包里，用户在设置页加一条 keyword 后编辑器永远不认它。这正是本仓「替身写成常量
 * 会藏起被测性质」同一族——快照与实时读在开发时表现完全一样，只有改过配置才分岔。
 *
 * 走 `addDecorations` 而不是自己写 ProseMirror 插件：已装的 @tiptap/core 自带这个钩子，装饰是纯派生
 * 的视图状态，不进文档、不进 undo 栈、不进草稿字符串。
 */
export function keywordUnderlineExtension(keywords: () => readonly string[], config: () => ComposerInputConfig = () => resolveComposerInputConfig()) {
  return Extension.create({
    name: 'promptKeywordUnderline',
    addDecorations() {
      return {
        create: ({ state }) => {
          const current = keywords()
          if (current.length === 0 || !config().keywords) return []
          const decorations: Decoration[] = []
          state.doc.descendants((node, pos) => {
            if (!node.isText || !node.text) return
            for (const match of composerKeywordMatches(node.text, current)) {
              if (hasExplicitComposerTrigger(node.text, match.to, config())) continue
              decorations.push(Decoration.Inline(pos + match.from, pos + match.to, {
                class: 'composer-keyword-hit',
                'data-composer-keyword': match.keyword
              }))
            }
          })
          return decorations
        }
      }
    }
  })
}

/** ProseMirror owns selection, composition and undo. Only our draft codec and reference node are custom. */
export function composerExtensions(
  onActivate?: (reference: ComposerSemanticReference) => void,
  keywords: () => readonly string[] = () => [],
  readPastedImage: ReadPastedImage = async () => null,
  config: () => ComposerInputConfig = () => resolveComposerInputConfig()
) {
  return [StarterKit.configure({
    blockquote: false, bold: false, bulletList: false, code: false, codeBlock: false,
    dropcursor: false, gapcursor: false, heading: false, horizontalRule: false,
    italic: false, link: false, listItem: false, listKeymap: false, orderedList: false,
    strike: false, underline: false, trailingNode: false
  }), Node.create({
    name: 'toolReference', group: 'inline', inline: true, atom: true, selectable: true,
    addAttributes() { return { token: { default: '' }, label: { default: '' }, kind: { default: 'skill' }, reference: { default: '' } } },
    renderHTML({ node }) { return ['span', { 'data-tool-reference': '', class: `composer-semantic-token composer-semantic-token--${node.attrs.kind}` }, node.attrs.label] },
    renderText({ node }) { return encodeSemanticReference(node.attrs as ComposerSemanticReference) },
    addNodeView() {
      const renderImage = ReactNodeViewRenderer(ComposerImage, {
        update: ({ oldNode, newNode, oldDecorations, newDecorations, updateProps }) => {
          if (newNode.attrs.kind !== 'image') return false
          if (oldNode !== newNode || imageNumber(oldDecorations) !== imageNumber(newDecorations)) updateProps()
          return true
        }
      })
      const renderFile = ReactNodeViewRenderer(ComposerFile, {
        update: ({ oldNode, newNode, updateProps }) => {
          if (newNode.attrs.kind !== 'file' && newNode.attrs.kind !== 'agent') return false
          if (oldNode !== newNode) updateProps()
          return true
        },
        stopEvent: ({ event }) => event.type !== 'drop' && !event.type.startsWith('drag') && Boolean(event.target && (event.target as Element).nodeType === 1 && (event.target as Element).closest('button'))
      })
      return props => {
        const { node, editor, getPos } = props
        const reference = node.attrs as ComposerSemanticReference
        if (reference.kind === 'image') return renderImage(props)
        if (reference.kind === 'file' || reference.kind === 'agent') return renderFile(props)
        if (reference.kind === 'mote') {
          const dom = props.view.dom.ownerDocument.createElement('span')
          dom.contentEditable = 'false'
          dom.className = 'composer-semantic-token composer-semantic-token--mote'
          dom.dataset.toolReference = 'mote'
          dom.textContent = reference.label
          return { dom }
        }
        const dom = props.view.dom.ownerDocument.createElement('button')
        dom.type = 'button'
        dom.contentEditable = 'false'
        dom.className = `composer-semantic-token composer-semantic-token--${reference.kind}`
        dom.dataset.toolReference = reference.kind
        dom.append(createSemanticIconElement(`conversation.reference-${reference.kind}`, dom.ownerDocument, { size: 12 }), dom.ownerDocument.createTextNode(reference.label))
        dom.title = `${reference.kind === 'subcommand' ? 'Expand prompt' : 'Open reference'}: ${reference.reference}`
        dom.setAttribute('aria-label', dom.title)
        dom.addEventListener('click', () => {
          if (reference.kind === 'subcommand') {
            const pos = getPos()
            if (typeof pos === 'number') editor.chain().focus().insertContentAt({ from: pos, to: pos + node.nodeSize }, draftDocument(reference.reference).content ?? []).run()
          } else onActivate?.(reference)
        })
        return { dom, stopEvent: (event) => event.type === 'click' }
      }
    }
  }), Node.create({
    name: 'pastedImage', group: 'inline', inline: true, atom: true, selectable: true,
    addAttributes() { return { text: { default: '' }, path: { default: '' } } },
    renderHTML({ node }) { return ['span', { 'data-pasted-image': node.attrs.path }, node.attrs.text] },
    renderText({ node }) { return node.attrs.text },
    addNodeView() {
      return ReactNodeViewRenderer(props => <ComposerImage {...props} readImage={readPastedImage} />)
    }
  }), keywordUnderlineExtension(keywords, config), composerMarkdownExtension, composerPendingInsertion]
}

export type InlineComposerProps = {
  /** Defer a never-presented editor; once presented its document and history stay mounted. */
  active?: boolean
  /** A host may decide after its sibling controls have committed their presentation. */
  autoFocus?: boolean | ((input: HTMLElement) => boolean)
  readPastedImage?: ReadPastedImage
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
  const draftContent = useMemo(() => draftDocument(props.value), [props.value])
  const imageReferences = useMemo(() => {
    const references: ConversationImageReference[] = []
    const visit = (node: JSONContent) => {
      if (node.type === 'pastedImage') references.push({ path: node.attrs!.path, text: expandSemanticReferences(node.attrs!.text) })
      else node.content?.forEach(visit)
    }
    visit(draftContent)
    return uniqueImageReferences(references)
  }, [draftContent])
  const editorRef = useRef<Editor | null>(null)
  const composition = useRef<{ base: string; before: string; after: string; text: string } | null>(null)
  const historyOrigin = useRef<{ editor: Editor; state: EditorState; draft: string } | null>(null)
  const latest = useRef(props)
  latest.current = props
  const history = useMemo(() => ({
    state: () => historyOrigin.current?.state,
    update(state: EditorState) {
      const origin = historyOrigin.current!
      if (origin.state.doc !== state.doc) {
        const draft = documentDraft(state.doc.toJSON())
        if (!latest.current.onHistoryDraftChange?.(origin.draft, draft))
          throw new Error('The original draft changed while browsing history. The attachment was not added.')
        origin.draft = draft
      }
      origin.state = state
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
    () => resolveComposerInputConfig(latest.current.completionConfig)
  ), [])
  function reportSelection(editor: Editor): void {
    if (editor.isDestroyed || !latest.current.onSelectionChange) return
    const { from, to, $from } = editor.state.selection
    const preceding = $from.nodeBefore
    const before = preceding?.isText ? composerWordBefore(preceding.text ?? '') : ''
    latest.current.onSelectionChange?.({ from, to, after: $from.parent.textBetween($from.parentOffset, Math.min($from.parent.content.size, $from.parentOffset + 1), '', '\ufffc'), before, composing: editor.view.composing })
  }
  const editorProps = useMemo(() => ({
    attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': latest.current['aria-label'], 'data-placeholder': latest.current.placeholder,
      ...(latest.current['aria-description'] ? { 'aria-description': latest.current['aria-description'] } : {}) },
    handleKeyDown: (view: any, event: KeyboardEvent) => {
      if (view.composing || event.isComposing || event.keyCode === 229) return false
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
        replaceComposerRange(editor, draftDocument('\n'))
        return true
      }
      const before = view.state.doc.cut(0, view.state.selection.from)
      latest.current.onKeyDown(event, documentDraft(before.toJSON()).length, view.state.selection.empty)
      return event.defaultPrevented
    },
    handleDOMEvents: {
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
        if (files.length > 1 && onDropFiles) {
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
          if (latest.current.onCompositionActivity) {
            composition.current = { base: documentDraft(doc.toJSON()), before: documentDraft(doc.cut(0, from).toJSON()),
              after: documentDraft(doc.cut(to).toJSON()), text: '' }
            latest.current.onCompositionActivity(true)
          }
        }
        return false
      },
      compositionupdate: (_view: unknown, event: CompositionEvent) => {
        if (composition.current) composition.current.text = event.data
        return false
      },
      compositionend: () => {
        const original = composition.current
        queueMicrotask(() => {
          const editor = editorRef.current
          if (editor) reportSelection(editor)
          if (original && composition.current === original) {
            composition.current = null
            latest.current.onCompositionActivity?.(false)
          }
        })
        return false
      },
      dragover: (view: any, event: DragEvent) => {
        if (!latest.current.disabled && latest.current.onDropFiles && [...(event.dataTransfer?.types ?? [])].includes('Files')) {
          event.preventDefault(); view.dom.dataset.fileDropTarget = 'true'
        }
        return false
      },
      dragleave: (view: any, event: DragEvent) => {
        if (!view.dom.contains(event.relatedTarget as globalThis.Node | null)) delete view.dom.dataset.fileDropTarget
        return false
      },
      drop: (view: any) => { delete view.dom.dataset.fileDropTarget; return false },
      dragend: (view: any) => { delete view.dom.dataset.fileDropTarget; return false }
    },
    handlePaste: (_view: any, event: ClipboardEvent) => {
      const editor = editorRef.current
      if (!editor || latest.current.disabled) return false
      const text = event.clipboardData?.getData('text/plain')
      if (text) {
        event.preventDefault()
        replaceComposerRange(editor, draftDocument(text))
        return true
      }
      return false
    },
    handleDrop: (view: any, event: DragEvent, _slice: unknown, moved: boolean) => {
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
    clipboardTextSerializer: (slice: any) => documentDraft({ type: 'doc', content: slice.content.toJSON() })
  }), [props.placeholder, props['aria-label'], props['aria-description']])
  const onUpdate = useMemo(() => ({ editor }: { editor: any }) => {
    const value = documentDraft(editor.getJSON())
    if (value === latest.current.value) return
    if (composition.current) composition.current.base = value
    latest.current.onValueChange(value)
  }, [])
  const editor = useEditor({
    immediatelyRender: false,
    extensions,
    // Tiptap creates the document after this callback, with the latest committed options.
    // Keep `content` out of its changing React options so edits don't reapply the editor view options.
    onBeforeCreate: ({ editor }) => {
      if (props.historyNavigation !== 'browsing') editor.setOptions({ content: draftContent })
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
    onTransaction: ({ editor }) => reportSelection(editor),
    onFocus: ({ editor }) => reportSelection(editor),
    editorProps
  })
  editorRef.current = editor
  useLayoutEffect(() => () => {
    const interrupted = composition.current
    if (!interrupted) return
    composition.current = null
    latest.current.onCompositionActivity?.(false, interrupted.text
      ? { base: interrupted.base, draft: interrupted.before + interrupted.text + interrupted.after } : undefined)
  }, [])
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return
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
      const target = editor.view.dom
      return target === target.ownerDocument.activeElement || target.contains(target.ownerDocument.activeElement)
    })
  }, [editor, props.disabled, platform])
  useImperativeHandle(props.insertionRef, () => ({
    compositionEnd() {
      if (!editor || editor.isDestroyed || !editor.view.composing) return
      const input = editor.view.dom
      return new Promise<void>(resolve => {
        const finish = () => {
          input.removeEventListener('compositionend', finish)
          editor.off('destroy', finish)
          resolve()
        }
        input.addEventListener('compositionend', finish)
        editor.on('destroy', finish)
      })
    },
    atFirstVisualLine: () => {
      if (!editor || editor.isDestroyed) return false
      // Layout can reflow without an editor transaction. Read the two caret boxes on this keypress.
      const { $head } = editor.state.selection
      const first = editor.view.coordsAtPos($head.start()), caret = editor.view.coordsAtPos($head.pos)
      return (caret.top + caret.bottom) / 2 <= first.bottom
    },
    replaceRange: (range, value) => {
      if (!editor || editor.isDestroyed || !editor.isEditable || latest.current.disabled || !editor.view.dom.isConnected || editor.view.composing) return false
      if (range.from < 0 || range.to > editor.state.doc.content.size || editor.state.doc.textBetween(range.from, range.to, '\n', '\ufffc') !== range.expected) return false
      editor.view.dispatch(closeHistory(editor.state.tr))
      // The caller names the original range; never replace the controlled draft or its following text.
      editor.commands.setTextSelection({ from: range.from, to: range.to })
      replaceComposerRange(editor, draftDocument(value), range)
      editor.view.dispatch(closeHistory(editor.state.tr))
      editor.commands.focus()
      return true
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
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    // React node views flush synchronously. Apply external drafts after this effect has committed.
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled || editor.isDestroyed || editor.view.composing) return
      const current = documentDraft(editor.getJSON())
      if (props.historyNavigation === 'browsing') {
        const entering = !historyOrigin.current
        historyOrigin.current ??= { editor, state: editor.state, draft: current }
        if (entering || current !== props.value) {
          const doc = editor.schema.nodeFromJSON(draftContent)
          // Preview through the maintained editor, with no prompt replacements in its undo stack.
          editor.view.updateState(EditorState.create({ schema: editor.schema, doc,
            selection: TextSelection.atEnd(doc), plugins: editor.state.plugins }))
        }
        reportSelection(editor)
        return
      }
      const origin = historyOrigin.current
      historyOrigin.current = null
      if (props.historyNavigation === 'restored' && origin?.editor === editor && origin.draft === props.value) {
        editor.view.updateState(origin.state)
      } else if (current !== props.value) {
        const wasEmpty = editor.isEmpty
        editor.chain().command(({ tr }) => { pendingInsertion.reset(tr); return true })
          .setMeta('addToHistory', false).setContent(draftContent, { emitUpdate: false }).run()
        if (wasEmpty) editor.commands.setTextSelection(editor.state.doc.content.size - 1)
      }
      reportSelection(editor)
    })
    return () => { cancelled = true }
  }, [editor, props.value, props.historyNavigation])
  // 改了设置页的 keyword 之后重算装饰。默认的 `update: 'document'` 只在**文档**变化时重跑，而这里变的
  // 是配置：不推这一下，用户新加的 keyword 要等到下次打字才划线，看起来就是"加了没用"。
  // 依赖用 join 出来的字符串而不是数组本身：取值层每次筛选都产出新数组，挂数组等于每次渲染都重算。
  // 分隔符取 `\n` 而不是 NUL：keyword 只允许 [A-Za-z0-9_-]，两者都不可能出现在词里，但本仓有一条
  // 守卫按「含 NUL 即视为二进制」跳过文件，源码里放一个 NUL 会让这个文件被受保护内容扫描静默豁免。
  const keywordKey = (props.keywords ?? []).join('\n')
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.commands.updateDecorations('promptKeywordUnderline')
  }, [editor, keywordKey, props.completionConfig])
  return <div className="composer__editor" data-placeholder={props.placeholder} data-disabled={props.disabled} data-empty={props.value.length === 0 ? 'true' : 'false'}>
    <ComposerReferenceActivation.Provider value={props.onActivateReference}><ComposerDraftEditable.Provider value={!props.disabled}><ComposerImageReader.Provider value={props.readPastedImage}><ConversationImageCollection references={imageReferences} readImage={props.readPastedImage}>
      <EditorContent editor={editor} />
    </ConversationImageCollection></ComposerImageReader.Provider></ComposerDraftEditable.Provider></ComposerReferenceActivation.Provider>
    {props.onPasteImage ? <div className="composer-paste-progress" role="status">{props.active !== false && props.preparingImage ? 'Preparing image attachment…' : ''}</div> : null}
    {linkPreview.reading ? <div className="composer-link-title" role="status">
      <span title={linkPreview.reading.url}>{'pending' in linkPreview.reading ? 'Reading document title…' : 'title' in linkPreview.reading ? linkPreview.reading.title : linkPreview.reading.issue}</span>
      <button type="button" className="small-button" aria-label="Dismiss document title" onClick={linkPreview.dismiss}><SemanticIcon name="action.close" size={12} /></button>
    </div> : null}
    {!editor && props.value ? <span className="composer__editor-fallback">{props.value}</span> : null}
  </div>
}
