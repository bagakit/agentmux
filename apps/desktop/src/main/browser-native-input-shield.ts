import { WebContentsView, type BaseWindow, type WebContents } from 'electron'
import { browserAgentBoundaryAppearance, type BrowserAgentControlPreferences } from '../shared/browser-agent-control.js'

function documentFor(preferences: BrowserAgentControlPreferences | null): string {
  const appearance = preferences ? browserAgentBoundaryAppearance(preferences) : { color: 'transparent', opacity: 0 }
  return 'data:text/html,' + encodeURIComponent(`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;user-select:none}svg{position:absolute;inset:0;width:100%;height:100%;overflow:hidden;pointer-events:none;color:${appearance.color};opacity:${appearance.opacity}}</style><svg xmlns="http://www.w3.org/2000/svg" data-browser-control-boundary aria-hidden="true"><rect width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`)
}

/** A sibling native surface owns human hit-testing; CDP still addresses the original page.
 * Never prevent mouse events on the page: Electron sends CDP mouse input through
 * that same before-mouse-event boundary. No event trust/appearance test can fix it.
 */
export class BrowserNativeInputShield {
  readonly view: WebContentsView
  readonly contents: WebContents
  private readonly source: WebContents
  private disposed = false
  private closeRequested = false
  private host: BaseWindow | undefined
  private readonly focused = (): void => {
    try {
      if (!this.current() || !this.source.isFocused()) return
      if (this.contents.isDestroyed()) throw new Error('The native input surface ended before focus transfer')
      if (this.redirectFocus) this.redirectFocus()
      else this.contents.focus()
    } catch { this.failed() }
  }
  private readonly boundsChanged = (): void => {
    try { this.synchronize() } catch { this.failed() }
  }

  constructor(private readonly page: WebContentsView, private readonly window: () => BaseWindow,
    private readonly isCurrent: () => boolean, private readonly onFailure: () => void,
    private readonly preferences: () => BrowserAgentControlPreferences | null,
    private readonly redirectFocus?: () => void) {
    this.source = page.webContents
    this.view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      focusOnNavigation: false, navigateOnDragDrop: false } })
    this.contents = this.view.webContents
  }

  /** The Browser owner publishes this cleanup identity before native setup can fail. */
  prepare(): Promise<void> {
    this.view.setBackgroundColor('#00000000')
    this.contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    this.contents.on('will-navigate', event => event.preventDefault())
    this.contents.on('will-frame-navigate', event => event.preventDefault())
    this.contents.on('context-menu', event => event.preventDefault())
    // macOS does not route OS input into a nested WebContentsView reliably.
    // Use the same native parent as the page; the Browser owner exposes the
    // ordered pair to Chrome so a floating stage moves both original surfaces.
    this.page.on('bounds-changed', this.boundsChanged)
    this.source.on('focus', this.focused)
    this.synchronize()
    return this.contents.loadURL(documentFor(this.preferences())).then(() => {
      if (!this.current()) return
      this.synchronize()
      this.focused()
    })
  }

  /** Only saved appearance changes touch this document; page navigations cannot remove it. */
  async refreshAppearance(): Promise<void> {
    if (!this.current() || this.contents.isDestroyed()) return
    const preferences = this.preferences()
    const appearance = preferences ? browserAgentBoundaryAppearance(preferences) : { color: 'transparent', opacity: 0 }
    await this.contents.executeJavaScript(`Object.assign(document.querySelector('[data-browser-control-boundary]').style, ${JSON.stringify(appearance)})`)
  }

  /** Presentation may repair pair ordering; ownership must not depend on adjacency.
   * A disposed shield remains a cleanup identity until destruction is confirmed.
   */
  isCurrentFor(page: WebContentsView): boolean {
    return this.page === page && this.current() && !this.contents.isDestroyed()
  }

  get isolated(): boolean {
    if (!this.current() || this.contents.isDestroyed() || !this.host || this.host !== this.window() || this.host.isDestroyed()) return false
    const children = this.host.contentView.children, pageIndex = children.indexOf(this.page)
    if (pageIndex < 0 || children.indexOf(this.view) !== pageIndex + 1) return false
    const bounds = this.view.getBounds(), source = this.page.getBounds()
    return bounds.x === source.x && bounds.y === source.y && bounds.width === source.width && bounds.height === source.height &&
      (!this.page.getVisible() || this.view.getVisible())
  }

  synchronize(): void {
    if (!this.current() || this.contents.isDestroyed()) return
    const host = this.window()
    const pageIndex = host.contentView.children.indexOf(this.page)
    if (pageIndex < 0) throw new Error('The original Browser native parent is not attached')
    if (this.host !== host || host.contentView.children.indexOf(this.view) !== pageIndex + 1) {
      if (this.host && !this.host.isDestroyed() && this.host.contentView.children.includes(this.view)) {
        this.host.contentView.removeChildView(this.view)
        if (this.host.contentView.children.includes(this.view)) throw new Error('The native input surface remains attached to its earlier host')
      }
      this.host = host
      // Removing a shield that preceded the page changes the page's index.
      const index = host.contentView.children.indexOf(this.page)
      if (index < 0) throw new Error('The original Browser native parent is not attached')
      host.contentView.addChildView(this.view, index + 1)
    }
    this.view.setBounds(this.page.getBounds())
    this.view.setVisible(this.page.getVisible())
  }

  get closing(): boolean { return this.closeRequested }

  dispose(): void {
    const restoreFocus = !this.contents.isDestroyed() && this.contents.isFocused()
    this.disposed = true
    const failures: unknown[] = []
    for (const release of [
      () => this.view.setVisible(false),
      () => this.page.off('bounds-changed', this.boundsChanged),
      () => { if (!this.source.isDestroyed()) this.source.off('focus', this.focused) },
      () => {
        if (this.host && !this.host.isDestroyed() && this.host.contentView.children.includes(this.view)) this.host.contentView.removeChildView(this.view)
      },
      () => { if (!this.contents.isDestroyed() && !this.closeRequested) { this.contents.close(); this.closeRequested = true } }
    ]) try { release() } catch (error) { failures.push(error) }
    if (this.host && !this.host.isDestroyed() && this.host.contentView.children.includes(this.view)) failures.push(new Error('The native input surface is still attached'))
    if (!this.contents.isDestroyed()) failures.push(new Error('The native input surface destruction is unconfirmed'))
    const host = this.window()
    if (restoreFocus && !this.source.isDestroyed() && this.page.getVisible() && !host.isDestroyed() && host.isFocused()) this.source.focus()
    if (failures.length) throw new AggregateError(failures, 'The exact Browser native input surface could not be released')
  }

  private current(): boolean { return !this.disposed && this.isCurrent() && !this.source.isDestroyed() }

  private failed(): void {
    // The owner records current failure facts before notifying clients. A failed
    // notification must not escape a native callback and take down a healthy page.
    try { this.onFailure() } catch { /* The exact owner retains its service state for the next read. */ }
  }
}
