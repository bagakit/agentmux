// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { UserContextResultMap } from '@agentmux/core'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { AccountPicker } from '../src/renderer/src/components/settings/context/HumanConnectors'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const lark = { adapterId: 'feishu', accountId: 'ou_original' }
const slack = { adapterId: 'slack', accountId: 'T01:U02' }
const discovery: UserContextResultMap['context.connectors'] = { connectors: [
  { adapterId: 'slack', identity: 'agent', capabilities: ['publish', 'send'] },
  { adapterId: 'slack', identity: 'human', capabilities: ['account', 'history', 'range', 'edits', 'automation'] },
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
    expect(pane.querySelector('input, textarea')).toBeNull()
    expect(pane.textContent).toContain(adapterId + '-user-token')
    expect(pane.textContent).toContain('AGENTMUX_' + adapterId.toUpperCase() + '_USER_TOKEN_FILE')
    expect(pane.textContent).toContain('user-context.sqlite')
    expect(pane.textContent).toContain('600')
    expect(pane.textContent).toContain('account permissions')
    expect(pane.textContent).toContain(adapterId === 'slack' ? 'read-only' : 'Each message needs your approval')
    expect([...pane.querySelectorAll('li')].map(item => item.textContent)).toEqual(adapterId === 'slack'
      ? ['Account check', 'History', 'Date range', 'Edits', 'Automation events']
      : ['Account check', 'History', 'Deletions', 'Send with approval', 'Automation events'])
    expect(call.mock.calls).toEqual([['context.connectors', {}]])
    await click('Check account')
    expect(pane.querySelector('[role=status]')?.textContent).toContain(account.accountId)
    await click('Open Sources')
    expect(dom.container.querySelector('[data-settings-pane="context-sources"]:not([hidden])')).not.toBeNull()
    await click('Add source')
    expect(dom.container.querySelector<HTMLSelectElement>('select[aria-label="Human connector"]')?.value).toBe(adapterId)
    expect(dom.container.querySelector('[data-settings-pane="context-sources"]')?.textContent).not.toContain(account.accountId)
    expect(call.mock.calls).toEqual([['context.connectors', {}], ['context.account', { adapterId }], ['context.sources', {}]])
    expect(bot).not.toHaveBeenCalled()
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
})
