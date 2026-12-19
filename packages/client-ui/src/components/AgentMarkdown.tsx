import { Fragment, memo, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import type { ContextMessagePart, ContextMessageStyle } from '@agentmux/core'
import { semanticIconComponent } from '../theme/icons.js'
import { observeThemePalette, readResolvedTheme } from '../theme/runtime.js'
const ThemeFootnoteReferenceIcon = semanticIconComponent('navigation.footnote-reference')
const ImageReferenceIcon = semanticIconComponent('object.image')
import { looksLikeMarkdown, parseAgentMarkdown, parseAgentMarkdownDocument, type BlockNode, type InlineNode, type MarkdownAlertType } from '../lib/agent-markdown.js'
import { classifyMarkdownLinkHref, referenceRevealLocation, splitMarkdownFileReferences, type MarkdownFileReference } from '../lib/markdown-file-reference.js'
import { splitPastedImageReferences } from '../lib/pasted-image-reference.js'
import { ConversationImage, type ReadPastedImage } from './ConversationImage.js'
import { parseHttpLinkUrl } from '../lib/link-url.js'
import { MarkdownOutline } from './MarkdownOutline.js'
import { MarkdownReadingLayoutControl, type MarkdownReadingLayout } from './MarkdownReadingLayout.js'
import { objectLinkReference, splitObjectLinkReferences } from '../lib/object-link-reference.js'
import { useObjectLinkRenderer, useMarkdownDiagramRenderer, useMarkdownPngPreview, useCapsuleEmbedRenderer, type ClientUiPlatform } from '../platform.js'
import { MarkdownCodeBlock, markdownDiagramLanguage } from './MarkdownCodeBlock.js'
import { MarkdownPngButton } from './MarkdownPngButton.js'
import { MarkdownMath } from './MarkdownMath.js'
import { ConversationImageCollection } from './ConversationImageCollection.js'
import { markdownImageReferences, pastedMarkdownImageReference } from '../lib/conversation-image-references.js'
import { useVisibleWork } from '../lib/use-visible-work.js'
import { useHorizontalReading } from '../lib/use-horizontal-reading.js'
import { ConversationProgressiveBody, needsProgressiveText } from './ConversationProgressiveBody.js'
import { markProgrammaticReadingScroll } from '../lib/reading-scroll.js'
import { isConversationBitmap } from '../lib/conversation-files.js'
import { VisibleFileImage, type RenderFileThumbnail } from './ConversationFileVisual.js'
import { ConversationLink, conversationLinkTarget } from './ConversationProse.js'
import { ConversationWords, highlightWords, joinReading, readProse, styledWords, withMessageRole,
  type MessageProse, type ReadingPiece, type ReadingText, type ReadingWord } from './ConversationWords.js'
import { ConversationLinkCard } from './ConversationLinkCard.js'

export { highlightConversationText } from './ConversationWords.js'

export type LinkClickModifiers = { metaKey: boolean; ctrlKey: boolean; altKey?: boolean; clientX: number; clientY: number }
export type OpenHttpLink = (url: string, event: LinkClickModifiers) => void
export type OpenWorkspaceFile = {
  (path: string, location?: { line: number; column?: number }, event?: LinkClickModifiers): void
  readonly renderThumbnail?: RenderFileThumbnail
}
export type RenderWorkspaceImage = (path: string, alt: string, linked?: boolean) => ReactNode
export type RenderMarkdownImage = (href: string, alt: string, linked?: boolean) => ReactNode | undefined
type ImageNode = Extract<InlineNode, { kind: 'image' }>

/** `<picture>` follows the App appearance owner, not the operating system. */
function useAppearanceMode(): 'dark' | 'light' {
  return useSyncExternalStore(listener => observeThemePalette(() => listener()), () => readResolvedTheme().mode, () => 'dark')
}

/** The theme variant replaces only the address; size and alternative text stay the author's. */
function ThemedImage({ node, render }: { node: ImageNode; render(href: string): ReactNode }) {
  const mode = useAppearanceMode()
  return <>{render(node.variants?.[mode] ?? node.href)}</>
}

/** A declared width/height only sizes the wrapper; it never reaches the image element as an attribute. */
function imageFrame(node: ImageNode): CSSProperties | undefined {
  if (!node.width && !node.height) return undefined
  return { ...(node.width ? { width: node.width } : {}),
    ...(node.height ? { height: node.height, '--md-image-height': node.height, '--md-image-width': node.width ? '100%' : 'auto' } : {}) }
}

type InlineContext = {
  // A captured message permits only an explicitly activated HTTP(S) link.
  openMessageLink?: (url: string) => Promise<void>
  messageMarks?: ContextMessageStyle['marks']
  highlighted?: ReadonlyMap<object, ReactNode> | undefined
  decorateText?: ((text: string) => ReactNode) | undefined
  openHttpLink: OpenHttpLink | undefined
  openWorkspaceFile?: OpenWorkspaceFile
  readPastedImage?: ReadPastedImage
  renderWorkspaceImage?: RenderWorkspaceImage
  renderImage?: RenderMarkdownImage
  workspaceRoot: string
  homeDir: string
  sourcePath?: string
  documentMode: boolean
  inputMode: boolean
  readOnly: boolean
  readOnlyImages: boolean
  visible: boolean
  previewPng?: ClientUiPlatform['previewMarkdownPng']
  hasDiagramRenderer: boolean
  embedCapsules: boolean
  embedIdentity?: string | undefined
  inLink?: boolean
  renderObjectLink?: ClientUiPlatform['renderObjectLink']
  renderCard?: ((id: string, body: ReactNode) => ReactNode) | undefined
}

function HostInlineLink({ className, title, open, children }: {
  className: string; title: string; open: (modifiers: LinkClickModifiers) => void; children: ReactNode
}) {
  function activate(event: MouseEvent<HTMLAnchorElement> | KeyboardEvent<HTMLAnchorElement>) {
    const point = 'clientX' in event ? { x: event.clientX, y: event.clientY } : event.currentTarget.getBoundingClientRect()
    open({ metaKey: event.metaKey, ctrlKey: event.ctrlKey, altKey: event.altKey, clientX: point.x, clientY: point.y })
  }
  // Stay in the text flow while routing activation exclusively through the Host.
  return <a role="link" tabIndex={0} className={className} title={title} onClick={activate}
    onKeyDown={event => { if (event.key === 'Enter' && !event.repeat) { event.preventDefault(); activate(event) } }}>
    {children}
  </a>
}

function FileReference({ children, reference, openWorkspaceFile, authored }: {
  children: ReactNode; reference: MarkdownFileReference; openWorkspaceFile: OpenWorkspaceFile; authored?: boolean
}) {
  return <HostInlineLink className={`md-link md-link--file${authored ? ' md-link--authored' : ''}`} title={reference.path}
    open={event => openWorkspaceFile(reference.path, referenceRevealLocation(reference), event)}>{children}</HostInlineLink>
}

/** Pasted tokens claim their own narrow syntax before the common Terminal file scanner. */
function TextWithFileReferences({ text, context }: { text: string; context: InlineContext }) {
  if (context.inLink && !context.openMessageLink) return <>{text}</>
  const plain = (value: string) => context.decorateText?.(value) ?? value
  if (context.readOnly && !context.readOnlyImages) return <>{plain(text)}</>
  if (context.renderObjectLink) return <>{splitObjectLinkReferences(text).map((segment, index) => segment.kind === 'object'
    ? <span key={index} data-reading-find-boundary>{context.renderObjectLink?.(segment.reference) ?? segment.text}</span>
    : <TextWithFileReferences key={index} text={segment.text} context={{ ...context, renderObjectLink: undefined }} />)}</>
  const { openWorkspaceFile, readPastedImage, workspaceRoot, homeDir } = context
  const images = readPastedImage ? splitPastedImageReferences(text) : [{ kind: 'text' as const, text }]
  return <>{images.map((image, imageIndex) => {
    if (image.kind === 'image' && readPastedImage) return <span key={imageIndex} data-reading-find-boundary><ConversationImage pasted active={context.visible} interactive={!context.readOnly} text={image.text} path={image.path} readImage={readPastedImage} /></span>
    if (!openWorkspaceFile) return <Fragment key={imageIndex}>{plain(image.text)}</Fragment>
    return <Fragment key={imageIndex}>{splitMarkdownFileReferences(image.text, workspaceRoot, homeDir).map((segment, index) => segment.kind === 'text'
      ? <Fragment key={index}>{plain(segment.text)}</Fragment>
      : <FileReference key={index} reference={segment.reference} openWorkspaceFile={openWorkspaceFile}>{segment.text}</FileReference>)}</Fragment>
  })}</>
}

/** Local document navigation never changes browser location or reaches another Markdown mount. */
function navigateWithinMarkdown(source: HTMLElement, attribute: 'data-md-anchor' | 'data-md-footnote' | 'data-md-footnote-reference', value: string): void {
  const root = source.closest('[data-markdown-root]')
  const target = Array.from(root?.querySelectorAll<HTMLElement>(`[${attribute}]`) ?? []).find(element => element.getAttribute(attribute) === value)
  target?.scrollIntoView?.({ block: 'start' })
  const viewport = target?.closest<HTMLElement>('[data-workbench-reading-scroll]')
  if (viewport) markProgrammaticReadingScroll(viewport, 'navigation')
  target?.focus({ preventScroll: true })
}

/** Rendering and gallery collection share the exact link-label fallback decision. */
function resolveLink(node: Extract<InlineNode, { kind: 'link' }>, context: InlineContext) {
  const object = context.renderObjectLink ? objectLinkReference(node.href, inlineLabel(node.children)) : null
  if (object) return { kind: 'object', object } as const
  if (context.documentMode && node.href.startsWith('#')) {
    let anchor: string
    try { anchor = decodeURIComponent(node.href.slice(1)) } catch { anchor = node.href.slice(1) }
    return { kind: 'anchor', anchor } as const
  }
  const file = context.openWorkspaceFile ? classifyMarkdownLinkHref(node.href, context.workspaceRoot, context.homeDir, context.sourcePath) : null
  if (file) return { kind: 'file', file } as const
  // A document link to another file's heading (`guide.md#setup`) opens that file, as on GitHub. The fragment
  // is only dropped; the remaining target passes the same single-decode, root-confined classification.
  const fragment = context.documentMode && context.openWorkspaceFile ? /^([^#?]+)#[^#]*$/u.exec(node.href.trim()) : null
  const anchored = fragment ? classifyMarkdownLinkHref(fragment[1]!, context.workspaceRoot, context.homeDir, context.sourcePath) : null
  if (anchored) return { kind: 'file', file: anchored } as const
  const url = parseHttpLinkUrl(node.href)
  return url ? { kind: 'http', url } as const : { kind: 'text' } as const
}

/** One image decision for every port; a theme variant only changes the address. */
function ImageContent({ node, href, context }: { node: ImageNode; href: string; context: InlineContext }) {
  if (context.readOnly) {
    if (context.readOnlyImages) {
      const image = context.renderImage?.(href, node.alt, context.inLink)
      if (image !== undefined) return <span data-reading-find-boundary>{image}</span>
      const pasted = context.readPastedImage ? pastedMarkdownImageReference(href, node.alt) : undefined
      if (pasted && context.readPastedImage) return <span data-reading-find-boundary><ConversationImage {...pasted}
        active={context.visible} interactive={false} readImage={context.readPastedImage} /></span>
    }
    const label = node.alt || href
    return <span data-reading-find-boundary className="md-image-attachment md-image-attachment--unavailable" title="Image reference">
      <ImageReferenceIcon size={14} /> {context.openMessageLink ? messageWords(node, label, context) : label}
    </span>
  }
  const image = context.renderImage?.(href, node.alt, context.inLink)
  if (image !== undefined) return <span data-reading-find-boundary>{image}</span>
  const file = classifyMarkdownLinkHref(href, context.workspaceRoot, context.homeDir, context.sourcePath)
  if (file && context.documentMode && context.renderWorkspaceImage) return <span data-reading-find-boundary>{context.inLink
    ? context.renderWorkspaceImage(file.path, node.alt, true) : context.renderWorkspaceImage(file.path, node.alt)}</span>
  const render = context.openWorkspaceFile?.renderThumbnail
  if (file && context.openWorkspaceFile) {
    const preview = !context.documentMode && !context.inputMode && render && isConversationBitmap(file.path)
    const label = node.alt || file.path
    const content = preview ? <VisibleFileImage path={file.path} render={render} active={context.visible} alt={label}>
      <span><ImageReferenceIcon size={14} /> {label}</span>
    </VisibleFileImage> : null
    if (context.inLink) return <span data-reading-find-boundary>{content ?? label}</span>
    return <span data-reading-find-boundary><button type="button" className="md-image-attachment" title={file.path}
      onClick={event => context.openWorkspaceFile?.(file.path, referenceRevealLocation(file), event)}>
      {content ?? <><ImageReferenceIcon size={14} /> {label}</>}
    </button></span>
  }
  if (context.inLink) return <span data-reading-find-boundary>{node.alt || href}</span>
  return <span data-reading-find-boundary className="md-image-attachment md-image-attachment--unavailable" title="Only workspace images can be previewed"><ImageReferenceIcon size={14} /> {node.alt || href}</span>
}

function Inline({ nodes, context }: { nodes: InlineNode[]; context: InlineContext }) {
  return <>{nodes.map((node, index) => {
    const key = `${node.kind}-${index}`
    if (context.openMessageLink && node.kind === 'text') return <Fragment key={key}>{messageWords(node, node.text, context)}</Fragment>
    if (node.kind === 'text') return <TextWithFileReferences key={key} text={node.text} context={context} />
    if (node.kind === 'break') return <br key={key} />
    if (node.kind === 'code') return <code key={key} className="md-code">{context.openMessageLink ? messageWords(node, node.text, context)
      : <TextWithFileReferences text={node.text} context={{ ...context, renderObjectLink: undefined, decorateText: undefined }} />}</code>
    if (node.kind === 'math' && context.openMessageLink) return <span key={key} className="md-math">
      <code className="md-code">{messageWords(node, node.source, context)}</code>
    </span>
    if (node.kind === 'math') return <MarkdownMath key={key} expression={node.text} source={node.source} visible={context.visible && !context.readOnly} />
    if (node.kind === 'strong') return <strong key={key}><Inline nodes={node.children} context={context} /></strong>
    if (node.kind === 'emphasis') return <em key={key}><Inline nodes={node.children} context={context} /></em>
    if (node.kind === 'strike') return <del key={key}><Inline nodes={node.children} context={context} /></del>
    if (node.kind === 'footnote-reference') {
      if (context.readOnly) return <sup key={key} className="md-footnote-reference">
        {context.openMessageLink ? messageWords(node, String(node.number), context) : node.number}
      </sup>
      const reference = `${node.number}:${node.occurrence}`
      // An explicit link owns its label's one action; footnotes must not nest another button.
      if (context.inLink) return <sup key={key} className="md-footnote-reference" data-md-footnote-reference={reference} tabIndex={-1}>{node.number}</sup>
      return <sup key={key} className="md-footnote-reference"><button type="button" className="md-link"
        data-md-footnote-reference={reference} aria-label={`Read footnote ${node.number}`}
        onClick={event => navigateWithinMarkdown(event.currentTarget, 'data-md-footnote', String(node.number))}>{node.number}</button></sup>
    }
    if (node.kind === 'image') {
      const frame = imageFrame(node)
      const content = node.variants ? <ThemedImage node={node} render={href => <ImageContent node={node} href={href} context={context} />} />
        : <ImageContent node={node} href={node.href} context={context} />
      return frame ? <span key={key} className="md-image-frame" data-sized="" style={frame}>{content}</span> : <Fragment key={key}>{content}</Fragment>
    }
    if (node.kind === 'html-mark') {
      const Tag = node.tag
      return <Tag key={key} className={`md-${node.tag}`} {...(node.title ? { title: node.title } : {})}><Inline nodes={node.children} context={context} /></Tag>
    }
    // A link inside a link label (Markdown label with an HTML <a>) is only its text: one control, one destination.
    if (context.inLink) return <Fragment key={key}><Inline nodes={node.children} context={context} /></Fragment>
    const labelContext = { ...context, inLink: true }
    if (context.openMessageLink) return <ConversationLink key={key} href={node.href} label={inlineLabel(node.children)} open={context.openMessageLink}>
      <Inline nodes={node.children} context={labelContext} />
    </ConversationLink>
    if (context.readOnly) return <span key={key} className="md-link md-link--readonly" title={node.href}><Inline nodes={node.children} context={labelContext} /></span>
    const target = resolveLink(node, context)
    if (target.kind === 'object') return <span key={key} data-reading-find-boundary>{context.renderObjectLink?.(target.object) ?? <Inline nodes={node.children} context={labelContext} />}</span>
    if (target.kind === 'anchor') return <button key={key} type="button" className="md-link" title={node.href}
      onClick={event => navigateWithinMarkdown(event.currentTarget, 'data-md-anchor', target.anchor)}><Inline nodes={node.children} context={labelContext} /></button>
    if (target.kind === 'file' && context.openWorkspaceFile) return <FileReference key={key} authored reference={target.file}
      openWorkspaceFile={context.openWorkspaceFile}><Inline nodes={node.children} context={labelContext} /></FileReference>
    if (target.kind !== 'http') return <Fragment key={key}><Inline nodes={node.children} context={labelContext} /></Fragment>
    const url = target.url
    const { openHttpLink } = context
    if (!openHttpLink) return <span key={key} title={url}><Inline nodes={node.children} context={labelContext} /></span>
    return <HostInlineLink key={key} className="md-link" title={url} open={event => openHttpLink(url, event)}>
      <Inline nodes={node.children} context={labelContext} />
    </HostInlineLink>
  })}</>
}

function inlineLabel(nodes: InlineNode[]): string {
  return nodes.map(node => 'text' in node ? node.text : 'children' in node ? inlineLabel(node.children) : node.kind === 'break' ? ' ' : '').join('')
}

function textOnlyLinkLabel(nodes: InlineNode[]): boolean {
  return nodes.every(node => node.kind === 'text' || node.kind === 'code' ||
    (node.kind === 'strong' || node.kind === 'emphasis' || node.kind === 'strike' || node.kind === 'html-mark') && textOnlyLinkLabel(node.children))
}

function tableCellText(nodes: InlineNode[]): string {
  return nodes.map(node => 'children' in node ? tableCellText(node.children) : 'text' in node ? node.text :
    node.kind === 'break' ? '\n' : node.kind === 'image' ? node.alt || node.href : String(node.number)).join('')
}

function MarkdownTable({ node, context }: { node: Extract<BlockNode, { kind: 'table' }> | MessageTable; context: InlineContext }) {
  const viewport = useVisibleWork<HTMLTableElement>(context.visible && !context.readOnly)
  const reading = useHorizontalReading<HTMLDivElement>(viewport.visible, node)
  const table = <div className="md-table-scroll md-horizontal-reading" {...reading} aria-label={reading.tabIndex === 0 ? 'Scrollable table' : undefined}>
    <table ref={viewport.ref} className="md-table"><thead><tr>{node.header.map((cell, index) => <th key={index}
      {...(node.align[index] ? { 'data-align': node.align[index] } : {})}><Inline nodes={cell} context={context} /></th>)}</tr></thead>
      <tbody>{node.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, index) => <td key={index}
        {...(node.align[index] ? { 'data-align': node.align[index] } : {})}>
        {Array.isArray(cell) ? <Inline nodes={cell} context={context} />
          : <MessageBlocks document={cell} context={context} />}
      </td>)}</tr>)}</tbody></table>
  </div>
  if (!context.previewPng || node.kind === 'message-table') return table
  return <div className="md-export-block">{table}
    <MarkdownPngButton kind="table" onExport={context.previewPng} block={() => ({
      kind: 'table', align: node.align, rows: [node.header, ...node.rows].map(row => row.map(cell => tableCellText(cell)))
    })} />
  </div>
}

