import { diagramSvgImage } from '@agentmux/client-ui/diagram-svg-image'
import type { MarkdownPngBlock } from '@agentmux/client-ui/platform'
import { mintObjectId } from '@agentmux/core/object-id'
import { api } from './api'
import { encodeScreenshotCanvas, screenshotCanvasSize } from '../components/image-annotation/compose'

const ink = '#23332e', muted = '#536b61', rule = '#c9d3ca', paper = '#fafbf6', accent = '#236c57'
const sans = '-apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif'
const mono = 'Menlo, Consolas, monospace'
const pad = 30
type Paint = { width: number; height: number; title: string; detail: string; draw(ctx: CanvasRenderingContext2D): void }

function count(value: number, unit: string) { return `${value} ${unit}${value === 1 ? '' : 's'}` }

function line(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, color = rule) {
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

function table(ctx: CanvasRenderingContext2D, block: Extract<MarkdownPngBlock, { kind: 'table' }>): Paint {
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
        if (!index) { g.fillStyle = '#e6efe6'; g.fillRect(0, y, width, row.height) }
        if (index) line(g, 0, y, width)
        g.font = font(!index); g.fillStyle = index ? ink : '#204e3d'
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
      line(g, 0, y - 1, width)
    } }
}

type Run = { text: string; color: string }
const tokenColors: Record<string, string> = {
  keyword: '#793f68', literal: '#793f68', built_in: '#285777', type: '#285777', title: '#245d70',
  string: '#286944', comment: '#576e62', number: '#8b522c', attr: '#80532d', meta: '#73612b'
}

/** Use existing highlight.js tokens only when they still represent the entire selected source. */
function codeRuns(doc: Document, block: Extract<MarkdownPngBlock, { kind: 'code' }>): Run[] {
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
      visit(template.content, ink)
      return result
    }
  }
  return [{ text: block.source, color: ink }]
}

function code(ctx: CanvasRenderingContext2D, block: Extract<MarkdownPngBlock, { kind: 'code' }>): Paint {
  const font = `14px ${mono}`, measure = 820
  ctx.font = font
  const lines: { number: number | null; runs: (Run & { x: number })[] }[] = []
  let number = 1, x = 0, longest = 0
  let row = { number: number as number | null, runs: [] as (Run & { x: number })[] }
  const next = (lineNumber: number | null) => {
    lines.push(row); longest = Math.max(longest, x); x = 0
    row = { number: lineNumber, runs: [] }
  }
  for (const run of codeRuns(ctx.canvas.ownerDocument, block)) {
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
    g.fillStyle = '#eef2eb'; g.fillRect(0, 0, width, height)
    g.fillStyle = '#cad6ca'; g.fillRect(gutter, 15, 1, height - 30)
    g.font = font
    lines.forEach((row, index) => {
      const y = 32 + index * 23
      g.textAlign = 'right'; g.fillStyle = '#576e62'
      if (row.number !== null) g.fillText(String(row.number), gutter - 12, y)
      g.textAlign = 'left'
      for (const run of row.runs) { g.fillStyle = run.color; g.fillText(run.text, gutter + 15 + run.x, y) }
    })
  } }
}

async function diagram(doc: Document, source: string, signal: AbortSignal): Promise<Paint> {
  const id = mintObjectId()
  const cancel = () => { void api.files.cancelDiagram(id).catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const result = await api.files.renderDiagram({ id, content: source, kind: 'mermaid', theme: 'light' })
    signal.throwIfAborted()
    if (result.id !== id || result.error) throw new Error(result.error || 'The diagram renderer returned a different request.')
    const url = URL.createObjectURL(diagramSvgImage(result.svg))
    try {
      const image = doc.createElement('img'); image.src = url
      await image.decode()
      const width = Math.max(390, image.naturalWidth + 30), height = image.naturalHeight + 30
      return { width, height, title: 'Diagram', detail: 'Mermaid', draw(g) {
        g.fillStyle = '#ffffff'; g.fillRect(0, 0, width, height)
        g.drawImage(image, (width - image.naturalWidth) / 2, 15, image.naturalWidth, image.naturalHeight)
      } }
    } finally { URL.revokeObjectURL(url) }
  } finally { signal.removeEventListener('abort', cancel) }
}

/** Only an explicit block action invokes print layout or allocates a raster. */
export async function renderMarkdownPng(block: MarkdownPngBlock, doc: Document, signal: AbortSignal) {
  const canvas = doc.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('PNG preview requires a 2D canvas.')
  const body = block.kind === 'table' ? table(ctx, block) : block.kind === 'code' ? code(ctx, block) : await diagram(doc, block.source, signal)
  signal.throwIfAborted()
  const width = body.width + pad * 2, top = 85, height = top + body.height + pad
  const size = screenshotCanvasSize(width, height, 2)
  canvas.width = size.width; canvas.height = size.height
  ctx.scale(size.scale, size.scale)
  ctx.fillStyle = paper; ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = ink; ctx.font = '30px Georgia, "Times New Roman", serif'
  ctx.fillText(body.title, pad, 51)
  ctx.fillStyle = muted; ctx.font = `12px ${mono}`; ctx.textAlign = 'right'
  ctx.fillText(body.detail, width - pad, 48, body.width * 0.55)
  line(ctx, pad, 67, body.width); line(ctx, pad, 66, 34, accent)
  // Keep the signature inside the existing paper margin, clear of every block.
  ctx.save()
  ctx.font = `650 10px ${sans}`
  ctx.letterSpacing = '1.5px'
  ctx.globalAlpha = 0.72
  ctx.fillStyle = muted
  ctx.fillText('AMUX', width - pad, height - 11)
  ctx.restore()
  ctx.textAlign = 'left'
  ctx.translate(pad, top)
  body.draw(ctx)
  return encodeScreenshotCanvas(canvas)
}
