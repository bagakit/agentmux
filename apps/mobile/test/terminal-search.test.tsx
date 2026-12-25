import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { MobileTerminalSearch } from '../src/terminal/MobileTerminalSearch'

it('locates wide-cell matches in the original grid only on request and pauses while hidden', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // happy-dom has no font rasterizer. Keep xterm's real parser, selection, scrolling and search.
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() { return { measureText: () => ({ width: 8 }) } }
  })
  const host = document.createElement('div'), viewport = document.createElement('div')
  document.body.append(host, viewport)
  const root = createRoot(host)
  const canvas = new Terminal({ allowProposedApi: true, cols: 80, rows: 24 })
  const render = (open = true, visible = true) => act(async () => {
    root.render(<MobileTerminalSearch canvas={canvas} visible={visible} open={open} close={() => {}} />)
  })
  const click = (label: string) => act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click())
  const write = (text: string) => new Promise<void>(resolve => canvas.write(text, resolve))
  const result = () => host.querySelector('output')?.textContent
  const field = () => host.querySelector('input')!
  const edit = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
  try {
    canvas.open(viewport)
    const screen = viewport.querySelector<HTMLElement>('.xterm-screen')!
    Object.defineProperty(viewport, 'clientWidth', { value: 320 })
    Object.defineProperty(viewport, 'clientHeight', { value: 160 })
    vi.spyOn(screen, 'getBoundingClientRect').mockImplementation(() => new DOMRect(-viewport.scrollLeft, -viewport.scrollTop, 640, 384))
    const load = vi.spyOn(canvas, 'loadAddon')
    await write(' '.repeat(65) + '宽中开工\r\n' + 'other\r\n'.repeat(40) + '开工\r\n开工\r\n')
    await render()
    await edit('开工')
    expect(load).not.toHaveBeenCalled()
    await act(async () => { field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(result()).toBe('1/3')
    expect(canvas.getSelection()).toBe('开工')
    expect(viewport.scrollLeft).toBeGreaterThan(0)
    await click('下一个匹配')
    expect(result()).toBe('2/3')
    expect(viewport.scrollLeft).toBe(0)
    expect(viewport.scrollTop).toBeGreaterThan(0)
    await click('上一个匹配')
    expect(result()).toBe('1/3')
    const read = () => [viewport.scrollLeft, viewport.scrollTop, canvas.getSelectionPosition()]
    const scroll = vi.spyOn(canvas, 'scrollLines')
    const before = read()
    await render(true, false)
    vi.useFakeTimers()
    await act(async () => {
      const pending = write('开工\r\n')
      await vi.advanceTimersByTimeAsync(500)
      await pending
    })
    expect(result()).toBe('1/3')
    await render()
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(result()).toBe('1/4')
    expect(scroll).not.toHaveBeenCalled()
    expect(read()).toEqual(before)
    const dispose = vi.spyOn(load.mock.calls[0]![0], 'dispose')
    await render(false)
    expect(dispose).toHaveBeenCalledOnce()
    await render()
    expect(field().value).toBe('开工')
    expect(read()).toEqual(before)
    expect(load).toHaveBeenCalledOnce()
    await click('下一个匹配')
    const release = vi.spyOn(load.mock.calls[1]![0], 'dispose')
    await click('清空查找')
    expect(release).toHaveBeenCalledOnce()
    expect(field().value).toBe('')
    expect(canvas.getSelection()).toBe('')
    await edit('开工')
    await click('下一个匹配')
    await edit('没有这段')
    expect(canvas.getSelection()).toBe('')
    await click('下一个匹配')
    expect(result()).toBe('未找到')
    await edit('开工')
    await click('下一个匹配')
    canvas.select(0, 1, 5)
    await click('清空查找')
    expect(canvas.getSelection()).toBe('other')
  } finally {
    await act(async () => root.unmount())
    canvas.dispose()
    host.remove()
    viewport.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
