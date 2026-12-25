// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { UserContextResultMap } from '@agentmux/core'
import navigatorArt from '@agentmux/client-ui/brand/illustrations/concepts/human-navigator.webp'
import sourceMap from '@agentmux/client-ui/brand/illustrations/concepts/human-source-map.avif'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { AccountPicker } from '../src/renderer/src/components/settings/context/HumanConnectors'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const lark = { adapterId: 'feishu', accountId: 'ou_original' }
const slack = { adapterId: 'slack', accountId: 'T01:U02' }
const discovery: UserContextResultMap['context.connectors'] = { connectors: [
  { adapterId: 'slack', identity: 'agent', capabilities: ['publish', 'send'] },
  { adapterId: 'slack', identity: 'human', capabilities: ['account', 'discover', 'history', 'range', 'edits', 'automation', 'message-reactions'] },
  { adapterId: 'feishu', identity: 'human', capabilities: ['account', 'history', 'topic-history', 'deletions', 'send', 'automation'] }
] }
async function click(text: string) {
  const button = [...dom.container.querySelectorAll('button')].find(node => node.textContent === text)
  if (!button) throw new Error('Missing ' + text)
  await act(async () => button.click())
}

const inventory = (adapterId: string, extra: Partial<UserContextResultMap['context.accounts']> = {}) =>
  ({ adapterId, accountIds: [], custom: false, hasDefault: true, ...extra })
function setup(items: Record<string, Partial<UserContextResultMap['context.accounts']>> = {}) {
  const verify = vi.fn(async ({ adapterId }: { adapterId: string }) => adapterId === 'feishu' ? lark : slack)
  const connectors = vi.fn(async () => discovery)
  const call = vi.spyOn(api.userContext, 'call').mockImplementation(async (method, input) => {
    if (method === 'context.account' && 'adapterId' in input) return verify(input as { adapterId: string })
    if (method === 'context.accounts' && 'adapterId' in input) return inventory(input.adapterId, items[input.adapterId])
    if (method === 'context.connectors') return connectors()
    if (method === 'context.sources') return { sources: [], next: null }
    throw new Error('Unexpected operation ' + method)
  })
  return { call, verify, connectors }
}
const secret = () => dom.container.querySelector<HTMLInputElement>('input[type=password]')

it.each([['human-lark', lark], ['human-slack', slack]] as const)(
  'opens %s on this Host, verifies only on request and navigates to Sources without granting anything', async (section, account) => {
    const { adapterId } = account
    const { call, verify } = setup()
    const bot = vi.spyOn(api.connections, 'call')
    await dom.render(<SettingsPanel initialSection={section} onClose={() => {}} />)
    const pane = dom.container.querySelector<HTMLElement>('[data-human-connector]')!
    expect(pane.dataset.humanConnector).toBe(adapterId)
    expect(pane.querySelector('.context-scene [aria-hidden=true] img[alt=""]')?.getAttribute('src')).toBe(navigatorArt)
    expect(secret()?.autocomplete).toBe('off')
    expect(pane.textContent).toContain(adapterId + '-user-token')
    expect(pane.textContent).toContain('AGENTMUX_' + adapterId.toUpperCase() + '_USER_TOKEN_FILE')
    expect(pane.textContent).toContain('without an extension')
    expect(pane.textContent).not.toContain('user-context.sqlite')
    expect(pane.textContent).toContain('600')
    expect(pane.textContent).toContain('account permissions')
    expect(pane.textContent).toContain(adapterId === 'slack' ? 'read-only' : 'Each message needs your approval')
    expect([...pane.querySelectorAll('li')].map(item => item.textContent)).toEqual(adapterId === 'slack'
      ? ['Account check', 'Browse conversations', 'History', 'Date range', 'Detect edits', 'Automation events', 'Read message reactions']
      : ['Account check', 'History', 'Topic history', 'Detect deletions', 'Send with approval', 'Automation events'])
    expect(verify).not.toHaveBeenCalled()
    await click('Check token file')
    expect(pane.querySelector('[role=status]')?.textContent).toContain(account.accountId)
    expect(pane.querySelector('.human-token-setup')).toBeNull()
    await click('Open Sources')
    const sources = dom.container.querySelector('[data-settings-pane="context-sources"]:not([hidden])')!
    expect(sources.querySelector('[role="group"][aria-label="Source guide"] img[alt=""]')?.getAttribute('src')).toBe(sourceMap)
    await click('Add source')
    expect(sources.querySelector('[data-account-editor]')?.getAttribute('data-account-editor')).toBe(adapterId)
    expect(sources.textContent).toContain(account.accountId)
    expect(verify.mock.calls).toEqual([[{ adapterId }]])
    expect(call.mock.calls.map(([method]) => method).sort()).toEqual(['context.account', 'context.accounts', 'context.accounts', 'context.connectors', 'context.sources'])
    verify.mockResolvedValueOnce({ ...account, accountId: 'different-user' })
    await click('Check account')
    expect(sources.textContent).toContain('different account')
    expect(sources.querySelector('.context-policy')).toBeNull()
    expect(verify.mock.calls.at(-1)).toEqual([{ adapterId }])
    await click('Check again')
    // This fixture enables the directory only for Slack. Both can still use an exact chat ID.
    expect(sources.textContent?.includes('Browse conversations')).toBe(adapterId === 'slack')
    expect(sources.textContent).toContain('Enter ID')
    expect(sources.querySelector('.context-policy [data-option=full][aria-checked=true]')).not.toBeNull()
    expect(sources.querySelector<HTMLButtonElement>('.source-setup__actions .primary-button')?.disabled).toBe(true)
    expect(bot).not.toHaveBeenCalled()
  })

