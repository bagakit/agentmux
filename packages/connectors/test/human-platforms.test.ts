import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentContextCapabilities, createFeishuContextChannel, createSlackContextChannel, createUserContextChannels } from '../src/index.js'

const syncSecond = 20_000 * 86_400
const historySecond = syncSecond - 30 * 86_400
const slack = { adapterId: 'slack', accountId: 'T01:W02', channelId: 'D03' }
const feishu = { adapterId: 'feishu', accountId: 'ou_owner', channelId: 'oc_room' }
const auth = { ok: true, team_id: 'T01', user_id: 'W02' }
const transport = vi.fn<typeof fetch>()
const current = async () => {}
const ack = (data: unknown) => transport.mockResolvedValueOnce(Response.json(data))
const url = (call: number) => new URL(String(transport.mock.calls[call]![0]))
const message = (ts: string) => ({ type: 'message', ts, user: 'U10', text: 'plain' })
const slackPage = (messages: unknown[], next_cursor = '') => {
  ack(auth)
  ack({ ok: true, messages, has_more: !!next_cursor, response_metadata: { next_cursor } })
}
let directory: string, file: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'human-platforms-'))
  file = join(directory, 'slack-user-token')
  writeFileSync(file, 'xoxp-first\n', { mode: 0o600 })
  writeFileSync(join(directory, 'feishu-user-token'), 'feishu-demo', { mode: 0o600 })
  vi.stubEnv('AGENTMUX_SLACK_USER_TOKEN_FILE', undefined)
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', undefined)
  vi.stubGlobal('fetch', transport.mockReset())
  vi.spyOn(Date, 'now').mockReturnValue(syncSecond * 1000)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true })
})

it('discovers both identities from the actual built-ins without opening a connection or requiring credentials', () => {
  const channels = createUserContextChannels(join(directory, 'empty'))
  expect(channels.map(({ adapterId, capabilities }) => ({ adapterId, capabilities }))).toEqual([
    { adapterId: 'feishu', capabilities: ['account', 'history', 'range', 'edits', 'deletions', 'send'] },
    { adapterId: 'slack', capabilities: ['account', 'history', 'range', 'edits'] }
  ])
  expect(channels.find(item => item.adapterId === 'slack')?.send).toBeUndefined()
  expect(channels.find(item => item.adapterId === 'feishu')?.send).toBeTypeOf('function')
  expect(agentContextCapabilities()).toEqual([
    ...['feishu', 'discord', 'telegram'].map(adapterId => ({ adapterId, identity: 'agent', capabilities: ['ingress','publish','rooms','api'] })),
    { adapterId: 'slack', identity: 'agent', capabilities: ['ingress','publish','rooms'] }
  ])
  expect(transport).not.toHaveBeenCalled()
})

it('binds a Slack user and team for one operation and never crosses the two user-token files', async () => {
  const channel = createSlackContextChannel(directory)
  ack(auth)
  await expect(channel.account()).resolves.toBe(slack.accountId)
  expect(transport).toHaveBeenCalledTimes(1)
  slackPage([message(`${syncSecond - 1}.999991`)])
  const source = { ...slack }
  const check = vi.fn(async () => {
    expect(transport).toHaveBeenCalledTimes(2)
    writeFileSync(file, 'xoxp-second')
    source.channelId = 'C99'
  })
  const page = await channel.collect(source, null, check)
  expect(check).toHaveBeenCalledOnce()
  expect(transport).toHaveBeenCalledTimes(3)
  expect(url(1).href).toBe('https://slack.com/api/auth.test')
  expect(url(2).origin + url(2).pathname).toBe('https://slack.com/api/conversations.history')
  expect(Object.fromEntries(url(2).searchParams)).toMatchObject({ channel: 'D03', inclusive: 'true', limit: '15' })
  for (const [index, [target, init]] of transport.mock.calls.entries()) {
    expect(init).toMatchObject({ redirect: 'error', method: index === 2 ? 'GET' : 'POST', headers: { authorization: 'Bearer xoxp-first' } })
    expect(String(target)).not.toContain('xoxp-')
  }
  expect(JSON.stringify(page)).not.toContain('xoxp-')
  ack({ ...auth, team_id: 'T88' })
  await expect(channel.collect(slack, page.cursor, current)).rejects.toMatchObject({ code: 'SLACK_CONTEXT_ACCOUNT_MISMATCH' })
  ack({ ...auth, user_id: 'U99' })
  await expect(channel.collect(slack, null, current)).rejects.toMatchObject({ code: 'SLACK_CONTEXT_ACCOUNT_MISMATCH' })
  expect(transport).toHaveBeenCalledTimes(5)
  expect(transport.mock.calls[3]?.[1]?.headers).toEqual({ authorization: 'Bearer xoxp-second' })
  ack({ code: 0, data: { open_id: feishu.accountId } })
  await expect(createFeishuContextChannel(directory).account()).resolves.toBe(feishu.accountId)
  expect(transport.mock.calls[5]?.[1]?.headers).toMatchObject({ authorization: 'Bearer feishu-demo' })
})

