import postcss, { list, type AnyNode, type Declaration, type Rule } from 'postcss'

// Conventions used by stateful controls. An expanded disclosure, a code location
// or a currently executing process does not by itself identify a selection.
const selected = /(?:--|\.(?:is-)?)(?:active|selected|current)(?![\w-])|\[(?:aria-(?:pressed|selected)=true|aria-current=(?!false\])\w+|data-selected(?:=true)?|data-state=(?:selected|active|checked))\]/i
const reminder = /(?:--|\.(?:is-)?)(?:attention|needs-you|your-turn)(?![\w-])|\[(?:data-attention(?:=true)?|data-[\w-]*(?:stage|tone|state)=(?:you|attention|needs-you)|role=alert)\]/i
const layout = /^(?:(?:min-|max-)?(?:height|width|block-size|inline-size)|(?:margin|padding|inset)(?:-.*)?|top|bottom|left|right|(?:row-|column-)?gap|font-size|line-height|grid-template-(?:columns|rows)|flex-basis)$/i
const size = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:px|r?em|%)?$/i

function edge(decl: Declaration): boolean {
  const property = decl.prop.toLowerCase()
  if (/^border-(?:left|right|inline-start|inline-end)(?:-width)?$/.test(property)) {
    const parts = list.space(decl.value)
    return !parts.some(part => /^(?:hidden|none|transparent)$/i.test(part))
      && parts.some(part => Number(size.exec(part)?.[1]) > 0)
  }
  if (property !== 'box-shadow') return false
  return list.comma(decl.value).some(shadow => {
    const parts = list.space(shadow)
    if (!parts.some(part => /^inset$/i.test(part)) || parts.some(part => /^transparent$/i.test(part))) return false
    const lengths = parts.filter(part => size.test(part)).map(parseFloat)
    return lengths.length >= 2 && lengths[0] !== 0 && lengths.slice(1).every(n => n === 0)
  })
}

// A uniform outline can be written as four longhands.
function isFullBorder(rule: Rule, decl: Declaration): boolean {
  if (!decl.prop.startsWith('border-')) return false
  const sides = decl.prop.startsWith('border-inline-')
    ? ['inline-start', 'inline-end', 'block-start', 'block-end']
    : ['left', 'right', 'top', 'bottom']
  const suffix = decl.prop.endsWith('-width') ? '-width' : ''
  return sides.every(side => rule.some(node => node.type === 'decl' &&
    node.prop === `border-${side}${suffix}` && node.value === decl.value))
}

function sideDecoration(rule: Rule): boolean {
  if (!/::?(?:before|after)\b/i.test(rule.selector)) return false
  const props = new Map(rule.nodes.filter(node => node.type === 'decl').map(node => [node.prop, node.value]))
  const width = props.get('width') ?? props.get('inline-size')
  const attached = ['left', 'right', 'inset-inline-start', 'inset-inline-end'].some(name => props.has(name))
    || props.has('inset') || props.has('inset-inline')
  const paint = props.get('background') ?? props.get('background-color') ?? props.get('background-image')
  // Only classify narrow, vertically stretched strips. Dots and full surface washes remain valid.
  const height = props.get('height') ?? props.get('block-size')
  const stretched = height && height !== 'auto' ? height === '100%'
    : props.has('inset') || props.has('inset-block') || props.has('top') && props.has('bottom')
  const length = parseFloat(width ?? '')
  const narrow = length > 0 && (width?.endsWith('px') && length <= 8 || width?.endsWith('em') && length <= .5)
  return attached && stretched && !!narrow && props.get('position') === 'absolute' && !!paint && !/^(?:none|transparent)$/i.test(paint)
}

function allowsMotion(query: string) {
  // In a media list each alternative must require the preference.
  return list.comma(query).every(part => !/\b(?:not|or)\b/i.test(part)
    && /\(\s*prefers-reduced-motion\s*:\s*no-preference\s*\)/i.test(part))
}

/** Lint literal declarations only. Runtime cascade, input and motion still need a real client. */
export function surfaceSignals(css: string, file: string): string[] {
  const root = postcss.parse(css, { from: file })
  const issues: string[] = []
  const frames = new Map<string, Set<string>>()
  root.walkAtRules('keyframes', frame => {
    frame.walkDecls(layout, decl => {
      const properties = frames.get(frame.params) ?? new Set<string>()
      properties.add(decl.prop)
      frames.set(frame.params, properties)
    })
  })
  root.walkRules(rule => {
    let selector = rule.selector
    let guarded = false
    for (let node: AnyNode | undefined = rule.parent; node; node = node.parent) {
      if (node.type === 'rule') selector = node.selector + ' ' + selector
      if (node.type === 'atrule' && node.name === 'media' && allowsMotion(node.params)) guarded = true
    }
    selector = selector.replace(/:not\((?:[^()]|\([^()]*\))*\)/gi, '').replace(/["']/g, '').replace(/\s*=\s*/g, '=')
    const attention = reminder.test(selector)
    const signal = attention || selected.test(selector)
    const report = (node: Rule | Declaration, reason: string) => {
      issues.push(`${file}:${node.source!.start!.line} ${rule.selector} — ${reason}`)
    }
    if (signal && sideDecoration(rule)) report(rule, '单侧伪元素色条，请使用完整表面和状态文字')
    let effects: string[][] = []
    let counts: string[] = []
    let iteration: Declaration | undefined
    for (const decl of rule.nodes) {
      if (decl.type !== 'decl') continue
      if (signal && edge(decl) && !isFullBorder(rule, decl)) {
        report(decl, '单侧边框或内阴影，请使用完整表面和状态文字')
      }
      switch (decl.prop.toLowerCase()) {
        case 'animation':
          effects = list.comma(decl.value).map(effect => list.space(effect))
          counts = effects.map(parts => parts.some(part => /^infinite$/i.test(part)) ? 'infinite' : '1')
          iteration = decl
          break
        case 'animation-name':
          effects = list.comma(decl.value).map(name => [name])
          break
        case 'animation-iteration-count':
          counts = list.comma(decl.value)
          iteration = decl
      }
    }
    if (!iteration) return
    // CSS cycles a short list of iteration counts and ignores excess counts.
    for (let i = 0; i < (effects.length || counts.length); i++) {
      if (counts[i % counts.length]?.toLowerCase() !== 'infinite') continue
      if (attention && !guarded) report(iteration, '持续提醒须在 prefers-reduced-motion: no-preference 内启用')
      for (const name of effects[i] ?? []) {
        const props = frames.get(name)
        if (props) report(iteration, `循环动画 ${name} 改变布局属性 ${[...props].join(', ')}，请固定槽位并移动内部绘制层`)
      }
    }
  })
  return issues
}
