import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createFeishuCliContextChannel, createFeishuContextChannel, createHumanAccounts, createUserContextChannels } from '../src/human/index.js'

const self = {
  brand: 'feishu', profile: '工作', appId: 'cli_work', identity: 'user', identitySource: 'flag', available: true,
  onBehalfOf: { openId: 'ou_owner', userName: 'private' }
}
const accountId = 'feishu:工作:cli_work:ou_owner'
const source = { adapterId: 'feishu-cli', accountId, channelId: 'oc_chat' }
const current = async () => {}
const info = '/open-apis/authen/v1/user_info'
const chats = '/open-apis/im/v1/chats'
const messages = '/open-apis/im/v1/messages'
const channel = createFeishuCliContextChannel()
const eventSecond = 20_000 * 86_400 + 101
const at = eventSecond * 1000 + 765
const row = {
  chat_id: source.channelId, message_id: 'om_native', create_time: String(at), sender: { id: 'ou_author' },
  msg_type: 'text', body: { content: JSON.stringify({ text: '你好' }) }
}

// Use an executable on a private PATH. Only the fixture knows this protocol;
// the product traverses its real CLI argument, environment and stream handling.
const fixture = `#!${process.execPath}
const fs = require('node:fs')
process.chdir(process.env.LARKSUITE_CLI_CONFIG_DIR)
const args = process.argv.slice(2)
const config = JSON.parse(fs.readFileSync('fixture', 'utf8'))
const params = fs.readFileSync(0, 'utf8')
const env = Object.keys(process.env)
fs.appendFileSync('calls', JSON.stringify({ args, env, params: params && JSON.parse(params) }) + '\\n')
const selected = args.includes('--profile') ? args[args.indexOf('--profile') + 1] : config.default
const print = value => console.log(JSON.stringify(value))
if (args[0] === 'profile') print(config.profiles)
else if (args[0] === 'whoami') {
  if (config.hang) setInterval(() => {}, 1000)
  else if (config.large) print('x'.repeat(600000))
  else print(config.identities[selected])
} else if (args[0] === 'im' && args[1] === '+chat-list') print(config.listReply)
else {
  const path = args[2]
  if (path.endsWith('/user_info')) print({ ok: true, identity: 'user', data: { open_id: config.openId } })
  else {
    if (config.change) {
      config.identities[selected].onBehalfOf.openId = 'ou_other'
      fs.writeFileSync('fixture', JSON.stringify(config))
    }
    if (config.replace) {
      for (const v of ['B', 'A']) {
        fs.writeFileSync('replacement', v)
        fs.renameSync('replacement', 'config.json')
      }
    }
    if (config.denied) {
      console.error('private token and profile details')
      process.exit(3)
    }
    print(config.reply)
  }
}
`
let dir: string
const calls = (): { args: string[]; env: string[]; params: Record<string, string> }[] => {
  const path = join(dir, 'calls')
  return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
}
const requests = () => calls().filter(c => c.args[0] === 'api')
function configure(options: Record<string, unknown> = {}) {
  writeFileSync(join(dir, 'fixture'), JSON.stringify({
    default: self.profile, identities: { [self.profile]: self }, profiles: [{ name: self.profile, appId: self.appId, brand: self.brand }],
    openId: self.onBehalfOf.openId, reply: { ok: true, identity: 'user', data: { items: [], has_more: false } }, ...options
  }))
}
const page = (items: unknown[], next?: string) => configure({ reply: {
  ok: true, identity: 'user', data: { items, has_more: !!next, page_token: next }
} })
const listPage = (chats: unknown[], next?: string) => configure({ listReply: {
  ok: true, identity: 'user', data: { chats, meta: { pagination: { complete: !next, next_token: next } } }
} })
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'amux-lark-cli-'))
  writeFileSync(join(dir, 'lark-cli'), fixture, { mode: 0o700 })
  writeFileSync(join(dir, 'config.json'), 'A')
  configure()
  vi.stubEnv('PATH', dir)
  vi.stubEnv('HOME', dir)
  vi.stubEnv('LARKSUITE_CLI_CONFIG_DIR', dir)
  for (const key of ['LARKSUITE_CLI_APP_ID', 'LARKSUITE_CLI_USER_ACCESS_TOKEN', 'LARKSUITE_CLI_AUTH_PROXY',
    'LARKSUITE_CLI_PROFILE', 'AGENTMUX_FEISHU_USER_TOKEN_FILE', 'OPENCLAW_HOME', 'NODE_OPTIONS']) vi.stubEnv(key, 'forbidden')
  vi.stubGlobal('fetch', vi.fn())
  vi.spyOn(Date, 'now').mockReturnValue(at + 10_000)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it('isolates the two transports and enumerates only available CLI users without a network read', async () => {
  const channel = createUserContextChannels(dir).find(c => c.adapterId === source.adapterId)!
  expect(channel.send).toBeUndefined()
  expect(channel.openLiveWindow).toBeUndefined()
  expect(calls()).toEqual([])
  const overseas = { ...self, profile: 'intl', brand: 'lark' }
  const users = [self, { ...self, profile: 'expired', available: false }, { ...self, profile: 'bot', identity: 'bot' }, overseas]
  configure({
    identities: Object.fromEntries(users.map(entry => [entry.profile, entry])),
    profiles: users.map(({ profile, appId, brand }) => ({ name: profile, appId, brand }))
  })
  const intl = 'lark:intl:cli_work:ou_owner'
  expect(await channel.accounts!()).toEqual({ adapterId: 'feishu-cli', accountIds: [accountId, intl], custom: false, hasDefault: false })
  expect(calls()).toHaveLength(5)
  expect(requests().some(call => call.args[2] === chats)).toBe(false)
  const native = createFeishuContextChannel().nativeAccount!('ou_owner')
  expect(native).toEqual({ namespace: 'feishu', accountId: 'ou_owner' })
  expect(channel.nativeAccount!(accountId)).toEqual(native)
  expect(channel.nativeAccount!(intl)).not.toEqual(native)
  expect(channel.nativeAccount!('ou_owner')).toBeUndefined()
  expect(createFeishuContextChannel().nativeAccount!(accountId)).toBeUndefined()
  await expect(createHumanAccounts(dir).save({ adapterId: source.adapterId, token: 'private' }))
    .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(fetch).not.toHaveBeenCalled()
})