it('rejects Bot and shared credentials, malformed destinations and revoked access before reading history', async () => {
  const channel = createSlackContextChannel(directory)
  const collect = () => channel.collect(slack, null, current)
  for (const channelId of ['#general', 'C42?channel=C22', 'U12', '']) {
    await expect(channel.collect({ ...slack, channelId }, null, current)).rejects.toMatchObject({ code: 'SLACK_CONTEXT_SOURCE_INVALID' })
  }
  await expect(channel.collect(feishu, null, current)).rejects.toThrow()
  chmodSync(file, 0o644)
  await expect(collect()).rejects.toThrow()
  chmodSync(file, 0o600)
  const link = join(directory, 'link')
  symlinkSync(file, link)
  vi.stubEnv('AGENTMUX_SLACK_USER_TOKEN_FILE', link)
  await expect(collect()).rejects.toThrow()
  vi.stubEnv('AGENTMUX_SLACK_USER_TOKEN_FILE', file)
  for (const token of ['xoxb-bot', 'xapp-app', 'xoxp-user xapp-extra']) {
    writeFileSync(file, token)
    await expect(collect()).rejects.toMatchObject({ code: 'SLACK_CONTEXT_CREDENTIAL_UNAVAILABLE' })
  }
  expect(transport).not.toHaveBeenCalled()
  writeFileSync(file, 'xoxp-first')
  ack({ ...auth, bot_id: 'B10' })
  await expect(collect()).rejects.toThrow()
  ack({ ok: false, error: 'xoxp-first' })
  await expect(collect()).rejects.toMatchObject({ message: expect.not.stringContaining('xoxp-first') })
  ack(auth)
  await expect(channel.collect(slack, null, async () => { throw Error('revoked') })).rejects.toThrow('revoked')
  const controller = new AbortController()
  ack(auth)
  await expect(channel.collect(slack, null, async () => controller.abort(), controller.signal)).rejects.toThrow()
  expect(transport.mock.calls.map(([target]) => String(target))).toEqual(Array(4).fill('https://slack.com/api/auth.test'))
})

it('freezes a precise Slack range across restarts, including short pages and edits with distinct same-ms IDs', async () => {
  const range = { from: historySecond * 1000 + 1, to: historySecond * 1000 + 124 }
  const open = () => createSlackContextChannel(directory)
  const initial = open().openWindow!(slack, null, range)
  const edited = { ...message(`${historySecond}.001111`), text: 'changed', edited: { ts: `${historySecond + 1}.123999`, user: 'U10' } }
  const file = { type: 'message', bot_id: 'B20', ts: `${historySecond}.001222`, files: [{ id: 'F99' }], thread_ts: `${historySecond - 1}.002000` }
  slackPage([message(`${historySecond}.124000`), message(`${historySecond}.123999`), file, edited, message(`${historySecond}.000999`)], 'next=+/')
  const first = await open().collect(slack, initial, current)
  expect(first.events).toEqual([
    { id: edited.ts, kind: 'text', senderId: 'U10', at: range.from, updatedAt: historySecond * 1000 + 1_123, text: 'changed' },
    { id: file.ts, kind: 'file', senderId: 'B20', at: range.from, text: '', resources: ['F99'], threadId: file.thread_ts, parentId: file.thread_ts },
    { id: `${historySecond}.123999`, kind: 'text', senderId: 'U10', at: range.to - 1, text: 'plain' }
  ])
  expect(first.more).toBe(true)
  const query = Object.fromEntries(url(1).searchParams)
  expect(query).toEqual({ channel: 'D03', oldest: `${historySecond}.001000`, latest: `${historySecond}.123999`, inclusive: 'true', limit: '15' })
  vi.mocked(Date.now).mockReturnValue(Date.now() + 3_600_000)
  expect(open().openWindow!(slack, first.cursor)).toBe(initial)
  await expect(open().collect({ ...slack, channelId: 'G88' }, first.cursor, current)).rejects.toThrow()
  await expect(open().collect({ ...slack, accountId: 'T88:W02' }, first.cursor, current)).rejects.toThrow()
  expect(transport).toHaveBeenCalledTimes(2)
  slackPage([edited])
  const last = await open().collect(slack, first.cursor, current)
  expect(Object.fromEntries(url(3).searchParams)).toEqual({ ...query, cursor: 'next=+/' })
  expect(last.events).toEqual(first.events.slice(0,1))
  expect(last.more).toBe(false)
  await expect(open().collect(slack, last.cursor, current)).rejects.toThrow()
  expect(transport).toHaveBeenCalledTimes(4)
})

