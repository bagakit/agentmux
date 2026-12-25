import { vi } from 'vitest'

export function observeRulerWidth() {
  let measure: (width: number) => void
  vi.stubGlobal('ResizeObserver', class {
    private targets = new Set<Element>()
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) {
      this.targets.add(target)
      if (target.matches('.recent-focus__time-scale')) measure = width => {
        const entries = [...this.targets].map(node => ({
          target: node, borderBoxSize: [{ inlineSize: node === target ? width : 48, blockSize: 18 }]
        })) as unknown as ResizeObserverEntry[]
        this.callback(entries, this as unknown as ResizeObserver)
      }
    }
    unobserve(target: Element) { this.targets.delete(target) }
    disconnect() { this.targets.clear() }
  })
  return (width: number) => measure(width)
}