it.each([lark, slack])('guides the original $adapterId user through file setup, then retries on request', async account => {
  const adapterId = account.adapterId
  const { verify } = setup()
  verify.mockRejectedValueOnce(Object.assign(new Error('No personal token file was found in the default folder.'), {
    code: adapterId.toUpperCase() + '_CONTEXT_CREDENTIAL_UNAVAILABLE', detail: adapterId + '-user-token'
  }))
  const open = vi.spyOn(api.userContext, 'openDefaultFolder').mockResolvedValue()
  const guide = vi.spyOn(api.ui, 'openExternal').mockResolvedValue()
  const onVerified = vi.fn()
  await dom.render(<AccountPicker active initialAdapter={adapterId} onReset={vi.fn()} onVerified={onVerified} />)
  await click('Check token file')
  const file = dom.container.querySelector('.human-token-setup')!
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('default folder')
  expect(file.textContent).toContain(adapterId + '-user-token')
  expect(file.textContent).toContain('600')
  expect(file.closest('details')?.open).toBe(false)
  expect(dom.container.textContent).not.toContain('Verified user')
  expect(secret()?.value).toBe('')
  await dom.click('.human-token-note summary')
  await click('Open official guide ↗')
  expect(new URL(guide.mock.calls[0]![0]).hostname).toBe(adapterId === 'feishu' ? 'open.feishu.cn' : 'docs.slack.dev')
  expect(open).not.toHaveBeenCalled()
  await dom.click('[data-account-editor] > details summary')
  await click('Open default folder')
  expect(open).toHaveBeenCalledWith()
  expect(onVerified).not.toHaveBeenCalled()
  await click('Check token file')
  expect(onVerified).toHaveBeenCalledWith(adapterId, account.accountId, true)
  expect(dom.container.querySelector('.human-token-setup, [role=alert]')).toBeNull()
  expect(verify.mock.calls).toEqual([[{ adapterId }], [{ adapterId }]])
})

it('groups identical directory failures without hiding adapter identity or healthy profiles', async () => {
  const { call, verify } = setup()
  call.mockResolvedValueOnce(inventory('feishu-cli', { accountIds: ['local-profile'] }))
    .mockRejectedValueOnce(new Error('Directory unavailable'))
    .mockRejectedValueOnce(new Error('Directory unavailable'))
  await dom.render(<SettingsPanel initialSection="human-connectors" onClose={() => {}} />)
  const notices = dom.container.querySelectorAll('[role=alert]')
  expect(notices).toHaveLength(1)
  expect(notices[0]?.textContent).toContain('Lark OpenAPI')
  expect(notices[0]?.textContent).toContain('Slack OpenAPI')
  expect(notices[0]?.textContent?.match(/Directory unavailable/g)).toHaveLength(1)
  expect(dom.container.querySelector('[data-connector-instance="feishu-cli:local-profile"]')).not.toBeNull()
  expect(dom.container.querySelectorAll('[data-connector-type]')).toHaveLength(3)
  call.mockResolvedValueOnce(inventory('feishu-cli'))
    .mockRejectedValueOnce(new Error('Lark lookup failed'))
    .mockRejectedValueOnce(new Error('Slack lookup failed'))
  await click('Refresh accounts')
  expect([...dom.container.querySelectorAll('[role=alert]')].map(alert => alert.textContent))
    .toEqual([expect.stringContaining('Lark lookup failed'), expect.stringContaining('Slack lookup failed')])
  expect(verify).not.toHaveBeenCalled()
})

