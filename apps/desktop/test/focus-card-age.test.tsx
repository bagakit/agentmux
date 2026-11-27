// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { FocusContextCardBody } from '../src/renderer/src/components/FocusContextCardBody'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'

it('refreshes original card time labels on one clock and pauses when their workface is hidden', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  const intervals = vi.spyOn(globalThis, 'setInterval')
  const at = Date.now()
  const original = useAppStore.getState()
  const sessions = [composerSession('first'), composerSession('second')]
  const source = createFocusProjectionSelector()({ ...original, config: composerConfig, sessions }).contexts
  const contexts = source.map(context => ({ ...context, lastActivityAt: at }))
  expect(contexts).toHaveLength(2)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const select = vi.fn()
  const draw = (visible: boolean) => act(async () => root.render(contexts.map(context =>
    <FocusContextCardBody key={context.id} context={context} summaryActive={visible} selected={false} onSelect={select} />)))
  const labels = () => [...host.querySelectorAll('time.focus-card-age')]
  try {
    await draw(true)
    const originalLabels = labels(), originalCard = host.querySelector('.focus-context')
    expect(originalLabels.map(label => label.textContent)).toEqual(['now', 'now'])
    expect(intervals.mock.calls.filter(([, duration]) => duration === 60_000)).toHaveLength(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(180_000) })
    expect(labels()).toEqual(originalLabels)
    expect(labels().map(label => label.textContent)).toEqual(['3m', '3m'])
    expect(host.querySelector('.focus-context')).toBe(originalCard)
    await draw(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
    expect(labels().map(label => label.textContent)).toEqual(['3m', '3m'])
    await draw(true)
    expect(labels().map(label => label.textContent)).toEqual(['5m', '5m'])
    expect(select).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
