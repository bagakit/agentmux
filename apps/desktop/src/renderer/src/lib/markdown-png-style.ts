import { appIconUrl } from '@agentmux/client-ui/app-icon-url'
import type { AppIconId } from '@agentmux/client-ui/app-icon-catalog'
import type { ConversationImageTemplate } from '../../../shared/conversation-image-template'

export type ImageStyle = { template: ConversationImageTemplate; icon: AppIconId | undefined }
export const sans = '-apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif'
export const mono = 'Menlo, Consolas, monospace'

export const palettes = {
  aurora: {
    ink: '#eef3ff', muted: '#b1bed7', accent: '#6ceadb', rule: '#343e57',
    header: '#24334a', label: '#88f1e1', body: '#121c30', stripe: '#162137',
    code: '#10192c', gutter: '#8da0bf', diagram: '#10192c', signature: '#e8edff',
    keyword: '#df9dff', type: '#90cbff', title: '#74eade', string: '#b7e689', number: '#ffb984'
  },
  sunrise: {
    ink: '#432230', muted: '#754853', accent: '#c84a2c', rule: '#efdcd3',
    header: '#ffdfc8', label: '#81301f', body: '#fffaf2', stripe: '#fff6eb',
    code: '#fffaf2', gutter: '#986e67', diagram: '#fffaf2', signature: '#fff8ed',
    keyword: '#a63864', type: '#384585', title: '#23536d', string: '#216555', number: '#a44717'
  },
  paper: {
    ink: '#23332e', muted: '#536b61', accent: '#236c57', rule: '#c9d3ca',
    header: '#e6efe6', label: '#204e3d', body: '#fafbf6', stripe: '#fafbf6',
    code: '#eef2eb', gutter: '#576e62', diagram: '#ffffff', signature: '#536b61',
    keyword: '#793f68', type: '#285777', title: '#245d70', string: '#286944', number: '#8b522c'
  }
}
export type Palette = typeof palettes[ConversationImageTemplate]
type Context = CanvasRenderingContext2D

/** A fixed number of strokes decorates only the margins, independent of line count. */
function aurora(g: Context, w: number, h: number) {
  const sky = g.createLinearGradient(0, 0, w, h)
  sky.addColorStop(0, '#072246')
  sky.addColorStop(0.45, '#263d80')
  sky.addColorStop(1, '#141535')
  g.fillStyle = sky
  g.fillRect(0, 0, w, h)
  for (const [x, y, color] of [[0, h, '#02e5c3'], [w, 0, '#b045fb'], [w * .54, 0, '#4483ff']] as const) {
    const glow = g.createRadialGradient(x, y, 0, x, y, Math.min(w, 580) * .71)
    glow.addColorStop(0, color)
    glow.addColorStop(1, color + '00')
    g.fillStyle = glow
    g.fillRect(0, 0, w, h)
  }
  g.save()
  g.globalCompositeOperation = 'screen'
  for (let side = 0; side < 2; side++) {
    const ribbon = g.createLinearGradient(0, 0, w, 0)
    ribbon.addColorStop(0, '#4fe9ff00')
    ribbon.addColorStop(.34, '#4bfaff')
    ribbon.addColorStop(.73, '#ee9fff')
    ribbon.addColorStop(1, '#cda7ff00')
    g.strokeStyle = ribbon
    for (let i = 0; i < 30; i++) {
      g.lineWidth = .65
      g.globalAlpha = .6 - i * .018
      g.beginPath()
      g.moveTo(-5, 68 + i * 1.5)
      g.bezierCurveTo(w * .34, -112 + i * 6, w * .59, 126 - i * 4, w + 5, -34 + i * 1.6)
      g.stroke()
    }
    g.translate(w, h)
    g.rotate(Math.PI)
  }
  g.restore()
}

