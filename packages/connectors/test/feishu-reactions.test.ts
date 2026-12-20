import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createUserContextChannels } from '../src/human/index.js'

const cliSource = { adapterId: 'feishu-cli', accountId: 'lark:work:cli_app:ou_owner', channelId: 'oc_selected' }
const apiSource = { adapterId: 'feishu', accountId: 'ou_owner', channelId: 'oc_selected' }
const signal = new AbortController().signal
const current = async () => {}
const transport = vi.fn<typeof fetch>()
const reply = (data: unknown) => Response.json({ code: 0, data })
const user = () => reply({ open_id: apiSource.accountId })
const reaction = (reaction_type: string, count: unknown) => ({ reaction_type, count })
const counts = (message_id: string, ...reaction_count: unknown[]) => ({ message_id, reaction_count })
const details = (message_id: string, has_more: boolean, ...message_reaction_items: unknown[]) =>
  ({ message_id, has_more, message_reaction_items })
const item = (emoji_type: string, reaction_id: string, operator_id: string, operator_type = 'user') =>
  ({ emoji_type, reaction_id, operator: { operator_id, operator_type } })
let dir: string

// Execute the real local user connector against a private executable and profile.
const fixture = `#!${process.execPath}
const fs = require('node:fs')
process.chdir(process.env.LARKSUITE_CLI_CONFIG_DIR)
const args = process.argv.slice(2)
const body = fs.readFileSync(0, 'utf8')
const input = JSON.parse(fs.readFileSync('input', 'utf8'))
fs.appendFileSync('calls',JSON.stringify({args,body})+'\\n')
const print = value => console.log(JSON.stringify(value))
if (args[0] === 'whoami') print({ identity:'user', identitySource:'flag', available:true, profile:'work',
  appId:'cli_app', brand:'lark', onBehalfOf:{openId:input.switched && fs.existsSync('switched') ? 'ou_other' : 'ou_owner'} })
else if (args[0] === 'api' && args[1] === 'GET' && args[2] === '/open-apis/authen/v1/user_info')
  print({ok:true, identity:'user', data:{open_id:input.openId ?? 'ou_owner'}})
else if (args.slice(0,3).join(' ') === 'im reactions batch_query') {
  if (input.denied) process.exit(3)
  if (input.switched) fs.writeFileSync('switched', '')
  if (input.changed) fs.writeFileSync('config.json', 'replacement')
  if (input.unavailable) process.exit(4)
  const first = JSON.parse(body).queries[0].message_id
  print({ok:true, identity:input.identity ?? 'user', data:input.pages?.[first] ?? {}})
} else process.exit(9)`
const configure = (input: unknown) => writeFile(join(dir, 'input'), JSON.stringify(input))
const calls = async () => (await readFile(join(dir, 'calls'), 'utf8')).trim().split('\n')
  .map(line => JSON.parse(line) as { args: string[]; body: string })
const channel = (id: string) => createUserContextChannels(dir).find(entry => entry.adapterId === id)!
const cli = () => channel(cliSource.adapterId)
const oauth = () => channel(apiSource.adapterId)

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'amux-user-reaction-'))
  vi.stubEnv('HOME', dir)
  vi.stubEnv('LARKSUITE_CLI_CONFIG_DIR', dir)
  vi.stubEnv('PATH', dir)
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', undefined)
  vi.stubGlobal('fetch', transport.mockReset())
  await writeFile(join(dir, 'config.json'), '{}')
  await writeFile(join(dir, 'lark-cli'), fixture, { mode: 0o700 })
  await writeFile(join(dir, 'feishu-user-token'), 'fixture-token', { mode: 0o600 })
})
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
})