it('keeps Slack page count and checkpoints bounded and retries the same window after rate limiting', async () => {
  const open = () => createSlackContextChannel(directory)
  let cursor = open().openWindow!(slack, null)
  const lengths: number[] = []
  for (let i = 0; i < 40; i++) {
    slackPage([], String(i).padStart(3, '0'))
    const page = await open().collect(slack, cursor, current)
    expect(page.more).toBe(true)
    cursor = page.cursor
    lengths.push(cursor.length)
  }
  expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1)
  expect(transport).toHaveBeenCalledTimes(80)
  expect(Object.fromEntries(url(1).searchParams)).toMatchObject({ oldest: `${syncSecond - 86_400}.000000`, latest: `${syncSecond - 1}.999999` })
  ack(auth)
  transport.mockResolvedValueOnce(new Response('busy', { status: 429, headers: { 'retry-after': '60' } }))
  await expect(open().collect(slack, cursor, current)).rejects.toMatchObject({ code: 'SLACK_RATE_LIMITED', retrySeconds: 60 })
  expect(transport).toHaveBeenCalledTimes(82)
  slackPage([], '039')
  await expect(open().collect(slack, cursor, current)).rejects.toMatchObject({ code: 'SLACK_CONTEXT_PAGE_INVALID' })
  slackPage([])
  expect((await open().collect(slack, cursor, current)).more).toBe(false)
  expect(url(85).href).toEqual(url(81).href)
  expect(transport).toHaveBeenCalledTimes(86)
})

it.each([
  { messages: [{ ...message('1.001000'), channel: 'C99' }] },
  { messages: [{ ...message('1.001000'), edited: { ts: 'unknown' } }] },
  { messages: [message('not-a-ts')] },
  { messages: Array(16).fill(message('1.001000')) },
  { messages: [], has_more: true },
  { messages: [], response_metadata: { next_cursor: 3 } },
  { messages: [], channel: 'G99' }
])('never commits an unconfirmed Slack page or follows a malformed continuation (%#)', async data => {
  ack(auth)
  ack({ ok: true, has_more: false, ...data })
  await expect(createSlackContextChannel(directory).collect(slack, null, current)).rejects.toThrow()
  expect(transport).toHaveBeenCalledTimes(2)
})

it('keeps a Feishu backfill in its original millisecond cut with late signals, revised text and explicit recall', async () => {
  const range = { from: historySecond * 1000 + 11, to: historySecond * 1000 + 1_992 }
  const open = () => createFeishuContextChannel(directory)
  const row = (id: string, at: number, text: string) => ({ message_id: id, create_time: String(at), msg_type: 'text', chat_id: feishu.channelId,
    sender: { id: 'ou_user' }, body: { content: JSON.stringify({ text }) } })
  const page = (items: unknown[], page_token?: string) => {
    ack({ code: 0, data: { open_id: feishu.accountId } })
    ack({ code: 0, data: { items, has_more: !!page_token, page_token } })
  }
  const initial = open().openWindow!(feishu, null, range)
  const original = row('om_1', range.from, 'first')
  const revised = { ...row('om_1', range.from, 'edited'), updated: true, update_time: String(historySecond * 1000 + 3_000) }
  page([row('om_out',range.from - 1,'outside'), original, revised], 'first-next')
  const first = await open().collect(feishu, initial, current)
  expect(first.events.map(event => [event.id,event.at,event.updatedAt,event.text])).toEqual([
    ['om_1',range.from,undefined,'first'], ['om_1',range.from,historySecond * 1000 + 3_000,'edited']
  ])
  const query = Object.fromEntries(url(1).searchParams)
  expect(query).toMatchObject({ start_time: String(historySecond), end_time: String(historySecond + 2) })
  expect(open().openWindow!(feishu, first.cursor)).toEqual(initial)
  vi.mocked(Date.now).mockReturnValue(Date.now() + 100_000)
  page([{ ...original, update_time: String(historySecond * 1000 + 5_000), deleted: true, mentions: [{ id: 'ou_private' }] },
    row('om_late',range.to - 1,'late'), row('om_out',range.to,'outside')])
  const last = await open().collect(feishu,first.cursor,current)
  expect(Object.fromEntries(url(3).searchParams)).toEqual({ ...query, page_token: 'first-next' })
  expect(last.events).toEqual([
    { id: 'om_1', senderId: 'ou_user', kind: 'other', at: range.from, updatedAt: historySecond * 1000 + 5_000, deleted: true, text: '' },
    { id: 'om_late', senderId: 'ou_user', kind: 'text', at: range.to - 1, text: 'late' }
  ])
  expect(last.more).toBe(false)
  page([{ ...original, update_time: 'invalid' }])
  await expect(open().collect(feishu, initial, current)).rejects.toThrow()
  expect(() => open().openWindow!(feishu, null, { from: 1, to: 1 })).toThrow()
})
