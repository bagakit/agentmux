import { ICON_GLYPHS, SEMANTIC_ICON_CATALOG, SEMANTIC_ICON_IDS, type SemanticIconId, type IconShape } from './icon-catalog.js'
import { iconShapes } from './icon-assets.js'
import { themeColorSchema, type ThemeValue } from './schema.js'
import { semanticIconHref, workIconHref, SEMANTIC_ICON_PEN, type SemanticIconPresentation } from './icon-presentation.js'
import { NATIVE_ICON_IMAGES, NATIVE_ICON_PROJECTIONS } from './icon-native.js'

const SVG_NS = 'http://www.w3.org/2000/svg'
type IconTheme = Pick<ThemeValue, 'icons' | 'iconStyle'>
type Sprite = {
  element: SVGSVGElement
  workStyle: SVGStyleElement
  pens: Map<SemanticIconId, SVGSymbolElement>
  overrides: Map<SemanticIconId, string>
  stroke?: string
  textColor?: string
}
const sprites = new WeakMap<Document, Sprite>()

function createSprite(document: Document): Sprite {
  const element = document.createElementNS(SVG_NS, 'svg')
  element.setAttribute('aria-hidden', 'true')
  element.setAttribute('width', '0')
  element.setAttribute('height', '0')
  element.setAttribute('data-semantic-icon-sprite', '')
  // display:none prevents some browsers from rendering referenced symbols.
  element.style.cssText = 'position:absolute;overflow:hidden;pointer-events:none'
  const workStyle = document.createElementNS(SVG_NS, 'style')
  element.append(workStyle)
  return { element, workStyle, pens: new Map(), overrides: new Map() }
}

// Snapshot only deviations from the catalog. A parsed theme can contain fresh
// objects in any key order, and the caller may edit an old path in place.
function drawingKeys(icons: IconTheme['icons']) {
  const keys = new Map<SemanticIconId, string>()
  for (const name of Object.keys(icons) as SemanticIconId[]) {
    const asset = icons[name]
    if (asset?.kind === 'paths') keys.set(name, JSON.stringify(asset.paths))
    if (asset?.kind === 'glyph' && asset.glyph !== SEMANTIC_ICON_CATALOG[name].glyph) keys.set(name, asset.glyph)
  }
  return keys
}

function createSymbol(document: Document, href: string) {
  const symbol = document.createElementNS(SVG_NS, 'symbol')
  symbol.id = href.slice(1)
  symbol.setAttribute('viewBox', '0 0 24 24')
  return symbol
}

function drawSymbols(sprite: Sprite, icons: IconTheme['icons'], changed: Set<SemanticIconId>) {
  const document = sprite.element.ownerDocument
  const additions = document.createDocumentFragment()
  let workChanged = false
  for (const name of changed) {
    const symbol = createSymbol(document, semanticIconHref(name))
    let pen: SVGSymbolElement | undefined
    for (const [tag, attributes] of iconShapes(name, icons)) {
      const shape = document.createElementNS(SVG_NS, tag)
      for (const [key, value] of Object.entries(attributes)) shape.setAttribute(key, value)
      symbol.append(shape)
      if (attributes['data-semantic-icon-part'] === 'writing-pen') {
        pen ??= createSymbol(document, workIconHref(name, 'pen'))
        const drawing = shape.cloneNode(true) as SVGElement
        drawing.removeAttribute('data-semantic-icon-part')
        pen.append(drawing)
      }
    }
    const previous = sprite.element.isConnected && document.getElementById(symbol.id)
    if (previous && previous.parentNode === sprite.element) previous.replaceWith(symbol)
    else additions.append(symbol)

    const oldPen = sprite.pens.get(name)
    if (Boolean(oldPen) !== Boolean(pen)) workChanged = true
    oldPen?.remove()
    if (pen) {
      additions.append(pen)
      sprite.pens.set(name, pen)
    } else sprite.pens.delete(name)
  }
  sprite.element.append(additions)
  if (workChanged) {
    sprite.workStyle.textContent = Array.from(sprite.pens.keys(), name =>
      `.semantic-icon-motion[data-semantic-work="${name}"]{--icon-work-part-animation:semantic-icon-work-pen}`
    ).join('\n')
  }
}

/** Retained React and native consumers reference one stable sprite per document. */
export function updateIconSprite(document: Document, theme: IconTheme, nativeTextColor: string): void {
  const current = sprites.get(document)
  if (current && !current.element.isConnected) document.body.prepend(current.element)
  const sprite = current ?? createSprite(document)
  const next = drawingKeys(theme.icons)
  const changed = current ? new Set([...sprite.overrides.keys(), ...next.keys()]) : new Set(SEMANTIC_ICON_IDS)
  if (current) {
    for (const name of changed) if (sprite.overrides.get(name) === next.get(name)) changed.delete(name)
  }

  const root = document.documentElement.style
  const stroke = JSON.stringify(theme.iconStyle)
  const penChanged = sprite.stroke !== stroke
  if (penChanged) {
    root.setProperty('--icon-stroke-width', String(theme.iconStyle.strokeWidth))
    root.setProperty('--icon-linecap', theme.iconStyle.linecap)
    root.setProperty('--icon-linejoin', theme.iconStyle.linejoin)
  }
  if (changed.has('object.mote')) {
    const companion = iconShapes('object.mote', theme.icons) === ICON_GLYPHS['mote-companion']
    root.setProperty('--mote-companion-rest-display', companion ? 'none' : 'inline')
    root.setProperty('--mote-companion-rig-display', companion ? 'inline' : 'none')
  }
  for (const [property, name] of Object.entries(NATIVE_ICON_PROJECTIONS)) {
    if (penChanged || changed.has(name)) root.setProperty(property, iconMaskDataUrl(iconShapes(name, theme.icons), theme.iconStyle))
  }
  for (const [property, name] of Object.entries(NATIVE_ICON_IMAGES)) {
    if (penChanged || sprite.textColor !== nativeTextColor || changed.has(name)) {
      root.setProperty(property, iconSvgDataUrl(iconShapes(name, theme.icons), theme.iconStyle, nativeTextColor))
    }
  }
  if (changed.size) drawSymbols(sprite, theme.icons, changed)
  if (!current) document.body.prepend(sprite.element)
  sprite.overrides = next
  sprite.stroke = stroke
  sprite.textColor = nativeTextColor
  sprites.set(document, sprite)
}
export function removeIconSprite(document: Document): void {
  sprites.get(document)?.element.remove()
  sprites.delete(document)
}