it('distinguishes an empty inventory from unavailable users and unsupported CLI responses', async () => {
  configure({ profiles: [] })
  expect(await channel.accounts!()).toMatchObject({ accountIds: [] })
  configure({ identities: { [self.profile]: { ...self, available: false } } })
  await expect(channel.accounts!()).rejects.toMatchObject({ code: 'FEISHU_CLI_LOGIN_REQUIRED' })
  configure({ identities: { [self.profile]: { unsupportedVersion: true } } })
  await expect(channel.accounts!()).rejects.toMatchObject({ code: 'FEISHU_CLI_READ_UNCONFIRMED' })
  configure({ identities: { [self.profile]: { ...self, appId: 'cli_changed' } } })
  await expect(channel.accounts!()).rejects.toMatchObject({ code: 'FEISHU_CLI_ACCOUNT_MISMATCH' })
  expect(requests().some(call => call.args[2] === chats)).toBe(false)
})

it('checks the active user once, pins the selected profile even after switching defaults and paginates native GETs via stdin', async () => {
  expect(await channel.account()).toBe(accountId)
  configure({ default: 'other', reply: { ok: true, identity: 'user', data: {
    items: [
      { chat_id: 'oc_chat', chat_mode: 'group', name: 'Team', owner_id: 'private' },
      { chat_id: 'oc_direct', chat_mode: 'p2p', name: 'Peer', p2p_target_id: 'ou_private', p2p_target_type: 'user' }
    ], has_more: true, page_token: 'next'
  } } })
  const recheck = vi.fn(current)
  expect(await channel.discover!(accountId, 'private-cursor', recheck))
    .toEqual({ conversations: [{ channelId: 'oc_chat', name: 'Team' }, { channelId: 'oc_direct', name: 'Peer' }], next: 'next' })
  expect(recheck).toHaveBeenCalledOnce()
  expect(requests().map(c => c.args[2])).toEqual([info, info, chats])
  expect(requests().at(-1)?.params).toEqual({ page_size: '50', page_token: 'private-cursor', types: 'p2p,group' })
  const direct = { ...source, channelId: 'oc_direct' }
  page([{ ...row, chat_id: direct.channelId }])
  const result = await channel.collect(direct, null, current)
  expect(result.events[0]?.id).toBe(row.message_id)
  expect(requests().at(-1)?.params).toMatchObject({ container_id_type: 'chat', container_id: direct.channelId })
  for (const { args, env } of calls()) {
    expect(env).not.toContain('LARKSUITE_CLI_USER_ACCESS_TOKEN')
    expect(env).not.toContain('LARKSUITE_CLI_APP_ID')
    expect(env).not.toContain('LARKSUITE_CLI_AUTH_PROXY')
    expect(env).not.toContain('LARKSUITE_CLI_PROFILE')
    expect(env).not.toContain('AGENTMUX_FEISHU_USER_TOKEN_FILE')
    expect(env).not.toContain('OPENCLAW_HOME')
    expect(env).not.toContain('NODE_OPTIONS')
    if (args[0] === 'api') expect(args).toEqual(['api', 'GET', args[2], '--as', 'user', '--profile', self.profile, '--json', '--jq', '.', '--params', '-'])
  }
})

