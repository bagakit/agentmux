import type { RendererWorkTiming } from '@agentmux/core/control'

export const timing = (): RendererWorkTiming => ({ count: 0, totalMs: 0, maxMs: 0 })

export function add(target: RendererWorkTiming, duration: number) {
  const ms = Math.max(0, duration)
  target.count++
  target.totalMs += ms
  target.maxMs = Math.max(target.maxMs, ms)
}
