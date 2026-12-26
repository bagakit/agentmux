import { appIconUrl } from '@agentmux/client-ui/app-icon-url'
import type { AppIconId } from '@agentmux/client-ui/app-icon-catalog'
import type { ConversationImageTemplate } from '../../../shared/conversation-image-template'

export type ImageStyle = { template: ConversationImageTemplate; icon: AppIconId | undefined }
export const sans = '-apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif'
export const mono = 'Menlo, Consolas, monospace'

export const palettes = {
  aurora: {
    dark: true, tint: ['#17334a', '#251f47'],
    ink: '#eef3ff', muted: '#b1bed7', accent: '#6ceadb', rule: '#343e57',
    header: '#24334a', label: '#88f1e1', body: '#121c30', stripe: '#162137',
    code: '#10192c', gutter: '#8da0bf', diagram: '#10192c', signature: '#e8edff',
    keyword: '#df9dff', type: '#90cbff', title: '#74eade', string: '#b7e689', number: '#ffb984'
  },
  sunrise: {
    dark: false, tint: ['#fff1de', '#fffaf2'],
    ink: '#432230', muted: '#754853', accent: '#c84a2c', rule: '#efdcd3',
    header: '#ffdfc8', label: '#81301f', body: '#fffaf2', stripe: '#fff6eb',
    code: '#fffaf2', gutter: '#986e67', diagram: '#fffaf2', signature: '#fff8ed',
    keyword: '#a63864', type: '#384585', title: '#23536d', string: '#216555', number: '#a44717'
  },
  orbit: {
    dark: true, tint: ['#30213c', '#211d33'],
    ink: '#fff3ec', muted: '#dec3d9', accent: '#ffba78', rule: '#41324e',
    header: '#38263e', label: '#ffc99c', body: '#171424', stripe: '#1f192d',
    code: '#171424', gutter: '#b6a3bd', diagram: '#191627', signature: '#ffe1c7',
    keyword: '#ff8bb7', type: '#8ce1fe', title: '#ffd58e', string: '#bade98', number: '#cbafff'
  },
  bloom: {
    dark: false, tint: ['#fff8e5', '#fff8e5'],
    ink: '#462232', muted: '#844760', accent: '#c52d5a', rule: '#f1d6c3',
    header: '#ffd6cf', label: '#8c2147', body: '#fff8e5', stripe: '#fff4dd',
    code: '#fff8e5', gutter: '#91646a', diagram: '#fff8e5', signature: '#51203b',
    keyword: '#ad2154', type: '#5b4293', title: '#166156', string: '#356427', number: '#a83709'
  },
  blueprint: {
    dark: false, tint: ['#e4ecff', '#e4ecff'],
    ink: '#122e5b', muted: '#475e8a', accent: '#154bea', rule: '#d7e2f6',
    header: '#193d91', label: '#fafcff', body: '#ffffff', stripe: '#f2f7ff',
    code: '#f7faff', gutter: '#4e6b9e', diagram: '#f7faff', signature: '#ffffff',
    keyword: '#5725ae', type: '#b53362', title: '#1347c7', string: '#057163', number: '#b93906'
  },
  paper: {
    dark: false,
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

function orbit(g: Context, w: number, h: number) {
  const x = w * .7, y = 68
  const sky = g.createRadialGradient(x, y, 20, x, y, 230)
  sky.addColorStop(0, '#ff925c')
  sky.addColorStop(.21, '#7f335d')
  sky.addColorStop(.62, '#341f50')
  sky.addColorStop(1, '#100e24')
  g.fillStyle = sky
  g.fillRect(0, 0, w, h)
  // A deterministic sky keeps clipboard and file renders identical.
  for (let i = 1; i < 170; i++) {
    g.fillStyle = i % 4 ? '#edcfef88' : '#fff7e6'
    const r = i % 7 ? .8 : 1.5
    g.fillRect(i * 83.41 % w, i * 37.63 % h, r, r)
  }
  const planet = g.createLinearGradient(0, 14, 0, 81)
  planet.addColorStop(0, '#fff7b9')
  planet.addColorStop(.38, '#ff9561')
  planet.addColorStop(.85, '#a02d60')
  planet.addColorStop(1, '#26112e')
  g.fillStyle = planet
  g.beginPath()
  g.arc(x, y, 54, 0, Math.PI * 2)
  g.fill()
  for (const radius of [89, 95, 101, 139]) {
    g.beginPath()
    g.ellipse(x, y, radius, radius * .16, -.24, -.36, Math.PI + .22)
    g.strokeStyle = radius === 95 ? '#ffe2be' : '#ffb1a08c'
    g.lineWidth = radius === 95 ? 2 : .85
    g.stroke()
  }
  g.fillStyle = '#ffe8bc'
  g.beginPath()
  g.arc(x - 119, 25, 5, 0, Math.PI * 2)
  g.fill()
}

function bloom(g: Context, w: number, h: number) {
  g.fillStyle = '#ffc5ce'
  g.fillRect(0, 0, w, h)
  for (const [x, y, r, color, heart] of [
    [26, 35, 76, '#ee485a', '#ffd765'], [122, 0, 49, '#ff8755', '#fff9d3'],
    [w - 35, 53, 84, '#984078', '#ff8c58'], [w - 142, 9, 38, '#fff4da', '#ed4a56'],
    [6, h - 38, 61, '#984078', '#ffa24e'], [87, h, 48, '#fff4da', '#ff8053'],
    [w, h - 89, 65, '#ff8053', '#ed4a56']
  ] as const) {
    g.save()
    g.translate(x, y)
    g.fillStyle = color
    for (let i = 0; i < 10; i++) {
      g.rotate(Math.PI / 5)
      g.beginPath()
      g.ellipse(.52 * r, 0, .49 * r, .205 * r, .12, 0, Math.PI * 2)
      g.fill()
    }
    g.fillStyle = heart
    g.beginPath()
    g.arc(0, 0, r * .22, 0, Math.PI * 2)
    g.fill()
    g.restore()
  }
}

function blueprint(g: Context, w: number, h: number) {
  g.fillStyle = '#174adb'
  g.fillRect(0, 0, w, h)
  const grid = g.canvas.ownerDocument.createElement('canvas')
  grid.width = grid.height = 80
  const tile = grid.getContext('2d')!
  for (let i = 0; i < 80; i += 16) {
    tile.fillStyle = i ? '#ffffff21' : '#ffffff42'
    tile.fillRect(i, 0, 1, 80)
    tile.fillRect(0, i, 80, 1)
  }
  g.fillStyle = g.createPattern(grid, 'repeat')!
  g.fillRect(0, 0, w, h)
  g.fillStyle = '#ffffff'
  for (const x of [16, w - 16]) for (const y of [16, h - 16]) {
    g.fillRect(x - 5, y, 11, 1)
    g.fillRect(x, y - 5, 1, 11)
  }
}

const backdrops = { aurora, sunrise, orbit, bloom, blueprint }
const layout = {
  aurora: { top: 80, radius: 15 }, sunrise: { top: 108, radius: 15 },
  orbit: { top: 129, radius: 12 }, bloom: { top: 97, radius: 22 }, blueprint: { top: 85, radius: 2 }
}

/** Just the artwork, with no user data, image encoding or extra diagram renders. */
export function drawTemplateSwatch(canvas: HTMLCanvasElement, template: ConversationImageTemplate) {
  const g = canvas.getContext('2d')
  if (!g) return
  g.save()
  g.scale(canvas.width / 360, canvas.height / 150)
  if (template === 'paper') {
    g.fillStyle = palettes.paper.body
    g.fillRect(0, 0, 360, 150)
    g.fillStyle = palettes.paper.header
    g.fillRect(0, 31, 360, 40)
    g.fillStyle = palettes.paper.rule
    for (const y of [30, 70, 110]) g.fillRect(0, y, 360, 3)
  } else backdrops[template](g, 360, 150)
  g.restore()
}

type Content = { width: number; height: number; title: string; detail: string; draw(g: Context): void }
export function composition(template: ConversationImageTemplate, body: Content) {
  const paper = template === 'paper'
  const pad = paper ? 30 : 26
  const top = paper ? 85 : layout[template].top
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
      backdrops[template](g, width, height)
      g.beginPath()
      g.roundRect(pad, top - 54, body.width, body.height + 54, layout[template].radius)
      g.shadowColor = '#10042650'
      g.shadowOffsetY = 5
      g.shadowBlur = template === 'blueprint' ? 0 : 16
      g.fillStyle = p.body
      g.fill()
      g.shadowColor = 'transparent'
      g.strokeStyle = '#ffffff66'
      g.lineWidth = 1.6
      g.stroke()
      g.clip()
      const tint = g.createLinearGradient(pad, top, width - pad, top - 54)
      const colors = palettes[template].tint
      tint.addColorStop(0, colors[0]!)
      tint.addColorStop(1, colors[1]!)
      g.fillStyle = tint
      g.fillRect(pad, top - 54, body.width, 54)
      g.fillStyle = p.accent
      g.beginPath()
      g.roundRect(pad + 16, top - 35, 3, 16, 2)
      g.fill()
    }
    g.fillStyle = p.ink
    g.font = paper ? '30px Georgia, "Times New Roman", serif'
      : template === 'bloom' ? 'italic bold 23px Georgia, serif'
      : template === 'blueprint' ? 'bold 17px ' + mono : '650 18px ' + sans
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