const ALERT_PRESENTATION: Record<MarkdownAlertType, { label: string; Icon: ReturnType<typeof semanticIconComponent> }> = {
  note: { label: 'Note', Icon: semanticIconComponent('editor.markdown-alert-note') },
  tip: { label: 'Tip', Icon: semanticIconComponent('editor.markdown-alert-tip') },
  important: { label: 'Important', Icon: semanticIconComponent('editor.markdown-alert-important') },
  warning: { label: 'Warning', Icon: semanticIconComponent('editor.markdown-alert-warning') },
  caution: { label: 'Caution', Icon: semanticIconComponent('editor.markdown-alert-caution') }
}

/** The type is named in text and by icon; color is a third, redundant signal. */
function MarkdownAlert({ node, context, path }: { node: Extract<BlockNode, { kind: 'alert' }>; context: InlineContext; path: string }) {
  const { label, Icon } = ALERT_PRESENTATION[node.alert]
  return <div className="md-alert" data-alert-type={node.alert} role="note" aria-label={label}>
    <p className="md-alert__title"><Icon size={14} aria-hidden="true" />{context.openMessageLink ? messageWords(node, label, context) : label}</p>
    {node.children.map((child, index) => <Block key={index} node={child} context={context} path={`${path}:alert:${index}`} />)}
  </div>
}

