// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { UserContextResultMap } from '@agentmux/core'
import navigatorArt from '@agentmux/client-ui/brand/illustrations/concepts/human-navigator.webp'
import routeReader from '@agentmux/client-ui/brand/illustrations/concepts/human-route-reader.webp'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { AccountPicker } from '../src/renderer/src/components/settings/context/HumanConnectors'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const lark = { adapterId: 'feishu', accountId: 'ou_original' }
const slack = { adapterId: 'slack', accountId: 'T01:U02' }
const discovery: UserContextResultMap['context.connectors'] = { connectors: [
  { adapterId: 'slack', identity: 'agent', capabilities: ['publish', 'send'] },
  { adapterId: 'slack', identity: 'human', capabilities: ['account', 'discover', 'history', 'range', 'edits', 'automation'] },
  { adapterId: 'feishu', identity: 'human', capabilities: ['account', 'history', 'deletions', 'send', 'automation'] }
] }
async function click(text: string) {
  const button = [...dom.container.querySelectorAll('button')].find(node => node.textContent === text)
  if (!button) throw new Error('Missing ' + text)
  await act(async () => button.click())
}

it.each([['human-lark', lark], ['human-slack', slack]] as const)(
  'opens %s on this Host, verifies only on request and navigates to Sources without granting anything', async (section, account) => {
    const { adapterId } = account
    const call = vi.spyOn(api.userContext, 'call')
      .mockResolvedValueOnce(discovery)
      .mockResolvedValueOnce(account)
      .mockResolvedValueOnce({ sources: [], next: null })
    const bot = vi.spyOn(api.connections, 'call')
    await dom.render(<SettingsPanel initialSection={section} onClose={() => {}} />)
    const pane = dom.container.querySelector<HTMLElement>('[data-human-connector]')!
    expect(pane.dataset.humanConnector).toBe(adapterId)
    const accountArt = pane.querySelector('.context-scene [aria-hidden=true] img[alt=""]')
    expect(accountArt?.getAttribute('src')).toBe(navigatorArt)
    expect(pane.querySelector('input, textarea')).toBeNull()
    expect(pane.textContent).toContain(adapterId + '-user-token')
    expect(pane.textContent).toContain('AGENTMUX_' + adapterId.toUpperCase() + '_USER_TOKEN_FILE')
    expect(pane.textContent).toContain('without an extension')
    expect(pane.textContent).not.toContain('user-context.sqlite')
    expect(pane.textContent).toContain('600')
    expect(pane.textContent).toContain('account permissions')
    expect(pane.textContent).toContain(adapterId === 'slack' ? 'read-only' : 'Each message needs your approval')
    expect([...pane.querySelectorAll('li')].map(item => item.textContent)).toEqual(adapterId === 'slack'
      ? ['Account check', 'Browse conversations', 'History', 'Date range', 'Edits', 'Automation events']
      : ['Account check', 'History', 'Deletions', 'Send with approval', 'Automation events'])
    expect(call.mock.calls).toEqual([['context.connectors', {}]])
    await click('Check account')
    expect(pane.querySelector('[role=status]')?.textContent).toContain(account.accountId)
    expect(pane.querySelector('.human-token-setup')).toBeNull()
    await click('Open Sources')
    const sources = dom.container.querySelector('[data-settings-pane="context-sources"]:not([hidden])')!
    const sourcesArt = sources.querySelector('.context-scene [aria-hidden=true] img[alt=""]')
    expect(sourcesArt?.getAttribute('src')).toBe(routeReader)
    await click('Add source')
    expect(dom.container.querySelector<HTMLSelectElement>('select[aria-label="Human connector"]')?.value).toBe(adapterId)
    expect(dom.container.querySelector('[data-settings-pane="context-sources"]')?.textContent).not.toContain(account.accountId)
    expect(call.mock.calls).toEqual([['context.connectors', {}], ['context.account', { adapterId }], ['context.sources', {}]])
    expect(bot).not.toHaveBeenCalled()
  })

