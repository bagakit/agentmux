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

it.each(['feishu', 'slack'])('diagnoses local %s setup without disclosing a path or reaching the platform', async id => {
  const variable = 'AGENTMUX_' + id.toUpperCase() + '_USER_TOKEN_FILE'
  const name = id + '-user-token'
  const channel = createUserContextChannels(directory).find(item => item.adapterId === id)!
  const failure = (detail: string, reason: string) => expect(channel.account()).rejects.toMatchObject({
    code: id.toUpperCase() + '_CONTEXT_CREDENTIAL_UNAVAILABLE', detail, message: expect.stringContaining(reason)
  })
  const override = join(directory, 'never-print-private-path')
  vi.stubEnv(variable, override)
  await failure(variable, 'configured personal token file')
  await expect(channel.account()).rejects.toMatchObject({ message: expect.not.stringContaining(override) })
  vi.stubEnv(variable, 'relative-file')
  await failure(variable, 'absolute path')
  vi.stubEnv(variable, undefined)
  const original = join(directory, name)
  chmodSync(original, 0o644)
  await failure(name, '600')
  chmodSync(original, 0o600)
  writeFileSync(original, '')
  await failure(name, 'only one personal token')
  writeFileSync(original, 'Bearer demo-input')
  await failure(name, 'plain text')
  await expect(channel.account()).rejects.toMatchObject({ message: expect.not.stringContaining('demo-input') })
  rmSync(original)
  await failure(name, 'default folder')
  expect(transport).not.toHaveBeenCalled()
})

it('derives display sender IDs only from exact account shapes and never performs an account probe', () => {
  const channels = createUserContextChannels(directory)
  const sender = (id: string, account: string) => channels.find(c=>c.adapterId===id)?.selfSenderId?.(account)
  expect(sender('feishu', 'ou_owner')).toBe('ou_owner')
  expect(sender('feishu-cli', 'feishu:work:cli_demo:ou_owner')).toBe('ou_owner')
  expect(sender('feishu-cli', 'lark:team:cli_demo:ou_global')).toBe('ou_global')
  expect(sender('slack', 'T01:W02')).toBe('W02')
  expect(sender('slack', 'T02:U11')).toBe('U11')
  for (const account of ['owner', 'ou_owner', 'wrong:team:cli_demo:ou_owner', 'lark:team:app:ou_owner'])
    expect(sender('feishu-cli', account)).toBeUndefined()
  expect(sender('feishu', 'feishu:work:cli_demo:ou_owner')).toBeUndefined()
  for (const account of ['owner', 'U11', 'T01:B11', 'T01:U11:W02', 'X:U11'])
    expect(sender('slack', account)).toBeUndefined()
  expect(transport).not.toHaveBeenCalled()
})