function htmlTableSections({ rows }: Extract<BlockNode, { kind: 'html-table' }>) {
  return { head: rows.filter(row => row.head), body: rows.filter(row => !row.head) }
}

/** Author widths are proportions of the reading column; cells keep Markdown structure. */
function MarkdownHtmlTable({ node, context, path }: { node: Extract<BlockNode, { kind: 'html-table' }>; context: InlineContext; path: string }) {
  const viewport = useVisibleWork<HTMLTableElement>(context.visible && !context.readOnly)
  const reading = useHorizontalReading<HTMLDivElement>(viewport.visible, node)
  const { head, body } = htmlTableSections(node)
  // Layout cards read authored percentages as proportions: when every cell of a row names one and they
  // sum to less than 100 (33% x 3), the row fills the column. Anything else keeps the author's widths.
  const row = (entry: (typeof node.rows)[number], rowIndex: number, section: string) => {
    const total = node.layout ? entry.cells.reduce((sum, cell) => sum + (cell.width?.endsWith('%') ? Number.parseFloat(cell.width) : NaN), 0) : NaN
    return <tr key={rowIndex}>{entry.cells.map((cell, index) => {
      const Cell = cell.header ? 'th' : 'td'
      const width = cell.width && total > 0 && total < 100 ? `${(Number.parseFloat(cell.width) / total * 100).toFixed(3)}%` : cell.width
      return <Cell key={index} className="md-html-cell" {...(cell.align ? { 'data-align': cell.align } : {})} {...(cell.valign ? { 'data-valign': cell.valign } : {})}
        {...(cell.colspan ? { colSpan: cell.colspan } : {})} {...(cell.rowspan ? { rowSpan: cell.rowspan } : {})} style={width ? { width } : undefined}>
        {cell.children.map((child, childIndex) => <Block key={childIndex} node={child} context={context} path={`${path}:${section}:${rowIndex}:${index}:${childIndex}`} />)}
      </Cell>
    })}</tr>
  }
  return <div className="md-table-scroll md-horizontal-reading" {...reading} aria-label={reading.tabIndex === 0 ? 'Scrollable table' : undefined}>
    <table ref={viewport.ref} className={`md-html-table${node.layout ? ' md-html-table--layout' : ''}`} {...(node.layout ? { role: 'presentation' } : {})}>
      {node.caption ? <caption><Inline nodes={node.caption} context={context} /></caption> : null}
      {head.length ? <thead>{head.map((entry, index) => row(entry, index, 'head'))}</thead> : null}
      <tbody>{body.map((entry, index) => row(entry, index, 'body'))}</tbody>
    </table>
  </div>
}