it('uses the Lark chat list without sending the query and follows its native cursor', async () => {
  listPage([{ chat_id: 'oc_vca', name: 'VCA' }], 'list-next')
  const recheck = vi.fn(current)
  expect(await channel.discover!(accountId, undefined, recheck, undefined, 'VCA'))
    .toEqual({ conversations: [{ channelId: 'oc_vca', name: 'VCA' }], next: 'list-next' })
  expect(recheck).toHaveBeenCalledOnce()
  const firstList = calls().find(call => call.args[0] === 'im')!
  expect(firstList.args).toEqual(['im', '+chat-list', '--as', 'user', '--profile', self.profile,
    '--types', 'p2p,group', '--page-size', '50', '--format', 'json', '--jq', '.'])
  expect(requests().some(call => call.args[2] === chats)).toBe(false)

  listPage([{ chat_id: 'oc_vca-2', name: 'VCA archive' }])
  expect(await channel.discover!(accountId, 'list-next', current, undefined, 'VCA'))
    .toEqual({ conversations: [{ channelId: 'oc_vca-2', name: 'VCA archive' }], next: null })
  expect(calls().filter(call => call.args[0] === 'im').at(-1)?.args).toEqual([
    'im', '+chat-list', '--as', 'user', '--profile', self.profile, '--types', 'p2p,group',
    '--page-size', '50', '--format', 'json', '--jq', '.', '--page-token', 'list-next'
  ])
})

it('filters direct chat IDs from the same user chat list', async () => {
  listPage([{ chat_id: 'oc_direct', name: 'VCA direct' }, { chat_id: 'oc_other', name: 'Other' }])
  expect(await channel.discover!(accountId, undefined, current, undefined, 'oc_direct'))
    .toEqual({ conversations: [{ channelId: 'oc_direct', name: 'VCA direct' }], next: null })
  expect(calls().filter(call => call.args[0] === 'im').map(call => call.args.slice(0, 2))).toEqual([
    ['im', '+chat-list']
  ])
})

it('matches multiple query terms across the conversation name and ID', async () => {
  listPage([{ chat_id: 'oc_room123', name: 'Design 评审' }, { chat_id: 'oc_other', name: '评审' }])
  expect(await channel.discover!(accountId, undefined, current, undefined, '  评审   123 '))
    .toEqual({ conversations: [{ channelId: 'oc_room123', name: 'Design 评审' }], next: null })
})

it('keeps the native order and both same-name chats after 50 local misses', async () => {
  const query = 'Peer'
  listPage(Array.from({ length: 50 }, (_, index) => ({ chat_id: 'oc_' + index, name: 'Other' })), 'next-directory')
  const first = await channel.discover!(accountId, undefined, current, undefined, query)
  expect(first).toEqual({ conversations: [], next: 'next-directory' })
  listPage([{ chat_id: 'oc_archive', name: 'Old Peer' }, { chat_id: 'oc_group', name: 'Peer', chat_mode: 'group' },
    { chat_id: 'oc_direct', name: 'Peer', chat_mode: 'p2p' }])
  expect(await channel.discover!(accountId, first.next!, current, undefined, query)).toEqual({
    conversations: [{ channelId: 'oc_archive', name: 'Old Peer' }, { channelId: 'oc_group', name: 'Peer' },
      { channelId: 'oc_direct', name: 'Peer' }], next: null
  })
  expect(calls().filter(call => call.args[0] === 'im')).toHaveLength(2)
  expect(JSON.stringify(calls())).not.toContain(query)
})

it('rejects an oversized chat-list page before returning search results', async () => {
  listPage(Array.from({ length: 51 }, (_, index) => ({ chat_id: 'oc_' + index, name: 'Room ' + index })))
  await expect(channel.discover!(accountId, undefined, current, undefined, 'Room')).rejects.toMatchObject({
    code: 'CONTEXT_DISCOVERY_INVALID'
  })
})

it('keeps raw message IDs, updates and references, a frozen cursor and the exact backfill cut', async () => {
  const range = { from: at, to: at + 1 }
  const cursor = channel.openWindow!(source, null, range)
  page([{ ...row, parent_id: 'om_parent', update_time: String(at + 30), mentions: [{ id: 'ou_peer' }] },
    { ...row, create_time: String(at + 1), message_id: 'om_outside' }], 'secret-next')
  const first = await channel.collect(source, cursor, current)
  expect(first.more).toBe(true)
  expect(first.events).toEqual([{ id: row.message_id, at, updatedAt: at + 30, senderId: 'ou_author', kind: 'text',
    text: '你好', parentId: 'om_parent', mentions: ['ou_peer'] }])
  page([{ ...row, deleted: true }])
  const second = await channel.collect(source, first.cursor, current)
  expect(second.more).toBe(false)
  expect(second.events).toEqual([{ id: row.message_id, at, senderId: 'ou_author', kind: 'other', text: '', deleted: true }])
  const q = { container_id_type: 'chat', container_id: source.channelId, sort_type: 'ByCreateTimeAsc', page_size: '50',
    start_time: String(eventSecond), end_time: String(eventSecond + 1), card_msg_content_type: 'user_card_content' }
  expect(requests().map(c => c.args[2])).toEqual([info, messages, info, messages])
  expect(requests().filter(c => c.args[2] === messages).map(c => c.params)).toEqual([q, { ...q, page_token: 'secret-next' }])
  expect(calls().flatMap(c => c.args)).not.toContain('secret-next')
  await expect(channel.collect({ ...source, accountId: 'feishu:other:cli_work:ou_owner' }, first.cursor, current)).rejects.toThrow()
  expect(requests()).toHaveLength(4)
})

