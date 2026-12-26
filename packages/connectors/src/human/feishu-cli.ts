import { constants } from 'node:fs'
import { mkdtemp, lstat, open, realpath, rm, statfs } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { CONTEXT_RESOURCE_CHUNK_LIMIT, CONTEXT_RESOURCE_LIMIT, type ContextSignal } from '@agentmux/core'
import { feishuMessageParts, feishuMessagePresentation, feishuResourceKeys, feishuResourceType } from './feishu-content.js'
import { previewTooLarge, resourceReaders, resourceUnavailable } from './message-resource.js'
import { contactsPath, feishuChatProfile, feishuProfiles } from './feishu-avatar.js'
import { feishuMessageDetails, needsFeishuDetails } from './feishu-details.js'
import { discoverFeishuInbox } from './feishu-inbox.js'
import { classifyFeishuPage, feishuEvents } from './feishu-automation.js'
import { feishuReactionEvents, feishuReactions, type ReactionQuery } from './feishu-reactions.js'
import { AgentMuxError, type UserContextChannel } from '@agentmux/core'
import { chatPage, chats, directSearchPage, directSearchSize, groupSearchPage, joinedGroupTypes, laterFeishuTopics, messageContent, messagePage, messagePageBytes, messages, topicPage, type MessagePath } from './feishu-history.js'
import { discoveryCursor, discoverySize } from './discovery.js'
import { openHistoryWindow, openLiveWindow } from './history.js'
import { accountChanged, larkCli, loginRequired, stagingQuota, unconfirmed } from './lark-cli.js'
import { humanChannelDefinitions } from '../human-catalog.js'
import { feishuActivityScope } from '../adapters/feishu/protocol.js'
import { issue } from './collection-issue.js'

const { id: adapterId, capabilities } = humanChannelDefinitions.larkCli
const profileName = /^[^\s\p{Cc}/\\]{1,64}$/u
const identityPath = '/authen/v1/user_info'
const sourceInvalid = () => new AgentMuxError(
  'Select a verified Lark CLI user profile and an exact chat ID.', 'FEISHU_CLI_SOURCE_INVALID')
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

// The native CLI requires a private file before it returns a receipt. Bound
// automatic staging by both remaining source quota and physical disk headroom.
async function availableStaging(folder: string, requested: number) {
  const disk = await statfs(folder).catch(() => { throw unconfirmed() })
  const limit = Math.min(requested, disk.bavail * disk.bsize - 512 * 1024 * 1024)
  if (!Number.isSafeInteger(limit) || limit <= 0) throw stagingQuota()
  return limit
}

// Some CLI versions report the path after resolving an extension. Only a
// single regular file in this operation's private directory can be returned.
async function* readDownload(folder: string, data: unknown, inline: boolean, stagingBytes?: number) {
  const receipt = isRecord(data) ? data : {}
  const path = 'saved_path' in receipt ? receipt.saved_path : 'resource.bin'
  if (typeof path !== 'string' || !path || path.includes('\0')) return resourceUnavailable()
  const saved = resolve(folder, path)
  if (dirname(saved) !== folder && dirname(saved) !== await realpath(folder).catch(resourceUnavailable)) return resourceUnavailable()
  const file = join(folder, basename(saved))
  const before = await lstat(file).catch(resourceUnavailable)
  if (!before.isFile() || before.nlink !== 1 || !before.size || !Number.isSafeInteger(before.size) ||
      'size_bytes' in receipt && receipt.size_bytes !== before.size) return resourceUnavailable()
  if (stagingBytes !== undefined && before.size > stagingBytes) throw stagingQuota()
  if (inline && before.size > CONTEXT_RESOURCE_LIMIT) previewTooLarge()
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(resourceUnavailable)
  try {
    async function verifyFile() {
      const info = await handle.stat().catch(resourceUnavailable)
      if (!info.isFile() || info.nlink !== 1 || info.dev !== before.dev || info.ino !== before.ino ||
          info.size !== before.size || info.ctimeMs !== before.ctimeMs) resourceUnavailable()
    }
    await verifyFile()
    let remaining = before.size
    while (remaining > 0) {
      const bytes = Buffer.allocUnsafe(Math.min(remaining, CONTEXT_RESOURCE_CHUNK_LIMIT))
      const { bytesRead } = await handle.read(bytes).catch(resourceUnavailable)
      if (!bytesRead) return resourceUnavailable()
      remaining -= bytesRead
      yield bytes.subarray(0, bytesRead)
    }
    await verifyFile()
  } finally {
    await handle.close().catch(resourceUnavailable)
  }
}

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