it('shows automatic personal checks and dated sharing as independent from live automation', async () => {
  const { connectors } = setup()
  connectors.mockResolvedValueOnce({ connectors: [
    { adapterId: 'slack', identity: 'human', capabilities: ['history', 'on-demand', 'scheduled-history'] }
  ] })
  await dom.render(<SettingsPanel initialSection="human-slack" onClose={() => {}} />)
  expect([...dom.container.querySelectorAll('.human-capabilities li')].map(node => node.textContent))
    .toEqual(['History', 'Share saved history by date only', 'Automatic personal checks'])
})

it('pairs identical account and capability errors with independent retries', async () => {
  const { call, verify } = setup()
  const unavailable = new Error('Service unavailable')
  call.mockRejectedValueOnce(unavailable).mockRejectedValueOnce(unavailable)
  await dom.render(<SettingsPanel initialSection="human-slack" onClose={() => {}} />)
  const notices = () => [...dom.container.querySelectorAll('[data-human-connector] [role=alert]')]
  expect(notices().map(node => node.querySelector('button')?.textContent)).toEqual(['Refresh accounts', 'Retry capabilities'])
  expect(notices().every(node => node.textContent?.includes('Service unavailable'))).toBe(true)
  await click('Retry capabilities')
  expect(call.mock.calls.slice(2)).toEqual([['context.connectors', { acceptCapabilities: ['message-reactions', 'scheduled-history', 'all-history'] }]])
  expect(notices()).toHaveLength(1)
  expect(notices()[0]?.textContent).toContain('Refresh accounts')
  await click('Refresh accounts')
  expect(call.mock.calls.slice(3)).toEqual([['context.accounts', { adapterId: 'slack' }]])
  expect(notices()).toHaveLength(0)
  expect(verify).not.toHaveBeenCalled()
})

it('keeps verification available after discovery fails and retries only the local capability lookup', async () => {
  const { verify, connectors } = setup()
  connectors.mockRejectedValueOnce(new Error('Local discovery unavailable'))
    .mockResolvedValueOnce({ connectors: [{ adapterId: 'slack', identity: 'agent', capabilities: ['send'] }] })
  await dom.render(<SettingsPanel initialSection="human-slack" onClose={() => {}} />)
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Local discovery unavailable')
  await click('Check token file')
  await click('Retry capabilities')
  expect(dom.container.textContent).toContain(slack.accountId)
  expect(dom.container.textContent).toContain('No capabilities reported')
  expect(dom.container.textContent).not.toContain('Send with approval')
  expect(verify).toHaveBeenCalledOnce()
  expect(connectors).toHaveBeenCalledTimes(2)
})

it.each(['switch', 'hide'])('retires an outstanding account check on %s and keeps the new explicit check', async change => {
  const { verify } = setup()
  const onReset = vi.fn(), onVerified = vi.fn()
  let finishFirst!: (value: typeof lark) => void
  const held = new Promise<typeof lark>(resolve => { finishFirst = resolve })
  const current = change === 'switch' ? slack : { ...lark, accountId: 'ou_current' }
  verify.mockReturnValueOnce(held).mockResolvedValueOnce(current).mockRejectedValueOnce(new Error('Token unavailable'))
  const render = (active: boolean) => dom.render(<AccountPicker {...{ active, onReset, onVerified }} />)
  await render(true)
  await dom.click('[data-connector-instance="feishu:file"]')
  await click('Check account')
  if (change === 'switch') {
    await click('Change account')
    await dom.click('[data-connector-instance="slack:file"]')
    expect(onReset).toHaveBeenCalledTimes(2)
  } else {
    await render(false)
    await render(true)
  }
  expect(verify.mock.calls).toEqual([[{ adapterId: 'feishu' }]])
  await click('Check account')
  await act(async () => finishFirst(lark))
  expect(verify.mock.calls[1]).toEqual([{ adapterId: current.adapterId }])
  expect(onVerified.mock.calls).toEqual([[current.adapterId, current.accountId, true]])
  onReset.mockClear()
  await click('Check again')
  expect(onReset).toHaveBeenCalledOnce()
  expect(onVerified).toHaveBeenCalledOnce()
  expect(dom.container.textContent).not.toContain(current.accountId)
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Token unavailable')
  expect(dom.container.querySelector('details')?.open).toBe(false)
  expect(dom.container.textContent).toContain('Connect with a token')
})

