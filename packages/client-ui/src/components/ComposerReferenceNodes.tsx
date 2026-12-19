import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { AnchoredChoice } from './AnchoredChoice.js'
import { Node } from '@tiptap/core'
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { closeHistory } from '@tiptap/pm/history'
import type { Decoration as ProseMirrorDecoration } from '@tiptap/pm/view'
import { draftDocument } from '../lib/composer-document.js'
import { observeComposerReference } from '../lib/composer-reference-layout.js'
import { replaceComposerRange } from '../lib/composer-insertion.js'
import { attachmentSize } from '../lib/attachment-size.js'
import { encodeSemanticReference, expandSemanticReferences, selectedImageReference, type ComposerSemanticReference } from '../lib/composer-semantic-reference.js'
import { createSemanticIconElement } from '../theme/icon-sprite.js'
import { SemanticIcon } from '../theme/icons.js'
import type { ConversationImageReference } from '../lib/conversation-image-references.js'
import { ConversationImageCollection } from './ConversationImageCollection.js'
import { ConversationImage, type ReadPastedImage } from './ConversationImage.js'

const ComposerImageReader = createContext<ReadPastedImage | undefined>(undefined)
const ComposerDraftEditable = createContext<boolean | undefined>(undefined)
const ComposerReferenceActivation = createContext<((reference: ComposerSemanticReference) => void) | undefined>(undefined)

export function ComposerReferenceProvider({ activate, editable, images, readImage, children }: {
  activate: ((reference: ComposerSemanticReference) => void) | undefined
  editable: boolean
  images: readonly ConversationImageReference[]
  readImage: ReadPastedImage | undefined
  children: ReactNode
}) {
  return <ComposerReferenceActivation.Provider value={activate}>
    <ComposerDraftEditable.Provider value={editable}>
      <ComposerImageReader.Provider value={readImage}>
        <ConversationImageCollection references={images} readImage={readImage}>{children}</ConversationImageCollection>
      </ComposerImageReader.Provider>
    </ComposerDraftEditable.Provider>
  </ComposerReferenceActivation.Provider>
}

function useDraftNode({ node, editor, getPos }: Pick<NodeViewProps, 'node' | 'editor' | 'getPos'>) {
  const editable = useContext(ComposerDraftEditable) ?? editor.isEditable
  const current = useRef({ node, editable }); current.current = { node, editable }
  const element = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => observeComposerReference(editor, element.current!), [editor])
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
  return { editable, remove, element }
}

function imageNumber(decorations: readonly ProseMirrorDecoration[]): number | undefined {
  return decorations.find(item => item.spec.imageNumber !== undefined)?.spec.imageNumber
}

function ComposerImage({ node, editor, getPos, decorations, readImage }: Pick<NodeViewProps, 'node' | 'editor' | 'getPos' | 'decorations'> & { readImage?: ReadPastedImage }) {
  const sourceReader = useContext(ComposerImageReader)
  const { editable, remove, element } = useDraftNode({ node, editor, getPos })
  const ordinal = imageNumber(decorations)
  const number = ordinal === undefined ? '' : ' ' + ordinal
  const upload = !readImage && selectedImageReference(node.attrs as ComposerSemanticReference)?.upload
  const summary = upload && upload.mimeType.startsWith('image/')
    ? `${upload.mimeType.slice(6).toUpperCase()} · ${attachmentSize(upload.byteLength)}` : 'Details unavailable'
  const description = `Image${number} · ${summary}`
  const label = readImage ? 'Remove image from draft' : `Remove image${number} from draft · ${summary}`
  return <NodeViewWrapper as="span" ref={element} className="composer-image" contentEditable={false}>
    {readImage ? <span className="composer-image__preview"><ConversationImage pasted path={node.attrs.path} text={expandSemanticReferences(node.attrs.text)} readImage={sourceReader ?? readImage} /></span>
      : <span className="composer-image__summary" role="img" aria-label={description} title={description}>
        <SemanticIcon name="object.image" size={12} aria-hidden="true" />{ordinal}<span>{summary}</span>
      </span>}
    {editable ? <button type="button" className="composer-image__remove" aria-label={label} title={label} onClick={remove}>
      <SemanticIcon name="action.close" size={12} aria-hidden="true" />
    </button> : null}
  </NodeViewWrapper>
}

const references = {
  agent: { type: 'Agent', icon: 'object.agent' },
  file: { type: 'File', icon: 'conversation.reference-file' },
  mention: { type: 'Mote', icon: 'object.mote' },
  material: { type: 'Material', icon: 'object.link' }
} as const
const isInspectable = (kind: string): kind is keyof typeof references => Object.hasOwn(references, kind)

