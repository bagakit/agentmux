// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMarkdown } from '@agentmux/client-ui/components/AgentMarkdown'
import { ComposerCompletionEditor } from '@agentmux/client-ui/components/ComposerCompletionEditor'
import { ClientUiProvider, type ClientUiPlatform } from '@agentmux/client-ui/platform'
import { readingMatches } from '@agentmux/client-ui/reading-find'
import type { LinkPreviewInput } from '@agentmux/core/connections'
import type { Editor } from '@tiptap/core'
import { LarkDocumentTitleSettings } from '../src/renderer/src/components/settings/LarkDocumentTitleSettings'
import { DesktopLinkTitleProvider, managePersonalLinkPreview } from '../src/renderer/src/lib/personal-link-preview'
import { api } from '../src/renderer/src/lib/api'

const url = 'https://team.feishu.cn/wiki/OriginalNode'
const documentUrl = 'https://team.larkoffice.com/docx/OriginalDocument'
const unsupported = 'https://team.feishu.cn.example.org/wiki/OriginalNode'
const draft = `See ${url} and ${unsupported} for details.`
const original = { authorizationId: 'fixture-original', domain: 'open.feishu.cn', expiresAt: Date.now() + 60000 }
const platform = { bindComposerFocus: () => () => {}, copyText: async () => true, overlayContainer: () => null } as unknown as ClientUiPlatform
let root: Root | undefined, host: HTMLDivElement | undefined
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('projects the same on-demand title in the production setting, conversation card and draft editor', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let runtimeId = 'fixture-runtime'
  const resolveHost = vi.spyOn(api.connections, 'hostingTarget').mockImplementation(async () => ({ hostId: 'local', runtimeId }))
  let enabled = false
  let delayed: ((value: { state: 'title'; authorizationId: string; url: string; title: string }) => void) | undefined
  let delayRead = false
  let finishDisable: (() => void) | undefined
  const calls = vi.spyOn(api.connections, 'call').mockImplementation((async (method: string, input: LinkPreviewInput, target?: { runtimeId: string }) => {
    if (target?.runtimeId !== runtimeId) throw new Error('The original Runtime changed')
    if (method === 'connection.ls') {
      const application = { domain: 'open.feishu.cn', appId: 'cli_fixture' }
      const config = { connectionId: 'local-app', adapterId: 'feishu', enabled: true, application, label: 'Local app' }
      return { connections: [
        config,
        { ...config, connectionId: 'disabled-app', enabled: false },
        { ...config, connectionId: 'another-adapter', adapterId: 'another' },
        { ...config, connectionId: 'custom-issuer', application: { ...application, issuer: 'https://example.org' } },
        { ...config, connectionId: 'other-domain', application: { ...application, domain: 'example.org' } }
      ].map(config => ({ config, revision: 1 })) }
    }
    expect(method).toBe('connection.link-preview')
    if (input.action === 'read') {
      if (delayRead) return await new Promise(resolve => { delayed = resolve })
      return { state: 'title', authorizationId: original.authorizationId, url: input.url, title: 'Authorized title' }
    }
    if (input.action === 'disable') {
      await new Promise<void>(resolve => { finishDisable = resolve })
      enabled = false
    }
    return enabled ? { state: 'enabled', ...original, account: 'Example reader', tenant: 'Example tenant' } : { state: 'off' }
  }) as typeof api.connections.call)
  const open = vi.fn(), change = vi.fn(), copy = vi.spyOn(platform, 'copyText')
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  const render = async (node: ReactNode) => act(async () => root!.render(<DesktopLinkTitleProvider><ClientUiProvider platform={platform}>{node}</ClientUiProvider></DesktopLinkTitleProvider>))
  await render(<><LarkDocumentTitleSettings active />
    <div id="wiki"><AgentMarkdown content={`[Reference label](${url})`} openHttpLink={open} /></div>
    <div id="document"><AgentMarkdown content={documentUrl} openHttpLink={open} /></div>
    <div id="unsupported"><AgentMarkdown content={unsupported} openHttpLink={open} /></div>
    <ComposerCompletionEditor aria-label="Draft" placeholder="Message" value={draft} disabled={false} onValueChange={change} onKeyDown={() => {}} /></>)
  const button = (label: string) => [...host!.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)
  const link = (url: string) => [...host!.querySelectorAll<HTMLElement>('[role="textbox"] [data-composer-link]')].find(item => item.textContent === url)!
  const cardPreview = (container: string) => [...host!.querySelectorAll<HTMLButtonElement>(`#${container} button`)].find(item => item.textContent === 'Preview title')
  const readCalls = () => calls.mock.calls.filter(([, input]) => 'action' in input && input.action === 'read')
  const altClick = (url: string) => act(async () => {
    for (const type of ['mousedown', 'click']) link(url).dispatchEvent(new MouseEvent(type, { altKey: true, bubbles: true, cancelable: true }))
  })
  expect(button('Turn on previews')).toBeDefined()
  expect(button('Preview title')).toBeUndefined()
  await altClick(url)
  await act(async () => { button('Turn on previews')!.click() })
  expect([...host.querySelectorAll<HTMLOptionElement>('[aria-label="Preview application"] option')].map(option => option.value)).toEqual(['', 'local-app'])
  expect(readCalls()).toHaveLength(0)
  enabled = true
  await act(async () => { await managePersonalLinkPreview({ action: 'status' }) })
  expect(host.textContent).toContain('Example reader')
  expect(readCalls()).toHaveLength(0)
  expect(cardPreview('document')).toBeDefined()
  expect(cardPreview('unsupported')).toBeUndefined()
  await altClick(unsupported)
  expect(readCalls()).toHaveLength(0)
  await act(async () => { cardPreview('wiki')!.click() })
  expect(host.querySelector('.md-link-card__title')?.textContent).toBe('Authorized title')
  expect(readingMatches(host, 'Reference label', '#wiki')).toHaveLength(1)
  expect(readingMatches(host, url, '#wiki')).toHaveLength(1)
  expect(readingMatches(host, 'Authorized title', '#wiki')).toHaveLength(0)
  await altClick(url)
  expect(host.querySelector('.composer-link-title')?.textContent).toContain('Authorized title')
  expect(readCalls().map(([, input]) => input)).toEqual([
    { action: 'read', authorizationId: original.authorizationId, url },
    { action: 'read', authorizationId: original.authorizationId, url }
  ])
  expect(link(url).textContent).toBe(url)
  expect(change).not.toHaveBeenCalled()
  await act(async () => { host!.querySelector<HTMLButtonElement>('.md-link-card__open')!.click() })
  expect(open).toHaveBeenCalledExactlyOnceWith(url, expect.any(Object))
  await act(async () => { host!.querySelector<HTMLButtonElement>('#wiki [aria-label="Copy link address"]')!.click() })
  expect(copy).toHaveBeenCalledExactlyOnceWith(url, expect.any(Function))
  const editor = (link(url).closest('[role="textbox"]') as HTMLElement & { editor: Editor }).editor
  await act(async () => { editor.commands.setTextSelection(10) })
  delayRead = true
  await act(async () => { editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { altKey: true, code: 'KeyP', key: 'p', bubbles: true, cancelable: true })) })
  expect(delayed).toBeDefined()
  await act(async () => { button('Turn off previews')!.click() })
  expect(finishDisable).toBeDefined()
  const callsBeforeFocus = calls.mock.calls.length
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(calls.mock.calls).toHaveLength(callsBeforeFocus)
  await act(async () => { finishDisable!() })
  await act(async () => { delayed!({ state: 'title', authorizationId: original.authorizationId, url, title: 'Late title' }) })
  expect(host.textContent).not.toContain('Authorized title')
  expect(host.textContent).not.toContain('Late title')
  expect(button('Preview title')).toBeUndefined()

  runtimeId = 'replacement-runtime'
  await act(async () => { await expect(managePersonalLinkPreview({ action: 'status' })).rejects.toThrow('Runtime changed') })
  await act(async () => { await expect(managePersonalLinkPreview({ action: 'status' })).resolves.toBeUndefined() })
  expect(resolveHost).toHaveBeenCalledTimes(2)
  expect(calls.mock.calls.filter(([, input]) => 'action' in input && input.action === 'disable')).toHaveLength(1)
})

it('checks the original status before offering to turn on previews after an unknown first read', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(api.connections, 'hostingTarget').mockResolvedValue({ hostId: 'local', runtimeId: 'fixture' })
  vi.spyOn(api.connections, 'call').mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue({ state: 'off' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<LarkDocumentTitleSettings active />))
  expect(host.textContent).toContain('State unconfirmed')
  expect(host.textContent).not.toContain('Turn on previews')
  await act(async () => host!.querySelector<HTMLButtonElement>('button')!.click())
  expect(host.textContent).toContain('Turn on previews')
  await act(async () => root!.render(<LarkDocumentTitleSettings active={false} />))
  vi.mocked(api.connections.call).mockRejectedValueOnce(new Error('Reentry failed'))
  await act(async () => root!.render(<LarkDocumentTitleSettings active />))
  expect(host.textContent).toContain('State unconfirmed')
  expect(host.textContent).not.toContain('Turn on previews')
})