it('keeps the override authoritative and never directs a custom file user to the ignored default', async () => {
  const detail = 'AGENTMUX_FEISHU_USER_TOKEN_FILE'
  const { verify } = setup({ feishu: { custom: true, hasDefault: false } })
  verify.mockRejectedValueOnce(Object.assign(new Error('The configured personal token file was not found.'), {
    code: 'FEISHU_CONTEXT_CREDENTIAL_UNAVAILABLE', detail
  }))
  await dom.render(<AccountPicker active initialAdapter="feishu" onReset={vi.fn()} onVerified={vi.fn()} />)
  await click('Check account')
  expect(dom.container.textContent).toContain(detail)
  expect(dom.container.textContent).not.toContain('Open default folder')
  expect(secret()).toBeNull()
  expect(dom.container.textContent).toContain('Check again')
})

it('explains a retained Slack draft when returning from the same Lark shortcut', async () => {
  const props = { initialAdapter: 'feishu', onReset: vi.fn(), onVerified: vi.fn() }
  const { verify } = setup()
  await dom.render(<AccountPicker active {...props} />)
  await click('Change account')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  expect(dom.container.textContent).not.toContain('draft is still open')
  await dom.render(<AccountPicker active={false} {...props} />)
  await dom.render(<AccountPicker active {...props} />)
  expect(dom.container.textContent).toContain('Slack OpenAPI draft is still open. Choose Change account to switch to Lark OpenAPI')
  expect(dom.container.textContent).toContain(slack.accountId)
  expect(verify).toHaveBeenCalledOnce()
})

it('selects a precise managed account and renews its token in place without exposing the old token', async () => {
  const { verify } = setup({ feishu: { accountIds: ['ou_other', lark.accountId] } })
  const save = vi.spyOn(api.userContext, 'configureAccount').mockResolvedValue(lark)
  await dom.render(<SettingsPanel initialSection="human-connectors" onClose={() => {}} />)
  expect(verify).not.toHaveBeenCalled()
  expect(dom.container.querySelectorAll('[data-connector-instance]')).toHaveLength(4)
  await dom.click('[data-connector-instance="feishu:ou_original"]')
  await click('Check account')
  expect(verify).toHaveBeenCalledWith(lark)
  await dom.click('.settings-content__back[data-connector-identity=human]')
  await dom.click('[data-connector-instance="feishu:ou_original"]')
  await click('Update token')
  expect(secret()?.value).toBe('')
  secret()!.value = 'fixture-only'
  await click('Verify and update')
  expect(save).toHaveBeenCalledWith({ ...lark, token: 'fixture-only' })
  expect(secret()).toBeNull()
  await click('Open Sources')
  await click('Add source')
  const sources = dom.container.querySelector('[data-settings-pane=context-sources]')!
  expect(sources.textContent).toContain(lark.accountId)
  expect(sources.querySelector('input[type=password]')).toBeNull()
  expect(verify).toHaveBeenCalledOnce()
})