it.each([lark, slack])('guides the original $adapterId user through local setup, then retries on request', async account => {
  const adapterId = account.adapterId
  const call = vi.spyOn(api.userContext, 'call').mockRejectedValueOnce(Object.assign(new Error('No personal token file was found in the default folder.'), {
    code: adapterId.toUpperCase() + '_CONTEXT_CREDENTIAL_UNAVAILABLE', detail: adapterId + '-user-token'
  })).mockResolvedValueOnce(account)
  const open = vi.spyOn(api.userContext, 'openDefaultFolder').mockResolvedValue()
  const onVerified = vi.fn()
  await dom.render(<AccountPicker active initialAdapter={adapterId} onReset={vi.fn()} onVerified={onVerified} />)
  await click('Check account')
  const setup = dom.container.querySelector('.human-token-setup')!
  const alert = dom.container.querySelector('[role=alert]')!
  expect(alert.textContent).toContain('personal')
  expect(alert.textContent).toContain('default folder')
  expect(alert.textContent).not.toContain('AGENTMUX_')
  expect(setup.textContent).toContain(adapterId + '-user-token')
  expect(setup.textContent).toContain('600')
  expect(setup.querySelector('details')?.open).toBe(false)
  expect(setup.textContent).toContain('AGENTMUX_' + adapterId.toUpperCase() + '_USER_TOKEN_FILE')
  const guide = vi.spyOn(api.ui, 'openExternal').mockResolvedValue()
  expect(guide).not.toHaveBeenCalled()
  await dom.click('.human-token-setup summary')
  await click('Open official guide ↗')
  expect(new URL(guide.mock.calls[0]![0]).hostname).toBe(adapterId === 'feishu' ? 'open.feishu.cn' : 'docs.slack.dev')
  expect(open).not.toHaveBeenCalled()
  await click('Open default folder')
  expect(open).toHaveBeenCalledWith()
  expect(call).toHaveBeenCalledOnce()
  expect(onVerified).not.toHaveBeenCalled()
  await click('Check again')
  expect(onVerified).toHaveBeenCalledWith(adapterId, account.accountId)
  expect(dom.container.querySelector('.human-token-setup, [role=alert]')).toBeNull()
  expect(call.mock.calls).toEqual([['context.account', { adapterId }], ['context.account', { adapterId }]])
})

it('keeps verification available after discovery fails and retries only the local capability lookup', async () => {
  const call = vi.spyOn(api.userContext, 'call')
    .mockRejectedValueOnce(new Error('Local discovery unavailable'))
    .mockResolvedValueOnce(slack)
    .mockResolvedValueOnce({ connectors: [{ adapterId: 'slack', identity: 'agent', capabilities: ['send'] }] })
  await dom.render(<SettingsPanel initialSection="human-slack" onClose={() => {}} />)
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Local discovery unavailable')
  await click('Check account')
  await click('Retry')
  expect(dom.container.textContent).toContain(slack.accountId)
  expect(dom.container.textContent).toContain('No capabilities reported')
  expect(dom.container.textContent).not.toContain('Send with approval')
  expect(call.mock.calls).toEqual([['context.connectors', {}], ['context.account', { adapterId: 'slack' }], ['context.connectors', {}]])
})