it('discovers both identities from the actual built-ins without opening a connection or requiring credentials', () => {
  const channels = createUserContextChannels(join(directory, 'empty'))
  expect(channels.map(({ adapterId, capabilities }) => ({ adapterId, capabilities }))).toEqual([
    { adapterId: 'feishu', capabilities: ['account', 'discover', 'search-groups', 'search-direct', 'history', 'topic-history', 'message-reactions', 'range', 'all-history', 'edits', 'deletions', 'send', 'automation'] },
    { adapterId: 'feishu-cli', capabilities: ['account', 'discover', 'search-groups', 'search-direct', 'history', 'topic-history', 'message-reactions', 'range', 'all-history', 'edits', 'deletions', 'automation', 'scheduled-history'] },
    { adapterId: 'slack', capabilities: ['account', 'discover', 'history', 'message-reactions', 'range', 'all-history', 'edits', 'automation'] },
    { adapterId: 'feishu-docx', capabilities: ['account', 'document', 'automation'] }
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
    { id: edited.ts, kind: 'text', senderId: 'U10', at: range.from, updatedAt: historySecond * 1000 + 1_123, updatedAtUs: historySecond * 1_000_000 + 1_123_999, text: 'changed' },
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
  expect(Object.fromEntries(url(1).searchParams)).toMatchObject({ oldest: `${syncSecond - 7 * 86_400}.000000`, latest: `${syncSecond - 1}.999999` })
  const adapter = open()
  ack(auth)
  transport.mockResolvedValueOnce(new Response('busy', { status: 429, headers: { 'retry-after': '60' } }))
  const retryAt = Date.now() + 60_000
  await expect(adapter.collect(slack, cursor, current)).rejects.toMatchObject({ code: 'SLACK_RATE_LIMITED', retrySeconds: 60, retryAt })
  vi.mocked(Date.now).mockReturnValue(retryAt - 1)
  await expect(adapter.collect(slack, cursor, current)).rejects.toMatchObject({ retryAt })
  await expect(adapter.collect({ ...slack, channelId: 'C99' }, null, current)).rejects.toMatchObject({ retryAt })
  expect(transport).toHaveBeenCalledTimes(82)
  vi.mocked(Date.now).mockReturnValue(retryAt)
  slackPage([], '039')
  await expect(adapter.collect(slack, cursor, current)).rejects.toMatchObject({ code: 'SLACK_CONTEXT_PAGE_INVALID' })
  slackPage([])
  expect((await adapter.collect(slack, cursor, current)).more).toBe(false)
  expect(url(85).href).toEqual(url(81).href)
  expect(transport).toHaveBeenCalledTimes(86)
})

it.each([
  { messages: [{ ...message(`${syncSecond - 1}.001000`), channel: 'C99' }] },
  { messages: [{ ...message(`${syncSecond - 1}.001000`), edited: { ts: 'unknown' } }] },
  { messages: [message('not-a-ts')] },
  { messages: Array(16).fill(message(`${syncSecond - 1}.001000`)) },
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

it('rejects the whole live Slack page outside its frozen window, including its exclusive end', async () => {
  const channel = createSlackContextChannel(directory)
  const cursor = channel.openWindow!(slack, null)
  const first = message(`${syncSecond - 7 * 86_400}.000000`)
  const last = message(`${syncSecond - 1}.999999`)
  vi.mocked(Date.now).mockReturnValue(Date.now() + 60_000)
  for (const ts of [`${historySecond}.000001`, `${syncSecond - 7 * 86_400 - 1}.999999`, `${syncSecond}.000000`]) {
    slackPage([last, message(ts)], 'do-not-advance')
    await expect(channel.collect(slack, cursor, current)).rejects.toMatchObject({ code: 'SLACK_CONTEXT_PAGE_INVALID' })
  }
  slackPage([last, first])
  const recovered = await channel.collect(slack, cursor, current)
  expect(url(7).href).toBe(url(1).href)
  expect(recovered.events.map(e => e.id)).toEqual([first.ts, last.ts])
})

it('checks Feishu live history at second precision against the original page, including the boundary second', async () => {
  const channel = createFeishuContextChannel(directory)
  const cursor = channel.openWindow!(feishu, null)
  const page = (...times: number[]) => {
    ack({ code: 0, data: { open_id: feishu.accountId } })
    const items = times.map(at => ({ message_id: 'om_' + at, chat_id: feishu.channelId, create_time: String(at),
      sender: { id: 'ou_user' }, msg_type: 'text', body: { content: '{"text":"ok"}' } }))
    ack({ code: 0, data: { items, has_more: false } })
  }
  vi.mocked(Date.now).mockReturnValue(Date.now() + 60_000)
  const first = syncSecond * 1000 - 7 * 86_400_000, last = syncSecond * 1000 + 999
  for (const at of [historySecond * 1000, first - 1, last + 1]) {
    page(first, at)
    await expect(channel.collect(feishu, cursor, current)).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_PAGE_INVALID' })
  }
  page(first, last)
  const recovered = await channel.collect(feishu, cursor, current)
  expect(url(7).href).toBe(url(1).href)
  expect(recovered.events.map(e => e.at)).toEqual([first, last])
})

it('preserves separate Slack edits in the same millisecond and never rounds an unsafe revision', async () => {
  const channel = createSlackContextChannel(directory)
  const revision = (ts: string) => ({ ...message(`${syncSecond - 1}.001000`), edited: { ts } })
  for (const [ts, expected] of [[`${syncSecond - 1}.432001`, syncSecond * 1_000_000 - 567_999], [`${syncSecond - 1}.432002`, syncSecond * 1_000_000 - 567_998]] as const) {
    slackPage([revision(ts)])
    const { events } = await channel.collect(slack, null, current)
    expect(events[0]).toMatchObject({ updatedAt: syncSecond * 1000 - 568, updatedAtUs: expected })
  }
  for (const ts of ['9007199254.740992', `${syncSecond - 1}.1234567`]) {
    slackPage([revision(ts)])
    await expect(channel.collect(slack, null, current)).rejects.toThrow()
  }
})

it('honors a Slack history delay across chats and tokens in the team without blocking auth or another team', async () => {
  const channel = createSlackContextChannel(directory)
  ack(auth)
  transport.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '20' } }))
  const retryAt = Date.now() + 20_000
  await expect(channel.collect(slack, null, current)).rejects.toMatchObject({ retryAt })
  writeFileSync(file, 'xoxp-next')
  ack({ ...auth, user_id: 'U45' })
  await expect(channel.account()).resolves.toBe('T01:U45')
  await expect(channel.collect({ ...slack, accountId: 'T01:U45', channelId: 'G77' }, null, current)).rejects.toMatchObject({ retryAt })
  expect(transport).toHaveBeenCalledTimes(3)
  writeFileSync(file, 'xoxp-another')
  ack({ ...auth, team_id: 'T77' })
  ack({ ok: true, messages: [], has_more: false })
  await expect(channel.collect({ ...slack, accountId: 'T77:W02' }, null, current)).resolves.toMatchObject({ more: false })
  expect(transport).toHaveBeenCalledTimes(5)
})