function ComposerReference({ node, editor, getPos }: Pick<NodeViewProps, 'node' | 'editor' | 'getPos'>) {
  const reference = node.attrs as ComposerSemanticReference
  const activate = useContext(ComposerReferenceActivation)
  const { type, icon } = references[reference.kind as keyof typeof references]
  const removeLabel = 'Remove ' + (reference.kind === 'file' ? 'file' : type) + ' from draft'
  const { editable, remove, element } = useDraftNode({ node, editor, getPos })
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
  if (reference.kind === 'material') {
    const address = reference.reference.split(' ', 1)[0]
    return <NodeViewWrapper as="span" ref={element} className="composer-file" contentEditable={false} data-tool-reference={reference.kind}>
      <AnchoredChoice label={reference.label} open={open} onOpenChange={next => setRevealed(next ? node : null)}
        boundary={button => button.closest('[data-workbench-region-id]')} dismissWhenAnchorHidden
        surface={{ className: 'composer-material-detail' }}
        trigger={<button type="button" className="composer-file__name" title={reference.label} aria-label={'Material reference: ' + reference.label}>
          <SemanticIcon name={icon} size={12} aria-hidden="true" /><span>{reference.label}</span>
        </button>}>
        <strong>{reference.label}</strong>
        <code>{address}</code>
        <details><summary>Read parameters</summary><code>{reference.reference}</code></details>
      </AnchoredChoice>
      {editable ? <button type="button" className="composer-file__remove" aria-label={removeLabel} title={removeLabel} onClick={remove}>
        <SemanticIcon name="action.close" size={8} aria-hidden="true" />
      </button> : null}
    </NodeViewWrapper>
  }
  return <NodeViewWrapper as="span" ref={element} className="composer-file" contentEditable={false} data-tool-reference={reference.kind}
    onKeyDown={(event: ReactKeyboardEvent) => { if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setRevealed(null); trigger.current?.focus() } }}>
    <button ref={trigger} type="button" className="composer-file__name" title={reference.reference}
      aria-label={type + ' reference: ' + reference.reference} aria-expanded={open} aria-controls={contentId}
      onClick={() => setRevealed(open ? null : node)}>
      <SemanticIcon name={icon} size={12} aria-hidden="true" /><span>{reference.label}</span>
    </button>
    {editable ? <button type="button" className="composer-file__remove" aria-label={removeLabel} title={removeLabel} onClick={remove}>
      <SemanticIcon name="action.close" size={8} aria-hidden="true" />
    </button> : null}
    {open ? <span ref={detail} id={contentId} className="composer-file__reference"><code>{reference.reference}</code>
      {activate && reference.kind === 'mention' ? <button type="button" onClick={() => activate(reference)}>Open Mote</button> : null}
      {activate && reference.kind === 'file' ? <button type="button" onClick={() => activate(reference)}>Open file</button> : null}
    </span> : null}
  </NodeViewWrapper>
}

export function composerReferenceNodes(onActivate: ((reference: ComposerSemanticReference) => void) | undefined, readPastedImage: ReadPastedImage) {
  return [Node.create({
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
      const renderReference = ReactNodeViewRenderer(ComposerReference, {
        update: ({ oldNode, newNode, updateProps }) => {
          if (!isInspectable(newNode.attrs.kind)) return false
          if (oldNode !== newNode) updateProps()
          return true
        },
        stopEvent: ({ event }) => event.type !== 'drop' && !event.type.startsWith('drag') && Boolean(event.target && (event.target as Element).nodeType === 1 && (event.target as Element).closest('button'))
      })
      return props => {
        const { node, editor, getPos } = props
        const reference = node.attrs as ComposerSemanticReference
        if (reference.kind === 'image') return renderImage(props)
        if (isInspectable(reference.kind)) return renderReference(props)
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
            if (editor.isDestroyed || !editor.isEditable || editor.view.composing) return
            const pos = getPos()
            if (typeof pos !== 'number' || editor.state.doc.nodeAt(pos) !== node) return
            replaceComposerRange(editor, draftDocument(reference.reference), { from: pos, to: pos + node.nodeSize })
            editor.view.focus()
          } else onActivate?.(reference)
        })
        return { dom, stopEvent: (event) => event.type === 'click' || event.type.startsWith('key') }
      }
    }
  }), Node.create({
    name: 'pastedImage', group: 'inline', inline: true, atom: true, selectable: true,
    addAttributes() { return { text: { default: '' }, path: { default: '' } } },
    renderHTML({ node }) { return ['span', { 'data-pasted-image': node.attrs.path }, expandSemanticReferences(node.attrs.text)] },
    renderText({ node }) { return node.attrs.text },
    addNodeView() {
      return ReactNodeViewRenderer(props => <ComposerImage {...props} readImage={readPastedImage} />)
    }
  })]
}