type CapsuleBlockReference = { uri: string; capsuleId: string; title: string; position: string | number }

/** All page syntax shares Core's exact identity reader; code and link labels stay literal. */
function capsuleBlockReferences(nodes: InlineNode[]): CapsuleBlockReference[] {
  const references = new Map<string, CapsuleBlockReference>()
  function add(uri: string, title: string, position: string | number): void {
    const reference = objectLinkReference(uri)
    if (reference?.target.kind === 'capsule' && !references.has(uri)) references.set(uri, {
      uri, capsuleId: reference.target.capsuleId, title, position
    })
  }
  function visit(children: InlineNode[], prefix = ''): void {
    children.forEach((node, index) => {
      const position = prefix ? `${prefix}:${index}` : index
      if (node.kind === 'text') for (const [segmentIndex, segment] of splitObjectLinkReferences(node.text).entries()) {
        if (segment.kind === 'object') add(segment.reference.uri, '', `${position}:text:${segmentIndex}`)
      }
      else if (node.kind === 'link') add(node.href, inlineLabel(node.children), position)
      else if (node.kind === 'image') add(node.href, node.alt, position)
      else if (node.kind === 'strong' || node.kind === 'emphasis' || node.kind === 'strike' || node.kind === 'html-mark') visit(node.children, String(position))
    })
  }
  visit(nodes)
  return [...references.values()]
}

function onlyCapsuleReferences(nodes: InlineNode[]): boolean {
  return nodes.every(node => {
    if (node.kind === 'break') return true
    if (node.kind === 'text') return splitObjectLinkReferences(node.text).every(segment => segment.kind === 'object'
      ? segment.reference.target.kind === 'capsule' : !segment.text.trim())
    if (node.kind === 'link' || node.kind === 'image') return objectLinkReference(node.href)?.target.kind === 'capsule'
    return (node.kind === 'strong' || node.kind === 'emphasis' || node.kind === 'strike' || node.kind === 'html-mark') && onlyCapsuleReferences(node.children)
  })
}

function MarkdownCapsuleReferences({ references, context, path }: { references: CapsuleBlockReference[]; context: InlineContext; path: string }) {
  return <>{references.map(reference => <MarkdownCapsule key={`${reference.position}:${reference.uri}`} uri={reference.uri}
    capsuleId={reference.capsuleId} title={reference.title} active={context.visible} inert={context.readOnly || context.documentMode}
    presentationKey={context.embedIdentity ? JSON.stringify([context.embedIdentity, path, reference.position, reference.uri]) : undefined} />)}</>
}

/** The Host owns the page; the reader only acquires its visible presentation. */
function MarkdownCapsule({ uri, capsuleId, title, active, inert, presentationKey }: { uri: string; capsuleId: string; title: string; active: boolean; inert: boolean; presentationKey?: string | undefined }) {
  const render = useCapsuleEmbedRenderer()
  const viewport = useVisibleWork<HTMLDivElement>(active && !inert && Boolean(render) && Boolean(presentationKey))
  return <div ref={viewport.ref} data-reading-find-boundary data-capsule-embed={capsuleId}>
    {!inert && render && presentationKey ? render({ uri, capsuleId, title, visible: viewport.visible, presentationKey })
      : <p className="md-paragraph">{title ? `${title} · ` : ''}<code className="md-code">{uri}</code></p>}
  </div>
}