it('scopes an auth delay to the credential without trusting the requested team or inventing a retry time', async () => {
  const channel = createSlackContextChannel(directory)
  transport.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '10' } }))
  const retryAt = Date.now() + 10_000
  await expect(channel.account()).rejects.toMatchObject({ retryAt })
  await expect(channel.collect(slack, null, current)).rejects.toMatchObject({ retryAt })
  expect(transport).toHaveBeenCalledOnce()
  writeFileSync(file, 'xoxp-replacement')
  for (const header of ['0', 'malformed', '9000000000000', '9007199254740991']) {
    transport.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': header } }))
    await expect(channel.account()).rejects.toMatchObject({ code: 'SLACK_RATE_LIMITED', retryAt: undefined })
  }
  ack(auth)
  await expect(channel.account()).resolves.toBe(slack.accountId)
  expect(transport).toHaveBeenCalledTimes(6)
})

const topic = { id: 'om_saved', threadId: 'omt_verified' }
const anchor = { message_id: topic.id, thread_id: topic.threadId, chat_id: feishu.channelId }
const reply = { ...anchor, message_id: 'om_reply', parent_id: anchor.message_id, sender: { id: 'ou_reader' },
  create_time: String(historySecond * 1000), msg_type: 'text', body: { content: '{"text":"Earlier reply"}' } }
const feishuAck = (data: unknown) => ack({ code: 0, data })