it('distinguishes both Lark transports by label and badge, without routing CLI credentials to OpenAPI', async () => {
  const first = 'feishu:work:cli_first:ou_owner', second = 'lark:home:cli_other:ou_other'
  const profile = { adapterId: 'feishu-cli', accountId: second }
  const { verify, call } = setup({ 'feishu-cli': { accountIds: [first,second], hasDefault: false } })
  const write = vi.spyOn(api.userContext, 'configureAccount')
  verify.mockRejectedValueOnce(new Error('Profile changed')).mockResolvedValueOnce(profile)
  await dom.render(<SettingsPanel initialSection="human-connectors" onClose={() => {}} />)
  for (const [id, badge, label] of [['human-lark-cli','CLI','Lark CLI'], ['human-lark','API','Lark OpenAPI']]) {
    const card = dom.container.querySelector('[data-connector-type="' + id + '"]')!
    expect(card.querySelector('[data-mode]')?.textContent).toBe(badge)
    expect(card.querySelector('strong')?.textContent).toBe(label)
  }
  expect(verify).not.toHaveBeenCalled()
  await dom.click('[data-connector-type="human-lark-cli"]')
  expect(secret()).toBeNull()
  expect(dom.container.querySelector('.human-token-setup')).toBeNull()
  const checks = [...dom.container.querySelectorAll('.human-scope-check')].map(node => node.textContent)
  expect(checks).toEqual([
    'lark-cli auth check --profile NAME --scope "im:chat:read im:message.group_msg:get_as_user im:message.p2p_msg:get_as_user"',
    'lark-cli auth check --profile NAME --scope "contact:user:search"'
  ])
  expect(dom.container.textContent).toContain('auth login')
  await click('Check account')
  expect(verify).not.toHaveBeenCalled()
  const field = dom.container.querySelector<HTMLSelectElement>('[data-account-editor] select')!
  await act(async () => { field.value = second; field.dispatchEvent(new Event('change', { bubbles:true })) })
  await click('Check account')
  expect(dom.container.textContent).toContain('Profile changed')
  await click('Check again')
  expect(verify.mock.calls).toEqual([[profile],[profile]])
  await click('Open Sources')
  await click('Add source')
  await click('Check account')
  expect(call.mock.calls.filter(([method]) => method === 'context.account').map(([,input]) => input)).toEqual([profile,profile,profile])
  expect(write).not.toHaveBeenCalled()
})

it('recovers from an unavailable CLI in place, with no automatic verification or file fallback', async () => {
  const { call, verify } = setup({ 'feishu-cli': { hasDefault: false } })
  call.mockRejectedValueOnce(new Error('Install lark-cli on this Host'))
  await dom.render(<SettingsPanel initialSection="human-lark-cli" onClose={() => {}} />)
  expect(dom.container.textContent).toContain('Install lark-cli')
  await click('Refresh profiles')
  expect(dom.container.textContent).toContain('No user profiles found')
  expect(secret()).toBeNull()
  expect(verify).not.toHaveBeenCalled()
})

it('keeps the original CLI draft and identifies a different requested profile on the same connector', async () => {
  const props = { initialAdapter: 'feishu-cli', onReset: vi.fn(), onVerified: vi.fn() }
  const first = 'feishu:work:cli_demo:ou_person'
  const second = 'lark:home:cli_other:ou_other'
  const { verify } = setup({ 'feishu-cli': { accountIds: [first,second], hasDefault: false } })
  verify.mockResolvedValueOnce({adapterId:props.initialAdapter,accountId:first})
    .mockResolvedValueOnce({adapterId:props.initialAdapter,accountId:second})
  await dom.render(<AccountPicker active {...props} initialAccountId={first} />)
  await click('Check account')
  await dom.render(<AccountPicker active {...props} initialAccountId={second} />)
  expect(dom.container.querySelector('[role=status]')?.textContent).toContain('draft is still open')
  expect(dom.container.querySelector('[role=status]')?.textContent).toContain(second)
  expect(dom.container.querySelector('[data-account-editor] code')?.textContent).toBe(first)
  expect(verify).toHaveBeenCalledOnce()
  await click('Change account')
  await dom.click('[data-connector-instance="feishu-cli:' + second + '"]')
  await click('Check account')
  expect(verify.mock.calls).toEqual([[{adapterId:props.initialAdapter,accountId:first}],[{adapterId:props.initialAdapter,accountId:second}]])
})

it('reports a CLI-only read failure near the empty API account list', async () => {
  const { call } = setup()
  call.mockRejectedValueOnce(new Error('CLI setup unknown'))
    .mockResolvedValueOnce(inventory('feishu', { hasDefault: false }))
    .mockResolvedValueOnce(inventory('slack', { hasDefault: false }))
  await dom.render(<SettingsPanel initialSection="human-connectors" onClose={() => {}} />)
  expect(dom.container.querySelector('.context-account-picker [role=status]')?.textContent).toContain('CLI profiles could not be confirmed')
  expect(dom.container.querySelectorAll('[data-connector-type]')).toHaveLength(3)
})