function sunrise(g: Context, w: number, h: number) {
  const sky = g.createLinearGradient(0, 0, 0, Math.min(255, h))
  sky.addColorStop(0, '#ff984f')
  sky.addColorStop(.34, '#ffdab0')
  sky.addColorStop(1, '#ff775e')
  g.fillStyle = sky
  g.fillRect(0, 0, w, h)
  g.fillStyle = '#fff2c2'
  g.beginPath()
  g.arc(w * .71, 48, 36, 0, Math.PI * 2)
  g.fill()
  for (const [base, depth, color] of [[49, 35, '#fa8765'], [72, -45, '#e24d52'], [87, 56, '#ad3852']] as const) {
    g.fillStyle = color
    g.beginPath()
    g.moveTo(0, base)
    g.bezierCurveTo(w * .35, base + depth, w * .66, base - depth, w, base - depth * .65)
    g.lineTo(w, h)
    g.lineTo(0, h)
    g.fill()
  }
  g.fillStyle = '#702b47'
  g.beginPath()
  g.moveTo(0, h - 55)
  g.bezierCurveTo(w * .43, h + 26, w * .61, h - 98, w, h - 35)
  g.lineTo(w, h)
  g.lineTo(0, h)
  g.fill()
}

type Content = { width: number; height: number; title: string; detail: string; draw(g: Context): void }
export function composition(template: ConversationImageTemplate, body: Content) {
  const paper = template === 'paper'
  const pad = paper ? 30 : 26
  const top = paper ? 85 : template === 'sunrise' ? 108 : 80
  const width = body.width + pad * 2, height = top + body.height + (paper ? 30 : 37)
  const p = palettes[template]
  return { width, height, draw(g: Context, icon: HTMLImageElement | null) {
    g.save()
    if (paper) {
      g.fillStyle = p.body
      g.fillRect(0, 0, width, height)
      g.fillStyle = p.rule
      g.fillRect(pad, 67, body.width, 1)
      g.fillStyle = p.accent
      g.fillRect(pad, 66, 34, 1)
    } else {
      if (template === 'aurora') aurora(g, width, height)
      else sunrise(g, width, height)
      g.beginPath()
      g.roundRect(pad, top - 54, body.width, body.height + 54, 15)
      g.shadowColor = '#10042650'
      g.shadowOffsetY = 5
      g.shadowBlur = 16
      g.fillStyle = p.body
      g.fill()
      g.shadowColor = 'transparent'
      g.strokeStyle = '#ffffff66'
      g.lineWidth = 1.6
      g.stroke()
      g.clip()
      const tint = g.createLinearGradient(pad, top, width - pad, top - 54)
      tint.addColorStop(0, template === 'aurora' ? '#17334a' : '#fff1de')
      tint.addColorStop(1, template === 'aurora' ? '#251f47' : '#fffaf2')
      g.fillStyle = tint
      g.fillRect(pad, top - 54, body.width, 54)
      g.fillStyle = p.accent
      g.beginPath()
      g.roundRect(pad + 16, top - 35, 3, 16, 2)
      g.fill()
    }
    g.fillStyle = p.ink
    g.font = paper ? '30px Georgia, "Times New Roman", serif' : '650 18px ' + sans
    g.fillText(body.title, pad + (paper ? 0 : 28), top - (paper ? 34 : 21))
    g.fillStyle = p.muted
    g.font = (paper ? '12px ' : '11px ') + mono
    g.textAlign = 'right'
    g.fillText(body.detail, width - pad - (paper ? 0 : 16), top - (paper ? 37 : 23), body.width * .55)
    g.textAlign = 'left'
    g.translate(pad, top)
    body.draw(g)
    g.restore()

    g.font = '650 7px ' + sans
    g.letterSpacing = '0.35px'
    g.fillStyle = p.signature
    g.globalAlpha = paper ? .76 : .9
    const right = width - pad, center = height - (paper ? 15 : 18)
    g.textAlign = 'right'
    g.fillText('AMUX', right, center + 2.5)
    if (icon) {
      g.imageSmoothingQuality = 'high'
      const x = Math.round(right - g.measureText('AMUX').width) - 12
      g.beginPath()
      g.roundRect(x, center - 5, 10, 10, 2.25)
      g.clip()
      g.drawImage(icon, x, center - 5, 10, 10)
    }
  } }
}

export async function signatureIcon(doc: Document, icon: ImageStyle['icon']) {
  const image = doc.createElement('img')
  image.src = appIconUrl(icon)
  // A missing local brand asset must not block copying or saving the user's content.
  try { await image.decode(); return image } catch { return null }
}