it('rechecks the saved Feishu card labels before downloading a topic image from an older record', async () => {
  const channel = createFeishuContextChannel(directory)
  const key = '@_user_1'
  const content = JSON.stringify({ elements: [{ tag: 'markdown_v1',
    fallback: { tag: 'person_list', persons: [{ id: key }] }, elements: [{ tag: 'img', img_key: 'img_old' }]
  }] })
  feishuAck({ open_id: feishu.accountId })
  feishuAck({ items: [anchor] })
  feishuAck({ has_more: false, items: [{ ...reply, msg_type: 'interactive', body: { content },
    mentions: [{ key, name: 'Lin', id: 'ou_peer' }] }] })
  const page = await channel.collectTopic!(feishu, topic, null, current)
  const event = page.events[0]!
  expect(channel.messageParts!(event)).toEqual([{ kind: 'text', text: '@Lin' }])
  expect(event.resources).toBeUndefined()
  const { mentionLabels, ...unnamed } = event
  expect(mentionLabels).toEqual([{ key, name: 'Lin', senderId: 'ou_peer' }])
  const download = (saved: typeof event) => channel.resource!(feishu, saved, 'img_old', current)
  await expect(download({ ...event, resources: ['img_old'] })).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  await expect(download(unnamed)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(transport).toHaveBeenCalledTimes(3)
  const original = { ...unnamed, resources: ['img_old'] }
  expect(channel.messageParts!(original)).toEqual([{ kind: 'image', resourceId: 'img_old' }])
  feishuAck({ open_id: feishu.accountId })
  transport.mockResolvedValueOnce(new Response('photo'))
  await expect(download(original)).resolves.toEqual(Buffer.from('photo'))
  expect(url(4).pathname).toBe('/open-apis/im/v1/messages/om_reply/resources/img_old')
  expect(url(4).searchParams.get('type')).toBe('image')
})

it('rechecks later topics only from a verified batch of the same user, chat and original messages', async () => {
  const channel = createFeishuContextChannel(directory)
  const saved = (id: string) => ({ id, at:historySecond * 1000, senderId:reply.sender.id })
  const rows = [reply, { ...reply, thread_id:undefined, root_id:'om_ordinary' },
    { ...reply, deleted:true }, { ...reply, thread_id:undefined }, { ...reply, sender:undefined },
    { ...reply, sender:{id:'ou_other'} }, { ...reply, create_time:'3' }, { ...reply, chat_id:'oc_other' }]
    .map((row, index) => ({...row, message_id:'om_' + index}))
  const inputs = [...rows.map(row => saved(row.message_id)), saved('om_missing')]
  const read = (check = current) => channel.recheckTopics!(feishu, inputs, check, new AbortController().signal)
  feishuAck({ open_id:feishu.accountId })
  feishuAck({ items:rows })
  await expect(read()).resolves.toEqual([{id:'om_0', threadId:topic.threadId}])
  expect(url(1).pathname).toBe('/open-apis/im/v1/messages/mget')
  expect(url(1).searchParams.getAll('message_ids')).toEqual(inputs.map(item => item.id))
  feishuAck({ open_id:'ou_other' })
  await expect(read()).rejects.toMatchObject({code:'FEISHU_CONTEXT_ACCOUNT_MISMATCH'})
  feishuAck({ open_id:feishu.accountId })
  await expect(read(async () => { throw Error('withdrawn') })).rejects.toThrow('withdrawn')
  expect(transport).toHaveBeenCalledTimes(4)
})

it('rechecks later topics without discarding a verified original read delay', async () => {
  const channel = createFeishuContextChannel(directory)
  const read = () => channel.recheckTopics!(feishu,
    [{id:reply.message_id, at:historySecond * 1000, senderId:reply.sender.id}], current, new AbortController().signal)
  for (const header of ['3600','-1','Infinity','20000000000000000']) {
    feishuAck({open_id:feishu.accountId})
    transport.mockResolvedValueOnce(new Response(null, {status:429,headers:{'Retry-After':header}}))
    await expect(read()).rejects.toMatchObject({ retryAt:header === '3600' ? Date.now() + 3600_000 : undefined })
  }
})

it('imports a confirmed topic one user page at a time with no chat window, automation or fan-out', async () => {
  const channel = createFeishuContextChannel(directory)
  const source = { ...feishu }, saved = { ...topic }
  const beforeRead = vi.fn(async () => {
    source.channelId = 'oc_other'
    saved.threadId = 'omt_other'
  })
  feishuAck({ open_id: feishu.accountId })
  feishuAck({ items: [anchor] })
  feishuAck({ items: [reply], has_more: true, page_token: 'native-1' })
  const first = await channel.collectTopic!(source, saved, null, beforeRead)
  expect(first.more).toBe(true)
  expect(first.events).toEqual([{ id: reply.message_id, threadId: topic.threadId, parentId: topic.id,
    kind: 'text', at: historySecond * 1000, senderId: 'ou_reader', text: 'Earlier reply' }])
  expect(beforeRead).toHaveBeenCalledTimes(2)
  expect(transport).toHaveBeenCalledTimes(3)
  expect(url(1).pathname).toBe('/open-apis/im/v1/messages/om_saved')
  expect(url(2).pathname).toBe('/open-apis/im/v1/messages')
  expect(Object.fromEntries(url(2).searchParams)).toEqual({ container_id_type: 'thread', container_id: topic.threadId,
    sort_type: 'ByCreateTimeAsc', page_size: '50', card_msg_content_type: 'user_card_content', with_sender_name: 'true' })
  const resume = (cursor: string) => channel.collectTopic!(feishu, topic, cursor, current)
  await expect(channel.collectTopic!(feishu, saved, first.cursor, current)).rejects.toThrow()
  await expect(channel.collectTopic!(source, topic, first.cursor, current)).rejects.toThrow()
  await expect(channel.collectTopic!({ ...feishu, accountId: 'ou_other' }, topic, first.cursor, current)).rejects.toThrow()
  await expect(resume(channel.openWindow!(feishu, null))).rejects.toThrow()
  await expect(channel.collect(feishu, first.cursor, current)).rejects.toThrow()
  expect(transport).toHaveBeenCalledTimes(3)
  feishuAck({ open_id: feishu.accountId })
  feishuAck({ items: [], has_more: true, page_token: 'native-1' })
  await expect(resume(first.cursor)).rejects.toThrow()
  feishuAck({ open_id: feishu.accountId })
  feishuAck({ items: [{ ...reply, deleted: true }], has_more: false })
  const last = await resume(first.cursor)
  expect(last).toMatchObject({ more: false, events: [{ id: reply.message_id, threadId: topic.threadId, deleted: true }] })
  expect(url(6).searchParams.get('page_token')).toBe('native-1')
  await expect(resume(last.cursor)).rejects.toThrow()
  expect(transport).toHaveBeenCalledTimes(7)
  expect(transport.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true)
})

it('will not derive an active topic from a root or a mismatching, deleted or inaccessible anchor', async () => {
  const channel = createFeishuContextChannel(directory)
  const read = () => channel.collectTopic!(feishu, topic, null, current)
  await expect(channel.collectTopic!(feishu, { ...topic, id: '../other' }, null, current)).rejects.toThrow()
  expect(transport).not.toHaveBeenCalled()
  feishuAck({ open_id: 'ou_changed' })
  await expect(read()).rejects.toThrow()
  for (const mutation of [{ chat_id: 'oc_other' }, { deleted: true }, { message_id: 'om_other' },
    { thread_id: 'omt_other' }, { thread_id: undefined, root_id: topic.threadId }]) {
    feishuAck({ open_id: feishu.accountId })
    feishuAck({ items: [{ ...anchor, ...mutation }] })
    await expect(read()).rejects.toThrow()
  }
  feishuAck({ open_id: feishu.accountId })
  feishuAck({ items: [anchor] })
  const boundary = vi.fn<() => Promise<void>>().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('revoked'))
  await expect(channel.collectTopic!(feishu, topic, null, boundary)).rejects.toThrow('revoked')
  expect(transport.mock.calls.some(([input]) => new URL(String(input)).searchParams.has('container_id_type'))).toBe(false)
})

