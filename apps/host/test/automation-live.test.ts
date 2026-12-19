import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createFeishuContextChannel, createSlackContextChannel } from '@agentmux/connectors'
import type { HookDestination } from '../src/automation-hook-runner.js'
import { createHostContext } from '../src/context/index.js'
import { identity, person, ref, target } from './helpers/context-heartbeat.js'

const start = 20_000 * 86_400_000
const sources = {
  feishu: { adapterId: 'feishu', accountId: 'ou_owner', channelId: 'oc_room' },
  slack: { adapterId: 'slack', accountId: 'T01:W02', channelId: 'C03' }
}
type Platform = keyof typeof sources
type Message = { at: number; change?: 'withdrawn' | 'edited' | 'same-ms'; mentions?: { key: string; id?: string }[] }
const cleanup: (() => void)[] = []
afterEach(() => {
  for (const close of cleanup.splice(0)) close()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function feishuMessage({ at, change, mentions }: Message) {
  return {
    chat_id: sources.feishu.channelId, message_id: 'om_' + at, msg_type: 'text',
    sender: { sender_type: 'user', id_type: 'open_id', id: 'ou_peer' },
    create_time: String(start + at), deleted: change === 'withdrawn', mentions,
    body: { content: JSON.stringify({ text: change ? 'revised' : 'original' }) },
    ...(change && change !== 'withdrawn' && {
      updated: true, update_time: String(start + (change === 'same-ms' ? at : 17_000))
    })
  }
}

function slackMessage({ at, change }: Message) {
  const ts = ((start + at) / 1000).toFixed(6)
  return {
    type: 'message', user: 'U10', ts, text: change ? 'revised' : 'original',
    ...(change && { edited: { ts: change === 'same-ms' ? ts.slice(0, -1) + '1' : String(start / 1000 + 17) + '.123456' } })
  }
}

// The transport serves only the requested native window. Replaying the same
// fixture on every poll would hide withdrawals outside the live overlap.
async function live(platform: Platform, read?: 'summary' | 'full') {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const root = mkdtempSync(join(tmpdir(), 'host-live-hook-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const source = sources[platform]
  const feishu = platform === 'feishu'
  writeFileSync(join(root, platform + '-user-token'), feishu ? 'fixture-token' : 'xoxp-fixture', { mode: 0o600 })
  vi.stubEnv('AGENTMUX_' + platform.toUpperCase() + '_USER_TOKEN_FILE', undefined)
  const messages: Message[] = []
  const windows: { from: number; to: number; cursor: string | null }[] = []
  const chat = vi.fn(() => Response.json({ code: 0, data: { chat_mode: 'group' } }))
  const transport = vi.fn<typeof fetch>(async input => {
    const url = new URL(String(input)), query = url.searchParams
    switch (url.pathname.split('/').at(-1)) {
      case 'user_info': return Response.json({ code: 0, data: { open_id: source.accountId } })
      case 'auth.test': return Response.json({ ok: true, team_id: 'T01', user_id: 'W02' })
      case 'oc_room': return chat()
      case 'conversations.info': return Response.json({ ok: true, channel: { id: source.channelId, is_channel: true } })
      case 'messages':
      case 'conversations.history': {
        const from = Number(query.get(feishu ? 'start_time' : 'oldest')) * 1000 - start
        const to = Number(query.get(feishu ? 'end_time' : 'latest')) * 1000 - start + (feishu ? 999 : 0)
        const cursor = query.get(feishu ? 'page_token' : 'cursor')
        windows.push({ from, to, cursor })
        const rows = messages.filter(item => item.at >= from && item.at <= to)
        return Response.json(feishu
          ? { code: 0, data: { items: rows.map(feishuMessage), has_more: false } }
          : { ok: true, messages: rows.map(slackMessage).reverse(), has_more: false })
      }
      default: throw new Error('Unexpected request ' + url.pathname)
    }
  })
  vi.stubGlobal('fetch', transport)
  const dispatch = vi.fn<HookDestination['threads']['dispatch']>(async (_work, _body, tick, check, _report,
    _path, _authorize, _original, _agent, verify, beforeSubmit) => {
    await check()
    await verify!('worker')
    beforeSubmit!({ threadId: 'thread', inputKey: { kind: 'prompt', agentSessionId: 'worker', expectedRun: { runId: 'run' }, submissionId: tick.operationId } })
    return { conversationId: 'thread', agentSessionId: 'worker', messageId: tick.operationId }
  })
  const open = () => {
    const host = createHostContext({
      path: join(root, 'context.sqlite'), configurationPath: join(root, 'config.json'),
      channels: [feishu ? createFeishuContextChannel(root) : createSlackContextChannel(root)],
      agentAudience: async () => ({ assertOwnAgent: async () => {} }),
      main: {
        async readCurrentMoteMain(home) {
          return { target: home, identity, status: 'ready', current: null, roleRevision: 'current',
            documentRevision: null, resource: null, issue: null }
        },
        async assertCurrent() {}
      }
    })
    host.runner.start({
      threads: { dispatch, isDispatching: () => false, inspectOccurrence: vi.fn(), reconcileOccurrence: vi.fn(), readHistory: vi.fn() },
      resource: async () => ({ path: '/homes' })
    })
    return host
  }
  let host = open()
  cleanup.unshift(() => host.close())
  await host.owner.call('context.subscribe', { ...ref, target, source, userId: 'local', ...(read && { scope: { read } }) }, person)
  await host.automationHooks.call('automation.hook', { ...ref, target, enabled: true,
    rule: { event: 'group', prompt: 'Review changes', thread: 'reuse', debounceMs: 30_000, maxWaitMs: 120_000, revision: 0 }
  }, person)
  const poll = async (offset: number) => {
    vi.setSystemTime(start + offset)
    await host.runner.poll()
  }
  const receipt = async () => {
    const page = await host.automationHooks.call('automation.history', { target, from: start, to: Date.now() + 1 }, person)
    expect(page.events).toHaveLength(1)
    return page.events[0]!
  }
  async function pending(at = 5000) {
    await poll(1000)
    messages.push({ at })
    await poll(16_000)
    expect(dispatch).not.toHaveBeenCalled()
    const event = await receipt()
    expect(event.execution).toMatchObject({ status: 'pending', count: 1 })
    return event
  }
  return { messages, windows, chat, transport, poll, dispatch, pending, receipt,
    reopen() { host.close(); host = open() },
    events: () => host.owner.call('context.events', ref, person),
    hits: (receiptId: number) => host.automationHooks.call('automation.hits', { target, receiptId }, person)
  }
}

it.each(['summary', 'full'] as const)('applies %s access to broadcasts and unresolved mentions in events and group Hooks', async read => {
  const f = await live('feishu', read)
  await f.poll(1000)
  f.messages.push(
    { at: 5000, mentions: [{ key: '@_all', id: '' }] },
    { at: 6000, mentions: [{ key: '@_user_1' }] },
    { at: 7000, mentions: [{ key: '@_user_1', id: 'ou_peer' }] },
    { at: 8000, mentions: [] },
    { at: 9000 }
  )
  await f.poll(16_000)
  const receipt = await f.receipt()
  expect(receipt.execution).toMatchObject({ event: 'group', count: 5 })
  f.reopen()
  const { events } = await f.events()
  const { items } = await f.hits(receipt.id)
  if (read === 'full') {
    expect(events.map(event => event.mentions)).toEqual([[], [], ['ou_peer'], undefined, undefined])
    expect(events.map(event => event.text)).toEqual(Array(5).fill('original'))
    expect(items.map(hit => hit.preview)).toEqual(Array(5).fill('original'))
    return
  }
  expect(events.map(event => event.text)).toEqual(['', '', '', 'original', 'original'])
  expect(items.map(hit => hit.preview)).toEqual([undefined, undefined, undefined, 'original', 'original'])
  for (const hit of items.slice(0, 3)) expect(hit.issue).toMatch(/withheld/i)
})

it.each([
  ['feishu', 'withdrawn'], ['feishu', 'edited'], ['feishu', 'same-ms'],
  ['slack', 'edited'], ['slack', 'same-ms']
] as const)('retires the original %s hit after a late native change (%s)', async (platform, change) => {
  const f = await live(platform)
  const original = await f.pending()
  f.messages[0]!.change = change
  await f.poll(31_000)
  expect((await f.receipt()).execution?.status).toBe('pending')
  await f.poll(46_000)
  expect(f.dispatch).not.toHaveBeenCalled()
  expect((await f.receipt()).execution?.status).toBe('cancelled')
  expect((await f.hits(original.id)).items).toMatchObject([{ sequence: original.through, state: 'unavailable' }])
})

it('retires a known Feishu withdrawal before debounce expires even when another message cannot be classified', async () => {
  const f = await live('feishu')
  const original = await f.pending(15_200)
  f.messages[0]!.change = 'withdrawn'
  f.messages.push({ at: 22_000 })
  f.chat.mockReturnValueOnce(Response.json({ code: 403 }))
  await f.poll(31_000)
  expect(f.chat).toHaveBeenCalledTimes(2)
  expect((await f.hits(original.id)).items).toMatchObject([{ sequence: original.through, state: 'unavailable' }])
  await f.poll(46_000)
  expect(f.dispatch).not.toHaveBeenCalled()
  expect((await f.receipt()).execution).toMatchObject({ count: 1, status: 'cancelled' })
})

it.each(['feishu', 'slack'] as const)('rechecks one unchanged %s hit without rewinding live collection', async platform => {
  const f = await live(platform)
  const original = await f.pending()
  await f.poll(31_000)
  f.windows.length = 0
  await f.poll(46_000)
  expect(f.dispatch).toHaveBeenCalledTimes(1)
  expect(f.dispatch.mock.calls[0]![2].operationId).toBe(original.submissionId)
  expect((await f.receipt()).execution?.status).toBe('accepted')
  const checks = f.windows.filter(window => window.from <= 5000 && window.to >= 5000)
  expect(checks).toHaveLength(1)
  expect(checks[0]!.to - checks[0]!.from).toBeLessThan(2000)
  await f.poll(61_000)
  expect(f.windows.at(-1)?.from).toBe(45_000)
  expect(f.dispatch).toHaveBeenCalledTimes(1)
})

it('keeps a missing Slack original unconfirmed and resumes the same batch after reopening', async () => {
  const f = await live('slack')
  const original = await f.pending()
  f.messages.length = 0
  await f.poll(31_000)
  await f.poll(46_000)
  expect(f.dispatch).not.toHaveBeenCalled()
  expect((await f.receipt()).execution).toMatchObject({ status: 'unknown', issue: expect.any(String) })
  expect((await f.hits(original.id)).items).toMatchObject([{ sequence: original.through, state: 'current' }])
  f.reopen()
  f.messages.push({ at: 5000 })
  await f.poll(61_000)
  await f.poll(76_000)
  expect(f.dispatch).toHaveBeenCalledTimes(1)
  expect(f.dispatch.mock.calls[0]![2].operationId).toBe(original.submissionId)
  expect(await f.receipt()).toMatchObject({ id: original.id, execution: { status: 'accepted', count: 1 } })
})

it('keeps the frozen Feishu page token across an account outage and restart', async () => {
  const f = await live('feishu')
  f.transport.mockResolvedValueOnce(Response.json({ code: 0, data: { open_id: sources.feishu.accountId } }))
    .mockResolvedValueOnce(Response.json({ code: 0, data: { items: [], has_more: true, page_token: 'p2' } }))
  await f.poll(16_000)
  f.transport.mockRejectedValueOnce(new Error('account unavailable'))
  await f.poll(17_000)
  f.reopen()
  f.messages.push({ at: 5000 })
  await f.poll(47_000)
  const pages = f.transport.mock.calls.map(([url]) => new URL(String(url))).filter(url => url.pathname.endsWith('/messages'))
  expect(pages.map(page => page.searchParams.get('page_token'))).toEqual([null, 'p2'])
  const upperBound = String(start / 1000 + 16)
  expect(pages.map(page => page.searchParams.get('end_time'))).toEqual([upperBound, upperBound])
  expect((await f.receipt()).execution).toMatchObject({ count: 1, status: 'pending' })
})