function Block({ node, context, path, topLevel = false }: { node: BlockNode; context: InlineContext; path: string; topLevel?: boolean }) {
  if (topLevel && node.kind === 'paragraph' && !context.readOnly && !context.documentMode && context.openHttpLink) {
    const content = node.children.filter(child => child.kind !== 'text' || child.text.trim())
    const link = content.length === 1 && content[0]?.kind === 'link' ? content[0] : null
    const target = link ? resolveLink(link, context) : null
    if (link && target?.kind === 'http' && textOnlyLinkLabel(link.children)) return <ConversationLinkCard url={target.url} href={link.href} label={inlineLabel(link.children)} open={context.openHttpLink} visible={context.visible} />
  }
  if (node.kind === 'paragraph') {
    const align = node.align ? { 'data-align': node.align } : {}
    const explicit = !context.openMessageLink && node.children.some(child => child.kind === 'image') && node.children.every(child =>
      child.kind === 'break' || child.kind === 'text' && !child.text.trim() || child.kind === 'image' && objectLinkReference(child.href)?.target.kind === 'capsule')
    const references = context.embedCapsules || explicit ? capsuleBlockReferences(node.children) : []
    const pages = <MarkdownCapsuleReferences references={references} context={context} path={path} />
    if (references.length && (explicit || onlyCapsuleReferences(node.children))) return pages
    return <><p className="md-paragraph" {...align}><Inline nodes={node.children} context={context} /></p>{pages}</>
  }
  if (node.kind === 'heading') {
    const Heading = context.documentMode ? (['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const)[node.level - 1] ?? 'h6' : 'p'
    return <><Heading className="md-heading" data-level={node.level} {...(node.align ? { 'data-align': node.align } : {})} data-md-anchor={node.anchor} tabIndex={context.documentMode && !context.readOnly ? -1 : undefined}>
      {context.inputMode && node.sourceMarker ? `${node.sourceMarker}${node.children.length ? ' ' : ''}` : null}
      <Inline nodes={node.children} context={context} /></Heading>
      {context.embedCapsules ? <MarkdownCapsuleReferences references={capsuleBlockReferences(node.children)} context={context} path={path} /> : null}</>
  }
  if (node.kind === 'code') return <MarkdownCodeBlock code={node.text} language={node.language}
    decorateLiteral={context.openMessageLink ? text => messageWords(node, text, context) : undefined} visible={context.visible && !context.readOnly} readOnly={context.readOnly} previewPng={context.previewPng} />
  if (node.kind === 'math' && context.openMessageLink) return <span className="md-math md-math--display">
    <code className="md-code">{messageWords(node, node.source, context)}</code>
  </span>
  if (node.kind === 'math') return <MarkdownMath expression={node.text} source={node.source} display visible={context.visible && !context.readOnly} />
  if (node.kind === 'list') {
    const Tag = node.ordered ? 'ol' : 'ul'
    return <Tag className="md-list" start={node.ordered ? node.start : undefined}>{node.items.map((item, index) => {
      const checked = node.checked?.[index], task = typeof checked === 'boolean'
      const content = item.map((child, childIndex) => <Block key={childIndex} node={child} context={context} path={`${path}:list:${index}:${childIndex}`} />)
      return <li key={index} className={task ? 'md-task-item' : undefined} data-checked={task ? checked : undefined}>
        {task ? <><input type="checkbox" checked={checked} readOnly disabled aria-label={checked ? 'Completed task' : 'Incomplete task'} /><div className="md-task-item__content">{content}</div></> : content}
      </li>
    })}</Tag>
  }
  if (node.kind === 'quote') return <blockquote className="md-quote">{node.children.map((child, index) => <Block key={index} node={child} context={context} path={`${path}:quote:${index}`} />)}</blockquote>
  if (node.kind === 'rule') return <hr className="md-rule" />
  if (node.kind === 'container') {
    const children = node.children.map((child, index) => <Block key={index} node={child} context={context} path={`${path}:container:${index}`} />)
    if (node.cardId && context.renderCard) return <>{context.renderCard(node.cardId, children)}</>
    return <div className="md-container" {...(node.align ? { 'data-align': node.align } : {})} {...(node.indent ? { 'data-indent': '' } : {})}>{children}</div>
  }
  if (node.kind === 'html-table') return <MarkdownHtmlTable node={node} context={context} path={path} />
  if (node.kind === 'details') return <details className="md-details" open={node.open || undefined}>
    <summary className="md-details__summary"><Inline nodes={node.summary} context={context} /></summary>
    <div className="md-details__body">{node.children.map((child, index) => <Block key={index} node={child} context={context} path={`${path}:details:${index}`} />)}</div>
  </details>
  if (node.kind === 'alert') return <MarkdownAlert node={node} context={context} path={path} />
  if (node.kind === 'table') return <><MarkdownTable node={node} context={context} />
    {context.embedCapsules ? <MarkdownCapsuleReferences references={capsuleBlockReferences([...node.header, ...node.rows.flat()].flat())} context={context} path={path} /> : null}</>
  return <section className="md-footnotes" aria-label="Footnotes"><ol className="md-list">{node.items.map(note => <li key={note.identifier}
    data-md-footnote={note.number} tabIndex={context.readOnly ? undefined : -1}>{note.children.map((child, index) => <Block key={index} node={child} context={context} path={`${path}:footnote:${note.number}:${index}`} />)}
    {!context.readOnly && <span className="md-footnote-backlinks">{Array.from({ length: note.references }, (_, index) => <button key={index} type="button" className="md-link"
      aria-label={`Return to footnote ${note.number} reference ${index + 1}`} onClick={event => navigateWithinMarkdown(event.currentTarget, 'data-md-footnote-reference', `${note.number}:${index + 1}`)}><ThemeFootnoteReferenceIcon size={12} />{index > 0 ? index + 1 : ''}</button>)}</span>}
  </li>)}</ol></section>
}

type AgentMarkdownProps = {
  content: string
  decorateText?: (text: string) => ReactNode
  /** Exact original message/part reading identity supplied by the source owner; never grants authority. */
  embedIdentity?: string | undefined
  className?: string
  /** Host activity; viewport visibility is checked independently for each expensive block. */
  visible?: boolean
  openHttpLink?: OpenHttpLink
  openWorkspaceFile?: OpenWorkspaceFile
  readPastedImage?: ReadPastedImage
  workspaceRoot?: string
  homeDir?: string
  sourcePath?: string
  documentMode?: boolean
  /** An explicit document preview may render candidate card ranges; normal Markdown keeps their source markers. */
  renderCard?: ((id: string, body: ReactNode) => ReactNode) | undefined
  /** Incoming Markdown keeps source heading markers and compact body-sized typography. */
  inputMode?: boolean
  /** File document navigation. Conversations and inert previews never mount an outline. */
  outline?: boolean
  /** Selectable preview prose without link actions, resource reads or document navigation. */
  readOnly?: boolean
  /** Explicit image-only reading through supplied ports; all navigation remains inert. */
  readOnlyImages?: boolean
  /** Root-confined path resolved against the document. A linked image must return noninteractive phrasing content. */
  renderWorkspaceImage?: RenderWorkspaceImage
  /** Host-owned attachment/resource presentation. Read-only image opt-in requires noninteractive output. Undefined retains the existing path policy. */
  renderImage?: RenderMarkdownImage
  /** Reveal one explicitly located original body, without changing semantic disclosures. */
  reveal?: boolean
  /** Conversation blocks may use a supplied host image export. */
  exportBlocks?: boolean
  /** Inline message prose or answer text participates in the active reader's tail priority. */
  primaryMessageBody?: boolean
  /** Document reading layout owned by the Host; only an interactive file document offers it. */
  readingLayout?: MarkdownReadingLayout
  /** Extra controls for an interactive reader's toolbar, outside its scrolling document. */
  documentTools?: ReactNode
}

/** Shared safe content renderer. Parsing is lazy until display or an explicit local query. */
export function AgentMarkdown(props: AgentMarkdownProps) {
  const { content, className, openHttpLink, openWorkspaceFile, readPastedImage,
    workspaceRoot = '', homeDir = '', sourcePath, documentMode = false, inputMode = false, readOnly = false,
    readOnlyImages = false, renderWorkspaceImage, renderImage, outline = false, visible = true, reveal = false, embedIdentity, readingLayout, renderCard } = props
  const renderObjectLink = useObjectLinkRenderer()
  const previewPng = useMarkdownPngPreview()
  const hasDiagramRenderer = Boolean(useMarkdownDiagramRenderer())
  const embedCapsules = Boolean(useCapsuleEmbedRenderer() && embedIdentity && !readOnly && !documentMode)
  const opensHttpLinks = Boolean(openHttpLink && !readOnly)
  const isInput = inputMode && !documentMode
  const previewCards = documentMode && Boolean(renderCard)
  const parseMode = documentMode && (outline && !readOnly || previewCards) ? 'document' : documentMode || isInput ? 'blocks' : 'auto'
  const parse = useMemo(() => {
    let evaluated = false
    let value: { document: ReturnType<typeof parseAgentMarkdownDocument> | null; blocks: BlockNode[] } | null = null
    return () => {
      if (!evaluated) {
        evaluated = true
        if (parseMode !== 'auto' || opensHttpLinks && /https?:\/\//iu.test(content) || looksLikeMarkdown(content) || embedCapsules && splitObjectLinkReferences(content).some(segment => segment.kind === 'object' && segment.reference.target.kind === 'capsule')) {
          const document = parseMode === 'document' ? parseAgentMarkdownDocument(content, { previewCards }) : null
          value = { document, blocks: document?.blocks ?? parseAgentMarkdown(content) }
        }
      }
      return value
    }
  }, [content, parseMode, opensHttpLinks, embedCapsules, previewCards])
  const context: InlineContext = { openHttpLink, workspaceRoot, homeDir, documentMode, inputMode: isInput, readOnly, readOnlyImages, visible, previewPng: props.exportBlocks && !readOnly && !documentMode ? previewPng : undefined, hasDiagramRenderer, embedCapsules, embedIdentity, decorateText: props.decorateText, renderCard,
    ...(!readOnly && !documentMode && renderObjectLink ? { renderObjectLink } : {}),
    ...(sourcePath ? { sourcePath } : {}), ...(!readOnly && openWorkspaceFile ? { openWorkspaceFile } : {}),
    ...((!readOnly || readOnlyImages) && readPastedImage ? { readPastedImage } : {}), ...(!readOnly && renderWorkspaceImage ? { renderWorkspaceImage } : {}),
    ...((!readOnly || readOnlyImages) && renderImage ? { renderImage } : {}) }
  const reading = useMemo(() => {
    let blocks: string[] | undefined
    return () => blocks ??= markdownReadingBlocks(parse()?.blocks ?? null, content, context)
  },
    [parse, content, isInput, documentMode, readOnly, readOnlyImages, renderObjectLink, readPastedImage, openWorkspaceFile, workspaceRoot, homeDir, sourcePath, hasDiagramRenderer, visible])
  return <ConversationProgressiveBody heavy={needsProgressiveText(content)} reveal={reveal} reading={reading}
    primaryMessageBody={props.primaryMessageBody === true}>
    <AgentMarkdownBody content={content} className={className} context={context} parse={parse}
      readingLayout={documentMode && !readOnly ? readingLayout : undefined}
      documentTools={documentMode && !readOnly ? props.documentTools : undefined} />
  </ConversationProgressiveBody>
}

function AgentMarkdownBody({ content, className, context, parse, readingLayout, documentTools }: {
  content: string; className?: string | undefined; context: InlineContext; readingLayout?: MarkdownReadingLayout | undefined
  documentTools?: ReactNode
  parse: () => { document: ReturnType<typeof parseAgentMarkdownDocument> | null; blocks: BlockNode[] } | null
}) {
  const parsed = parse()
  const { readPastedImage, readOnly, renderObjectLink, documentMode, openWorkspaceFile, workspaceRoot, homeDir, sourcePath } = context
  const isInput = context.inputMode
  const plainContent = !parsed || (!parsed.blocks.length && !documentMode)
  const imageReferences = useMemo(() => readPastedImage && !readOnly
    ? markdownImageReferences(content, plainContent ? undefined : parsed?.blocks, Boolean(context.renderObjectLink), node => resolveLink(node, context).kind === 'text') : [],
  [content, parsed, plainContent, readPastedImage, readOnly, renderObjectLink, documentMode, openWorkspaceFile, workspaceRoot, homeDir, sourcePath])
  if (plainContent) return <ConversationImageCollection references={imageReferences} readImage={readPastedImage}><p className={className ? `${className} md-paragraph` : 'md-paragraph'}><TextWithFileReferences text={content} context={context} /></p></ConversationImageCollection>
  const { document, blocks } = parsed!
  const layout = readingLayout?.value
  const tools = Boolean(document?.headings.length || readingLayout || documentTools)
  const layoutAttributes = layout ? { 'data-reading-width': layout.width, 'data-reading-typeface': layout.typeface, style: { '--md-reading-size': `${layout.fontSize}px` } as CSSProperties } : {}
  const toolbar = tools ? <div className="md-document-tools" data-reading-find-exclude>
      {readingLayout ? <MarkdownReadingLayoutControl layout={readingLayout} /> : null}
      {document && <MarkdownOutline headings={document.headings} onNavigate={(source, anchor) => navigateWithinMarkdown(source, 'data-md-anchor', anchor)} />}
      {documentTools}
    </div> : null
  const body = <div data-markdown-root={documentTools ? undefined : ''} className={`${className ? className + ' ' : ''}md${documentMode ? ' md-document' : isInput ? ' md-input' : ''}`} {...(documentTools ? {} : layoutAttributes)}>
    {documentTools ? null : toolbar}
    {blocks.map((block, index) => <Block key={index} node={block} context={context} path={String(index)} topLevel />)}
  </div>
  return <ConversationImageCollection references={imageReferences} readImage={readPastedImage}>{documentTools
    ? <div className="md-document-reader" data-markdown-root="" {...layoutAttributes}><MarkdownDocumentGutter>{toolbar}</MarkdownDocumentGutter>{body}</div>
    : body}</ConversationImageCollection>
}

/** Reserve a row only when the actual controls, including their edge padding, exceed the reading gutter. */
function MarkdownDocumentGutter({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const gutter = ref.current!
    const tools = gutter.firstElementChild!
    const measure = () => gutter.toggleAttribute('data-tools-fit', tools.getBoundingClientRect().width <= gutter.getBoundingClientRect().width)
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(gutter)
    resize.observe(tools)
    return () => resize.disconnect()
  }, [])
  return <div ref={ref} className="md-document-gutter">{children}</div>
}

/** Host output splits a reading block. Captured messages expose literal
 * image labels and math sources instead, matching their inert display. */
function markdownReadingBlocks(blocks: BlockNode[] | null, content: string, context: InlineContext,
  capture?: { links: MessageLink[]; words: ReadingWord[] }): string[] {
  type Piece = string | null | { node: InlineNode; text: string }
  let offset = 0
  function blockText(text: string, node?: BlockNode) {
    if (capture && node) capture.words.push({ node, text, start: offset })
    offset += text.length + 1
    return text
  }
  function textPieces(text: string, value: InlineContext): (string | null)[] {
    if (value.readOnly && !value.readOnlyImages || value.inLink) return [text]
    if (value.renderObjectLink) return splitObjectLinkReferences(text).flatMap(segment => segment.kind === 'object'
      ? [null] : textPieces(segment.text, { ...value, renderObjectLink: undefined }))
    return value.readPastedImage ? splitPastedImageReferences(text).map(segment => segment.kind === 'image' ? null : segment.text) : [text]
  }
  function inline(nodes: InlineNode[], value = context): Piece[] {
    return nodes.flatMap<Piece>(node => {
      if (capture && !('children' in node) && node.kind !== 'break') {
        const text = node.kind === 'image' ? node.alt || node.href : node.kind === 'math' ? node.source :
          node.kind === 'footnote-reference' ? String(node.number) : node.text
        return [{ node, text }]
      }
      if (node.kind === 'text') return textPieces(node.text, value)
      if (node.kind === 'code') return textPieces(node.text, { ...value, renderObjectLink: undefined })
      if (node.kind === 'math' || node.kind === 'image' || node.kind === 'break') return [null]
      if (node.kind === 'footnote-reference') return [String(node.number)]
      if (node.kind === 'link') {
        if (value.inLink) return inline(node.children, value)
        if (!capture && resolveLink(node, value).kind === 'object') return [null]
        const label = inline(node.children, { ...value, inLink: true })
        if (capture && conversationLinkTarget(node.href)) {
          const text = label.map(piece => piece === null ? '\n' : typeof piece === 'string' ? piece : piece.text).join('')
          capture.links.push({ href: node.href, text: text || node.href })
        }
        return label
      }
      return inline(node.children, value)
    })
  }
  function segments(pieces: Piece[]): string[] {
    const result: string[] = []
    let text = ''
    for (const piece of pieces) {
      if (piece === null) { if (text) result.push(blockText(text)); text = '' }
      else if (typeof piece === 'string') text += piece
      else {
        capture?.words.push({ ...piece, start: offset + text.length })
        text += piece.text
      }
    }
    if (text) result.push(blockText(text))
    return result
  }
  function project(nodes: BlockNode[]): string[] {
    return nodes.flatMap(node => {
      if (node.kind === 'paragraph' || node.kind === 'heading') return segments([
        ...(node.kind === 'heading' && context.inputMode && node.sourceMarker ? [node.sourceMarker + (node.children.length ? ' ' : '')] : []),
        ...inline(node.children)
      ])
      if (node.kind === 'math') return capture ? [blockText(node.source, node)] : []
      if (node.kind === 'code') return context.hasDiagramRenderer && context.visible && !context.readOnly && markdownDiagramLanguage(node.language) ? [] : [blockText(node.text, node)]
      if (node.kind === 'quote' || node.kind === 'container') return project(node.children)
      if (node.kind === 'alert') return [blockText(ALERT_PRESENTATION[node.alert].label, node), ...project(node.children)]
      // Matches the DOM walker: a summary is a control and a closed body is not readable.
      if (node.kind === 'details') return node.open ? project(node.children) : []
      if (node.kind === 'html-table') {
        const { head, body } = htmlTableSections(node)
        const caption = node.caption ? segments(inline(node.caption)) : []
        return [...caption, ...[...head, ...body].flatMap(row => row.cells.flatMap(cell => project(cell.children)))]
      }
      if (node.kind === 'list') return node.items.flatMap(project)
      if (node.kind === 'table') return [node.header, ...node.rows].flatMap(row => row.flatMap(cell => segments(inline(cell))))
      if (node.kind === 'footnotes') return node.items.flatMap(note => project(note.children))
      return []
    })
  }
  return blocks?.length ? project(blocks) : segments(textPieces(content, context))
}

type MessageLink = { href: string; text: string }
type TextSource = { readonly text: string }
type TableSource = {
  readonly header: readonly string[]
  readonly rows: readonly (readonly string[])[]
  readonly markdownColumns?: readonly number[]
}
type MessageDocument = ReadingText & { source: string; blocks: BlockNode[]; links: MessageLink[] }
type MessageTable = ReadingText & {
  kind: 'message-table'
  align: []
  header: InlineNode[][]
  rows: (InlineNode[] | MessageDocument)[][]
  links: MessageLink[]
}

// Reuse the exact grammar, blocks and reading projection of AgentMarkdown.
// The lifetime is the caller's immutable message part, never a global text index.
const messageDocuments = new WeakMap<TextSource, MessageDocument>()
const messageTables = new WeakMap<TableSource, MessageTable>()
const messageContext: InlineContext = {
  workspaceRoot: '', homeDir: '', openHttpLink: undefined,
  documentMode: false, inputMode: false, readOnly: true, readOnlyImages: false,
  visible: false, hasDiagramRenderer: false, embedCapsules: false
}

function parseMessage(source: string): MessageDocument {
  const blocks = parseAgentMarkdown(source)
  const links: MessageLink[] = []
  const words: ReadingWord[] = []
  const text = markdownReadingBlocks(blocks, source, messageContext, { links, words }).join('\n')
  if (!blocks.length) return { source, blocks, links, text, words: [{ node: blocks, start: 0, text }] }
  return { source, blocks, links, text, words }
}

function messageDocument(part: TextSource) {
  const known = messageDocuments.get(part)
  if (known?.source === part.text) return known
  const value = parseMessage(part.text)
  messageDocuments.set(part, value)
  return value
}

function messageTable(part: TableSource) {
  const known = messageTables.get(part)
  if (known) return known
  const columns = new Set(part.markdownColumns)
  const links: MessageLink[] = []
  const pieces: ReadingPiece[] = []
  function literal(text: string): InlineNode[] {
    const node = { kind: 'text' as const, text }
    pieces.push({ node, text })
    return [node]
  }
  const header = part.header.map((text, index) => {
    if (index) pieces.push('\t')
    return literal(text)
  })
  const rows = part.rows.map(row => {
    pieces.push('\n')
    return row.map((text, index) => {
      if (index) pieces.push('\t')
      if (!columns.has(index) || !text) return literal(text)
      const cell = parseMessage(text)
      pieces.push(cell)
      for (const link of cell.links) links.push(link)
      return cell
    })
  })
  const table: MessageTable = { kind: 'message-table', align: [], header, rows, links, ...joinReading(pieces) }
  messageTables.set(part, table)
  return table
}

/** Search and copy the rendered words. Link targets are separate from labels. */
export function readConversationMarkdown(part: TextSource | TableSource): { text: string; links: readonly MessageLink[] } {
  return 'header' in part ? messageTable(part) : messageDocument(part)
}

function messageWords(node: object, text: string, context: InlineContext) {
  const content = context.highlighted?.get(node) ?? context.decorateText?.(text) ?? text
  return styledWords(content, context.messageMarks)
}

function MessageBlocks({ document, context }: { document: MessageDocument; context: InlineContext }) {
  if (!document.blocks.length) return messageWords(document.blocks, document.source, context)
  return document.blocks.map((node, index) => <Block key={index} node={node} context={context} path={String(index)} topLevel />)
}

export const ConversationFormattedText = memo(function ConversationFormattedText({ part, highlighted, decorateText, openLink }: {
  part: (TextSource & { format?: 'markdown' | 'code' | 'literal'; style?: ContextMessageStyle }) | TableSource
  highlighted?: ReadonlyMap<object, ReactNode> | undefined
  decorateText?: (text: string) => ReactNode
  openLink: (url: string) => Promise<void>
}) {
  const style = 'style' in part ? part.style : undefined
  const context = { ...messageContext, decorateText, openMessageLink: openLink, highlighted, messageMarks: style?.marks }
  let content: ReactNode
  if ('header' in part) content = <MarkdownTable node={messageTable(part)} context={context} />
  else if (part.format === 'code') content = <MarkdownCodeBlock code={part.text} language={null} readOnly visible={false}
    decorateLiteral={text => messageWords(part, text, context)} />
  else if (part.format === 'markdown') content = <MessageBlocks document={messageDocument(part)} context={context} />
  else return withMessageRole(messageWords(part, part.text, context), style)
  return withMessageRole(<div className="md md-input" data-markdown-root="">{content}</div>, style, true)
})

type MessageResource = Extract<ContextMessagePart, { resourceId: string }>
type AuthoredLink = Extract<ContextMessagePart, { kind: 'link' }>
type MessageTitle = Extract<ContextMessagePart, { kind: 'text' }>
type MessageSection = { kind: 'section'; title: MessageTitle; body: MessageSegment[] }
type AttachmentLabel = { kind: 'attachment'; part: MessageResource; text: string }
type MessageSegment = Exclude<ContextMessagePart, MessageResource> | MessageProse | MessageSection | AttachmentLabel
type ConversationReading = ReadingText & { links: AuthoredLink[]; segments: MessageSegment[] }

export function createConversationReader(httpLinkText: (token: string) => string | null, resourceLabel: (part: MessageResource) => string) {
  const cache = new WeakMap<readonly ContextMessagePart[], ConversationReading>()
  return (parts: readonly ContextMessagePart[]): ConversationReading => {
    const known = cache.get(parts)
    if (known) return known
    const segments: MessageSegment[] = []
    const parents: { end: number; body: MessageSegment[] }[] = []
    let body = segments
    const links: AuthoredLink[] = []
    const pieces: ReadingPiece[] = []
    let prose: MessageTitle[] = []
    function flush() {
      if (!prose.length) return
      body.push(readProse(prose, httpLinkText, links, pieces))
      prose = []
    }
    for (const [index, part] of parts.entries()) {
      while (parents.at(-1)?.end === index) {
        flush()
        body = parents.pop()!.body
      }
      if (part.kind === 'text' && part.disclosure) {
        flush()
        const section: MessageSection = { kind:'section', title:part, body:[] }
        body.push(section)
        pieces.push({ node:part, text:part.text })
        parents.push({ end:index + 1 + part.disclosure.size, body })
        body = section.body
        continue
      }
      if (part.kind === 'text' && !part.format && part.text === '\n' &&
          (parts[index - 1]?.kind === 'table' || parts[index + 1]?.kind === 'table')) {
        flush()
        pieces.push(part.text)
        continue
      }
      if (part.kind === 'text' && !part.format && !part.style?.marks?.includes('code') &&
          part.style?.role !== 'action' && part.style?.role !== 'divider') {
        if (part.text.startsWith('\n')) flush()
        prose.push(part)
        if (part.text.endsWith('\n')) flush()
        continue
      }
      flush()
      if ('resourceId' in part) {
        const label: AttachmentLabel = {kind:'attachment', part, text:part.name ? resourceLabel(part) : `[${part.kind}]`}
        body.push(label)
        pieces.push({ node:label, text:label.text })
        continue
      }
      body.push(part)
      if (part.kind === 'table' || part.kind === 'text' && part.format === 'markdown') {
        const reading = part.kind === 'table' ? messageTable(part) : messageDocument(part)
        pieces.push(reading)
        for (const link of reading.links) links.push({ kind: 'link', ...link })
      } else if (part.kind === 'link') {
        pieces.push({ node: part, text: part.text || part.href })
        if (conversationLinkTarget(part.href)) links.push(part)
      } else pieces.push({ node: part, text: part.text })
    }
    flush()
    const reading = { ...joinReading(pieces), links, segments }
    cache.set(parts, reading)
    return reading
  }
}

function ConversationSection({ title, highlighted, children }: {
  title: MessageTitle; highlighted: ReadonlyMap<object, ReactNode> | undefined; children: ReactNode
}) {
  const disclosure = useRef<HTMLDetailsElement>(null)
  useLayoutEffect(() => {
    const element = disclosure.current
    if (!highlighted || !element || element.open || !element.querySelector('mark')) return
    element.open = true
    return () => { element.open = false }
  }, [highlighted])
  return <details ref={disclosure} className="conversation-section" open={title.disclosure?.expanded}>
    <summary>{styledWords(highlighted?.get(title) ?? title.text, title.style?.marks)}</summary>
    {children}
  </details>
}

export function ConversationParts({ reading, term = '', openLink, renderResource }: {
  reading: ConversationReading
  term?: string
  openLink(url: string): Promise<void>
  renderResource(part: MessageResource, label: ReactNode): ReactNode
}) {
  const highlighted = useMemo(() => highlightWords(reading, term), [reading, term])
  function render(part: MessageSegment, index: number): ReactNode {
    if (part.kind === 'section') return <ConversationSection key={index} title={part.title} highlighted={highlighted}>
      {part.body.map(render)}
    </ConversationSection>
    if (part.kind === 'prose') return <ConversationWords key={index} prose={part} highlighted={highlighted} openLink={openLink} />
    if (part.kind === 'table' || part.kind === 'text') return <ConversationFormattedText key={index} part={part} highlighted={highlighted} openLink={openLink} />
    if (part.kind === 'link') {
      const label = part.text || part.href
      return <Fragment key={index}>{withMessageRole(
        <ConversationLink href={part.href} label={label} open={openLink}>
          {styledWords(highlighted?.get(part) ?? label, part.style?.marks)}
        </ConversationLink>, part.style)}
      </Fragment>
    }
    return <Fragment key={index + ':' + part.part.resourceId}>{renderResource(part.part, highlighted?.get(part) ?? part.text)}</Fragment>
  }
  return reading.segments.map(render)
}
