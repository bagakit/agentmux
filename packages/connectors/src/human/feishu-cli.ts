import { AgentMuxError, type UserContextChannel } from '@agentmux/core'
import { chatListPage, chatPage, chats, filterChatPage, messagePage, messagePageBytes, messages } from './feishu-history.js'
import { discoverySize } from './discovery.js'
import { openHistoryWindow } from './history.js'
import { accountChanged, larkCli, loginRequired, unconfirmed } from './lark-cli.js'

const adapterId = 'feishu-cli'
const profileName = /^[^\s\p{Cc}/\\]{1,64}$/u
const identityPath = '/authen/v1/user_info'
const sourceInvalid = () => new AgentMuxError(
  'Select a verified Lark CLI user profile and an exact chat ID.', 'FEISHU_CLI_SOURCE_INVALID')
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function parseAccount(id: string) {
  if (typeof id !== 'string') return
  const parts = /^(feishu|lark):(.{1,64}):(cli_[\w-]{1,128}):(ou_[\w-]{1,128})$/u.exec(id)
  if (!parts || !profileName.test(parts[2]!)) return
  return { brand: parts[1]!, profile: parts[2]!, appId: parts[3]!, openId: parts[4]! }
}

type Cli = ReturnType<typeof larkCli>

async function whoami(cli: Cli, selected?: string) {
  const self = await cli.run(['whoami', '--as', 'user', ...(selected ? ['--profile', selected] : [])])
  if (!isRecord(self) || self.identity !== 'user' || self.identitySource !== 'flag' || typeof self.available !== 'boolean')
    throw unconfirmed()
  if (!self.available) throw loginRequired()
  if (!isRecord(self.onBehalfOf)) throw unconfirmed()
  const { brand, profile, appId } = self
  const { openId } = self.onBehalfOf
  if (typeof brand !== 'string' || typeof profile !== 'string' || typeof appId !== 'string' || typeof openId !== 'string')
    throw unconfirmed()
  const accountId = [brand, profile, appId, openId].join(':')
  const account = parseAccount(accountId)
  if (!account || account.profile !== profile || account.appId !== appId || account.openId !== openId ||
      account.brand !== brand || selected !== undefined && selected !== profile) throw accountChanged()
  return { ...account, accountId }
}

async function profiles(signal?: AbortSignal) {
  const cli = larkCli(signal)
  const result = await cli.run(['profile', 'list'])
  if (!Array.isArray(result)) throw unconfirmed()
  const accountIds = new Set<string>()
  let failure: AgentMuxError | undefined
  // Limit concurrent local probes. Keep healthy accounts even when a sibling
  // fails, but never turn a wholly unconfirmed inventory into an empty one.
  for (let i = 0; i < result.length; i += 3) {
    const batch = await Promise.allSettled(result.slice(i, i + 3).map(async item => {
      if (!isRecord(item) || typeof item.name !== 'string' || !profileName.test(item.name)) throw unconfirmed()
      const self = await whoami(cli, item.name)
      if (self.appId !== item.appId || self.brand !== item.brand) throw accountChanged()
      return self.accountId
    }))
    signal?.throwIfAborted()
    for (const entry of batch) {
      if (entry.status === 'fulfilled') accountIds.add(entry.value)
      else if (!failure || failure.code === 'FEISHU_CLI_LOGIN_REQUIRED')
        failure = entry.reason instanceof AgentMuxError ? entry.reason : unconfirmed()
    }
  }
  if (!accountIds.size && failure) throw failure
  return [...accountIds]
}

function selection(accountId: string) {
  const account = parseAccount(accountId)
  if (!account) throw sourceInvalid()
  return { profile: account.profile, accountId }
}

/** The CLI has no per-request open_id flag. Allow explicit reads only.
 * Verify the local profile and the server's user_info before each page,
 * then discard any page spanning a profile change. Never send as this user. */
async function verify(account: ReturnType<typeof selection> | undefined, signal?: AbortSignal) {
  const cli = larkCli(signal)
  const initial = cli.generation()
  const self = await whoami(cli, account?.profile)
  if (account && self.accountId !== account.accountId) throw accountChanged()
  if (!initial) throw loginRequired()
  function check() {
    if (cli.generation() !== initial) throw accountChanged()
    signal?.throwIfAborted()
  }
  async function get(path: typeof identityPath | typeof chats | typeof messages, params: Record<string, string>) {
    check()
    // The CLI otherwise auto-saves non-JSON 2xx responses as local files.
    // --jq . requires JSON and preserves the complete success envelope.
    const args = ['api', 'GET', '/open-apis' + path, '--as', 'user', '--profile', self.profile, '--json', '--jq', '.', '--params', '-']
    const reply = await cli.run(args, params, path === messages ? messagePageBytes : undefined)
    check()
    if (!isRecord(reply) || reply.ok !== true || reply.identity !== 'user' || !isRecord(reply.data)) throw unconfirmed()
    return reply.data
  }
  async function listSearch(after: string | undefined, assertCurrent: () => Promise<void>) {
    await assertCurrent()
    const args = ['im', '+chat-list', '--as', 'user', '--profile', self.profile, '--types', 'p2p,group',
      '--page-size', String(discoverySize), '--format', 'json', '--jq', '.']
    if (after !== undefined) args.push('--page-token', after)
    const reply = await cli.run(args, undefined, 512 * 1024, 20_000)
    check()
    if (!isRecord(reply) || reply.ok !== true || reply.identity !== 'user' || !isRecord(reply.data)) throw unconfirmed()
    if ((await whoami(cli, self.profile)).accountId !== self.accountId) throw accountChanged()
    check()
    return reply.data
  }
  const identity = await get(identityPath, {})
  if (identity.open_id !== self.openId) throw accountChanged()
  return {
    accountId: self.accountId,
    async read(path: typeof chats | typeof messages, params: Record<string, string>, assertCurrent: () => Promise<void>) {
      await assertCurrent()
      const data = await get(path, params)
      if ((await whoami(cli, self.profile)).accountId !== self.accountId) throw accountChanged()
      check()
      return data
    },
    listSearch
  }
}

export function createFeishuCliContextChannel(): UserContextChannel {
  return {
    adapterId,
    capabilities: ['account', 'discover', 'history', 'range', 'edits', 'deletions', 'on-demand'],
    nativeAccount(accountId) {
      const account = parseAccount(accountId)
      return account && { namespace: account.brand, accountId: account.openId }
    },
    async accounts(signal) {
      return { adapterId, accountIds: await profiles(signal), custom: false, hasDefault: false }
    },
    async account(signal, expected) {
      return (await verify(expected === undefined ? undefined : selection(expected), signal)).accountId
    },
    async discover(accountId, after, assertCurrent, signal, query) {
      const user = await verify(selection(accountId), signal)
      if (query !== undefined) {
        return filterChatPage(chatListPage(after).decode(await user.listSearch(after, assertCurrent)), query)
      }
      const page = chatPage(after)
      return page.decode(await user.read(chats, { ...page.params, types: 'p2p,group' }, assertCurrent))
    },
    openWindow: openHistoryWindow,
    async collect(input, cursor, assertCurrent, signal, options) {
      const source = { ...input }
      if (source.adapterId !== adapterId || !/^oc_[\w-]+$/u.test(source.channelId) || options?.automation) throw sourceInvalid()
      const page = messagePage(source, cursor)
      const user = await verify(selection(source.accountId), signal)
      return page.decode(await user.read(messages, page.params, assertCurrent)).result
    }
  }
}