it('queries only requested original messages in authenticated CLI batches and keeps totals independent of operator samples', async () => {
  const ids = Array.from({ length: 50 }, (_, index) => 'om_' + index)
  await configure({ pages: {
    om_0: {
      success_msg_reaction_counts: [counts('om_20'), counts('om_4'), counts('om_2'), counts('om_unrequested'),
        counts('om_0', reaction('THUMBSUP', '47'), reaction('NewSticker', '2'), reaction('HEART', '1'))],
      success_msg_reaction_details: [
        details('om_0', true, item('THUMBSUP', 'r1', 'ou_owner'), item('NewSticker', 'r2', 'ou_other'),
          item('HEART', 'r3', 'ou_owner', 'app')),
        details('om_1', false), details('om_3', true)
      ],
      fail_msg_reaction_details: [{ message_id: 'om_2', fail_reason: 'no_permission' }]
    },
    om_20: { success_msg_reaction_counts: [counts('om_20', reaction('DONE', '1'))] },
    om_40: { success_msg_reaction_counts: [counts('om_49')] }
  } })
  const reader = cli()
  expect(reader.capabilities).toContain('message-reactions')
  expect(reader.send).toBeUndefined()
  const result = await reader.messageReactions!(cliSource, [...ids, 'om_0', 'omt_not_a_message', ''], current, signal)
  expect(result).toEqual([
    { messageId: 'om_0', reactions: [
      { key: 'THUMBSUP', label: 'THUMBSUP', emoji: '👍', count: 47, self: true },
      { key: 'NewSticker', label: 'NewSticker', count: 2 },
      { key: 'HEART', label: 'HEART', emoji: '❤️', count: 1 }
    ] },
    { messageId: 'om_1', reactions: [] }, { messageId: 'om_4', reactions: [] },
    { messageId: 'om_20', reactions: [{ key: 'DONE', label: 'DONE', emoji: '✅', count: 1 }] },
    { messageId: 'om_49', reactions: [] }
  ])
  const log = await calls()
  expect(log.slice(0, 2).map(({ args }) => args[0])).toEqual(['whoami', 'api'])
  expect(log.slice(2).map(({ args }) => args[0]).sort()).toEqual(['im', 'im', 'im', 'whoami', 'whoami', 'whoami'])
  for (const { args } of log) {
    expect(args[args.indexOf('--as') + 1]).toBe('user')
    expect(args[args.indexOf('--profile') + 1]).toBe('work')
    expect(args.join(' ')).not.toContain('om_')
  }
  const batches = log.filter(({ args }) => args[0] === 'im')
  expect(batches.map(({ body }) => JSON.parse(body))).toEqual(expect.arrayContaining(
    [ids.slice(0, 20), ids.slice(20, 40), ids.slice(40)].map(page =>
      ({ queries: page.map(message_id => ({ message_id })), page_size_per_message: 10 }))))
  for (const { args } of batches) {
    expect(args[args.indexOf('--data') + 1]).toBe('-')
    expect(JSON.parse(args[args.indexOf('--params') + 1]!)).toEqual({ user_id_type: 'open_id' })
  }
  expect(transport).not.toHaveBeenCalled()
})

it('uses the original OAuth account for a read-only POST and derives counts only from complete unique records', async () => {
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({ success_msg_reaction_details: [
    details('om_complete', false, item('Fire', 'r1', 'ou_author'), item('Fire', 'r2', 'ou_owner')),
    details('om_duplicate', false, item('Fire', 'r1', 'ou_author'), item('Fire', 'r1', 'ou_author')),
    details('om_partial', true, item('Fire', 'r2', 'ou_owner')),
    { message_id: 'om_missing', message_reaction_items: [] }
  ] }))
  const reader = oauth()
  expect(reader.capabilities).toContain('message-reactions')
  const ids = ['om_complete', 'om_duplicate', 'om_partial', 'om_missing']
  expect(await reader.messageReactions!(apiSource, ids, current, signal)).toEqual([
    { messageId: 'om_complete', reactions: [{ key: 'Fire', label: 'Fire', emoji: '🔥', count: 2, self: true }] }
  ])
  expect(transport).toHaveBeenCalledTimes(2)
  expect(transport.mock.calls[0]![0]).toBe('https://open.feishu.cn/open-apis/authen/v1/user_info')
  const [endpoint, options] = transport.mock.calls[1]!
  expect(endpoint).toBe('https://open.feishu.cn/open-apis/im/v1/messages/reactions/batch_query?user_id_type=open_id')
  expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: { authorization: 'Bearer fixture-token' } })
  expect(JSON.parse(options!.body as string)).toEqual({ queries: ids.map(message_id => ({ message_id })), page_size_per_message: 10 })
})

it('limits concurrent native reads, settles every batch and preserves confirmed siblings of transient failures', async () => {
  let active = 0, peak = 0
  transport.mockResolvedValueOnce(user()).mockImplementation(async (_url, options) => {
    const first = JSON.parse(options!.body as string).queries[0].message_id
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setTimeout(resolve, 5))
    active--
    if (first === 'om_20') throw Error('unavailable')
    return reply({ success_msg_reaction_counts: [counts(first)] })
  })
  const ids = Array.from({ length: 61 }, (_, index) => 'om_' + index)
  expect(await oauth().messageReactions!(apiSource, ids, current, signal)).toEqual(
    ['om_0', 'om_40', 'om_60'].map(messageId => ({ messageId, reactions: [] })))
  expect(transport).toHaveBeenCalledTimes(5)
  expect({ active, peak }).toEqual({ active: 0, peak: 3 })
})

