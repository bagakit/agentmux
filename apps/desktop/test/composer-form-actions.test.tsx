// @vitest-environment happy-dom
import { createElement } from 'react'
import { renderClientUiMarkup as renderToStaticMarkup } from './helpers/client-ui-render'
import { describe, expect, it, vi } from 'vitest'
import { AgentComposer } from '@agentmux/client-ui/components/AgentComposer'
import { AgentComposerTools } from '../src/renderer/src/components/AgentComposerTools.js'
import { allStyleRules } from './helpers/styles.js'
import { composerDOM } from './helpers/composer-dom-fixture'

describe('Composer 静息即一行（诉求 1）', () => {
  it('AgentComposerTools 默认档位是 collapsed——工具排收起，只留切换键', () => {
    // 默认 useState 是 'collapsed'：静息态 data-mode 就是 collapsed，且这一档下工具行整排不渲染
    // （Skills/Commands 都不出现）。把默认改回 'current' 时 data-mode 变 current、Skills 出现——红。
    const markup = renderToStaticMarkup(createElement(AgentComposerTools, {
      disabled: false,
      commands: [{ text: '/status', description: 'Session status' }],
      skillDirectory: null, loadSkills: async () => [],
      onChooseSkill: vi.fn(),
      onCommand: vi.fn(),
      runAction: async (action: () => void | Promise<void>) => { await action() }
    }))
    expect(markup, '静息态不是 collapsed：输入框一上来就是两行').toContain('data-mode="collapsed"')
    // 反面锚点：collapsed 档下工具排隐藏，这两个只在展开档才渲染。缺了它们证明确实收起了。
    expect(markup, 'collapsed 档下 Skills 仍在渲染：工具排没有收起').not.toContain('Skills')
    expect(markup).not.toContain('Commands')
  })
})

describe('切换键的位置与密度（诉求 2）', () => {
  const rules = allStyleRules()

  it('切换键不再排到工具末尾，三档保持在左边', () => {
    const base = [...rules.matchAll(/([^{}\n]*)\{([^{}]*)\}/g)]
      .filter(([, selector]) => /^\s*\.composer-tool--mode\s*$/.test(selector!))
    // 扫描有收获：基础规则恰好一条，否则下面按 [0] 取值会认错对象。
    expect(base.length, '.composer-tool--mode 的基础规则不是恰好一条').toBe(1)
    expect(base[0]![2]!).not.toMatch(/order:/)
  })

  it('一行态切换键更淡但保持相同高度', () => {
    // 安静通过透明度表达，不改变点击区高度。
    const collapsed = [...rules.matchAll(/([^{}]*)\{([^{}]*)\}/g)]
      .filter(([, selector]) => /\.composer:has\(\.composer-tools\[data-mode='collapsed'\]\)\s+\.composer-tool--mode\s*$/.test(selector!.trim()))
    expect(collapsed.length, '一行态没有任何针对切换键的覆写：它仍沿用两行态那份更强的存在感')
      .toBeGreaterThan(0)
    const body = collapsed.map(([, , declarations]) => declarations!).join(' ')
    expect(body).not.toMatch(/(?:height|padding(?:-block)?):/)
    expect(body, '一行态没有调淡切换键：它的存在感没有降下来').toMatch(/opacity:/)
  })
})

describe('Composer action routing', () => {
  const dom = composerDOM()

  it.each([
    { draft: '', working: true, send: false },
    { draft: 'steer me', working: true, send: true },
    { draft: 'ask', working: false, send: true }
  ])('offers the correct actions for draft "$draft" while working is $working', async ({ draft, working, send }) => {
    const onSubmit = vi.fn(), onInterrupt = vi.fn()
    await dom.render(<AgentComposer value={draft} disabled={false} placeholder="Ask" onChange={vi.fn()}
      onSubmit={onSubmit} {...(working ? { onInterrupt } : {})} />)
    const action = (label: string) => dom.container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
    const interrupt = action('Interrupt the current turn')
    const submit = action('Send')
    expect(Boolean(interrupt)).toBe(working)
    expect(Boolean(submit)).toBe(send)
    for (const button of [interrupt, submit]) {
      if (button) expect(button.querySelector('svg')).not.toBeNull()
    }
    if (send) await dom.click('button[aria-label="Send"]')
    expect(onSubmit).toHaveBeenCalledTimes(Number(send))
    expect(onInterrupt).not.toHaveBeenCalled()
    if (working) await dom.click('button[aria-label="Interrupt the current turn"]')
    expect(onInterrupt).toHaveBeenCalledTimes(Number(working))
    expect(onSubmit).toHaveBeenCalledTimes(Number(send))
  })

  it.each([
    ['idle Cmd', false, { metaKey: true }, 'direct'],
    ['idle Ctrl', false, { ctrlKey: true }, 'direct'],
    ['busy Cmd', true, { metaKey: true }, 'direct'],
    ['busy Ctrl', true, { ctrlKey: true }, 'direct'],
    ['busy Enter', true, {}, 'queue']
  ] as const)('%s delivers the draft once', async (_, busy, modifiers, route) => {
    const onSubmit = vi.fn(), onQueue = vi.fn()
    await dom.render(<AgentComposer value="draft" disabled={false} placeholder="Ask" onChange={vi.fn()}
      onSubmit={onSubmit} {...(busy ? { onQueue } : {})} />)
    expect((await dom.press('Enter', modifiers)).defaultPrevented).toBe(true)
    expect(onSubmit).toHaveBeenCalledTimes(Number(route === 'direct'))
    expect(onQueue).toHaveBeenCalledTimes(Number(route === 'queue'))
  })

  it.each([true, false])('keeps direct submission distinct from a queue-only action with disabled=$0', async disabled => {
    const onQueue = vi.fn(), onSubmit = vi.fn()
    await dom.render(<AgentComposer value="draft" disabled={disabled} placeholder="Ask" onChange={vi.fn()}
      onQueue={onQueue} {...(disabled ? { onSubmit } : {})} />)
    await dom.press('Enter', { metaKey: true })
    expect(onSubmit).not.toHaveBeenCalled()
    expect(onQueue).not.toHaveBeenCalled()
  })
})
