import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SnapshotEditor } from '../src/mobile-web/SnapshotEditor'
import { encodeSnapshot, openSnapshot } from '../src/mobile-web/snapshot-image'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
function png(width = 1200, height = 2400) {
  const bytes = new Uint8Array(33)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
  const header = new DataView(bytes.buffer)
  header.setUint32(16, width)
  header.setUint32(20, height)
  return new File([bytes], 'screenshot.png', { type: 'image/png' })
}
function jpeg(width = 2400, height = 1200) {
  return new File([new Uint8Array([255, 216, 255, 225, 0, 6, 69, 120, 105, 102,
    255, 194, 0, 8, 8, height >> 8, height, width >> 8, width, 3, 255, 217])], 'private.jpg', { type: 'image/jpeg' })
}

let root: Root, host: HTMLElement
const bitmap = () => ({ width: 1200, height: 2400, close: vi.fn() })
const decode = vi.fn(async () => bitmap()), confirm = vi.fn(), cancel = vi.fn()
const exportImage = vi.fn<(this: HTMLCanvasElement, callback: BlobCallback, type?: string, quality?: number) => void>()
const canvas = () => host.querySelector('canvas')!
const button = (name: string) => [...host.querySelectorAll('button')].find(item => item.textContent === name)!
const share = () => button('分享给 Mac')
const preview = () => host.querySelector('img')?.src
const render = (connected: boolean) => act(async () => {
  root.render(<SnapshotEditor onCancel={cancel} onConfirm={confirm} connected={connected} />)
})
const choose = (file: File) => act(async () => {
  const input = host.querySelector('input')!
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  input.dispatchEvent(new Event('change', { bubbles: true }))
})
function pointer(type: string, x: number, y: number) {
  canvas().dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: 'touch', clientX: x, clientY: y }))
}
function stroke() { pointer('pointerdown', 20, 40); pointer('pointermove', 80, 140); pointer('pointerup', 80, 140) }

const settle = () => act(async () => {
  await (window as unknown as { happyDOM: { waitUntilComplete(): Promise<void> } }).happyDOM.waitUntilComplete()
})
async function visible() {
  await settle()
  await act(async () => { host.querySelector('img')?.dispatchEvent(new Event('load')) })
  expect(share()?.disabled).toBe(false)
  return preview()!
}