it('requires an exact source and refuses automation, account changes, and a missing authority before any chat read', async () => {
  for (const override of [{ adapterId: 'feishu' }, { channelId: 'oc_chat?extra=1' }, { accountId: '工作' }, { accountId: 'ou_owner' }])
    await expect(channel.collect({ ...source, ...override }, null, current)).rejects.toMatchObject({ code: 'FEISHU_CLI_SOURCE_INVALID' })
  await expect(channel.collect(source, null, current, undefined, { automation: true })).rejects.toThrow()
  expect(calls()).toEqual([])
  for (const accountId of ['feishu:工作:cli_other:ou_owner', 'feishu:工作:cli_work:ou_other', 'lark:工作:cli_work:ou_owner'])
    await expect(channel.collect({ ...source, accountId }, null, current)).rejects.toMatchObject({ code: 'FEISHU_CLI_ACCOUNT_MISMATCH' })
  expect(requests()).toEqual([])
  configure({ openId: 'ou_someone_else' })
  await expect(channel.discover!(accountId, undefined, current)).rejects.toMatchObject({ code: 'FEISHU_CLI_ACCOUNT_MISMATCH' })
  configure()
  await expect(channel.collect(source, null, async () => { throw new Error('withdrawn') })).rejects.toThrow('withdrawn')
  await expect(channel.discover!(accountId, undefined, async () => {
    writeFileSync(join(dir, 'next'), 'B')
    renameSync(join(dir, 'next'), join(dir, 'config.json'))
  })).rejects.toMatchObject({ code: 'FEISHU_CLI_ACCOUNT_MISMATCH' })
  expect(requests().map(c => c.args[2])).toEqual([info, info, info])
})

it.each([{ change: true }, { replace: true }])('discards the page when the account or configuration changes during GET %o', async mode => {
  configure(mode)
  await expect(channel.collect(source, null, current)).rejects.toMatchObject({ code: 'FEISHU_CLI_ACCOUNT_MISMATCH' })
  expect(requests().map(c => c.args[2])).toEqual([info, messages])
})

it('does not accept bot results, unconfirmed pages, oversize output or permission errors as history', async () => {
  for (const reply of [{ ok: true, identity: 'bot', data: { items: [], has_more: false } }, { ok: false, identity: 'user', data: {} }]) {
    configure({ reply })
    await expect(channel.collect(source, null, current)).rejects.toMatchObject({ code: 'FEISHU_CLI_READ_UNCONFIRMED' })
  }
  page([{ ...row, chat_id: 'oc_another' }])
  await expect(channel.collect(source, null, current)).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_PAGE_INVALID' })
  page(Array(51).fill(row))
  await expect(channel.collect(source, null, current)).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_PAGE_INVALID' })
  configure({ large: true })
  await expect(channel.account()).rejects.toMatchObject({ code: 'FEISHU_CLI_READ_UNCONFIRMED' })
  configure({ denied: true })
  await expect(channel.collect(source, null, current)).rejects.toMatchObject({
    code: 'FEISHU_CLI_LOGIN_REQUIRED', message: expect.not.stringContaining('private')
  })
  expect(fetch).not.toHaveBeenCalled()
})

it('cancels a running CLI and keeps missing CLI discovery local to this connector', async () => {
  configure({ hang: true })
  const abort = new AbortController()
  const probe = channel.account(abort.signal)
  await vi.waitFor(() => expect(calls()).toHaveLength(1), { timeout: 5000 })
  abort.abort(new Error('stop'))
  await expect(probe).rejects.toThrow('stop')
  expect(requests()).toEqual([])
  rmSync(join(dir, 'lark-cli'))
  await expect(channel.accounts!()).rejects.toMatchObject({ code: 'FEISHU_CLI_UNAVAILABLE' })
  await expect(channel.account()).rejects.toMatchObject({ code: 'FEISHU_CLI_UNAVAILABLE' })
  expect(fetch).not.toHaveBeenCalled()
})