it('rejects the whole observation when the original account loses permission or a read is cancelled', async () => {
  const ids = Array.from({ length: 21 }, (_, index) => 'om_' + index)
  const controller = new AbortController()
  const success = () => reply({ success_msg_reaction_counts: [counts('om_0')] })
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(success()).mockResolvedValueOnce(Response.json({ code: 99991672 }))
  await expect(oauth().messageReactions!(apiSource, ids, current, signal)).rejects
    .toMatchObject({ code: 'FEISHU_CONTEXT_PERMISSION_DENIED' })
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(success()).mockImplementationOnce(async () => {
    controller.abort(Error('cancelled'))
    return reply({ success_msg_reaction_counts: [counts('om_20')] })
  })
  await expect(oauth().messageReactions!(apiSource, ids, current, controller.signal)).rejects.toThrow('cancelled')
})

it('isolates conflicting observations and never interprets invalid or absent results as removals', async () => {
  const rows = [counts('om_ok', reaction('SMILE', 1)), counts('om_twice'), counts('om_twice'),
    counts('om_key', reaction('X', 1), reaction('X', 2)), counts('om_overflow', reaction('X', '9007199254740992')),
    counts('om_decimal', reaction('X', '1.5')), counts('om_zero', reaction('X', 0)), counts('om_empty', reaction('', 1)),
    counts('om_unsafe', reaction('future\u202e', 1)), counts('om_long', reaction('A'.repeat(65), '1')),
    counts('om_full', ...Array.from({ length: 33 }, (_, i) => reaction('type_' + i, '1'))),
    counts('om_conflict'), counts('om_incomplete'), counts('om_bad_empty'), counts('om_valid_total', reaction('OK', '1'))]
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({ success_msg_reaction_counts: rows,
    success_msg_reaction_details: [details('om_conflict', false, item('SMILE', 'r1', 'ou_other')), details('om_incomplete', true),
      { message_id: 'om_bad_empty', message_reaction_items: 42 }, details('om_valid_total', true, {})] }))
  expect(await oauth().messageReactions!(apiSource, [...rows.map(row => row.message_id), 'om_absent'], current, signal)).toEqual([
    { messageId: 'om_ok', reactions: [{ key: 'SMILE', label: 'SMILE', emoji: '🙂', count: 1 }] },
    { messageId: 'om_valid_total', reactions: [{ key: 'OK', label: 'OK', emoji: '👌', count: 1 }] }
  ])
})

it.each([
  [{ changed: true, unavailable: true }, 'FEISHU_CLI_ACCOUNT_MISMATCH'], [{ switched: true }, 'FEISHU_CLI_ACCOUNT_MISMATCH'],
  [{ changed: true }, 'FEISHU_CLI_ACCOUNT_MISMATCH'], [{ openId: 'ou_other' }, 'FEISHU_CLI_ACCOUNT_MISMATCH'],
  [{ identity: 'bot' }, 'FEISHU_CLI_READ_UNCONFIRMED'], [{ denied: true }, 'FEISHU_CLI_LOGIN_REQUIRED']
] as const)('discards a CLI result under %o and keeps the independently authorized account available', async (input, code) => {
  await configure(input)
  const reader = cli()
  await expect(reader.messageReactions!(cliSource, ['om_a'], current, signal)).rejects.toMatchObject({ code })
  if ('openId' in input) expect((await calls()).map(call => call.args[0])).toEqual(['whoami', 'api'])
  await configure({})
  expect(await reader.account(signal, cliSource.accountId)).toBe(cliSource.accountId)
})

it('keeps identity, cancellation and revocation checks on both sides of each native page', async () => {
  const reader = oauth()
  await expect(reader.messageReactions!({ ...apiSource, adapterId: 'feishu-cli' }, ['om_a'], current, signal))
    .rejects.toMatchObject({ code: 'FEISHU_CONTEXT_SOURCE_INVALID' })
  await expect(cli().messageReactions!({ ...cliSource, channelId: 'wrong' }, ['om_a'], current, signal))
    .rejects.toMatchObject({ code: 'FEISHU_CLI_SOURCE_INVALID' })
  await expect(reader.messageReactions!(apiSource, ['om_a'], current, AbortSignal.abort(Error('cancelled')))).rejects.toThrow('cancelled')
  expect(transport).not.toHaveBeenCalled()
  transport.mockResolvedValueOnce(reply({ open_id: 'ou_other' }))
  await expect(reader.messageReactions!(apiSource, ['om_a'], current, signal)).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_ACCOUNT_MISMATCH' })
  expect(transport).toHaveBeenCalledTimes(1)
  transport.mockReset().mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({ success_msg_reaction_counts: [counts('om_0')] }))
  const guard = async () => { if (transport.mock.calls.length === 2) throw Error('revoked') }
  await expect(reader.messageReactions!(apiSource, ['om_0'], guard, signal)).rejects.toThrow('revoked')
  expect(transport).toHaveBeenCalledTimes(2)
})
