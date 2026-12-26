// @vitest-environment happy-dom
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import { act } from 'react'
import { parseAmuxObjectLink } from '@agentmux/core/sharing'
import { isolatePersonalChannel } from '../../../packages/connectors/test/fixtures/personal-message-channel'
import { USER_CONTEXT_EVENT } from '../src/shared/contracts'
import { join } from 'node:path'
import { setTimeout as settle } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { ContextMux } from '../../host/src/context/amux/index'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  bridge.invoke.mockReset()
})

it('refreshes the open chat from the scheduled original CLI source without another collect or a per-message poll', async () => {
  const desktop = await owningBridge()
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const { createClientUiRoot } = await import('./helpers/client-ui-render')
  const { openHumanLink, locateHumanLink, releaseHumanLink } = await import('../src/renderer/src/lib/human-context-links')
  const { HumanInbox } = await import('../src/renderer/src/components/human-context/HumanInbox')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createClientUiRoot(container)
  const channel = isolatePersonalChannel(bridge.directory)
  const { source } = channel
  const socketPath = join(bridge.directory, 'private.sock')
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const owner = new ContextMux({ path: join(bridge.directory, 'private.sqlite'), profile: vi.fn(), authorize: vi.fn() })
  let server = new AgentMuxControlServer({ socketPath, userContext: owner })
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
  async function tick(ms: number) {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); await settle(10) })
  }
  async function until(check: () => boolean) {
    for (let i = 0; i < 500 && !check(); i++) await tick(20)
    expect(check()).toBe(true)
  }
  const body = () => container.querySelector('.hi-log')?.textContent ?? ''
  try {
    await server.start()
    Object.assign(desktop.client, { forwardRpc: rpc.call.bind(rpc), subscribeRpc: rpc.subscribe.bind(rpc) })
    const now = Date.now()
    const policy = { source, enabled: true, retention: 'full' as const }
    channel.save('First item', now - 30 * 86_400_000)
    await rpc.call('context.source', { ...policy, createOnly: true, initialHistory: 'all', continuous: false })
    await tick(65_000)
    expect(channel.reads()).toBe(0)
    await act(async () => root.render(<HumanInbox />))
    await until(() => !!container.querySelector('.hi-row'))
    await act(async () => container.querySelector<HTMLButtonElement>('.hi-row')!.click())
    const collect = [...container.querySelectorAll('button')].find(button => button.textContent === 'Collect now')
    expect(collect).toBeDefined()
    await act(async () => collect!.click())
    await until(() => body().includes('First item'))
    expect(channel.reads()).toBe(1)
    const item = (await rpc.call('context.sources', { source, previews: true })).sources[0]!
    const { sequence, id } = item.latest!
    const { url } = await rpc.call('context.link', { source, message: { sequence, id } })
    const target = parseAmuxObjectLink(url)
    if (target.kind !== 'human-chat' || !target.messageId) throw Error('Missing saved message address')
    const reading = await locateHumanLink(target)
    try {
      await act(async () => openHumanLink(reading))
      expect(container.querySelector<HTMLElement>('[data-selected=true][data-message-id]')?.dataset.messageId).toBe(id)
      await tick(65_000)
      expect(channel.reads()).toBe(1)
      channel.save('Automatic item', Date.now() - 2_000)
      await rpc.call('context.source', { ...policy, continuous: true, expectedRevision: item.revision })
      await tick(1000)
      await until(() => channel.reads() === 2)
      await until(() => container.textContent!.includes('Automatic item'))
      expect(container.querySelector<HTMLElement>('[data-selected=true][data-message-id]')?.dataset.messageId).toBe(id)
      await act(async () => container.querySelector<HTMLButtonElement>('.hi-context-reader .hi-search-summary button')!.click())
      await until(() => body().includes('Automatic item'))
    } finally { releaseHumanLink(reading) }
    const sent = Date.now() + 1500
    channel.save('Subsequent item', sent)
    const historyCalls = () => bridge.invoke.mock.calls.filter(([, method]) => method === 'context.history')
    const before = historyCalls().length
    await tick(5_000)
    await until(() => body().includes('Subsequent item'))
    expect(Date.now()-sent).toBeLessThan(10_000)
    expect(body()).toContain('First item')
    expect(body()).toContain('Automatic item')
    expect(historyCalls()).toHaveLength(before + 1)
    expect(channel.reads()).toBe(3)

    // The same event can announce progress or completion. Stay disconnected
    // until the original Host confirms a new, completed scheduled check.
    const status = async () => (await rpc.call('context.sources', { source, includeCheckStatus: true })).sources[0]?.checkStatus
    const previous = (await status())?.lastSuccessAt
    expect(previous).toBeDefined()
    let missed = false
    const send = desktop.sender.send.getMockImplementation()!
    desktop.sender.send.mockImplementation((name, value) => {
      if (name === USER_CONTEXT_EVENT) { missed = true; return }
      send(name, value)
    })
    try {
      channel.withdraw(sent)
      channel.save('Saved while disconnected', Date.now() + 1_500)
      await tick(5_000)
      await until(() => missed && channel.reads() === 4)
      let check = await status()
      for (let i = 0; i < 100 && (check?.startedAt !== undefined || (check?.lastSuccessAt ?? 0) <= previous!); i++) {
        await tick(40)
        check = await status()
      }
      expect(check?.startedAt).toBeUndefined()
      expect(check?.lastSuccessAt).toBeGreaterThan(previous!)
    } finally { desktop.sender.send.mockImplementation(send) }
    await tick(120)
    expect(body()).not.toContain('Saved while disconnected')
    const chat = parseAmuxObjectLink((await rpc.call('context.link', { source })).url)
    if (chat.kind !== 'human-chat' || chat.messageId) throw Error('Missing saved chat address')
    const prior = historyCalls().length
    const direct = await locateHumanLink(chat)
    expect(direct.item.latest?.text).toBe('Saved while disconnected')
    try {
      await act(async () => openHumanLink(direct))
      await until(() => body().includes('Saved while disconnected') &&
        !!container.querySelector('.hi-preview')?.textContent?.includes('Saved while disconnected'))
      expect(body()).not.toContain('Subsequent item')
      expect(body()).toContain('Deleted message')
    } finally { releaseHumanLink(direct) }
    expect(historyCalls()).toHaveLength(prior + 1)
    expect(bridge.invoke.mock.calls.filter(([method]) => method === 'userContext:watch')).toHaveLength(1)

    // Remove the actual local RPC endpoint, keeping the owner and the original
    // open chat. No link, refresh click or new collection can repair the gap.
    const timing = () => container.querySelector('.hi-timing')?.textContent ?? ''
    const room = container.querySelector('.hi-room')
    expect(timing()).toContain('Background · Checked')
    await act(async () => server.stop())
    await until(() => !!room?.textContent?.includes('Reconnecting to local history'))
    expect(timing()).toContain('Status unknown')
    expect(body()).toContain('Saved while disconnected')
    const beforeReconnect = historyCalls().length
    const ownerPage = async () => (await owner.call('context.sources', { source, previews: true, includeCheckStatus: true },
      { assertCurrent: async () => {} })).sources[0]!
    const saved = await ownerPage()
    channel.save('Collected during local outage', Date.now() + 1_500)
    await tick(5_000)
    await until(() => channel.reads() === 5)
    let offline = await ownerPage()
    for (let i = 0; i < 100 && offline.checkStatus?.startedAt !== undefined; i++) {
      await tick(40)
      offline = await ownerPage()
    }
    expect(offline.latest?.text).toBe('Collected during local outage')
    expect(offline.checkStatus?.lastSuccessAt).toBeGreaterThan(saved.checkStatus!.lastSuccessAt!)
    expect(body()).not.toContain('Collected during local outage')
    expect(historyCalls()).toHaveLength(beforeReconnect)
    server = new AgentMuxControlServer({ socketPath, userContext: owner })
    await server.start()
    // A subsequent scheduled page also emits a change. It must not be able
    // to conceal missing catch-up on the new watch's initial frame.
    const nextAt = offline.checkStatus!.nextAt!
    expect(nextAt).toBeGreaterThan(Date.now())
    await until(() => Date.now() + 20 >= nextAt ||
      body().includes('Collected during local outage') && timing().includes('Background · Checked'))
    expect(body()).toContain('Collected during local outage')
    expect(timing()).toContain('Background · Checked')
    expect(channel.reads()).toBe(5)
    expect(container.querySelector('.hi-room')).toBe(room)
    expect(room?.textContent).not.toContain('Reconnecting')
    expect(container.querySelector('.hi-preview')?.textContent).toContain('Collected during local outage')
    expect(historyCalls()).toHaveLength(beforeReconnect + 1)
    expect(bridge.invoke.mock.calls.filter(([method]) => method === 'userContext:watch').length).toBeGreaterThan(1)
    await rpc.call('context.source', { ...policy, continuous: false, expectedRevision: offline.revision })
    await tick(65_000)
    expect(channel.reads()).toBe(5)
    channel.expectIncremental()
    expect(bridge.invoke.mock.calls.filter(([, method]) => method === 'context.collect')).toHaveLength(1)
  } finally {
    await act(async () => root.unmount())
    container.remove()
    vi.useRealTimers()
    await rpc.dispose()
    await server.stop()
    owner.close()
    await desktop.dispose()
  }
})