it('adopts an incoming verified file route in an empty source picker without auto-verifying or replacing an edit', async () => {
  const { verify } = setup()
  const show = (section: 'context-sources' | 'human-lark') =>
    dom.render(<SettingsPanel onClose={() => {}} initialSection={section} navigationRequest={{ section }} />)
  await show('context-sources')
  await click('Add source')
  expect(dom.container.querySelector('.source-setup [data-connector-instance="slack:file"]')).not.toBeNull()
  await show('human-lark')
  await click('Check token file')
  await click('Open Sources')
  const setupPane = () => dom.container.querySelector('.source-setup')!
  expect(setupPane().querySelector('[data-account-editor="feishu"]')).not.toBeNull()
  expect(setupPane().textContent).toContain(lark.accountId)
  expect(verify).toHaveBeenCalledTimes(1)
  verify.mockResolvedValueOnce({ ...lark, accountId: 'changed-file-owner' })
  await click('Check account')
  expect(setupPane().textContent).toContain('different account')
  expect(setupPane().querySelector('.source-policy')).toBeNull()
  await click('Change account')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  await dom.click('.source-setup [data-option=full]')
  await show('human-lark')
  await click('Check token file')
  await click('Open Sources')
  expect(setupPane().textContent).toContain('draft is still open')
  expect(setupPane().textContent).toContain(slack.accountId)
  expect(setupPane().querySelector('[data-option=full]')?.getAttribute('aria-checked')).toBe('true')
})

it('opens the requested managed profile in a returning empty picker and checks only on demand', async () => {
  const accountId = 'feishu:work:cli_demo:ou_person'
  const adapterId = 'feishu-cli'
  const { verify } = setup({ [adapterId]: { accountIds: [accountId], hasDefault: false } })
  const props = { onReset: vi.fn(), onVerified: vi.fn() }
  await dom.render(<AccountPicker active {...props} />)
  await dom.render(<AccountPicker active={false} {...props} />)
  await dom.render(<AccountPicker active {...props} initialAdapter={adapterId} initialAccountId={accountId} />)
  expect(dom.container.querySelector('[data-account-editor]')?.textContent).toContain(accountId)
  expect(verify).not.toHaveBeenCalled()
  verify.mockResolvedValueOnce({ adapterId, accountId })
  await click('Check account')
  expect(verify.mock.calls).toEqual([[{ adapterId, accountId }]])
  expect(props.onVerified).toHaveBeenCalledWith(adapterId, accountId, false)
})

it.each(['feishu', 'slack'])('offers a manual %s check after an empty refusal and keeps the custom override read-only', async adapterId => {
  const { call, verify } = setup()
  call.mockRejectedValueOnce(new Error('')).mockResolvedValueOnce(inventory(adapterId, { custom: true, hasDefault: false }))
  await dom.render(<AccountPicker active initialAdapter={adapterId} onReset={vi.fn()} onVerified={vi.fn()} />)
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Could not load saved accounts')
  expect(dom.container.textContent).toContain('Check account')
  await click('Connect with a token')
  expect(secret()).not.toBeNull()
  await click('Refresh accounts')
  expect(dom.container.textContent).toContain('AGENTMUX_' + adapterId.toUpperCase() + '_USER_TOKEN_FILE')
  expect(dom.container.textContent).not.toContain('Open default folder')
  expect(secret()).toBeNull()
  expect(verify).not.toHaveBeenCalled()
})