it('rejects a mixed or malformed topic page as a whole, even with one verified reply', async () => {
  const channel = createFeishuContextChannel(directory)
  for (const mutation of [{ chat_id: 'oc_other' }, { thread_id: 'omt_other' }, { thread_id: undefined },
    { msg_type: 'post', body: { content: '{' } }]) {
    feishuAck({ open_id: feishu.accountId })
    feishuAck({ items: [anchor] })
    feishuAck({ items: [reply, { ...reply, message_id: 'om_second', ...mutation }], has_more: false })
    await expect(channel.collectTopic!(feishu, topic, null, current)).rejects.toThrow()
  }
})

it('resumes empty topic pages across adapter restarts and rejects token cycles before returning any new reply', async () => {
  const open = () => createFeishuContextChannel(directory)
  let cursor: string | null = null
  for (const token of ['first', 'second', 'third']) {
    feishuAck({ open_id: feishu.accountId })
    if (!cursor) feishuAck({ items: [anchor] })
    feishuAck({ items: [], has_more: true, page_token: token })
    const page = await open().collectTopic!(feishu, topic, cursor, current)
    expect(page).toMatchObject({ events: [], more: true })
    cursor = page.cursor
  }
  feishuAck({ open_id: feishu.accountId })
  feishuAck({ items: [reply], has_more: true, page_token: 'second' })
  await expect(open().collectTopic!(feishu, topic, cursor, current)).rejects.toThrow()
  feishuAck({ open_id: feishu.accountId })
  feishuAck({ items: [reply], has_more: false })
  const resumed = await open().collectTopic!(feishu, topic, cursor, current)
  expect(resumed).toMatchObject({ more: false, events: [{ id: reply.message_id }] })
  expect(url(8).searchParams.get('page_token')).toBe('third')
  expect(url(10).href).toBe(url(8).href)
})

