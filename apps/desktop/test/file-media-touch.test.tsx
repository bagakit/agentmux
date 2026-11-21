// @vitest-environment happy-dom
import { act } from 'react'
import { createWorkspaceLayout } from '@agentmux/layout'
import { expect, it, vi } from 'vitest'
import { createClientUiRoot } from './helpers/client-ui-render'
import { composerConfig } from './helpers/composer-dom-fixture'
import { FileSurfaceView } from '../src/renderer/src/components/FileSurfaceView'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab, fileTabId, initialWorkbenchRegionId, type FileWorkbenchSurface } from '../src/renderer/src/lib/workbench-tabs'

vi.mock('../src/renderer/src/monaco', () => ({}))
vi.mock('monaco-editor', () => ({}))

it('touch only reveals a playing File surface, while mouse and explicit playback controls keep their actions', async () => {
  const originalStore = useAppStore.getState()
  const workspaceId = 'workspace', path = 'touch-portrait.mp4', tabId = fileTabId(workspaceId, path)
  const file: FileWorkbenchSurface = { kind: 'file', workspaceId, path, regionId: initialWorkbenchRegionId(tabId) }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createClientUiRoot(container)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    useAppStore.setState({ config: composerConfig, activeWorkspaceId: workspaceId, mainSurface: 'workbench',
      tabs: { [tabId]: createWorkbenchTab(tabId, file) }, layouts: { [workspaceId]: createWorkspaceLayout('group', [tabId]) } })
    vi.spyOn(api.files, 'observe').mockResolvedValue(undefined)
    vi.spyOn(api.files, 'unobserve').mockResolvedValue(undefined)
    const lease = vi.spyOn(api.files, 'openMediaStream').mockResolvedValue({
      status: 'ready', id: 'original-media-lease', url: 'http://127.0.0.1:1/original-media-lease/clip.mp4',
      kind: 'video', mimeType: 'video/mp4', byteLength: 64
    })
    const release = vi.spyOn(api.files, 'releaseMediaStream').mockResolvedValue(undefined)
    const write = vi.spyOn(api.files, 'write')
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    let paused = false
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
      if (paused) return
      paused = true
      this.dispatchEvent(new Event('pause'))
    })
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
      paused = false
      this.dispatchEvent(new Event('playing'))
    })
    await act(async () => root.render(<FileSurfaceView tabId={tabId} surface={file} />))
    await vi.waitFor(async () => {
      await act(async () => { await vi.dynamicImportSettled() })
      expect(container.querySelector('video')).not.toBeNull()
    })
    const video = container.querySelector('video')!
    const player = video.closest<HTMLElement>('.media-player')!
    const clickPicture = async (pointerType: 'touch' | 'mouse', compatibilityClick = false) => await act(async () => {
      for (const type of ['pointerdown', 'pointerup']) {
        video.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType, isPrimary: true, pointerId: 1 }))
      }
      video.dispatchEvent(compatibilityClick
        ? new MouseEvent('click', { bubbles: true })
        : new PointerEvent('click', { bubbles: true, pointerType, isPrimary: true, pointerId: 1 }))
    })
    Object.defineProperties(video, {
      duration: { get: () => 60 }, videoWidth: { get: () => 360 }, videoHeight: { get: () => 640 },
      paused: { get: () => paused }, ended: { get: () => false }
    })
    vi.useFakeTimers()
    await act(async () => { for (const type of ['loadedmetadata', 'loadeddata', 'playing']) video.dispatchEvent(new Event(type)) })
    await act(async () => vi.advanceTimersByTimeAsync(2_010))
    expect(player.dataset.controls).toBe('hidden')
    expect(paused).toBe(false)

    await clickPicture('touch')
    expect(player.dataset.controls).toBe('visible')
    expect(paused).toBe(false)
    expect(pause).not.toHaveBeenCalled()
    await clickPicture('touch', true)
    expect(pause).not.toHaveBeenCalled()
    await act(async () => video.dispatchEvent(new PointerEvent('pointerout', {
      bubbles: true, pointerType: 'touch', isPrimary: true, pointerId: 1, relatedTarget: document.body
    })))
    expect(player.dataset.controls).toBe('visible')

    await act(async () => player.querySelector<HTMLButtonElement>('button[aria-label="Pause"]')!.click())
    expect(paused).toBe(true)
    expect(pause).toHaveBeenCalledTimes(1)
    await clickPicture('mouse')
    expect(paused).toBe(false)
    expect(play).toHaveBeenCalledTimes(1)
    await act(async () => { player.focus(); player.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true })) })
    expect(paused).toBe(true)
    expect(pause).toHaveBeenCalledTimes(2)

    expect(container.querySelector('video')).toBe(video)
    expect(lease).toHaveBeenCalledTimes(1)
    expect(lease.mock.calls[0]?.slice(0, 2)).toEqual([workspaceId, path])
    expect(useAppStore.getState().tabs[tabId]?.regions[file.regionId]).toBe(file)
    expect(write).not.toHaveBeenCalled()
    expect(release).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
    await act(async () => root.unmount())
    container.remove()
    useAppStore.setState(originalStore, true)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
