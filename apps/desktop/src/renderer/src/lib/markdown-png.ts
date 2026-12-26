import { diagramSvgImage } from '@agentmux/client-ui/diagram-svg-image'
import type { MarkdownPngBlock } from '@agentmux/client-ui/platform'
import { mintObjectId } from '@agentmux/core/object-id'
import { api } from './api'
import { encodeScreenshotCanvas, screenshotCanvasSize } from '../components/image-annotation/compose'
import { composition, mono, palettes, sans, signatureIcon, type ImageStyle, type Palette } from './markdown-png-style'

type Paint = { width: number; height: number; title: string; detail: string; draw(ctx: CanvasRenderingContext2D): void }

function count(value: number, unit: string) { return `${value} ${unit}${value === 1 ? '' : 's'}` }

function line(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, color: string) {
  ctx.fillStyle = color
  ctx.fillRect(x, y, width, 1)
}

/** Split long words only at grapheme boundaries. Every yielded piece fits the reading measure. */
function* pieces(ctx: CanvasRenderingContext2D, text: string, limit: number) {
  for (const word of text.match(/\s+|[^\s]+/gu) ?? []) {
    if (ctx.measureText(word).width <= limit) { yield word; continue }
    let part = ''
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(word)) {
      if (part && ctx.measureText(part + segment).width > limit) { yield part; part = '' }
      part += segment
    }
    if (part) yield part
  }
}

function wrapCell(ctx: CanvasRenderingContext2D, text: string, limit: number) {
  const rows: string[] = []
  for (const paragraph of text.split('\n')) {
    let value = ''
    for (const token of pieces(ctx, paragraph, limit)) {
      if (value && ctx.measureText(value + token).width > limit) { rows.push(value.trimEnd()); value = '' }
      value += value ? token : token.trimStart()
    }
    rows.push(value.trimEnd())
  }
  return rows
}

function table(ctx: CanvasRenderingContext2D, block: Extract<MarkdownPngBlock, { kind: 'table' }>, p: Palette): Paint {
  const widths: number[] = []
  const font = (header: boolean) => `${header ? 650 : 400} 15px ${sans}`
  for (const [index, row] of block.rows.entries()) {
    ctx.font = font(index === 0)
    row.forEach((cell, col) => {
      let widest = 0
      for (const text of cell.split('\n')) widest = Math.max(widest, ctx.measureText(text).width)
      widths[col] = Math.max(widths[col] ?? 78, Math.min(300, Math.ceil(widest)) + 30)
    })
  }
  const natural = widths.reduce((sum, width) => sum + width, 0)
  const width = Math.max(390, natural)
  for (let i = 0; i < widths.length; i++) widths[i]! += (width - natural) / widths.length
  const rows = block.rows.map((row, index) => {
    ctx.font = font(index === 0)
    const cells = row.map((text, col) => wrapCell(ctx, text, widths[col]! - 30))
    return { cells, height: cells.reduce((max, lines) => Math.max(max, lines.length), 1) * 22 + 18 }
  })
  return { width, height: rows.reduce((sum, row) => sum + row.height, 0), title: 'Table',
    detail: [count(rows.length - 1, 'row'), count(widths.length, 'column')].join('  ·  '), draw(g) {
      let y = 0
      rows.forEach((row, index) => {
        g.fillStyle = !index ? p.header : index % 2 ? p.body : p.stripe
        g.fillRect(0, y, width, row.height)
        if (index) line(g, 0, y, width, p.rule)
        g.font = font(!index); g.fillStyle = index ? p.ink : p.label
        let x = 0
        row.cells.forEach((lines, col) => {
          const column = widths[col]!, align = block.align[col] ?? 'left'
          g.textAlign = align
          const at = align === 'right' ? x + column - 15 : align === 'center' ? x + column / 2 : x + 15
          lines.forEach((text, i) => g.fillText(text, at, y + 25 + i * 22))
          x += column
        })
        y += row.height
      })
      line(g, 0, y - 1, width, p.rule)
    } }
}

type Run = { text: string; color: string }
/** Use existing highlight.js tokens only when they still represent the entire selected source. */
function codeRuns(doc: Document, block: Extract<MarkdownPngBlock, { kind: 'code' }>, p: Palette): Run[] {
  const tokenColors: Record<string, string> = {
    keyword: p.keyword, literal: p.keyword, built_in: p.type, type: p.type, title: p.title,
    string: p.string, comment: p.gutter, number: p.number, attr: p.number, meta: p.number
  }
  if (block.highlighted) {
    const template = doc.createElement('template')
    template.innerHTML = block.highlighted
    if (template.content.textContent === block.source) {
      const result: Run[] = []
      const visit = (node: Node, color: string) => {
        if (node.nodeType === 3) { result.push({ text: node.textContent ?? '', color }); return }
        for (const klass of (node as Element).classList ?? []) color = tokenColors[klass.replace(/^hljs-/, '')] ?? color
        for (const child of node.childNodes) visit(child, color)
      }
      visit(template.content, p.ink)
      return result
    }
  }
  return [{ text: block.source, color: p.ink }]
}