it.each(['switch', 'hide'])('retires an outstanding account check on %s and keeps the new explicit check', async change => {
  const onReset = vi.fn(), onVerified = vi.fn()
  let reply!: (result: typeof lark) => void
  const held = new Promise<typeof lark>(resolve => { reply = resolve })
  const current = change === 'switch' ? slack : { ...lark, accountId: 'ou_current' }
  const call = vi.spyOn(api.userContext, 'call').mockReturnValueOnce(held).mockResolvedValueOnce(current)
    .mockRejectedValueOnce(new Error('Token unavailable'))
  const render = (active: boolean) => dom.render(<AccountPicker {...{ active, onReset, onVerified }} initialAdapter="unknown" />)
  await render(true)
  await click('Check account')
  if (change === 'switch') {
    const select = dom.container.querySelector<HTMLSelectElement>('select[aria-label="Human connector"]')!
    await act(async () => {
      select.value = 'slack'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onReset).toHaveBeenCalledTimes(2)
  } else {
    await render(false)
    await render(true)
  }
  expect(call).toHaveBeenCalledOnce()
  expect(call.mock.calls[0]).toEqual(['context.account', { adapterId: 'feishu' }])
  await click('Check account')
  await act(async () => reply(lark))
  expect(call.mock.calls[1]).toEqual(['context.account', { adapterId: current.adapterId }])
  expect(onVerified.mock.calls).toEqual([[current.adapterId, current.accountId]])
  expect(dom.container.textContent).toContain(current.accountId)
  onReset.mockClear()
  await click('Check again')
  expect(onReset).toHaveBeenCalledOnce()
  expect(onVerified).toHaveBeenCalledOnce()
  expect(dom.container.textContent).not.toContain(current.accountId)
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Token unavailable')
  expect(dom.container.querySelector('details')?.open).toBe(false)
  expect(dom.container.querySelector('summary')?.textContent).toBe('Review token setup')
  await dom.click('summary')
  const setup = dom.container.querySelector('.human-token-setup')!
  expect(setup.querySelector('p')?.textContent).toContain('If AGENTMUX_' + current.adapterId.toUpperCase() + '_USER_TOKEN_FILE is set, update that file.')
  expect(setup.textContent).toContain('Otherwise, use the default folder.')
})

it('keeps the override authoritative and never directs a custom file user to the ignored default', async () => {
  const detail = 'AGENTMUX_FEISHU_USER_TOKEN_FILE'
  vi.spyOn(api.userContext, 'call').mockRejectedValueOnce(Object.assign(new Error('The configured personal token file was not found.'), {
    code: 'FEISHU_CONTEXT_CREDENTIAL_UNAVAILABLE', detail
  }))
  await dom.render(<AccountPicker active onReset={vi.fn()} onVerified={vi.fn()} />)
  await click('Check account')
  expect(dom.container.textContent).toContain(detail)
  expect(dom.container.textContent).toContain('absolute path to a plain text file')
  expect(dom.container.textContent).toContain('default folder is ignored')
  expect(dom.container.textContent).not.toContain('Open default folder')
})

it('preserves a verified draft and names both connectors after an incoming request for the other platform', async () => {
  const props = { active: true, onReset: vi.fn(), onVerified: vi.fn() }
  const call = vi.spyOn(api.userContext, 'call').mockResolvedValueOnce(lark)
  await dom.render(<AccountPicker {...props} initialAdapter="feishu" />)
  await click('Check account')
  await dom.render(<AccountPicker {...props} initialAdapter="slack" />)
  expect(dom.container.textContent).toContain('Lark draft is still open. Select Slack')
  expect(dom.container.textContent).toContain(lark.accountId)
  expect(call).toHaveBeenCalledOnce()
})

it('explains a retained Slack draft when returning from the same Lark shortcut', async () => {
  const props = { initialAdapter: 'feishu', onReset: vi.fn(), onVerified: vi.fn() }
  const call = vi.spyOn(api.userContext, 'call').mockResolvedValueOnce(slack)
  await dom.render(<AccountPicker active {...props} />)
  const select = dom.container.querySelector('select')!
  await act(async () => {
    select.value = 'slack'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await click('Check account')
  expect(dom.container.textContent).not.toContain('draft is still open')
  await dom.render(<AccountPicker active={false} {...props} />)
  await dom.render(<AccountPicker active {...props} />)
  expect(dom.container.textContent).toContain('Slack draft is still open. Select Lark')
  expect(dom.container.textContent).toContain(slack.accountId)
  expect(call).toHaveBeenCalledOnce()
})