type NativeIconOptions = SemanticIconPresentation & { className?: string }
export function createSemanticIconElement(name: SemanticIconId, document: Document, options?: NativeIconOptions & { animation?: 'none' }): SVGSVGElement
export function createSemanticIconElement(name: SemanticIconId, document: Document, options: NativeIconOptions): SVGSVGElement | HTMLSpanElement
export function createSemanticIconElement(name: SemanticIconId, document: Document, options: NativeIconOptions = {}): SVGSVGElement | HTMLSpanElement {
  const element = document.createElementNS(SVG_NS, 'svg')
  const size = options.size ?? 14
  element.setAttribute('width', String(size))
  element.setAttribute('height', String(size))
  element.setAttribute('viewBox', '0 0 24 24')
  element.setAttribute('fill', 'none')
  element.setAttribute('stroke', 'currentColor')
  element.setAttribute('aria-hidden', 'true')
  element.setAttribute('focusable', 'false')
  element.setAttribute('data-semantic-icon', name)
  element.setAttribute('class', ['semantic-icon', options.animation === 'work' && 'semantic-icon-work-body', options.className].filter(Boolean).join(' '))
  element.style.pointerEvents = 'none'
  element.style.overflow = 'hidden'
  if (options.color !== undefined) element.style.color = options.color
  element.style.strokeWidth = String(options.strokeWidth ?? SEMANTIC_ICON_PEN.strokeWidth)
  element.style.strokeLinecap = options.strokeLinecap ?? SEMANTIC_ICON_PEN.strokeLinecap as 'round'
  element.style.strokeLinejoin = options.strokeLinejoin ?? SEMANTIC_ICON_PEN.strokeLinejoin as 'round'
  const use = document.createElementNS(SVG_NS, 'use')
  use.setAttribute('href', semanticIconHref(name))
  element.append(use)
  if (!options.animation || options.animation === 'none') return element
  const carrier = document.createElement('span')
  carrier.className = 'semantic-icon-motion'
  carrier.dataset.iconAnimation = options.animation
  carrier.append(element)
  if (options.animation === 'work') {
    carrier.dataset.semanticWork = name
    const bone = document.createElement('span')
    bone.className = 'semantic-icon-work-pen'
    bone.dataset.semanticIconPart = 'writing-pen'
    const drawing = element.cloneNode(false) as SVGSVGElement
    drawing.removeAttribute('class'); drawing.removeAttribute('data-semantic-icon')
    drawing.setAttribute('width', '100%'); drawing.setAttribute('height', '100%')
    const pen = document.createElementNS(SVG_NS, 'use')
    pen.setAttribute('href', workIconHref(name, 'pen'))
    drawing.append(pen); bone.append(drawing); carrier.append(bone)
  }
  return carrier
}

function attributes(attributes: Readonly<Record<string, string>>): string {
  // Only trusted geometry or validated path data reaches here. Escaping remains explicit for serialization.
  return Object.entries(attributes).map(([key, value]) => ` ${key}="${value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')}"`).join('')
}
/** Standalone and native projections share trusted geometry and the existing bounded color contract. */
export function iconSvgMarkup(shapes: readonly IconShape[], style: ThemeValue['iconStyle'], color: string, background?: string): string {
  const validatedColor = themeColorSchema.parse(color)
  const backdrop = background === undefined ? '' : `<rect width="24" height="24" fill="${themeColorSchema.parse(background)}" stroke="none"/>`
  const nodes = shapes.map(([tag, attrs]) => `<${tag}${attributes(attrs)}/>`).join('')
  return `<svg xmlns="${SVG_NS}" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${validatedColor}" stroke-width="${style.strokeWidth}" stroke-linecap="${style.linecap}" stroke-linejoin="${style.linejoin}" color="${validatedColor}">${backdrop}${nodes}</svg>`
}
/** Native backgrounds project the same standalone SVG without adding another serializer. */
export function iconSvgDataUrl(shapes: readonly IconShape[], style: ThemeValue['iconStyle'], color: string): string {
  return `url("data:image/svg+xml,${encodeURIComponent(iconSvgMarkup(shapes, style, color))}")`
}
/** A native mask projects the same geometry, never a separate editable icon mapping. */
export function iconMaskDataUrl(shapes: readonly IconShape[], style: ThemeValue['iconStyle']): string {
  return iconSvgDataUrl(shapes, style, '#000000')
}