it('batch reads only verified original Feishu users and returns bounded local raster data without directory fields or URLs',async () => {
  const channel = createFeishuContextChannel(directory)
  const signal = new AbortController().signal
  const bytes = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const data = { items:[
    {open_id:'ou_first',name:'First',email:'hidden',avatar:{avatar_72:'https://s1.feishucdn.com/static-resource/v1/profile?auth=discard'}},
    {open_id:'ou_peer',name:'Peer',avatar:{avatar_72:'https://external.invalid/picture'}},
    {open_id:'ou_foreign',name:'Not requested',avatar:{avatar_72:'https://s1.feishucdn.com/static-resource/v1/wrong'}}
  ]}
  ack({code:0,data:{open_id:feishu.accountId}})
  ack({code:0,data})
  transport.mockResolvedValueOnce(new Response(Buffer.from(bytes,'base64'),{headers:{'content-type':'image/png'}}))
  const result = await channel.senderProfiles!(feishu,['ou_first','ou_peer','ou_first','ou_last','system'],current,signal)
  expect(result).toEqual([{senderId:'ou_first',name:'First',avatarDataUrl:'data:image/png;base64,'+bytes},{senderId:'ou_peer',name:'Peer'}])
  expect(transport).toHaveBeenCalledTimes(3)
  expect(url(1).pathname).toBe('/open-apis/contact/v3/users/batch')
  expect(url(1).searchParams.getAll('user_ids')).toEqual(['ou_first','ou_peer','ou_last'])
  expect(url(2).searchParams.has('auth')).toBe(false)
  expect(transport.mock.calls[2]?.[1]).toMatchObject({ credentials:'omit',redirect:'error' })
  expect(transport.mock.calls[2]?.[1]?.headers).toBeUndefined()
})

it('normalizes encoded native avatar keys and distinguishes an interrupted transfer from an absent photo', async () => {
  const channel = createFeishuContextChannel(directory)
  const bytes = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const base = 'https://s1-imfile.larkoffice.com/static-resource/v1/'
  const urls = [base + 'user%3Aprofile%2Bv1~?token=not-forwarded#private',
    'https://p3-imfile.pstatp.com/static-resource/v1/second~',
    base + 'unsafe%2Fkey', base + '%252Funsafe', base + 'key%3Ftoken', base + 'key%23fragment',
    'https://outside-larkoffice.com/static-resource/v1/not-trusted']
  const items = urls.map((avatar_72, i) => ({ open_id:'ou_' + i, name:String(i), avatar:{avatar_72} }))
  feishuAck({ open_id:feishu.accountId })
  feishuAck({ items })
  transport.mockResolvedValueOnce(new Response(Buffer.from(bytes,'base64'), { headers:{'content-type':'image/png'} }))
    .mockRejectedValueOnce(Error('offline'))
  const profiles = await channel.senderProfiles!(feishu, items.map(row => row.open_id), current, new AbortController().signal)
  expect(transport).toHaveBeenCalledTimes(4)
  expect(profiles[0]).toEqual({ senderId:'ou_0', name:'0', avatarDataUrl:'data:image/png;base64,' + bytes })
  expect(profiles[1]).toEqual({ senderId:'ou_1', name:'1', avatarUnavailable:true })
  expect(profiles.slice(2)).toEqual(items.slice(2).map(row => ({ senderId:row.open_id, name:row.name })))
  expect(decodeURIComponent(url(2).pathname)).toBe('/static-resource/v1/user:profile+v1~')
  for (const index of [2,3]) {
    expect(url(index).href).not.toMatch(/token|private/u)
    expect(transport.mock.calls[index]?.[1]).toMatchObject({ credentials:'omit',redirect:'error' })
    expect(transport.mock.calls[index]?.[1]?.headers).toBeUndefined()
  }
})

it('bounds alternate avatars per author and across the original batch and rechecks access on retry', async () => {
  const channel = createFeishuContextChannel(directory)
  const cdn = 'https://s1-imfile.feishucdn.com/static-resource/v1/'
  const profile = (open_id:string) => ({open_id,name:open_id.slice(3),avatar:{
    avatar_72:cdn+open_id+'a',avatar_240:cdn+open_id+'b',avatar_640:cdn+open_id+'c'
  }})
  async function read(count:number, guard = current, status = 404) {
    const ids = Array.from({length:count},(_,i)=>'ou_'+i)
    feishuAck({open_id:feishu.accountId})
    feishuAck({items:ids.map(profile)})
    transport.mockImplementation(async()=>new Response('unavailable',{status}))
    const rows = await channel.senderProfiles!(feishu,ids,guard,new AbortController().signal)
    expect(rows).toEqual(ids.map(senderId=>({senderId,name:senderId.slice(3)})))
    const keys = transport.mock.calls.slice(2).map(([input])=>new URL(String(input)).pathname.split('/').at(-1))
    transport.mockReset()
    return keys
  }
  expect(await read(1)).toEqual(['ou_0a','ou_0b'])
  const batch = await read(7)
  expect(batch).toHaveLength(8)
  for (let i=0;i<7;i++) expect(batch).toContain('ou_'+i+'a')
  let revoked = false
  for (const status of [401,403,429]) expect(await read(1,current,status)).toEqual(['ou_0a'])
  const guard = async () => {
    if (transport.mock.calls.length > 2) { revoked = true; throw Error('revoked') }
  }
  expect(await read(1,guard)).toEqual(['ou_0a'])
  expect(revoked).toBe(true)
})