function code(ctx: CanvasRenderingContext2D, block: Extract<MarkdownPngBlock, { kind: 'code' }>, p: Palette): Paint {
  const font = `14px ${mono}`, measure = 820
  ctx.font = font
  const lines: { number: number | null; runs: (Run & { x: number })[] }[] = []
  let number = 1, x = 0, longest = 0
  let row = { number: number as number | null, runs: [] as (Run & { x: number })[] }
  const next = (lineNumber: number | null) => {
    lines.push(row); longest = Math.max(longest, x); x = 0
    row = { number: lineNumber, runs: [] }
  }
  for (const run of codeRuns(ctx.canvas.ownerDocument, block, p)) {
    for (const [index, original] of run.text.split(/\r?\n/).entries()) {
      if (index) next(++number)
      for (const token of pieces(ctx, original.replaceAll('\t', '    '), measure)) {
        const size = ctx.measureText(token).width
        if (x && x + size > measure) next(null)
        row.runs.push({ x, text: token, color: run.color }); x += size
      }
    }
  }
  next(null)
  const gutter = ctx.measureText(String(number)).width + 33
  const width = Math.max(390, Math.ceil(longest + gutter + 32)), height = lines.length * 23 + 34
  return { width, height, title: 'Source code', detail: [block.language, count(number, 'line')].filter(Boolean).join('  ·  '), draw(g) {
    g.fillStyle = p.code; g.fillRect(0, 0, width, height)
    g.fillStyle = p.rule; g.fillRect(gutter, 15, 1, height - 30)
    g.font = font
    lines.forEach((row, index) => {
      const y = 32 + index * 23
      g.textAlign = 'right'; g.fillStyle = p.gutter
      if (row.number !== null) g.fillText(String(row.number), gutter - 12, y)
      g.textAlign = 'left'
      for (const run of row.runs) { g.fillStyle = run.color; g.fillText(run.text, gutter + 15 + run.x, y) }
    })
  } }
}

async function diagram(doc: Document, source: string, signal: AbortSignal, style: ImageStyle): Promise<Paint> {
  const id = mintObjectId()
  const cancel = () => { void api.files.cancelDiagram(id).catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const result = await api.files.renderDiagram({ id, content: source, kind: 'mermaid', theme: palettes[style.template].dark ? 'dark' : 'light' })
    signal.throwIfAborted()
    if (result.id !== id || result.error) throw new Error(result.error || 'The diagram renderer returned a different request.')
    const url = URL.createObjectURL(diagramSvgImage(result.svg))
    try {
      const image = doc.createElement('img'); image.src = url
      await image.decode()
      const width = Math.max(390, image.naturalWidth + 30), height = image.naturalHeight + 30
      return { width, height, title: 'Diagram', detail: 'Mermaid', draw(g) {
        g.fillStyle = palettes[style.template].diagram; g.fillRect(0, 0, width, height)
        g.drawImage(image, (width - image.naturalWidth) / 2, 15, image.naturalWidth, image.naturalHeight)
      } }
    } finally { URL.revokeObjectURL(url) }
  } finally { signal.removeEventListener('abort', cancel) }
}

/** The caller supplies a snapshot of the chosen style and either a selected block or a fixed settings sample. */
export async function renderMarkdownPng(block: MarkdownPngBlock, doc: Document, signal: AbortSignal, style: ImageStyle) {
  signal.throwIfAborted()
  const canvas = doc.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('PNG preview requires a 2D canvas.')
  const palette = palettes[style.template]
  const body = block.kind === 'table' ? table(ctx, block, palette) : block.kind === 'code'
    ? code(ctx, block, palette) : await diagram(doc, block.source, signal, style)
  signal.throwIfAborted()
  const icon = await signatureIcon(doc, style.icon)
  signal.throwIfAborted()
  const frame = composition(style.template, body)
  const size = screenshotCanvasSize(frame.width, frame.height, 2)
  canvas.width = size.width; canvas.height = size.height
  ctx.scale(size.scale, size.scale)
  frame.draw(ctx, icon)
  return encodeScreenshotCanvas(canvas)
}