/** The CLI has no per-request open_id flag. Pin the original user for every read.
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
  const asUser = ['--as', 'user', '--profile', self.profile, '--json', '--jq', '.']
  // --jq . requires JSON instead of letting the CLI save a binary response.
  function get(path: typeof contactsPath | typeof identityPath | typeof chats | MessagePath | `/im/v1/chats/${string}`) {
    return ['api', 'GET', '/open-apis' + path, ...asUser, '--params', '-']
  }
  async function read(args: string[], params: Parameters<Cli['run']>[1], assertCurrent?: () => Promise<void>, limit?: number) {
    if (assertCurrent) await assertCurrent()
    check()
    try {
      const reply = await cli.run(args, params, limit, 20_000)
      check()
      if (!isRecord(reply) || reply.ok !== true || reply.identity !== 'user' || !isRecord(reply.data)) throw unconfirmed()
      if (assertCurrent && (await whoami(cli, self.profile)).accountId !== self.accountId) throw accountChanged()
      return reply.data
    } finally { check() }
  }
  const identity = await read(get(identityPath), {})
  if (identity.open_id !== self.openId) throw accountChanged()
  return {
    accountId: self.accountId, openId: self.openId,
    async *resource(event: ContextSignal, key: string, current: () => Promise<void>, inline: boolean, staging?: { maxBytes: number }) {
      const type = feishuResourceType(event, key)
      const folder = await mkdtemp(join(tmpdir(), 'amux-message-')).catch(resourceUnavailable)
      try {
        const stagingBytes = staging && await availableStaging(folder, staging.maxBytes)
        await current()
        check()
        const reply = await cli.run(['im', '+messages-resources-download', '--as', 'user', '--profile', self.profile,
          '--json', '--message-id', event.id, '--file-key', key, '--type', type, '--output', 'resource.bin'],
          undefined, 16_384, 30_000, { folder, inline, ...(stagingBytes && { stagingBytes }) })
        if (!isRecord(reply) || reply.ok !== true || reply.identity !== 'user') return resourceUnavailable()
        if ((await whoami(cli, self.profile)).accountId !== self.accountId) throw accountChanged()
        check()
        await current()
        for await (const bytes of readDownload(folder, reply.data, inline, stagingBytes)) {
          check()
          yield bytes
        }
        check()
      } finally {
        await rm(folder, { recursive: true, force: true }).catch(resourceUnavailable)
      }
    },
    read(path: typeof chats | MessagePath, params: Record<string, string>, assertCurrent: () => Promise<void>) {
      return read(get(path), params, assertCurrent, path === chats ? undefined : messagePageBytes)
    },
    searchMessages(params: Record<string, string>, filter: Record<string, unknown>, current: () => Promise<void>) {
      return read(['api', 'POST', '/open-apis/im/v1/messages/search', ...asUser, '--params', '-', '--data',
        JSON.stringify({ query: '', filter })], params, current)
    },
    originals(ids: string[], current: () => Promise<void>) {
      return read(get('/im/v1/messages/mget'), { user_id_type: 'open_id', ...messageContent, message_ids: ids },
        current, messagePageBytes)
    },
    profiles(ids: string[], assertCurrent: () => Promise<void>) {
      return read(get(contactsPath), { user_id_type:'open_id', user_ids:ids }, assertCurrent)
    },
    reactions(input: ReactionQuery, assertCurrent: () => Promise<void>) {
      return read(['im', 'reactions', 'batch_query', ...asUser, '--params', '{"user_id_type":"open_id"}', '--data', '-'], input, assertCurrent)
    },
    chat(channelId: string, assertCurrent: () => Promise<void>) {
      return read(get(`/im/v1/chats/${encodeURIComponent(channelId)}`), {}, assertCurrent)
    },
    searchDirect(query: string, assertCurrent: () => Promise<void>) {
      return read(['contact', '+search-user', ...asUser, '--query', query, '--has-chatted',
        '--page-size', String(directSearchSize)], undefined, assertCurrent)
    },
    searchGroups(query: string, after: string | undefined, assertCurrent: () => Promise<void>) {
      const args = ['im', '+chat-search', ...asUser, '--query', query,
        '--search-types', joinedGroupTypes.join(','), '--page-size', String(discoverySize)]
      if (after !== undefined) args.push('--page-token', discoveryCursor(after))
      return read(args, undefined, assertCurrent)
    }
  }
}

export function createFeishuCliContextChannel(): UserContextChannel {
  return {
    adapterId,
    messageParts: feishuMessageParts,
    messagePresentation: feishuMessagePresentation,
    structuredParts: true,
    resourceKeys: feishuResourceKeys,
    ...resourceReaders(async function* (source, event, key, current, signal, inline, staging) {
      if (source.adapterId !== adapterId || !/^oc_[\w-]+$/u.test(source.channelId)) throw sourceInvalid()
      const user = await verify(selection(source.accountId), signal)
      yield* user.resource(event, key, current, inline, staging)
    }),
    capabilities, automationEvents: feishuEvents,
    selfSenderId(accountId) { return parseAccount(accountId)?.openId },
    activityScope(accountId) {
      const account = parseAccount(accountId)
      return account && feishuActivityScope(account.brand, account.appId)
    },
    nativeAccount(accountId) {
      const account = parseAccount(accountId)
      return account && { namespace: account.brand, accountId: account.openId }
    },
    // Only the Feishu OpenAPI adapter shares this brand's application-scoped open_id.
    // This local proposal does not invoke CLI or authorize a background CLI read.
    backgroundSource({ adapterId: origin, accountId, channelId }) {
      const account = parseAccount(accountId)
      if (origin === adapterId && account?.brand === 'feishu' && /^oc_[\w-]+$/u.test(channelId))
        return { adapterId: humanChannelDefinitions.larkApi.id, accountId: account.openId, channelId }
      return undefined
    },
    async accounts(signal) {
      return { adapterId, accountIds: await profiles(signal), custom: false, hasDefault: false }
    },
    async account(signal, expected) {
      return (await verify(expected === undefined ? undefined : selection(expected), signal)).accountId
    },
    async searchDirect(accountId, query, assertCurrent, signal) {
      const user = await verify(selection(accountId), signal)
      return directSearchPage(await user.searchDirect(query, assertCurrent), 'cli')
    },
    async searchGroups(accountId, query, after, assertCurrent, signal) {
      const user = await verify(selection(accountId), signal)
      return groupSearchPage(await user.searchGroups(query, after, assertCurrent), after, 'cli')
    },
    needsMessageDetails: needsFeishuDetails,
    async messageDetails({ adapterId:origin, accountId, channelId }, events, current, signal) {
      if (origin !== adapterId || !/^oc_[\w-]+$/u.test(channelId)) throw sourceInvalid()
      const account = selection(accountId)
      return feishuMessageDetails(channelId, events, async () => {
        const user = await verify(account, signal)
        return ({event, chatId}) => chatId ? user.chat(chatId, current)
          : user.read(`${messages}/${event.id}`, messageContent, current)
      }, current, signal)
    },
    async messageReactions({ adapterId: origin, accountId, channelId }, messageIds, current, signal, authors) {
      const account = parseAccount(accountId)
      if (!account || origin !== adapterId || !/^oc_[\w-]+$/u.test(channelId)) throw sourceInvalid()
      return feishuReactions(messageIds, account.openId, async () => {
        const user = await verify({ profile: account.profile, accountId }, signal)
        return input => user.reactions(input, current)
      }, current, signal, authors)
    },
    async reactionEvents(input, messageIds, cursor, current, signal) {
      const source = { ...input }
      const account = parseAccount(source.accountId)
      if (!account || source.adapterId !== adapterId || !/^oc_[\w-]+$/u.test(source.channelId)) throw sourceInvalid()
      return feishuReactionEvents(source, account.openId, messageIds, cursor, async () => {
        const user = await verify(selection(source.accountId), signal)
        return query => user.reactions(query, current)
      }, current, signal)
    },
    async senderProfiles(source, senderIds, current, signal, options) {
      if (source.adapterId !== adapterId || !/^oc_[\w-]+$/u.test(source.channelId)) throw sourceInvalid()
      return feishuProfiles(senderIds, async ids => {
        const user = await verify(selection(source.accountId), signal)
        return user.profiles(ids, current)
      }, current, signal, options?.skipAvatarFor)
    },
    ...feishuChatProfile(async (source, assertCurrent, signal) => {
      if (source.adapterId !== adapterId || !/^oc_[\w-]+$/u.test(source.channelId)) throw sourceInvalid()
      const user = await verify(selection(source.accountId), signal)
      return user.chat(source.channelId, assertCurrent)
    }),
    async discoverAutomation(accountId, events, since, cursor, current, signal) {
      const user = await verify(selection(accountId), signal)
      return discoverFeishuInbox({ adapterId, accountId }, user.openId, events, since, cursor,
        (params, filter) => user.searchMessages(params, filter, current), ids => user.originals(ids, current))
    },
    async discover(accountId, after, assertCurrent, signal) {
      const user = await verify(selection(accountId), signal)
      const page = chatPage(after)
      return page.decode(await user.read(chats, { ...page.params, types: 'p2p,group' }, assertCurrent))
    },
    openWindow: openHistoryWindow,
    openLiveWindow,
    async recheckTopics({adapterId:origin, accountId, channelId}, originals, current, signal) {
      if (origin !== adapterId || !/^oc_[\w-]+$/u.test(channelId)) throw sourceInvalid()
      return laterFeishuTopics(channelId, originals, async ids => {
        const user = await verify(selection(accountId), signal)
        return user.originals(ids, current)
      })
    },
    async collectTopic(input, anchor, cursor, assertCurrent, signal) {
      const source = { ...input }
      if (source.adapterId !== adapterId || !/^oc_[\w-]+$/u.test(source.channelId)) throw sourceInvalid()
      const readTopic = topicPage(source, anchor, cursor)
      const user = await verify(selection(source.accountId), signal)
      return readTopic((path, params) => user.read(path, params, assertCurrent))
    },
    async collect(input, cursor, assertCurrent, signal, options) {
      const source = { ...input }
      if (source.adapterId !== adapterId || !/^oc_[\w-]+$/u.test(source.channelId)) throw sourceInvalid()
      const page = messagePage(source, cursor, !options?.automation && options?.preferLatest)
      const user = await verify(selection(source.accountId), signal)
      const data = await user.read(messages, page.params, assertCurrent)
      return classifyFeishuPage(page, data, user.openId, options?.automation === true,
        () => user.chat(source.channelId, assertCurrent), signal)
    }
  }
}

export const feishuCli = {
  create: createFeishuCliContextChannel,
  issues: {
    FEISHU_CLI_UNAVAILABLE: 'Lark CLI is unavailable. Check its installation and PATH on this Host.',
    FEISHU_CLI_LOGIN_REQUIRED: 'Sign in to Lark CLI with the original account on this Host, then retry.',
    FEISHU_CLI_ACCOUNT_MISMATCH: issue.account,
    FEISHU_CLI_READ_UNCONFIRMED: 'Lark CLI did not confirm the read. Check the CLI and connection, then retry.',
    'FEISHU-CLI_CONTEXT_PAGE_INVALID': issue.page
  }
}