it('projects Slack native mentions without interpreting examples, ordinary prose, links or file names', async () => {
  const channel = createSlackContextChannel(directory)
  const literal = ' @Ana &lt;@U7&gt; `<@W3>` <@bad> '
  const text = '<@U10|Ana> <@W02> <!here>'+literal+'<https://example.org|@Ana>'
  slackPage([{...message(`${syncSecond-1}.999991`),text,files:[{id:'F01',name:'<@U8>.png'}]}])
  const {events} = await channel.collect(slack,null,current)
  const event = events[0]!
  expect(event.text).toEqual(text+'\n[F01] <@U8>.png')
  const mention = (text:string) => ({kind:'text',text,style:{role:'mention'}})
  const space = {kind:'text',text:' '}
  expect(channel.messageParts!(event,'styled')).toEqual([
    mention('@Ana'),space,mention('@W02'),space,mention('@here'),
    {kind:'text',text:literal.replace('&lt;@U7&gt;','<@U7>')},
    {kind:'link',href:'https://example.org',text:'@Ana'},
    {kind:'image',resourceId:'F01',name:'<@U8>.png'}
  ])
  expect(channel.messageParts!({...event,text:'<@U1>'.repeat(1100)+'\n[F01] image.png'},'styled')).toEqual([
    {kind:'text',text:'@U1'.repeat(1100)},{kind:'image',resourceId:'F01',name:'image.png'}
  ])
  expect(transport).toHaveBeenCalledTimes(2)
})

it.each([feishu,slack])('loads older available messages on $adapterId then only the next incremental window', async source => {
  const open = () => createUserContextChannels(directory).find(item => item.adapterId === source.adapterId)!
  const first = open()
  expect(first.capabilities).toContain('all-history')
  const position = first.openLiveWindow!(source,0)
  expect(transport).not.toHaveBeenCalled()
  const older = historySecond * 1000
  const page = (initial:boolean) => {
    if (source === slack) return slackPage(initial ? [message(`${historySecond}.000000`)] : [])
    ack({ code:0,data:{open_id:source.accountId} })
    const row = { message_id:'om_older',create_time:String(older),msg_type:'text',chat_id:source.channelId,
      sender:{id:'ou_peer'},body:{content:JSON.stringify({text:'older'})} }
    ack({ code:0,data:{items:initial?[row]:[],has_more:false} })
  }
  page(true)
  const result = await open().collect(source, position, current)
  expect(result.events.map(item => item.at)).toEqual([older])
  const start = (call:number) => Number(url(call).searchParams.get(source === slack ? 'oldest' : 'start_time') ?? -1)
  expect(start(1)).toBe(0)
  vi.mocked(Date.now).mockReturnValue((syncSecond+60)*1000)
  page(false)
  await open().collect(source,result.cursor,current)
  expect(start(3)).toBe(syncSecond-1)
  expect(transport).toHaveBeenCalledTimes(4)
})

it('bounds scheduled review on native newest-first history without blocking new Slack events',async()=>{
  const scheduled={automation:false,preferLatest:true} as const
  const channel=createSlackContextChannel(directory)
  const rows=Array.from({length:14},(_,i)=>message(String(syncSecond-i-4)+'.000000'))
  slackPage(rows)
  const first=await channel.collect(slack,null,current,undefined,scheduled)
  vi.mocked(Date.now).mockReturnValue(Date.now()+15_000)
  const fresh=message(String(syncSecond+3)+'.000000')
  slackPage([fresh,...rows.slice(0,10)])
  const next=await channel.collect(slack,first.cursor,current,undefined,scheduled)
  expect(next.events.at(-1)?.at).toBe((syncSecond+3)*1000)
  expect(Number(url(3).searchParams.get('oldest'))).toBe(syncSecond-13)
  expect(transport).toHaveBeenCalledTimes(4)
})
