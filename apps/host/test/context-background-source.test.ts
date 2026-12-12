import { dirname, join } from 'node:path'
import { rmSync, writeFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import type { UserContextChannel } from '@agentmux/core'
import { createUserContextChannels } from '@agentmux/connectors'
import { fixture, person, target, ref } from './helpers/context-heartbeat.js'

const origin = { adapterId: 'feishu-cli', accountId: 'feishu:work:cli_demo:ou_person', channelId: 'oc_room' }
const background = { adapterId: 'feishu', accountId: 'ou_person', channelId: origin.channelId }
const settings = { source: origin, enabled: true, retention: 'full', displayName: 'Team' } as const

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('verifies both accounts and the saved revision before writing, including changes during a check', async () => {
  const start = vi.fn(async () => origin.accountId)
  const finish = vi.fn(async () => background.accountId)
  const channel: UserContextChannel = {
    adapterId: origin.adapterId, account: start, nativeAccount: () => ({ namespace: 'brand', accountId: 'user' }),
    collect: vi.fn(), backgroundSource: () => background
  }
  const destination = { ...channel, adapterId: background.adapterId, account: finish }
  const f = fixture(false, undefined, undefined, [channel, destination])
  const { owner } = f.host
  const saved = await owner.call('context.source', settings, person)
  const input = { source: origin, expectedRevision: saved.revision }
  const create = () => owner.call('context.background-source', input, person)
  await expect(owner.call('context.background-source', { ...input, source: { ...origin, channelId: 'other' } }, person)).rejects.toThrow()
  expect(start).not.toHaveBeenCalled()
  start.mockResolvedValueOnce('different')
  await expect(create()).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(finish).not.toHaveBeenCalled()
  finish.mockResolvedValueOnce('different')
  await expect(create()).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  finish.mockImplementationOnce(async () => {
    await owner.call('context.source', { ...settings, displayName: 'Revised' }, person)
    return background.accountId
  })
  await expect(create()).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect((await owner.call('context.sources', { source: background }, person)).sources).toEqual([])
  expect(channel.collect).not.toHaveBeenCalled()
})

it('hides incompatible destinations without probing accounts or blocking a saved source', async () => {
  const account = vi.fn()
  const named = { namespace: 'brand', accountId: 'user' }
  const channel: UserContextChannel = {
    adapterId: origin.adapterId, account, collect: vi.fn(), nativeAccount: () => named, backgroundSource: () => background
  }
  const to: UserContextChannel = { ...channel, adapterId: background.adapterId }
  const { owner } = fixture(false, undefined, undefined, [channel, to]).host
  const original = await owner.call('context.source', settings, person)
  for (const mismatch of [{ ...named, namespace: 'elsewhere' }, { ...named, accountId: 'not-user' }]) {
    to.nativeAccount = () => mismatch
    const page = await owner.call('context.sources', {}, person)
    expect(page.sources[0]!.backgroundSource).toBeUndefined()
    await expect(owner.call('context.background-source', { source: origin, expectedRevision: original.revision }, person))
      .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  }
  expect(account).not.toHaveBeenCalled()
})

it.each(['group', 'mention', 'direct'] as const)('checks metadata after restart and fires only an explicitly granted %s rule', async event => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const f = fixture(false, undefined, undefined, createUserContextChannels())
  const directory = dirname(f.path)
  vi.stubEnv('HOME', directory)
  vi.stubEnv('PATH', directory)
  vi.stubEnv('LARKSUITE_CLI_CONFIG_DIR', directory)
  const token = join(directory, 'user-token')
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', token)
  writeFileSync(token, 'test-personal-token', { mode: 0o600 })
  writeFileSync(join(directory, 'config.json'), 'fixture')
  const cli = join(directory, 'lark-cli')
  writeFileSync(cli, `#!${process.execPath}
const args = process.argv.slice(2)
if (args[args.indexOf('--profile')+1] !== 'work' || args[args.indexOf('--as')+1] !== 'user') process.exit(1)
if (args[0] === 'whoami') console.log(JSON.stringify({brand:'feishu',profile:'work',appId:'cli_demo',identity:'user',
  identitySource:'flag',available:true,onBehalfOf:{openId:'ou_person'}}))
else if (args[2] === '/open-apis/authen/v1/user_info') console.log(JSON.stringify({ok:true,identity:'user',data:{open_id:'ou_person'}}))
else process.exit(1)
`, { mode: 0o700 })
  let live = false
  const fetch = vi.fn(async (url: string) => {
    const response = (data: unknown) => Response.json({ code: 0, data })
    if (url.endsWith('/user_info')) return response({ open_id: background.accountId })
    if (url.endsWith('/chats/oc_room')) return response({ chat_id: background.channelId, chat_mode: event === 'direct' ? 'p2p' : 'group' })
    const query = new URL(url)
    if (!query.pathname.endsWith('/messages') || query.searchParams.get('container_id') !== background.channelId)
      throw Error('Unexpected request')
    return response({ has_more: false, items: [{
      chat_id: background.channelId, message_id: live ? 'om_new' : 'om_history', create_time: String(Date.now() - 50),
      msg_type: 'text', sender: { id: 'ou_author', id_type: 'open_id', sender_type: 'user' },
      ...(event === 'mention' && { mentions: [{ id_type: 'open_id', id: background.accountId }] }),
      body: { content: JSON.stringify({ text: 'Private content' }) }
    }] })
  })
  vi.stubGlobal('fetch', fetch)
  const original = await f.host.owner.call('context.source', settings, person)
  expect(original.backgroundSource).toEqual(background)
  expect(fetch).not.toHaveBeenCalled()
  const request = { source: origin, expectedRevision: original.revision }
  const saved = await f.host.owner.call('context.background-source', request, person)
  expect(saved).toMatchObject({ source: background, displayName: 'Team', enabled: true, continuous: true, retention: 'metadata', collectedAt: null })
  expect(saved.existing).toBeUndefined()
  expect(fetch).toHaveBeenCalledTimes(1)
  // The independently authorized API account works after the original CLI has gone offline.
  rmSync(cli)
  f.reopen()
  const { owner, runner, automationHooks } = f.host
  expect((await owner.call('context.sharing', {}, person)).items).toEqual([])
  await vi.advanceTimersByTimeAsync(1000)
  await vi.waitFor(async () => {
    const history = await owner.call('context.history', { source: background }, person)
    expect(history.events).toMatchObject([{ id: 'om_history', text: '', retained: 'metadata' }])
  })
  expect((await owner.call('context.history', { source: origin }, person)).events).toEqual([])
  expect((await owner.call('context.sources', { source: origin }, person)).sources).toEqual([original])
  const dispatch = vi.fn(async () => ({ conversationId: 'thread', agentSessionId: 'worker', messageId: 'received' }))
  runner.start({ resource: async () => ({ path: '/homes' }), threads: {
    dispatch, isDispatching: () => false, inspectOccurrence: vi.fn(), reconcileOccurrence: vi.fn(), readHistory: vi.fn()
  } })
  await runner.poll()
  expect(dispatch).not.toHaveBeenCalled()
  await owner.call('context.subscribe', { ...ref, target, source: background, userId: 'local', scope: { read: 'metadata' } }, person)
  await automationHooks.call('automation.hook', { ...ref, target, enabled: true,
    rule: { event, thread: 'reuse', prompt: 'Review', debounceMs: 0, maxWaitMs: 30000, revision: 0 } }, person)
  live = true
  vi.setSystemTime(Date.now() + 3000)
  await runner.poll()
  await runner.poll()
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(dispatch.mock.calls)).not.toContain('Private content')
  expect((await owner.call('context.sharing', { source: background }, person)).items[0]?.latest?.execution)
    .toMatchObject({ status: 'accepted', count: 1 })
}, 15000)