beforeEach(async () => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  vi.clearAllMocks()
  vi.stubGlobal('createImageBitmap', decode)
  // Happy DOM has no rasterizer. Carry drawing operations through its canvas port and real FileReader.
  const ink = new WeakMap<HTMLCanvasElement, string>()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    const target = this
    let next = ''
    return {
      fillRect() {}, drawImage(source: HTMLCanvasElement) { ink.set(target, ink.get(source) ?? 'clean') },
      beginPath() {}, moveTo() {}, arc(x: number, y: number) { next = x + ',' + y },
      fill(this: CanvasRenderingContext2D) { ink.set(target, ink.get(target) + ' ' + this.fillStyle + ':' + next) },
      lineTo(x: number, y: number) { next = x + ',' + y },
      stroke(this: CanvasRenderingContext2D) { ink.set(target, ink.get(target) + ' ' + this.strokeStyle + ':' + next) }
    } as unknown as CanvasRenderingContext2D
  })
  exportImage.mockImplementation(function (this: HTMLCanvasElement, callback, type = '') {
    callback(new Blob([ink.get(this)!], { type }))
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(exportImage)
  await render(true)
  vi.spyOn(canvas(), 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 120, 240))
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('rejects wrong formats, excessive bytes and pixel counts before the browser allocates a bitmap', async () => {
  const large = png()
  Object.defineProperty(large, 'size', { value: 12 * 1024 * 1024 + 1 })
  const mislabeled = new File([await jpeg().arrayBuffer()], 'fake.png', { type: 'image/png' })
  for (const file of [mislabeled, new File(['not a bitmap'], 'bad.svg', { type: 'image/svg+xml' }), large, png(0, 10), png(4001, 4000), jpeg(5000, 4000)]) {
    await expect(openSnapshot(file)).rejects.toThrow()
  }
  expect(decode).not.toHaveBeenCalled()
  const huge = { ...bitmap(), width: 8000 }
  decode.mockResolvedValueOnce(huge)
  await expect(openSnapshot(png())).rejects.toThrow('像素')
  expect(huge.close).toHaveBeenCalledOnce()
})

it('draws the oriented pixels and submits only the visible JPEG on one explicit connected confirmation', async () => {
  expect(host.querySelector('input')?.accept).toBe('image/png,image/jpeg')
  expect(decode).not.toHaveBeenCalled()
  const image = bitmap()
  decode.mockResolvedValueOnce(image)
  await choose(jpeg())
  const clean = await visible()
  expect(decode).toHaveBeenCalledWith(expect.any(File), { imageOrientation: 'from-image' })
  expect(image.close).toHaveBeenCalledOnce()
  expect([canvas().width, canvas().height]).toEqual([960, 1920])
  expect(atob(clean.split(',')[1]!)).toBe('clean')
  await act(async () => pointer('pointerdown', 20, 40))
  expect(share().disabled).toBe(true)
  await act(async () => {
    for (let i = 0; i < 100; i++) pointer('pointermove', 20 + i, 40)
  })
  expect(exportImage).toHaveBeenCalledTimes(1)
  await act(async () => pointer('pointerup', 80, 140))
  const masked = await visible()
  expect(masked).toMatch(/^data:image\/jpeg;base64,/u)
  expect(atob(masked.split(',')[1]!)).toContain('black:80,160')
  expect(atob(masked.split(',')[1]!)).toContain('black:560,960')
  await act(async () => stroke())
  expect(await visible()).not.toBe(masked)
  await act(async () => button('撤销上一笔').click())
  expect(await visible()).toBe(masked)
  await render(false)
  await act(async () => share().click())
  expect(share().disabled).toBe(true)
  await render(true)
  expect(confirm).not.toHaveBeenCalled()
  await act(async () => { share().click(); share().click() })
  expect(confirm.mock.calls).toEqual([[masked.split(',')[1]]])
})

it('pans without painting and masks at the scrolled coordinates without changing the submitted frame', async () => {
  await choose(png())
  const clean = await visible()
  await act(async () => button('放大查看').click())
  expect(button('拖动').getAttribute('aria-pressed')).toBe('true')
  await act(async () => stroke())
  expect(preview()).toBe(clean)
  expect(exportImage).toHaveBeenCalledOnce()
  expect(button('撤销上一笔').disabled).toBe(true)

  // At 320 CSS pixels wide the scrolled image starts 20 px left and 100 px above the viewport.
  vi.mocked(canvas().getBoundingClientRect).mockReturnValue(new DOMRect(-20, -100, 320, 640))
  await act(async () => button('涂黑').click())
  expect(button('涂黑').getAttribute('aria-pressed')).toBe('true')
  await act(async () => stroke())
  const masked = await visible()
  expect(atob(masked.split(',')[1]!)).toBe('clean black:120,420 black:300,720')
  await act(async () => button('拖动').click())
  await act(async () => stroke())
  await act(async () => button('查看整图').click())
  expect(preview()).toBe(masked)
  expect([canvas().width, canvas().height]).toEqual([960, 1920])
  expect(exportImage).toHaveBeenCalledTimes(2)
  await act(async () => button('撤销上一笔').click())
  expect(await visible()).toBe(clean)
  expect(confirm).not.toHaveBeenCalled()
})

it('keeps only one encode in flight and never exposes an earlier pending unmasked JPEG', async () => {
  let complete!: BlobCallback
  exportImage.mockImplementationOnce(callback => { complete = callback })
  await choose(png())
  await act(async () => { stroke(); stroke(); stroke() })
  expect(share().disabled).toBe(true)
  expect(exportImage).toHaveBeenCalledOnce()
  complete(new Blob(['private'], { type: 'image/jpeg' }))
  const masked = await visible()
  expect(exportImage).toHaveBeenCalledTimes(2)
  expect(atob(masked.split(',')[1]!)).toContain('black:560,960')
  expect(confirm).not.toHaveBeenCalled()
})

it('keeps an obsolete JPEG off screen even while its replacement is pending and awaits actual preview load', async () => {
  const deferLoad = vi.spyOn(HTMLImageElement.prototype, 'dispatchEvent').mockReturnValue(true)
  const pending: BlobCallback[] = []
  exportImage.mockImplementation(callback => { pending.push(callback) })
  await choose(png())
  await act(async () => stroke())
  pending[0]!(new Blob(['private'], { type: 'image/jpeg' }))
  await settle()
  expect(pending).toHaveLength(2)
  expect(preview()).toBeUndefined()
  expect(share().disabled).toBe(true)
  pending[1]!(new Blob(['covered'], { type: 'image/jpeg' }))
  await settle()
  expect(preview()).toBe('data:image/jpeg;base64,' + btoa('covered'))
  expect(share().disabled).toBe(true)
  deferLoad.mockRestore()
  await visible()
  await act(async () => share().click())
  expect(confirm.mock.calls).toEqual([[btoa('covered')]])
})

it('does not send after failed re-selection, failed preview or cancellation', async () => {
  await choose(png())
  await visible()
  await choose(png(9000, 9000))
  expect(preview()).toBeUndefined()
  expect(share()).toBeUndefined()
  expect(host.textContent).toContain('像素')
  await choose(png())
  await visible()
  await act(async () => { host.querySelector('img')!.dispatchEvent(new Event('error')) })
  expect(share().disabled).toBe(true)
  await act(async () => button('取消').click())
  expect(cancel).toHaveBeenCalledOnce()
  expect(confirm).not.toHaveBeenCalled()
})

it('caps JPEG bytes after retrying quality and dimensions and rejects unsupported encoder output', async () => {
  const oversized = new Blob([new Uint8Array(512 * 1024 + 1)], { type: 'image/jpeg' })
  const source = document.createElement('canvas')
  source.width = 1920; source.height = 960
  const dimensions: number[] = []
  exportImage.mockImplementation(function (this: HTMLCanvasElement, callback) { dimensions.push(this.width); callback(oversized) })
  await expect(encodeSnapshot(source)).rejects.toThrow('512')
  expect(dimensions).toEqual([1920, 1920, 960])
  exportImage.mockImplementationOnce(callback => callback(new Blob(['unsupported'], { type: 'image/png' })))
  await expect(encodeSnapshot(source)).rejects.toThrow('JPEG')
})
