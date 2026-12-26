import { appendFileSync, existsSync, symlinkSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fixture as hostFixture, person, target } from '../../../apps/host/test/helpers/context-heartbeat.js'
import type { HookDestination } from '../../../apps/host/src/automation-hook-runner.js'
import { contextCollectionIssue, createFeishuCliContextChannel, createFeishuContextChannel, createHumanAccounts, createUserContextChannels } from '../src/human/index.js'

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
const original = process.cwd()
process.chdir(process.env.LARKSUITE_CLI_CONFIG_DIR)
const args = process.argv.slice(2)
const config = JSON.parse(fs.readFileSync('fixture', 'utf8'))
const params = fs.readFileSync(0, 'utf8')
const env = Object.keys(process.env)
fs.appendFileSync('calls', JSON.stringify({ args, env, params: params && JSON.parse(params) }) + '\\n')
const selected = args.includes('--profile') ? args[args.indexOf('--profile') + 1] : config.default
const print = value => console.log(JSON.stringify(value))
if (config.failAt && [args[0],args[2]].includes(config.failAt)) {
  const receipt = {ok:false, identity:config.actor, error:{message:'private token',hint:'private link',...config.failure}}
  fs.writeSync(2, (config.prefix || '') + JSON.stringify(receipt))
  process.exit(config.exit || 3)
}
if (args[0] === 'profile') print(config.profiles)
else if (args[0] === 'whoami') {
  if (config.hang) setInterval(() => {}, 1000)
  else if (config.large) print('x'.repeat(600000))
  else print(config.identities[selected])
} else {
  const path = args[2]
  if (args[0] === 'api' && path.endsWith('/user_info')) print({ ok: true, identity: 'user', data: { open_id: config.openId } })
  else {
    if (config.change || config.changeAtChat && path.endsWith('/chats/oc_chat')) {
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
    if (args[0] === 'im' && args[1] === '+messages-resources-download') {
      const location = require('node:path').join(original, config.output || 'resource.bin')
      fs.writeFileSync('output-folder', original)
      const bytes = Buffer.from(config.bytes || '', 'base64')
      if (config.error) {
        console.error(JSON.stringify(config.error))
        process.exit(1)
      }
      if (config.suspend) setInterval(() => {}, 1000)
      if (config.overflow) {
        const fd = fs.openSync(location, 'w')
        for (let n = 0; n < 9; n++) fs.writeSync(fd, Buffer.alloc(1024 * 1024, n+1))
        fs.closeSync(fd)
        fs.writeFileSync('finished-large-write', 'yes')
      } else if (config.symlink) {
        fs.writeFileSync('outside', bytes)
        fs.symlinkSync(require('node:path').join(process.cwd(), 'outside'), location)
      } else fs.writeFileSync(location, bytes)
      const report = () => print({ok:true, identity:'user', data:{saved_path:location, size_bytes:fs.statSync(location).size, ...config.receipt}})
      if (config.awaitFinish) {
        const timer = setInterval(() => {
          if (!fs.existsSync('finish')) return
          clearInterval(timer)
          report()
        }, 10)
      } else report()
    } else if (config.chat && path.endsWith('/chats/oc_chat')) print({ ok:true, identity:'user', data:config.chat })
    else if (config.search && path.endsWith('/messages/search')) print({ ok:true, identity:'user', data:config.search })
    else print(config.reply)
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
  expect(channel.capabilities).toEqual(expect.arrayContaining(['history', 'automation', 'scheduled-history', 'all-history']))
  expect(channel.capabilities).not.toContain('on-demand')
  expect(channel.capabilities).not.toContain('send')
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
  expect(channel.backgroundSource!(source)).toEqual({adapterId:'feishu',accountId:'ou_owner',channelId:source.channelId})
  for (const wrong of [{accountId:intl}, {accountId:'ou_owner'}, {adapterId:'feishu'}, {channelId:'unverified'}]) {
    expect(channel.backgroundSource!({...source,...wrong})).toBeUndefined()
  }
  expect(calls()).toHaveLength(5)
  expect(channel.nativeAccount!('ou_owner')).toBeUndefined()
  expect(createFeishuContextChannel().nativeAccount!(accountId)).toBeUndefined()
  await expect(createHumanAccounts(dir).save({ adapterId: source.adapterId, token: 'private' }))
    .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(fetch).not.toHaveBeenCalled()
})

it('distinguishes an empty inventory from unavailable users and unsupported CLI responses', async () => {
  configure({ profiles: [] })
  expect(await channel.accounts!()).toMatchObject({ accountIds: [] })
  configure({ identities: { [self.profile]: { ...self, available: false, tokenStatus: 'missing', onBehalfOf: undefined } } })
  await expect(channel.accounts!()).rejects.toMatchObject({ code: 'FEISHU_CLI_LOGIN_REQUIRED' })
  configure({ identities: { [self.profile]: { unsupportedVersion: true } } })
  await expect(channel.accounts!()).rejects.toMatchObject({ code: 'FEISHU_CLI_READ_UNCONFIRMED' })
  configure({ identities: { [self.profile]: { ...self, appId: 'cli_changed' } } })
  await expect(channel.accounts!()).rejects.toMatchObject({ code: 'FEISHU_CLI_ACCOUNT_MISMATCH' })
  expect(requests().some(call => call.args[2] === chats)).toBe(false)
})

it('retains a known original user through a missing or unreadable credential and resumes via the native refresh path', async () => {
  for (const [tokenStatus, code] of [
    ['missing', 'FEISHU_CLI_CREDENTIAL_MISSING'],
    ['error', 'FEISHU_CLI_CREDENTIAL_UNAVAILABLE'],
    ['not_configured', 'FEISHU_CLI_CONFIG_UNAVAILABLE'],
    ['verify_failed', 'FEISHU_CLI_ACCESS_UNCONFIRMED'],
    [undefined, 'FEISHU_CLI_ACCESS_UNCONFIRMED']
  ]) {
    configure({ identities: { [self.profile]: { ...self, available: false, tokenStatus, hint: 'private hint' } } })
    await expect(channel.collect(source, null, current)).rejects.toMatchObject({ code })
  }
  configure({ identities: { [self.profile]: { ...self, available: false, tokenStatus: 'missing', onBehalfOf: { openId: 'ou_other' } } } })
  await expect(channel.collect(source, null, current)).rejects.toMatchObject({ code: 'FEISHU_CLI_ACCOUNT_MISMATCH' })
  expect(requests()).toEqual([])
  configure({ identities: { [self.profile]: { ...self, tokenStatus: 'needs_refresh' } } })
  await expect(channel.collect(source, null, current)).resolves.toMatchObject({ events: [] })
  expect(requests().map(c => c.args[2])).toEqual([info, messages])
  expect(calls().every(c => c.args.includes(self.profile) && c.args.includes('user'))).toBe(true)
})

it.each([
  ['whoami', undefined, 'config', 'not_configured', 'FEISHU_CLI_CONFIG_UNAVAILABLE'],
  [info, 'user', 'authentication', 'refresh_server_error', 'FEISHU_CLI_REFRESH_UNCONFIRMED'],
  [info, 'user', 'authentication', 'refresh_token_expired', 'FEISHU_CLI_LOGIN_REQUIRED'],
  [messages, 'user', 'authorization', 'missing_scope', 'FEISHU_CLI_PERMISSION_DENIED'],
  [messages, 'user', 'authorization', 'app_scope_not_applied', 'FEISHU_CLI_APP_PERMISSION_DENIED'],
  [messages, 'bot', 'authorization', 'missing_scope', 'FEISHU_CLI_ACCESS_UNCONFIRMED'],
  [messages, 'user', 'authentication', 'unknown', 'FEISHU_CLI_ACCESS_UNCONFIRMED']
])('classifies the original CLI receipt at %s under %s (%s/%s) without quoting private stderr', async (failAt, actor, type, subtype, code) => {
  configure({ failAt, actor, failure: { type, subtype } })
  const attempt = channel.collect(source, null, current)
  await expect(attempt).rejects.toMatchObject({ code })
  const error = await attempt.catch(e => e)
  const issue = contextCollectionIssue(error)
  expect(issue).toBeTruthy()
  expect(String(error) + issue).not.toContain('private')
  if (failAt !== messages) expect(requests().some(c => c.args[2] === messages)).toBe(false)
})

it('preserves CLI cooldowns only from retryable native rate limit receipts without scheduling login', async () => {
  const failure = { type: 'api', subtype: 'rate_limit', retryable: true, retry_after_seconds: 125 }
  configure({ failAt: messages, actor: 'user', exit: 1, failure })
  await expect(channel.collect(source, null, current)).rejects.toMatchObject({ retryAt: Date.now() + 125_000 })
  configure({ failAt: messages, actor: 'user', exit: 1, failure: { ...failure, retryable: false } })
  await expect(channel.collect(source, null, current)).rejects.not.toHaveProperty('retryAt')
})

it('keeps an oversized or conflicting diagnostic ambiguous and never relies on exit 3 alone', async () => {
  for (const prefix of ['x'.repeat(17_000), '{"ok":false}']) {
    configure({ failAt: info, actor: 'user', prefix, failure: { type: 'authentication', subtype: 'refresh_token_expired' } })
    await expect(channel.collect(source, null, current)).rejects.toMatchObject({ code: 'FEISHU_CLI_ACCESS_UNCONFIRMED' })
  }
  rmSync(join(dir, 'config.json'))
  configure()
  await expect(channel.collect(source, null, current)).rejects.toMatchObject({ code: 'FEISHU_CLI_CONFIG_UNAVAILABLE' })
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

const groupPage = (chats: unknown, next?: string) => configure({ reply: {
  ok: true, identity: 'user', data: { chats, total: chats === null ? 0 : 10, has_more: !!next, page_token: next }
} })

it('searches chatted contacts by name and exposes only native private chats in the original profile', async () => {
  const row = { localized_name: '同名', open_id: 'ou_peer', email: 'private', p2p_chat_id: 'oc_peer', has_chatted: true }
  const contacts = (users: unknown[], has_more = false) => configure({ reply: { ok: true, identity: 'user', data: { users, has_more } } })
  contacts([row, { ...row, p2p_chat_id: '', has_chatted: false }, { ...row, p2p_chat_id: 'oc_second' },
    { ...row, p2p_chat_id: 'oc_anon', localized_name: row.open_id }], true)
  const search = (check = current) => channel.searchDirect!(accountId, 'ming', check)
  await expect(search()).resolves.toEqual({ conversations: [
    { name: '同名', channelId: 'oc_peer' }, { name: '同名', channelId: 'oc_second' }, { channelId: 'oc_anon' }
  ], refine: true })
  const invocations = () => calls().filter(c => c.args[0] === 'contact').map(c => c.args)
  expect(invocations()).toEqual([['contact', '+search-user', '--as', 'user', '--profile', self.profile,
    '--json', '--jq', '.', '--query', 'ming', '--has-chatted', '--page-size', '30']])
  await expect(search(async () => { throw Error('revoked') })).rejects.toThrow('revoked')
  expect(invocations()).toHaveLength(1)
  contacts([row, { ...row, p2p_chat_id: '' }, { ...row, p2p_chat_id: 'ou_peer' },
    { ...row, has_chatted: false, p2p_chat_id: 'oc_unconfirmed' }])
  await expect(search()).resolves.toEqual({ conversations: [{ name: '同名', channelId: 'oc_peer' }], partial: true })
  contacts([])
  await expect(search()).resolves.toEqual({ conversations: [] })
  for (const users of [[{ ...row, has_chatted: false }], [{ ...row, p2p_chat_id: 'ou_peer' }], Array(31).fill(row)]) {
    contacts(users)
    await expect(search()).rejects.toMatchObject({ code: 'CONTEXT_DISCOVERY_INVALID' })
  }
  expect(requests().every(c => c.args[2] === info)).toBe(true)
})

it('searches joined groups natively, preserving pinyin hits, same-name IDs, order and exact pagination', async () => {
  groupPage([{ chat_id: 'oc_b', name: '设计组', owner_id: 'private' }, { chat_id: 'oc_a', name: '设计组' }], 'g-next')
  const recheck = vi.fn(current)
  const first = await channel.searchGroups!(accountId, 'sheji', undefined, recheck)
  expect(first).toEqual({ conversations: [{ channelId: 'oc_b', name: '设计组' }, { channelId: 'oc_a', name: '设计组' }], next: 'g-next' })
  expect(recheck).toHaveBeenCalledOnce()
  groupPage(null)
  expect(await channel.searchGroups!(accountId, 'sheji', first.next!, current)).toEqual({ conversations: [], next: null })
  const args = ['im', '+chat-search', '--as', 'user', '--profile', self.profile, '--json', '--jq', '.', '--query', 'sheji',
    '--search-types', 'private,public_joined,external', '--page-size', '50']
  expect(calls().filter(c => c.args[0] === 'im').map(c => c.args)).toEqual([args, [...args, '--page-token', 'g-next']])
  expect(requests().map(c => c.args[2])).toEqual([info, info])
})

it('never starts native search when authorization is revoked and rejects a changed profile after reading', async () => {
  const search = (check = current) => channel.searchGroups!(accountId, 'team', undefined, check)
  await expect(search(async () => { throw Error('revoked') })).rejects.toThrow('revoked')
  await expect(search(async () => {
    writeFileSync(join(dir, 'new-config'), 'replacement')
    renameSync(join(dir, 'new-config'), join(dir, 'config.json'))
  })).rejects.toMatchObject({ code: 'FEISHU_CLI_ACCOUNT_MISMATCH' })
  expect(calls().some(c => c.args[0] === 'im')).toBe(false)
  configure({ change: true, reply: { ok: true, identity: 'user', data: { chats: [], has_more: false } } })
  await expect(search()).rejects.toMatchObject({ code: 'FEISHU_CLI_ACCOUNT_MISMATCH' })
  expect(requests().some(c => c.args[2] === chats)).toBe(false)
})

it('rejects ambiguous or oversized search pages without enumerating the directory', async () => {
  for (const data of [{ chats: [], has_more: true }, { chats: null, has_more: false },
    { chats: [], has_more: false, notice: 'keyword limited' }, { chats: [{ chat_id: 'ou_peer' }], has_more: false },
    { chats: Array.from({ length: 51 }, (_, index) => ({ chat_id: 'oc_' + index })), has_more: false }]) {
    configure({ reply: { ok: true, identity: 'user', data } })
    await expect(channel.searchGroups!(accountId, 'Room', undefined, current)).rejects.toMatchObject({ code: 'CONTEXT_DISCOVERY_INVALID' })
  }
  expect(requests().every(c => c.args[2] === info)).toBe(true)
})

it('starts a seven-day CLI window and keeps a root-only reply separate from a direct parent', async () => {
  const now = Math.floor(Date.now() / 1000)
  const cursor = channel.openWindow!(source, null)
  page([{ ...row, root_id: 'om_root' }])
  const { events } = await channel.collect(source, cursor, current)
  expect(requests().find(c => c.args[2] === messages)?.params)
    .toMatchObject({ start_time: String(now - 7 * 86_400), end_time: String(now) })
  expect(events[0]?.threadId).toBe('om_root')
  expect(events[0]?.parentId).toBeUndefined()
})

it('projects one localized card from the verified CLI page without fetching links or other identities', async () => {
  const content = JSON.stringify({
    header: { title: { tag: 'plain_text', i18n: { en_us: 'Report', zh_cn: '周报' } } },
    i18n_elements: {
      en_us: [{ tag: 'markdown', content: 'Other version' }],
      zh_cn: [{ tag: 'markdown', content: '[进展](https://example.org/report)' }, { tag: 'img', img_key: 'img_chart' }]
    }
  })
  page([{ ...row, msg_type: 'interactive', body: { content },
    sender: { ...row.sender, sender_i18n_names: { en_us: 'Jane', zh_cn: '小张' } } }])
  const { events } = await channel.collect(source, null, current)
  expect(events[0]).toMatchObject({ senderId: row.sender.id, senderName: '小张', text: content, resources: ['img_chart'] })
  const parts = channel.messageParts!(events[0]!)!
  expect(parts).toEqual([
    { kind: 'text', text: '周报\n' },
    { kind: 'text', format: 'markdown', text: '[进展](https://example.org/report)' },
    { kind: 'text', text: '\n' },
    { kind: 'image', resourceId: 'img_chart' }
  ])
  expect(requests().map(c => c.args[2])).toEqual([info, messages])
  expect(fetch).not.toHaveBeenCalled()
})

it('displays native mention labels from a CLI page without changing text or looking up users', async () => {
  const text = '@_user_1, @_user_10, @_all → @_user_4'
  page([{ ...row, body: { content: JSON.stringify({ text }) }, mentions: [
    { key: '@_user_1', id: 'ou_one', name: '  甲  ' }, { key: '@_user_10', id: 'ou_ten', name: '@乙' },
    { key: '@_all', id: '' }
  ] }])
  const { events } = await channel.collect(source, null, current)
  expect(events[0]).toMatchObject({ text, mentions: ['ou_one', 'ou_ten'] })
  expect(channel.messageParts!(events[0]!)).toEqual([{ kind: 'text', text: '@甲, @乙, @all → @_user_4' }])
  expect(requests().map(c => c.args[2])).toEqual([info, messages])
  expect(fetch).not.toHaveBeenCalled()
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
    start_time: String(eventSecond), end_time: String(eventSecond + 1), card_msg_content_type: 'user_card_content', with_sender_name: 'true' }
  expect(requests().map(c => c.args[2])).toEqual([info, messages, info, messages])
  expect(requests().filter(c => c.args[2] === messages).map(c => c.params)).toEqual([q, { ...q, page_token: 'secret-next' }])
  expect(calls().flatMap(c => c.args)).not.toContain('secret-next')
  await expect(channel.collect({ ...source, accountId: 'feishu:other:cli_work:ou_owner' }, first.cursor, current)).rejects.toThrow()
  expect(requests()).toHaveLength(4)
})

it('requires an exact source and refuses account changes, and a missing authority before any chat read', async () => {
  for (const override of [{ adapterId: 'feishu' }, { channelId: 'oc_chat?extra=1' }, { accountId: '工作' }, { accountId: 'ou_owner' }])
    await expect(channel.collect({ ...source, ...override }, null, current)).rejects.toMatchObject({ code: 'FEISHU_CLI_SOURCE_INVALID' })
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
    code: 'FEISHU_CLI_ACCESS_UNCONFIRMED', message: expect.not.stringContaining('private')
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

it('rechecks later topics with one authenticated CLI batch and rejects a profile swap', async () => {
  const saved = [{ id:row.message_id, at, senderId:row.sender.id }]
  const item = { ...row, thread_id:'omt_later' }
  const read = () => channel.recheckTopics!(source, saved, current, new AbortController().signal)
  page([item])
  await expect(read()).resolves.toEqual([{ id:row.message_id, threadId:'omt_later' }])
  expect(requests().map(call => call.args[2])).toEqual([info, messages + '/mget'])
  expect(requests().at(-1)?.params).toMatchObject({message_ids:[row.message_id], user_id_type:'open_id'})
  configure({ change:true, reply:{ ok:true, identity:'user', data:{ items:[item] } } })
  await expect(read()).rejects.toMatchObject({ code:'FEISHU_CLI_ACCOUNT_MISMATCH' })
  expect(fetch).not.toHaveBeenCalled()
})

it('reads topics only through the original CLI user and pins every raw GET to the verified chat and thread', async () => {
  const anchor = { id: row.message_id, threadId: 'om_native' }
  page([{ ...row, thread_id: anchor.threadId }], 'next-page')
  const check = vi.fn(current)
  const first = await channel.collectTopic!(source, anchor, null, check)
  expect(first).toMatchObject({ more: true, events: [{ threadId: anchor.threadId, text: '你好' }] })
  expect(check).toHaveBeenCalledTimes(2)
  expect(requests().map(c => c.args[2])).toEqual([info, messages + '/' + anchor.id, messages])
  const reply = { ...row, message_id: 'om_reply', thread_id: anchor.threadId, parent_id: anchor.id }
  page([reply])
  const last = await channel.collectTopic!(source, anchor, first.cursor, check)
  expect(last).toMatchObject({ more: false, events: [{ id: 'om_reply', threadId: anchor.threadId, parentId: anchor.id }] })
  expect(check).toHaveBeenCalledTimes(3)
  expect(requests().map(c => c.args[2])).toEqual([info, messages + '/' + anchor.id, messages, info, messages])
  expect(requests().at(-1)?.params).toEqual({ container_id_type: 'thread', container_id: anchor.threadId,
    page_token: 'next-page', sort_type: 'ByCreateTimeAsc', page_size: '50', with_sender_name: 'true', card_msg_content_type: 'user_card_content' })
  expect(requests().every(c => c.args[1] === 'GET' && c.args.includes(self.profile) && c.args.includes('user'))).toBe(true)
  expect(fetch).not.toHaveBeenCalled()
})

it('rejects a topic page if the CLI account changes while verifying the original anchor', async () => {
  const anchor = { id: row.message_id, threadId: 'omt_saved' }
  configure({ change: true, reply: { ok: true, identity: 'user', data: { items: [{ ...row, thread_id: anchor.threadId }] } } })
  await expect(channel.collectTopic!(source, anchor, null, current)).rejects.toMatchObject({ code: 'FEISHU_CLI_ACCOUNT_MISMATCH' })
  expect(requests().map(c => c.args[2])).toEqual([info, messages + '/' + anchor.id])
})

it('requests only the selected users in one contact page under the verified CLI profile', async () => {
  configure({reply: {ok:true, identity:'user', data:{items:[
    { open_id:'ou_first', name:'First', email:'unneeded', avatar:{avatar_72:'https://external.invalid/sender'} },
    { open_id:'ou_other', name:'Unrelated' }
  ]}}})
  const rows = await channel.senderProfiles!(source,['ou_first','ou_second','ou_first','system','app_1'],current,new AbortController().signal)
  expect(rows).toEqual([{senderId:'ou_first',name:'First'}])
  const batches = requests().filter(q => q.args[2] === '/open-apis/contact/v3/users/batch')
  expect(batches).toHaveLength(1)
  expect(batches[0]?.params).toEqual({user_id_type:'open_id',user_ids:['ou_first','ou_second']})
  expect(batches[0]?.args).toContain(self.profile)
  configure({change:true,reply:{ok:true,identity:'user',data:{items:[{open_id:'ou_first',name:'After change'}]}}})
  await expect(channel.senderProfiles!(source,['ou_first'],current,new AbortController().signal)).rejects.toThrow()
})

it('reads the CLI message and the sender thumbnail under one account without forwarding any URL or token', async () => {
  const content = JSON.stringify({content:[[
    {tag:'text',text:'请 @_user_1 检查 '},
    {tag:'md',text:'<at user_id="ou_peer"></at>'}
  ]]})
  page([{...row,msg_type:'post',body:{content},sender:{...row.sender,sender_name:'Author'},
    mentions:[{id:'ou_peer',key:'@_user_1',id_type:'open_id',name:'林'}]}])
  const {events} = await channel.collect(source,null,current)
  const event = events[0]!
  expect(event).toMatchObject({senderId:'ou_author',senderName:'Author',text:content,mentions:['ou_peer']})
  const mention = {kind:'text',text:'@林',style:{role:'mention',mentionId:'ou_peer'}}
  expect(channel.messageParts!(event,'structured')).toEqual([
    {kind:'text',text:'请 '},mention,{kind:'text',text:' 检查 '},mention
  ])
  expect(fetch).not.toHaveBeenCalled()

  const cdn = 'https://s16-imfile-sg.feishucdn.com/static-resource/v1/'
  configure({reply:{ok:true,identity:'user',data:{items:[{
    open_id:'ou_author',name:'Author',avatar:{
      avatar_72:'https://untrusted.invalid/not-a-native-image',avatar_240:cdn+'broken~?auth=secret',
      avatar_640:cdn+'broken~?size=640',avatar_origin:cdn+'small~?token=secret'
    }
  }]}}})
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  vi.mocked(fetch).mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(
    new Response(Buffer.from(png,'base64'),{headers:{'content-type':'image/png'}}))
  const rows = await channel.senderProfiles!(source,[event.senderId],current,new AbortController().signal)
  expect(rows).toEqual([{senderId:'ou_author',name:'Author',avatarDataUrl:'data:image/png;base64,'+png}])
  expect(requests().map(c=>c.args[2])).toEqual([info,messages,info,'/open-apis/contact/v3/users/batch'])
  const request = requests().at(-1)!
  expect(request.args).toEqual(['api','GET','/open-apis/contact/v3/users/batch',
    '--as','user','--profile',self.profile,'--json','--jq','.','--params','-'])
  expect(request.params).toEqual({user_id_type:'open_id',user_ids:['ou_author']})
  expect(vi.mocked(fetch).mock.calls.map(([url])=>String(url))).toEqual(
    ['broken','small'].map(key=>cdn+key+'~?image_size=96x96&quality=80&format=jpeg'))
  for (const [,init] of vi.mocked(fetch).mock.calls) {
    expect(init).toMatchObject({credentials:'omit',redirect:'error'})
    expect(init?.headers).toBeUndefined()
  }
  const profile = await channel.senderProfiles!(source,[event.senderId],current,new AbortController().signal,
    {skipAvatarFor:[event.senderId]})
  expect(profile).toEqual([{senderId:'ou_author',name:'Author'}])
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('opens all available history without touching the account until the first read', async () => {
  const cursor = channel.openLiveWindow!(source, 0)
  expect(calls()).toEqual([])
  await channel.collect(source, cursor, current)
  expect(requests()[1]?.params).toMatchObject({ start_time: '0', end_time: String(Math.floor(Date.now() / 1000)) })
})

const video = {
  id: 'om_clip', at, kind: 'video' as const, senderId: 'ou_author',
  text: JSON.stringify({ file_name: 'clip.mov', file_key: 'file_video', image_key: 'img_cover' }),
  resources: ['file_video', 'img_cover']
}
const clip = Buffer.from('0000001466747970717420200000000071742020', 'hex')
const cover = Buffer.from('89504e470d0a1a0a', 'hex')

it('collects a video and downloads the movie and its cover separately as the original CLI user', async () => {
  page([{ ...row, message_id: video.id, msg_type: 'media', body: { content: video.text } }])
  const { events } = await channel.collect(source, null, current)
  expect(events[0]).toMatchObject(video)
  const verify = vi.fn(current)
  for (const [key, type, bytes, output] of [
    ['file_video', 'file', clip, 'resource.mov'],
    ['img_cover', 'image', cover, 'resource.png']
  ] as const) {
    configure({ output, bytes: bytes.toString('base64') })
    expect(await channel.resource!(source, events[0]!, key, verify)).toEqual(bytes)
    const download = calls().findLast(({ args }) => args[1] === '+messages-resources-download')
    expect(download?.args).toEqual(['im', '+messages-resources-download', '--as', 'user', '--profile', self.profile,
      '--json', '--message-id', video.id, '--file-key', key, '--type', type, '--output', 'resource.bin'])
  }
  expect(verify).toHaveBeenCalledTimes(4)
  expect(fetch).not.toHaveBeenCalled()
})

it.each([
  { receipt: { size_bytes: clip.length + 1 } },
  { receipt: { saved_path: '../resource.bin' } },
  { receipt: { saved_path: join(tmpdir(), 'resource.bin') } },
  { symlink: true }
])('rejects an incomplete or unconfined download even if the requested output exists: %o', async options => {
  configure({ bytes: clip.toString('base64'), ...options })
  await expect(channel.resource!(source, video, 'file_video', current)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
})

it('keeps the original message and the profile pinned throughout the download', async () => {
  configure({ bytes: clip.toString('base64'), change: true })
  await expect(channel.resource!(source, video, 'file_other', current)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(calls().filter(call => call.args[0] === 'im')).toHaveLength(0)
  await expect(channel.resource!(source, video, 'file_video', current)).rejects.toMatchObject({ code: 'FEISHU_CLI_ACCOUNT_MISMATCH' })
})

it('separates confirmed permission denial from an unconfirmed download without reflecting CLI details', async () => {
  const error = { type: 'authorization', subtype: 'missing_scope', message: 'private account', hint: 'private link' }
  configure({ error: { ok: false, identity: 'user', error } })
  await expect(channel.resource!(source, video, 'img_cover', current)).rejects.toMatchObject({
    code: 'FEISHU_CLI_ATTACHMENT_DENIED', message: expect.not.stringContaining('private')
  })
  configure({ error: { ok: false, identity: 'user', error: { message: 'private account', type: 'unknown' } } })
  await expect(channel.resource!(source, video, 'img_cover', current)).rejects.toMatchObject({
    code: 'FEISHU_CLI_READ_UNCONFIRMED', message: expect.stringMatching(/^Lark CLI .*attachment.*8 MiB.*Save/u)
  })
})

it.skipIf(process.platform === 'win32')('explains the resource limit when an oversized video hits the local write bound', async () => {
  configure({ overflow: true })
  await expect(channel.resource!(source, video, 'file_video', current)).rejects.toMatchObject({
    code: 'FEISHU_CLI_READ_UNCONFIRMED', message: expect.stringMatching(/8 MiB.*Save/)
  })
})

const outputFolder = () => readFileSync(join(dir, 'output-folder'), 'utf8')
const movie = (controller = new AbortController()) =>
  channel.streamResource!(source, video, 'file_video', current, controller.signal)[Symbol.asyncIterator]()

it('streams an authenticated 9 MiB movie in bounded pulls and removes its private staging directory', async () => {
  configure({ overflow: true, output: 'actual.mov' })
  const stream = channel.streamResource!(source, video, 'file_video', current, new AbortController().signal)
  expect(calls()).toHaveLength(0)
  let offset = 0
  for await (const chunk of stream) {
    expect(chunk.length).toBeGreaterThan(0)
    expect(chunk.length).toBeLessThanOrEqual(256 * 1024)
    expect(Buffer.alloc(chunk.length, 1 + Math.floor(offset / 1048576)).equals(chunk)).toBe(true)
    offset += chunk.length
  }
  expect(offset).toBe(9 * 1024 * 1024)
  expect(existsSync(outputFolder())).toBe(false)
  expect(calls().filter(({args}) => args[1] === '+messages-resources-download')).toHaveLength(1)
  expect(fetch).not.toHaveBeenCalled()
})

it('releases staged bytes on consumer return, profile change and invalid receipt', async () => {
  configure({ overflow: true })
  const first = movie()
  expect((await first.next()).done).toBe(false)
  await first.return!()
  expect(existsSync(outputFolder())).toBe(false)
  const controller = new AbortController()
  const paused = movie(controller)
  expect((await paused.next()).done).toBe(false)
  controller.abort()
  await vi.waitFor(() => expect(existsSync(outputFolder())).toBe(false))
  await expect(paused.next()).rejects.toMatchObject({ name: 'AbortError' })
  const next = movie()
  expect((await next.next()).done).toBe(false)
  writeFileSync(join(dir, 'config.json'), 'changed')
  await expect(next.next()).rejects.toMatchObject({ code: 'FEISHU_CLI_ACCOUNT_MISMATCH' })
  expect(existsSync(outputFolder())).toBe(false)
  configure({ bytes: clip.toString('base64'), receipt: { size_bytes: 1 } })
  await expect(movie().next()).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(existsSync(outputFolder())).toBe(false)
})

it('cancels a running native download before a receipt and cleans up after process exit', async () => {
  configure({ suspend: true, bytes: clip.toString('base64') })
  const controller = new AbortController()
  const pending = movie(controller).next()
  try {
    await vi.waitFor(() => expect(existsSync(join(dir, 'output-folder'))).toBe(true), { timeout: 10_000 })
  } finally {
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  }
  expect(existsSync(outputFolder())).toBe(false)
}, 15_000)

it.skipIf(process.platform === 'win32')('limits native staging during automatic archiving and accepts an exact final partial block', async () => {
  const first = (maxBytes: number) => channel.streamResource!(source, video, 'file_video', current,
    new AbortController().signal, { maxBytes })[Symbol.asyncIterator]()
  configure({ overflow: true })
  await expect(first(2 * 1024 * 1024).next()).rejects.toMatchObject({ code: 'CONTEXT_STAGING_QUOTA' })
  expect(existsSync(join(dir, 'finished-large-write'))).toBe(false)
  expect(existsSync(outputFolder())).toBe(false)
  configure({ bytes: clip.toString('base64') })
  await expect(first(clip.length - 1).next()).rejects.toMatchObject({ code: 'CONTEXT_STAGING_QUOTA' })
  expect(existsSync(outputFolder())).toBe(false)
  const exact = first(clip.length)
  expect((await exact.next()).value).toEqual(clip)
  expect((await exact.next()).done).toBe(true)
  expect(existsSync(outputFolder())).toBe(false)
})

it('distinguishes a single unavailable CLI original from an authorization failure while streaming', async () => {
  const reply = (type: string) => configure({ error: { ok: false, identity: 'user', error: { type } } })
  reply('unavailable')
  await expect(movie().next()).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  reply('authorization')
  await expect(movie().next()).rejects.toMatchObject({ code: 'FEISHU_CLI_ATTACHMENT_DENIED' })
})


it.skipIf(process.platform === 'win32').each(['stalled', 'slow', 'manual'])(
  'observes only growing private files during automatic staging (%s)', async mode => {
    configure({ output: 'resolved.mov', bytes: clip.toString('base64'), awaitFinish: true })
    const controller = new AbortController()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const stream = channel.streamResource!(source, video, 'file_video', current, controller.signal,
      mode === 'manual' ? undefined : { purpose: 'media-archive', maxBytes: 1024 * 1024 })[Symbol.asyncIterator]()
    const pending = stream.next().catch(error => ({ error }))
    try {
      await vi.waitFor(() => expect(existsSync(join(dir, 'output-folder')) &&
        existsSync(join(outputFolder(), 'resolved.mov'))).toBe(true), { timeout: 10_000 })
      const output = join(outputFolder(), 'resolved.mov')
      const outside = join(dir, 'outside')
      if (mode === 'stalled') {
        writeFileSync(outside, 'private')
        symlinkSync(outside, join(outputFolder(), 'ignored'))
      }
      // Virtual time advances only the Host's polling interval. The fixture
      // remains a real subprocess with a real staged file and final receipt.
      for (let i = 0; i < 6; i++) {
        if (mode === 'slow') appendFileSync(output, 'x')
        if (mode === 'stalled') appendFileSync(outside, 'x')
        vi.advanceTimersByTime(30_000)
      }
      writeFileSync(join(dir, 'finish'), 'ok')
      if (mode === 'stalled') {
        await expect(pending).resolves.toMatchObject({
          error: { code: 'FEISHU_CLI_READ_UNCONFIRMED', message: expect.stringMatching(/progress.*Retry/) }
        })
        expect(readFileSync(outside, 'utf8')).toBe('privatexxxxxx')
      } else {
        await expect(pending).resolves.toMatchObject({ done: false,
          value: Buffer.concat([clip, Buffer.from(mode === 'slow' ? 'xxxxxx' : '')]) })
        expect((await stream.next()).done).toBe(true)
      }
      expect(existsSync(outputFolder())).toBe(false)
    } finally {
      controller.abort()
      await pending
      await stream.return!()
      vi.useRealTimers()
    }
  }, 15_000)

it('reads native live messages in one pinned CLI profile and rechecks the account after chat lookup', async () => {
  const sender = { id_type: 'open_id', sender_type: 'user', id: 'ou_owner' }
  const message = { ...row, sender, body: { content: '{"text":"@_user_1 !swarm 评审"}' },
    mentions: [{ key: '@_user_1', id_type: 'open_id', id: sender.id }] }
  const peer = { ...message, sender: { ...sender, id: 'ou_other' }, message_id: 'om_peer' }
  const items = [message, peer, { ...peer, message_id: 'om_group', mentions: [] },
    { ...peer, message_id: 'om_all', mentions: [{ key: '@_all', id: '' }] }]
  const setup = { reply: { ok: true, identity: 'user', data: { items, has_more: false } }, chat: { chat_mode: 'group' } }
  configure(setup)
  const read = (guard = current) => channel.collect(source, channel.openLiveWindow!(source, at), guard, undefined, { automation: true })
  const page = await read()
  expect(page.events.map(item => item.automationEvent)).toEqual(['command', 'mention', 'group', 'broadcast'])
  expect(page.events[0]).toMatchObject({ senderId: 'ou_owner', automationKey: '!swarm' })
  expect(requests().map(call => call.args[2])).toEqual([info, messages, chats + '/oc_chat'])
  expect(calls().filter(call => call.args[0] === 'whoami')).toHaveLength(3)
  expect(fetch).not.toHaveBeenCalled()
  configure({ ...setup, chat: { chat_mode: 'p2p' } })
  expect((await read()).events.map(item => item.automationEvent)).toEqual(['command','direct','direct','direct'])
  configure({ ...setup, changeAtChat: true })
  await expect(read()).rejects.toMatchObject({ code: 'FEISHU_CLI_ACCOUNT_MISMATCH' })
  configure(setup)
  await expect(read(vi.fn(current).mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('revoked')))).rejects.toThrow('revoked')
  expect(requests().at(-1)?.args[2]).toBe(messages)
  const before = requests().length
  expect((await channel.collect(source, null, current)).events.every(item => !item.automationEvent)).toBe(true)
  expect(requests()).toHaveLength(before + 2)
})

it('searches only the authorized CLI inbox lane and checks raw originals under the pinned user identity', async () => {
  const sender = { id_type:'open_id', sender_type:'user', id:'ou_owner' }
  const original = { ...row, sender, body:{content:'{"text":"@_user_1 !swarm 开始"}'},
    mentions:[{key:'@_user_1',id_type:'open_id',id:sender.id}] }
  const search = {items:[{meta_data:{chat_id:row.chat_id,message_id:row.message_id,from_id:sender.id}}],has_more:false}
  const config = { search, reply:{ok:true,identity:'user',data:{items:[original]}} }
  configure(config)
  const result = await channel.discoverAutomation!(accountId,['command'],at,null,current)
  expect(result).toMatchObject({items:[{source,event:{id:row.message_id,automationEvent:'command',automationKey:'!swarm'}}],
    more:false,cursor:null})
  const [,query,receipt] = requests()
  expect(requests()).toHaveLength(3)
  expect(query?.args.slice(0,3)).toEqual(['api','POST',messages+'/search'])
  expect(JSON.parse(query!.args.at(-1)!)).toEqual({query:'',filter:{from_ids:['ou_owner'],at_chatter_ids:['ou_owner'],
    from_types:['user'],time_range:{start_time:new Date(eventSecond*1000).toISOString().replace('.000Z','+00:00'),
      end_time:new Date((eventSecond+11)*1000).toISOString().replace('.000Z','+00:00')}}})
  expect(receipt?.args.slice(0,3)).toEqual(['api','GET',messages+'/mget'])
  expect(receipt?.params).toMatchObject({message_ids:[row.message_id]})
  expect(fetch).not.toHaveBeenCalled()
  configure({...config,change:true})
  await expect(channel.discoverAutomation!(accountId,['command'],at,null,current))
    .rejects.toMatchObject({code:'FEISHU_CLI_ACCOUNT_MISMATCH'})
  expect(requests().at(-1)?.args[2]).toBe(messages+'/search')
})

it('delivers one native CLI owner command through the private Host and rechecks its original before dispatch', async () => {
  const f = hostFixture(true, accountId, undefined, [channel])
  const dispatch = vi.fn<HookDestination['threads']['dispatch']>(async (_work, _prompt, tick, check,
    _report, _path, _authorize, _origin, _agent, verify) => {
    await check()
    await verify!('private')
    return { conversationId:'main', agentSessionId:'private', messageId:tick.operationId }
  })
  const threads = { dispatch, validateDestination:vi.fn(async()=>{}), isDispatching:()=>false,
    inspectOccurrence:vi.fn(), reconcileOccurrence:vi.fn(), readHistory:vi.fn() }
  f.host.runner.start({threads,resource:async()=>({path:'/homes'})})
  vi.mocked(Date.now).mockReturnValue(at-100)
  const grant = {subscriptionId:'cli-live',target}
  await f.host.owner.call('context.subscribe',{...grant,userId:'local',source},person)
  await f.host.automationHooks.call('automation.hook',{...grant,enabled:true,rule:{
    event:'command',destination:{kind:'mote'},prompt:'Review',revision:0,debounceMs:0,maxWaitMs:1000,
    triage:{followUpMs:60000,shortcuts:[{key:'!swarm',prompt:'Coordinate.'}]}
  }},person)
  const sender = {id_type:'open_id',sender_type:'user',id:self.onBehalfOf.openId}
  const original = { ...row,sender,mentions:[{id:sender.id,id_type:'open_id',key:'@_user_1'}],
    body:{content:'{"text":"@_user_1 !swarm private original"}'} }
  configure({chat:{chat_mode:'group'},reply:{ok:true,identity:'user',data:{
    has_more:false,items:[original,{...original,message_id:'om_peer',sender:{...sender,id:'ou_other'}},
      {...original,message_id:'om_literal',mentions:[]}]
  }}})
  vi.mocked(Date.now).mockReturnValue(at+2000)
  await f.host.runner.poll()
  await f.host.runner.poll()
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(dispatch.mock.calls[0]![1]).toContain('Coordinate.')
  expect(dispatch.mock.calls[0]![1]).not.toContain('private original')
  const history = await f.history()
  expect(history.events).toMatchObject([{execution:{event:'command',count:1,status:'accepted'}}])
  const receiptId = history.events[0]!.id
  const hits = await f.host.automationHooks.call('automation.hits',{target,receiptId},person)
  const hit = await f.host.automationHooks.call('automation.hit',{target,receiptId,sequence:hits.items[0]!.sequence},person)
  expect(hit.event).toMatchObject({id:row.message_id,senderId:sender.id})
  expect(hit.event).not.toHaveProperty('automationKey')
  expect(requests().filter(call=>call.args[2]===messages)).toHaveLength(2)
  expect(fetch).not.toHaveBeenCalled()
})

it('takes the latest CLI page first and finds a later withdrawal in the same incremental request',async()=>{
  const scheduled={automation:false,preferLatest:true} as const
  page([row])
  const first=await channel.collect(source,channel.openWindow!(source,null),current,undefined,scheduled)
  expect(first.events[0]).toMatchObject({text:'你好'})
  vi.mocked(Date.now).mockReturnValue(Date.now()+15_000)
  page([{...row,deleted:true,update_time:String(Date.now()-1000)}])
  const next=await createFeishuCliContextChannel().collect(source,first.cursor,current,undefined,scheduled)
  expect(next.events).toMatchObject([{id:row.message_id,deleted:true,text:''}])
  expect(requests().map(r=>r.args[2])).toEqual([info,messages,info,messages])
  expect(requests()[1]?.params.sort_type).toBe('ByCreateTimeDesc')
  expect(requests()[3]?.params).toMatchObject({sort_type:'ByCreateTimeDesc',start_time:String(eventSecond)})
  expect(fetch).not.toHaveBeenCalled()
})
