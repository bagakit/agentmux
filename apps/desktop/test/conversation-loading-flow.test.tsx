// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { GRAPHITE_THEME, mountThemeRuntime, previewTheme, updateThemeSelection } from '@agentmux/client-ui/theme'
import { ConversationLoadingFlow } from '../src/renderer/src/components/ConversationLoadingFlow'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

function mountFlow(host: Window & typeof globalThis) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = host.document.body.appendChild(host.document.createElement('div'))
  const root = createRoot(container)
  const style = vi.spyOn(host, 'getComputedStyle')
  const matchMedia = host.matchMedia.bind(host)
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  vi.spyOn(host, 'matchMedia').mockImplementation(query => query === reduce.media ? reduce : matchMedia(query))
  const gl = {
    createShader: () => ({}), shaderSource() {}, compileShader() {}, getShaderParameter: () => true, deleteShader() {},
    createProgram: () => ({}), attachShader() {}, linkProgram() {}, getProgramParameter: () => true, useProgram() {},
    getUniformLocation: (_program: unknown, name: string) => name,
    uniform3f: vi.fn(), uniform1f: vi.fn(), deleteProgram: vi.fn(), getExtension: () => null
  }
  const context = vi.spyOn(host.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(gl as unknown as WebGL2RenderingContext)
  const show = (visible: boolean) => act(() => root.render(<ConversationLoadingFlow visible={visible} />))
  show(true)
  expect(context).not.toHaveBeenCalled()
  act(() => { container.firstElementChild!.dispatchEvent(new host.Event('animationstart', { bubbles: true })) })
  const canvas = () => container.querySelector('canvas')
  expect(canvas()).not.toBeNull()
  return {
    gl, context, canvas, show,
    styleReads: () => style.mock.calls.filter(([element]) => element.localName === 'canvas').length,
    reduceMotion() {
      vi.spyOn(reduce, 'matches', 'get').mockReturnValue(true)
      reduce.dispatchEvent(new host.Event('change'))
    },
    unmount() { act(() => root.unmount()); container.remove() }
  }
}

it('projects the root theme into a child canvas without synchronous style reads or a new WebGL context', () => {
  const release = mountThemeRuntime(window, { appAppearance: 'dark' })
  const frame = document.body.appendChild(document.createElement('iframe'))
  const flow = mountFlow(frame.contentWindow as Window & typeof globalThis)
  const { gl } = flow
  try {
    const original = flow.canvas()
    expect(gl.uniform3f).toHaveBeenCalledExactlyOnceWith('u_mint', 0x8d / 255, 0xe3 / 255, 0xae / 255)
    expect(gl.uniform1f).toHaveBeenCalledWith('u_light', 0)
    const custom = structuredClone(GRAPHITE_THEME)
    custom.variants.light.colors.action = '#123456'
    expect(previewTheme(custom, window, 'light').applied).toBe(true)
    expect(gl.uniform3f).toHaveBeenLastCalledWith('u_mint', 0x12 / 255, 0x34 / 255, 0x56 / 255)
    expect(gl.uniform1f).toHaveBeenLastCalledWith('u_light', 1)
    expect(previewTheme(undefined).applied).toBe(true)
    expect(gl.uniform3f).toHaveBeenCalledTimes(3)
    expect(gl.uniform1f).toHaveBeenLastCalledWith('u_light', 0)
    expect(flow.canvas()).toBe(original)
    expect(flow.context).toHaveBeenCalledOnce()
    expect(flow.styleReads()).toBe(0)
    flow.show(false)
    expect(flow.canvas()).toBeNull()
    expect(gl.deleteProgram).toHaveBeenCalledOnce()
    updateThemeSelection({ appAppearance: 'light' })
    expect(gl.uniform3f).toHaveBeenCalledTimes(3)
    flow.show(true)
    expect(gl.uniform3f).toHaveBeenLastCalledWith('u_mint', 0x26 / 255, 0x7a / 255, 0x48 / 255)
    flow.reduceMotion()
    expect(flow.canvas()).toBeNull()
    updateThemeSelection({ appAppearance: 'dark' })
    expect(gl.uniform3f).toHaveBeenCalledTimes(4)
    expect(flow.styleReads()).toBe(0)
  } finally { flow.unmount(); frame.remove(); release() }
})

it('takes the existing brightness before runtime mount and releases the subscription on unmount', () => {
  document.documentElement.dataset.appearance = 'light'
  const flow = mountFlow(window)
  const { gl } = flow
  expect(gl.uniform1f).toHaveBeenCalledWith('u_light', 1)
  expect(gl.uniform3f).toHaveBeenCalledWith('u_mint', 0x26 / 255, 0x7a / 255, 0x48 / 255)
  const release = mountThemeRuntime(window, { appAppearance: 'dark' })
  try {
    expect(gl.uniform1f).toHaveBeenLastCalledWith('u_light', 0)
    expect(flow.styleReads()).toBe(0)
    flow.unmount()
    updateThemeSelection({ appAppearance: 'light' })
    expect(gl.uniform3f).toHaveBeenCalledTimes(2)
  } finally { release() }
})
