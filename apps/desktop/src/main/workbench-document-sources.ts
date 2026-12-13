import type { WebContents, webFrameMain } from 'electron'
import { isAllowedTopFrameNavigation, type TopFrameOrigin } from './top-frame-navigation.js'

type NativeSender = { processId?: number; frameId?: number }
export type AppDocumentSources = {
  current: TopFrameOrigin | null
  loading: TopFrameOrigin | null
  recoveredRoot?: (event: NativeSender) => boolean
}

/** Only the original loader names sources. A completed navigation may confirm one of them,
 * independently of Renderer readiness; a failed load cannot revoke the document still serving. */
export class WorkbenchDocumentSources {
  private current: TopFrameOrigin | null = null
  private loading: TopFrameOrigin | null = null
  private recoveredRoot?: (event: NativeSender) => boolean

  read(): AppDocumentSources {
    return { current: this.current, loading: this.loading, ...(this.recoveredRoot && { recoveredRoot: this.recoveredRoot }) }
  }

  /** Electron can reuse the disposed JS wrapper after a crash, including its detached
   * flag. Only a new native root committed by this loader can override that stale flag. */
  observe(contents: WebContents, frames: Pick<typeof webFrameMain, 'fromFrameToken'>): void {
    let lastToken: string | undefined
    let lostToken: string | undefined
    let navigating = false
    contents.on('render-process-gone', () => {
      lostToken = lastToken
      delete this.recoveredRoot
    })
    contents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) navigating = true
    })
    // A blocked navigation can end without did-navigate. The old proof is useful
    // again only if the very same native root still passes every check below.
    contents.on('did-stop-loading', () => {
      if (!contents.isDestroyed() && !contents.isLoadingMainFrame()) navigating = false
    })
    contents.on('did-navigate', (_event, url) => {
      this.committed(url)
      delete this.recoveredRoot
      navigating = false
      if (!this.current || !isAllowedTopFrameNavigation(this.current, url) || contents.isDestroyed()) return
      try {
        const frame = contents.mainFrame
        if (frame.isDestroyed() || frame.url !== url) return
        const token = frame.frameToken
        if (!token || token === lostToken) return
        lastToken = token
        if (!lostToken || !frame.detached) return
        const { processId, routingId } = frame
        const matchesRoot = (event: NativeSender) => this.recoveredRoot === matchesRoot && !navigating &&
          event.processId === processId && event.frameId === routingId &&
          !contents.isCrashed() && contents.mainFrame === frame && frame.frameToken === token &&
          frame.top === frame && frame.parent === null && frames.fromFrameToken(processId, token) === frame
        this.recoveredRoot = matchesRoot
      } catch {
        // Chromium can dispose the frame while delivering the commit. The document
        // source remains known, but this frame has supplied no recovery proof.
      }
    })
  }

  begin(source: TopFrameOrigin): () => void {
    this.loading = source
    return () => { if (this.loading === source) this.loading = null }
  }

  committed(url: string): void {
    if (this.loading && isAllowedTopFrameNavigation(this.loading, url)) this.current = this.loading
  }

  allows(url: string): boolean { return appDocumentSourceAllows(this.read(), url) }
}

export function appDocumentSourceAllows(sources: AppDocumentSources, url: string): boolean {
  return Boolean(sources.current && isAllowedTopFrameNavigation(sources.current, url) ||
    sources.loading && isAllowedTopFrameNavigation(sources.loading, url))
}