it('allows a fresh profile read without waiting for the old one and pins the checked CLI account', async () => {
  const accountId = 'feishu:work:cli_demo:ou_person', adapterId = 'feishu-cli'
  const { call, verify } = setup({ [adapterId]: { accountIds: [accountId], hasDefault: false } })
  let late!: (value: ReturnType<typeof inventory>) => void
  call.mockReturnValueOnce(new Promise(resolve => { late = resolve }))
  const onVerified = vi.fn()
  await dom.render(<AccountPicker active initialAdapter={adapterId} onReset={vi.fn()} onVerified={onVerified} />)
  expect(dom.container.textContent).toContain('Lark CLI')
  expect(dom.container.textContent).not.toContain('No user profiles found')
  expect(dom.container.querySelector('select')).toBeNull()
  await click('Refresh profiles')
  expect(verify).not.toHaveBeenCalled()
  await act(async () => late(inventory(adapterId, { accountIds: ['old-profile'] })))
  expect(dom.container.querySelector<HTMLSelectElement>('select')?.value).toBe(accountId)
  verify.mockResolvedValue({ adapterId, accountId })
  await click('Check account')
  expect([...dom.container.querySelectorAll('button')].filter(button => button.textContent === 'Change account')).toHaveLength(1)
  await click('Check again')
  expect(verify.mock.calls).toEqual([[{ adapterId, accountId }], [{ adapterId, accountId }]])
  expect(call.mock.calls.filter(([method]) => method === 'context.accounts')).toHaveLength(2)
})

it('checks an exact managed account before the list arrives and ignores that list after a switch', async () => {
  const { call, verify } = setup()
  let finish!: (value: ReturnType<typeof inventory>) => void
  call.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const onVerified = vi.fn()
  await dom.render(<AccountPicker active initialAdapter={lark.adapterId} initialAccountId={lark.accountId}
    onReset={vi.fn()} onVerified={onVerified} />)
  expect(dom.container.textContent).toContain(lark.accountId)
  expect(dom.container.textContent).toContain('Refresh accounts')
  await click('Check account')
  expect(verify.mock.calls).toEqual([[lark]])
  expect(onVerified.mock.calls).toEqual([[lark.adapterId, lark.accountId, false]])
  await click('Change account')
  await dom.click('[data-connector-instance="slack:file"]')
  await act(async () => finish(inventory(lark.adapterId, { custom: true, hasDefault: false })))
  expect(dom.container.querySelector('[data-account-editor]')?.getAttribute('data-account-editor')).toBe(slack.adapterId)
  expect(dom.container.textContent).not.toContain('AGENTMUX_FEISHU_USER_TOKEN_FILE')
  await click('Check account')
  expect(verify.mock.calls).toEqual([[lark], [{ adapterId: slack.adapterId }]])
})

it('keeps credential submission distinct from an abandoned account check', async () => {
  setup()
  let settle!: (value: typeof lark) => void
  const save = vi.spyOn(api.userContext, 'configureAccount').mockReturnValueOnce(new Promise(resolve => { settle = resolve }))
  const onVerified = vi.fn()
  await dom.render(<AccountPicker active initialAdapter={lark.adapterId} onReset={vi.fn()} onVerified={onVerified} />)
  secret()!.value = 'test-only'
  await click('Verify and connect')
  expect(dom.container.textContent).not.toContain('Stop waiting')
  expect(secret()?.value).toBe('')
  expect(save).toHaveBeenCalledTimes(1)
  await act(async () => settle(lark))
  expect(onVerified.mock.calls).toEqual([[lark.adapterId, lark.accountId, false]])
  expect(secret()).toBeNull()
})

it('labels the full initial history capability only for the original human connector', async () => {
  const { connectors } = setup()
  connectors.mockResolvedValueOnce({ connectors: [
    { adapterId: 'slack', identity: 'human', capabilities: ['history', 'all-history'] }
  ] })
  await dom.render(<SettingsPanel initialSection="human-slack" onClose={() => {}} />)
  expect(dom.container.querySelector('.human-capabilities')?.textContent).toContain('Import all available history')
  await dom.render(<SettingsPanel initialSection="human-lark" onClose={() => {}} />)
  expect(dom.container.querySelector('.human-capabilities')?.textContent).not.toContain('Import all available history')
})

it('asks an older Host for the original connector list only after a vocabulary rejection', async () => {
  const { connectors, call } = setup()
  connectors.mockRejectedValueOnce(Object.assign(Error('Older directory'), { code: 'INVALID_CONTROL_REQUEST' }))
  await dom.render(<SettingsPanel initialSection="human-lark" onClose={() => {}} />)
  expect(call.mock.calls.filter(([method]) => method === 'context.connectors')).toEqual([
    ['context.connectors', { acceptCapabilities: ['message-reactions', 'scheduled-history', 'all-history'] }], ['context.connectors', {}]
  ])
  expect(dom.container.querySelector('.human-capabilities')?.textContent).toContain('Topic history')
})
