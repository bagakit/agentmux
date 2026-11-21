// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { BrowserOperation } from '@agentmux/browser/model'
import { BrowserOperationTimeline, BrowserOperationWarning } from '../src/renderer/src/components/BrowserOperationSurface'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
const operation: BrowserOperation = {
  id: 'observed-operation', browserId: 'browser', operator: { id: 'operator', name: 'Navigator' },
  startedAt: 1, phase: 'running', summary: 'Review settings', url: 'https://example.test', steps: []
}

describe('Current Browser service notice', () => {
  it('shows current combined notices and removes only the recovered contribution while preserving operation history', async () => {
    const host = document.createElement('div'), root = createRoot(host)
    const historical = 'The earlier action could not be confirmed.'
    const current = 'The current page feedback is unavailable; the page remains usable.'
    const previous = { ...operation, phase: 'failed' as const, warning: historical }
    try {
      await act(async () => root.render(createElement(BrowserOperationWarning, {
        activity: { operation: previous, control: 'agent', warning: `${historical}\n${current}` }
      })))
      const details = host.querySelector<HTMLButtonElement>('.browser-rsi-notice__line > button[aria-expanded]')!
      expect(details).not.toBeNull()
      expect(details.textContent).toBe('Show details')
      await act(async () => details.click())
      expect(details.textContent).toBe('Hide details')
      expect(host.querySelector('pre')!.textContent).toBe(`${historical}\n${current}`)
      await act(async () => root.render(createElement(BrowserOperationWarning, {
        activity: { operation: previous, control: 'agent', warning: historical }
      })))
      expect(host.textContent).toContain(historical); expect(host.textContent).not.toContain(current)
      expect(host.querySelector('pre')).toBeNull()
      expect(host.querySelector('.browser-rsi-notice__line > button[aria-expanded]')).toBeNull()
      await act(async () => root.render(createElement('div', null,
        createElement(BrowserOperationWarning, { activity: { operation: previous, control: 'agent' } }),
        createElement(BrowserOperationTimeline, { operation: previous })
      )))
      expect(host.querySelector('.browser-operation-warning')).toBeNull()
      expect(host.querySelector('.browser-rsi-timeline__warning')?.textContent).toContain(historical)
      expect(previous.warning).toBe(historical)
    } finally { await act(async () => root.unmount()) }
  })

})
