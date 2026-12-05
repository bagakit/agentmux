import { useState } from 'react'
import CodeBlock from '@tiptap/extension-code-block'
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type NodeViewProps } from '@tiptap/react'
import { useMarkdownDiagramRenderer } from '../platform.js'
import { useVisibleWork } from '../lib/use-visible-work.js'
import { markdownDiagramLanguage } from './MarkdownCodeBlock.js'
import { NoteStaticMarkup, noteStaticMarkupLanguage } from './NoteStaticMarkup.js'

/** Presentation only: the inherited code node remains the original language, text and identity. */
export const NoteCodeBlock = CodeBlock.extend({
  // A real pre keeps multiline browser input inside the one content DOM.
  // An inner span/div can be replaced or split into unobserved siblings.
  addNodeView() { return ReactNodeViewRenderer(NoteCodeBlockView, { contentDOMElementTag: 'pre' }) },
})

function NoteCodeBlockView({ node, editor }: NodeViewProps) {
  const editable = useEditorState({ editor, selector: ({ editor }) => editor.isEditable })
  return <NoteCodePresentation node={node} editable={editable} inEditor />
}

export function NoteCodePresentation({ node, editable = false, inEditor = false }: Pick<NodeViewProps, 'node'> & { editable?: boolean; inEditor?: boolean }) {
  const Wrapper = inEditor ? NodeViewWrapper : 'div'
  const renderDiagram = useMarkdownDiagramRenderer()
  const language = typeof node.attrs.language === 'string' ? node.attrs.language : null
  const diagram = markdownDiagramLanguage(language)
  const markup = noteStaticMarkupLanguage(language)
  const [showSource, setShowSource] = useState(false)
  const { ref, visible } = useVisibleWork<HTMLDivElement>(Boolean(diagram && renderDiagram))
  // Editing never hides or replaces ProseMirror's content DOM, even while a preview is pending.
  const sourceVisible = editable || !diagram || !renderDiagram || showSource
  const sourceClass = `note-code-block__source${language ? ` language-${language}` : ''}`
  return <Wrapper className="note-code-block" data-block-id={node.attrs.blockId ?? undefined} data-diagram-language={diagram ?? undefined}>
    <div ref={ref}>
      {markup && <NoteStaticMarkup content={node.textContent} kind={markup} />}
      {diagram && <div className="note-code-block__header" contentEditable={false}>
        <span>{language?.trim() || diagram}</span>
        {!editable && renderDiagram && <button type="button" aria-expanded={showSource} onClick={() => setShowSource(value => !value)}>{showSource ? 'Hide source' : 'Show source'}</button>}
      </div>}
      {diagram && renderDiagram && <div className="note-code-block__preview" contentEditable={false}>
        {visible ? renderDiagram({ code: node.textContent, language: diagram, visible }) : <span className="note-code-block__notice">Diagram preview</span>}
      </div>}
      {diagram && !renderDiagram && <p className="note-code-block__notice" contentEditable={false} role="status">Diagram preview is unavailable here. The original source remains readable.</p>}
      {inEditor ? <NodeViewContent className={sourceClass} hidden={!sourceVisible} />
        : <pre className={sourceClass} hidden={!sourceVisible}>{node.textContent}</pre>}
    </div>
  </Wrapper>
}
