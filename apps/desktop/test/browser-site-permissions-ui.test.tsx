// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserSitePermissionState } from '../src/shared/browser-site-permissions'
import { BrowserSitePermissions } from '../src/renderer/src/components/BrowserSitePermissions'

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true) })
afterEach(() => { vi.unstubAllGlobals() })

async function mount(state: BrowserSitePermissionState) {
  const host = document.createElement('div')
  const root = createRoot(host)
  const onAnswer = vi.fn(), onRetry = vi.fn()
  const render = async (next: BrowserSitePermissionState) => {
    await act(async () => root.render(<BrowserSitePermissions state={next} onAnswer={onAnswer} onRetry={onRetry} onForget={vi.fn()} />))
  }
  await render(state)
  const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent === label)
  return { host, button, render, onAnswer, onRetry, close: () => act(async () => root.unmount()) }
}

it.each(['profile', null])('shows the actual document scope before answering for %s and ignores synthetic approval', async profileId => {
  const m = await mount({ requests: [{ requestId: 'request', browserId: 'browser', navigationId: 'nav', profileId,
    origin: 'https://request.example', embeddingOrigin: 'https://page.example', permissions: ['camera'] }], decisions: [] })
  try {
    expect(m.host.textContent).toContain('until you reload or leave this page')
    expect(m.button('Block for this page')).toBeDefined()
    await act(async () => m.button('Allow for this page')!.click())
    expect(m.onAnswer).not.toHaveBeenCalled()
    const checkbox = m.host.querySelector('input')
    if (profileId) {
      await act(async () => checkbox!.click())
      expect(m.button('Allow')).toBeDefined()
      expect(m.host.textContent).not.toContain('until you reload')
    } else expect(checkbox).toBeNull()
  } finally { await m.close() }
})

it('offers a policy reread only for an owner-reported storage issue, independent of warning wording', async () => {
  const state = { requests: [], decisions: [], warning: 'Site permission unavailable.' }
  const m = await mount(state)
  try {
    expect(m.host.textContent).toContain(state.warning)
    expect(m.button('Retry reading')).toBeUndefined()
    await m.render({ ...state, canRetryRead: true })
    await act(async () => m.button('Retry reading')!.click())
    expect(m.onRetry).toHaveBeenCalledOnce()
    expect(m.onAnswer).not.toHaveBeenCalled()
  } finally { await m.close() }
})
