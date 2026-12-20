import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectionOfferUrl } from '@agentmux/relay/offer'
import { generateKeyPair, exportPublicKey } from '@agentmux/relay/e2ee'
import { MobileConnectionRoot } from '../src/connection/MobileConnectionRoot'
import { gatewayLink } from '../src/connection/MobileGatewayAccess'
import { createBrowserPlatform } from '../src/platform/browser'
import { emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { button, click, deferred, fixture, mount, mounted, waitForElement } from './conversation-fixture'

const ports = vi.hoisted(() => ({ connect: vi.fn(), existing: vi.fn(), create: vi.fn() }))
vi.mock('@agentmux/core/relay-hosted', async original => ({ ...await original<object>(), connectRelayHostedClient: ports.connect }))
vi.mock('../src/connection/relay-identity', () => ({ deviceRelayIdentity: ports.create, existingDeviceRelayIdentity: ports.existing }))
const pair = generateKeyPair()
const offer = { v: 2 as const, serverId: 'original-device', daemonPublicKeyB64: exportPublicKey(generateKeyPair().publicKey),
  relay: { endpoint: 'relay.example.test:8444', useTls: true }, originPeerId: 'b'.repeat(64) }
const url = connectionOfferUrl('https://relay.example.test:8444/', offer)
const saved = 'agentmux.connection-offer.v2'
const copyText = vi.fn(async (_text: string) => true)
const dom = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM
const originalUrl = location.href

beforeEach(async () => {
  dom.setURL('https://mobile.example.test/')
  localStorage.clear()
  await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
  ports.connect.mockReset(); ports.create.mockReset().mockResolvedValue(pair)
  ports.existing.mockReset().mockResolvedValue(pair); copyText.mockClear()
})
afterEach(async () => {
  for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
  dom.setURL(originalUrl)
})
async function pasteLink(input: HTMLInputElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function open() {
  const view = await mount(<MobileConnectionRoot platform={{ ...createBrowserPlatform(), copyText }} native={false} />)
  const input = await waitForElement<HTMLInputElement>(view.element, '.mobile-gateway input')
  return { ...view, input, paste: (text: string) => pasteLink(input, text), submit: async () => act(async () => input.form!.requestSubmit()) }
}
it('explains where to find the link only while the manual entry has no target', async () => {
  const view = await open()
  const description = () => document.getElementById(view.input.getAttribute('aria-describedby') ?? '')?.textContent
  expect(description()).toContain('二维码')
  expect(description()).toMatch(/Mac.*Mesh.*#/)
  expect(button(view.element, '连接 Mac').disabled).toBe(true)
  await view.paste('https://relay.example.test/')
  expect(view.element.querySelector('.mobile-gateway [role=alert]')?.textContent).toContain('#')
  expect(view.element.textContent).not.toContain('二维码')
  await view.paste('')
  expect(description()).toContain('二维码')
  await view.paste(url)
  expect(view.element.textContent).not.toContain('二维码')
  expect(button(view.element, '连接 Mac').disabled).toBe(false)
  expect(ports.connect).not.toHaveBeenCalled()
})
it('does not ask to rescan when a link was received for a different Mac', async () => {
  await getDeviceWorkface().confirmHost({ origin: location.origin, hostId: 'another-host' })
  const view = await mount(<MobileConnectionRoot offer={offer} platform={createBrowserPlatform()} native={false} />)
  await waitForElement(view.element, '.mobile-gateway input')
  expect(view.element.textContent).toContain('链接属于另一台 Mac')
  expect(view.element.textContent).not.toContain('二维码')
  expect(ports.connect).not.toHaveBeenCalled()
})
it('transfers the exact scoped Mesh offer from another origin to Hosted only after explicit submit and persists after admission', async () => {
  const f = fixture()
  const view = await open()
  await view.paste(url)
  expect(view.element.textContent).toContain(offer.relay.endpoint)
  expect(ports.connect).not.toHaveBeenCalled()
  ports.connect.mockImplementation(async () => {
    expect(localStorage.getItem(saved)).toBeNull()
    return Object.assign(f.client, { dispose: vi.fn(async () => {}) })
  })
  await view.submit()
  expect(ports.connect).toHaveBeenCalledTimes(1)
  expect(ports.connect.mock.calls[0]![0]).toMatchObject({ offer, keyPair: pair, sessions: 'summary', waitForReady: false })
  expect(JSON.parse(localStorage.getItem(saved)!)).toEqual(offer)
  expect(view.element.querySelector('.mobile-connect-page')).toBeNull()
  expect(f.submit).not.toHaveBeenCalled()
})
it('declined entry keeps the old address and can copy only this device’s public key and retry the same offer', async () => {
  const old = { ...offer, relay: { endpoint: 'previous.example.test', useTls: true } }
  const view = await open()
  localStorage.setItem(saved, JSON.stringify(old))
  ports.connect.mockRejectedValue(Object.assign(Error('denied'), { code: 'CONTROL_PERMISSION_DENIED' }))
  await view.paste(url); await view.submit()
  expect(view.element.textContent).toContain('原 Mac 未允许本次访问')
  expect(JSON.parse(localStorage.getItem(saved)!)).toEqual(old)
  const actions = view.element.querySelector('.mobile-connect-panel')!
  expect(actions.querySelector('button')?.textContent).toBe('复制访问公钥')
  expect(actions.textContent).not.toContain('二维码')
  expect(actions.textContent).toContain('这台手机的公钥')
  expect(actions.querySelector('details')?.open).toBe(false)
  expect(actions.querySelector('details input')).not.toBeNull()
  await click(button(view.element, '复制访问公钥'))
  await act(async () => { await vi.dynamicImportSettled() })
  expect(copyText.mock.calls[0]?.[0]).toEqual(exportPublicKey(pair.publicKey))
  expect(ports.connect).toHaveBeenCalledTimes(1)
  await click(button(view.element, '授权后重新连接'))
  expect(ports.connect).toHaveBeenCalledTimes(2)
  expect(ports.connect.mock.calls[1]![0].offer).toEqual(offer)
})
it('keeps an opened link usable without clipboard access and lets the user explicitly change it', async () => {
  ports.connect.mockRejectedValue(Object.assign(Error('denied'), { code: 'CONTROL_PERMISSION_DENIED' }))
  copyText.mockResolvedValueOnce(false)
  const view = await mount(<MobileConnectionRoot offer={offer} platform={{ ...createBrowserPlatform(), copyText }} native={false} />)
  await waitForElement(view.element, '.mobile-gateway summary')
  await click(button(view.element, '复制访问公钥'))
  const key = await waitForElement(view.element, '.mobile-gateway code')
  expect(key.textContent).toBe(exportPublicKey(pair.publicKey))
  expect(view.element.textContent).toContain('长按')
  expect(ports.connect).toHaveBeenCalledOnce()
  await click(view.element.querySelector('.mobile-gateway summary')!)
  const input = view.element.querySelector<HTMLInputElement>('.mobile-gateway input')!
  const other = { ...offer, relay: { endpoint: 'other.example.test', useTls: true } }
  await pasteLink(input, connectionOfferUrl('https://other.example.test/', other))
  expect(ports.connect).toHaveBeenCalledOnce()
  const retry = deferred<never>()
  ports.connect.mockReturnValueOnce(retry.promise)
  await click(button(view.element, '授权后重新连接'))
  expect(ports.connect.mock.calls[1]?.[0]).toMatchObject({ offer, keyPair: pair })
  expect(view.element.textContent).not.toContain(other.relay.endpoint)
  await act(async () => retry.reject(Object.assign(Error('denied'), { code: 'CONTROL_PERMISSION_DENIED' })))
  await click(view.element.querySelector('.mobile-gateway summary')!)
  const draft = view.element.querySelector<HTMLInputElement>('.mobile-gateway input')!
  expect(draft.value).toBe(input.value)
  await click(button(view.element, '连接 Mac'))
  expect(ports.connect.mock.calls[2]?.[0]).toMatchObject({ offer: other, keyPair: pair })
  expect(localStorage.getItem(saved)).toBeNull()
})
it('does not substitute a new key after losing the stored device identity', async () => {
  await getDeviceWorkface().confirmHost({ hostId: offer.serverId, origin: location.origin })
  ports.existing.mockResolvedValue(null)
  const view = await open()
  await click(button(view.element, '复制访问公钥'))
  await act(async () => { await vi.dynamicImportSettled() })
  await view.paste(url); await view.submit()
  expect(copyText).not.toHaveBeenCalled()
  expect(ports.create).not.toHaveBeenCalled()
  expect(ports.connect).not.toHaveBeenCalled()
})
it('refuses a different Host, a bare address, an invalid fragment or a cleartext link without dispatch', async () => {
  await getDeviceWorkface().confirmHost({ hostId: 'another-host', origin: location.origin })
  const view = await open()
  for (const bad of ['https://example.test/', 'https://example.test/#Bbroken', url.replace('https:', 'http:'), url.replace('https://', 'https://user@')]) {
    expect(gatewayLink(bad)).toBeNull()
    await view.paste(bad)
    expect(button(view.element, '连接 Mac').disabled).toBe(true)
  }
  await view.paste(url); await view.submit()
  expect(ports.connect).not.toHaveBeenCalled()
  expect(localStorage.getItem(saved)).toBeNull()
})

it('halts automatic retries after a runtime mismatch until the user explicitly rechecks', async () => {
  const view = await open()
  ports.connect.mockRejectedValue(Object.assign(Error('wrong runtime'), { code: 'RUNTIME_OWNER_MISMATCH' }))
  await view.paste(url); await view.submit()
  expect(view.element.textContent).toContain('与原 Mac 不符')
  expect(view.element.querySelector('.mobile-gateway details')).toBeNull()
  await act(async () => { window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')) })
  expect(ports.connect).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem(saved)).toBeNull()
  await click(button(view.element, '重新检查连接'))
  expect(ports.connect).toHaveBeenCalledTimes(2)
})
