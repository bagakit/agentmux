// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMarkdown } from '@agentmux/client-ui/components/AgentMarkdown'
import { ComposerCompletionEditor } from '@agentmux/client-ui/components/ComposerCompletionEditor'
import { ClientUiProvider, type ClientUiPlatform } from '@agentmux/client-ui/platform'
import type { LinkPreviewInput } from '@agentmux/core/connections'
import type { Editor } from '@tiptap/core'
import { LarkDocumentTitleSettings } from '../src/renderer/src/components/settings/LarkDocumentTitleSettings'
import { DesktopLinkTitleProvider, managePersonalLinkPreview } from '../src/renderer/src/lib/personal-link-preview'
import { api } from '../src/renderer/src/lib/api'

const url = 'https://team.feishu.cn/wiki/OriginalNode'
const draft = 'See ' + url + ' for details.'
const original = { authorizationId: 'fixture-original', domain: 'open.feishu.cn', expiresAt: Date.now() + 60000 }
const platform = { bindComposerFocus: () => () => {}, copyText: async () => true, overlayContainer: () => null } as unknown as ClientUiPlatform
let root: Root | undefined, host: HTMLDivElement | undefined
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('projects the same on-demand title in the production setting, conversation card and draft editor', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(api.connections, 'hostingTarget').mockResolvedValue({ hostId: 'local', runtimeId: 'fixture-runtime' })
  let enabled = false
  let delayed: ((value: { state: 'title'; authorizationId: string; url: string; title: string }) => void) | undefined
  let delayRead = false
  const calls = vi.spyOn(api.connections, 'call').mockImplementation((async (method: string, input: LinkPreviewInput) => {
    if (method === 'connection.ls') return { connections: [{ revision: 1, config: {
      connectionId: 'local-app', adapterId: 'feishu', enabled: true, application: { domain: 'open.feishu.cn', appId: 'cli_fixture' }, label: 'Local app'
    } }] }
    expect(method).toBe('connection.link-preview')
    if (input.action === 'read') {
      if (delayRead) return await new Promise(resolve => { delayed = resolve })
      return { state: 'title', authorizationId: original.authorizationId, url: input.url, title: 'Authorized title' }
    }
    if (input.action === 'disable') enabled = false
    return enabled ? { state: 'enabled', ...original, account: 'Example reader', tenant: 'Example tenant' } : { state: 'off' }
  }) as typeof api.connections.call)
  const open = vi.fn(), change = vi.fn()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  const render = async (node: ReactNode) => act(async () => root!.render(<DesktopLinkTitleProvider><ClientUiProvider platform={platform}>{node}</ClientUiProvider></DesktopLinkTitleProvider>))
  await render(<><LarkDocumentTitleSettings active /><AgentMarkdown content={url} openHttpLink={open} />
    <ComposerCompletionEditor aria-label="Draft" placeholder="Message" value={draft} disabled={false} onValueChange={change} onKeyDown={() => {}} /></>)
  const button = (label: string) => [...host!.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)
  const link = () => host!.querySelector<HTMLElement>('[role="textbox"] [data-composer-link]')!
  const readCalls = () => calls.mock.calls.filter(([, input]) => 'action' in input && input.action === 'read')
  const altClick = () => act(async () => { link().dispatchEvent(new MouseEvent('click', { altKey: true, bubbles: true, cancelable: true })) })
  expect(button('Turn on previews')).toBeDefined()
  expect(button('Preview title')).toBeUndefined()
  await altClick()
  expect(readCalls()).toHaveLength(0)
  enabled = true
  await act(async () => { await managePersonalLinkPreview({ action: 'status' }) })
  expect(host.textContent).toContain('Example reader')
  expect(readCalls()).toHaveLength(0)
  await act(async () => { button('Preview title')!.click() })
  expect(host.querySelector('.md-link-card__title')?.textContent).toBe('Authorized title')
  await altClick()
  expect(host.querySelector('.composer-link-title')?.textContent).toContain('Authorized title')
  expect(readCalls().map(([, input]) => input)).toEqual([
    { action: 'read', authorizationId: original.authorizationId, url },
    { action: 'read', authorizationId: original.authorizationId, url }
  ])
  expect(link().textContent).toBe(url)
  expect(change).not.toHaveBeenCalled()
  await act(async () => { host!.querySelector<HTMLButtonElement>('.md-link-card__open')!.click() })
  expect(open).toHaveBeenCalledExactlyOnceWith(url, expect.any(Object))
  const editor = (link().closest('[role="textbox"]') as HTMLElement & { editor: Editor }).editor
  await act(async () => { editor.commands.setTextSelection(10) })
  delayRead = true
  await act(async () => { editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { altKey: true, code: 'KeyP', key: 'p', bubbles: true, cancelable: true })) })
  expect(delayed).toBeDefined()
  await act(async () => { button('Turn off previews')!.click() })
  await act(async () => { delayed!({ state: 'title', authorizationId: original.authorizationId, url, title: 'Late title' }) })
  expect(host.textContent).not.toContain('Authorized title')
  expect(host.textContent).not.toContain('Late title')
  expect(button('Preview title')).toBeUndefined()
})
