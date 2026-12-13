import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { allStyleFiles } from './helpers/styles.js'
import { surfaceSignals } from './helpers/surface-signals.js'

// docs/design/presentation/shared-rules.md — 选中与提醒。Desktop 从真实入口展开，
// 手机和共享库也检查未由桌面导入的独立样式。相同文件只解析一次。
const root = resolve(import.meta.dirname, '../../..')
const lint = (css: string) => surfaceSignals(css, 'example.css')

describe('surface selection and attention', () => {
  it('checks the Desktop, shared UI and mobile stylesheets', () => {
    const files = new Map(allStyleFiles().map(({ name, text }) => [name, text]))
    expect(files.size).toBeGreaterThan(0)
    for (const folder of ['apps/mobile/src', 'packages/client-ui/src']) {
      const dir = join(root, folder)
      const names = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.css'))
      expect(names.length, folder).toBeGreaterThan(0)
      for (const name of names) {
        const path = join(dir, name)
        if (!files.has(path)) files.set(path, readFileSync(path, 'utf8'))
      }
    }
    expect([...files].flatMap(([path, text]) => surfaceSignals(text, relative(root, path)))).toEqual([])
  })

  it.each([
    ['.list .item.is-selected', 'border-left: 2px solid blue'],
    ['.row[data-selected]::after', 'position:absolute; inset-inline-start:0; block-size:100%; inline-size:3px; background:red'],
    ['.selected button', 'border-right: 2px solid gold'],
    ['[aria-pressed=true]::after', 'position:absolute; right:0; height:100%; width:.2rem; background:blue'],
    ['.row--selected', 'box-shadow: inset 2px 0 0 var(--ink)'],
    ['.other, [aria-current="page"]', 'border-inline-end-width: 2px'],
    ['button[aria-selected = true]', 'border-left: solid .2rem blue'],
    ['.row[data-selected] > button', 'box-shadow: 0 1px 4px #000, rgb(2, 3, 5) -3px 0 inset'],
    ['[role="alert"]', 'border-right: 1px solid red'],
    ['.card:has([data-row-stage="you"])', 'box-shadow: inset 3px 0 var(--green)'],
    ['.notice[data-attention]::before', 'position:absolute; inset:0 auto 0 0; width:3px; background:var(--tone)']
  ])('reports a one-sided signal at its source on %s', (selector, declaration) => {
    expect(lint(`@layer screen {\n${selector} { ${declaration} } }`)).toEqual([expect.stringContaining('example.css:2')])
  })

  it('preserves dividers, quotations, full rings, focus and non-selected content', () => {
    expect(lint(`
      /* .selected { border-left: 2px solid red } */
      .dock { box-shadow: inset -1px 0 var(--line) }
      blockquote, .item:not(.selected), [aria-selected=false] { border-inline-start: 2px solid blue }
      .current:focus-visible { outline: 2px solid blue; border-left: 0; border-right: none;
        box-shadow: inset 0 0 0 2px var(--ink), inset 2px 0 4px rgb(0 0 0 / .1) }
      .row:not(:is(:hover,:focus-visible,[aria-pressed=true],[aria-current=location])) { border-left: 1px solid blue }
      .selected::before { position:absolute; inset:0; margin:auto; width:4px; height:4px; background:red }
      .selected { border-left:1px solid blue; border-right:1px solid blue; border-top:1px solid blue; border-bottom:1px solid blue }
      .active::before { content: "border-left: 3px solid red"; width: 3px; height: 3px; background: blue }
    `)).toEqual([])
  })

  it('requires motion opt-in on every media alternative for continuous reminders', () => {
    const effect = '.card[data-stage="you"]::before { animation: drift 15s ease-in-out infinite alternate }'
    const media = '(prefers-reduced-motion: no-preference)'
    expect(lint(effect)).toEqual([expect.stringContaining('no-preference')])
    expect(lint(`@media ${media}, screen { ${effect} }`)).toHaveLength(1)
    expect(lint(`@media ${media} { @supports (display:grid) { ${effect} } }`)).toEqual([])
  })

  it('checks only the repeating member of an animation list and its own keyframes', () => {
    const keyframes = '@keyframes grow { to { width: 80% } } @keyframes drift { to { transform: translateX(3%) } }'
    const rule = '.mark { animation: grow 2s, drift 8s cubic-bezier(.1,0,.5,1) infinite }'
    expect(lint(rule + keyframes)).toEqual([])
    expect(lint('.mark { animation-name: drift, grow; animation-iteration-count: infinite }' + keyframes))
      .toEqual([expect.stringContaining('width')])
    expect(lint('.mark { animation-name: drift, grow; animation-iteration-count: infinite, 1 }' + keyframes)).toEqual([])
    expect(lint('.attention { &::before { animation-iteration-count: infinite } }')).toEqual([expect.stringContaining('no-preference')])
    expect(lint(rule.replace('grow 2s', 'grow 2s infinite') + keyframes)).toEqual([expect.stringContaining('width')])
  })
})
