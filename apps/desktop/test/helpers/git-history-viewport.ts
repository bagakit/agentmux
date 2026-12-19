import { vi } from 'vitest'

/** Supply layout to happy-dom; the real virtualizer, offsets and scroll listeners remain active. */
export function installGitHistoryViewport() {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('git-history-scroll') ? this.clientHeight || 300 : 24
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(400)
  vi.spyOn(HTMLElement.prototype, 'scrollTo').mockImplementation(function (this: HTMLElement, options?: ScrollToOptions | number, top?: number) {
    this.scrollTop = typeof options === 'number' ? top ?? 0 : options?.top ?? this.scrollTop
    this.scrollLeft = typeof options === 'number' ? options : options?.left ?? this.scrollLeft
    this.dispatchEvent(new Event('scroll'))
  })
}
