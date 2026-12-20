import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentMuxError } from '@agentmux/core'
import { humanChannelDefinitions } from '../src/human-catalog.js'
import { contextCollectionIssue, createHumanAccounts, createUserContextChannels } from '../src/index.js'

const lark = {
  adapterId: 'feishu', accountId: 'ou_primary', other: 'ou_secondary', channelId: 'oc_test',
  token: 'feishu-personal-fixture', endpoint: 'https://open.feishu.cn/open-apis/authen/v1/user_info',
  auth: { code: 0, data: { open_id: 'ou_primary' } },
  changed: { code: 0, data: { open_id: 'ou_secondary' } },
  discover: { code: 0, data: { items: [{ chat_id: 'oc_test' }], has_more: false } },
  history: { code: 0, data: { items: [], has_more: false } }
}
const slack = {
  adapterId: 'slack', accountId: 'T01:U01', other: 'T02:U01', channelId: 'C01',
  token: 'xoxp-sample', endpoint: 'https://slack.com/api/auth.test',
  auth: { ok: true, team_id: 'T01', user_id: 'U01' },
  changed: { ok: true, team_id: 'T02', user_id: 'U01' },
  discover: { ok: true, channels: [{ id: 'C01' }] },
  history: { ok: true, messages: [], has_more: false }
}
const transport = vi.fn<typeof fetch>()
const reply = (...data: unknown[]) => { for (const item of data) transport.mockResolvedValueOnce(Response.json(item)) }
const bearer = () => transport.mock.calls.map(([, options]) => new Headers(options?.headers).get('authorization'))
const current = async () => {}
let directory: string
let accounts: ReturnType<typeof createHumanAccounts>
const channel = (adapterId: string) => createUserContextChannels(directory).find(c => c.adapterId === adapterId)!
const files = () => readdirSync(directory, { recursive: true, encoding: 'utf8' })
const tokenPath = () => join(directory, files().find(name => name.endsWith('/token'))!)
const variable = (adapterId: string) => 'AGENTMUX_' + adapterId.toUpperCase() + '_USER_TOKEN_FILE'

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'human-accounts-'))
  for (const p of [slack, lark]) vi.stubEnv(variable(p.adapterId), undefined)
  vi.stubGlobal('fetch', transport.mockReset())
  accounts = createHumanAccounts(directory)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true })
})

it.each([lark, slack])('persists a verified $adapterId identity and selects the exact token on every operation', async p => {
  const { adapterId, accountId, token, channelId } = p
  const original = join(directory, adapterId + '-user-token')
  writeFileSync(original, token + '-default', { mode: 0o600 })
  reply(p.auth, p.changed)
  await expect(accounts.save({ adapterId, token })).resolves.toEqual({ adapterId, accountId })
  expect(transport.mock.calls[0]![0]).toBe(p.endpoint)
  expect(statSync(tokenPath()).mode & 0o777).toBe(0o600)
  await expect(accounts.save({ adapterId, token: token + '-other' })).resolves.toEqual({ adapterId, accountId: p.other })
  expect(files().every(name => !name.includes(accountId) && !name.includes(p.other) && !name.includes(token))).toBe(true)
  expect(readFileSync(original, 'utf8')).toBe(token + '-default')
  const adapter = channel(adapterId)
  const saved = { adapterId, accountIds: [accountId, p.other], custom: false, hasDefault: true }
  expect(await createHumanAccounts(directory).list(adapterId)).toEqual(saved)
  expect(await adapter.accounts!()).toEqual(saved)
  expect(transport).toHaveBeenCalledTimes(2)
  transport.mockClear()
  reply(p.auth, p.changed, p.auth, p.discover, p.changed, p.history)
  await expect(adapter.account()).resolves.toBe(accountId)
  await expect(adapter.account(undefined, p.other)).resolves.toBe(p.other)
  expect(await adapter.discover!(accountId, undefined, current)).toEqual({ conversations: [{ channelId }], next: null })
  await expect(adapter.collect({ adapterId, accountId: p.other, channelId }, null, current)).resolves.toMatchObject({ events: [] })
  expect(bearer()).toEqual(['-default', '-other', '', '', '-other', '-other'].map(suffix => 'Bearer ' + token + suffix))
})

it.each([lark, slack])('restores a missing $adapterId credential only for the original source account without replacing it', async p => {
  const { adapterId, accountId, token, channelId } = p
  const input = { adapterId, token, expectedAccountId: accountId }
  const invalid = { code: 'INVALID_CONTROL_REQUEST' }
  await expect(accounts.save({ ...input, accountId })).rejects.toMatchObject(invalid)
  await expect(accounts.save({ ...input, expectedAccountId: 'wrong' })).rejects.toMatchObject(invalid)
  expect(transport).not.toHaveBeenCalled()
  reply(p.changed, p.auth, p.auth, p.auth, p.history)
  await expect(accounts.save(input)).rejects.toMatchObject({ code: adapterId.toUpperCase() + '_CONTEXT_ACCOUNT_MISMATCH' })
  expect(files()).toEqual([])
  await expect(accounts.save(input)).resolves.toEqual({ adapterId, accountId })
  await expect(accounts.save({ ...input, token: token + '-late' })).rejects.toMatchObject({ code: 'HUMAN_ACCOUNT_EXISTS' })
  const adapter = channel(adapterId)
  expect(await adapter.accounts!()).toEqual({ adapterId, accountIds: [accountId], custom: false, hasDefault: false })
  await expect(adapter.collect({ adapterId, accountId, channelId }, null, current)).resolves.toMatchObject({ events: [] })
  expect(bearer().slice(-2)).toEqual(['Bearer ' + token, 'Bearer ' + token])
})

it.each([lark, slack])('renews only the selected $adapterId user and stops on a later identity change', async p => {
  const { adapterId, accountId, token, channelId } = p
  const adapter = channel(adapterId)
  const next = token + '-new'
  reply(p.auth, p.auth, p.changed, p.auth, p.auth)
  await accounts.save({ adapterId, token })
  await expect(accounts.save({ adapterId, token: next })).rejects.toMatchObject({ code: 'HUMAN_ACCOUNT_EXISTS' })
  await expect(accounts.save({ adapterId, token: next, accountId })).rejects.toMatchObject({ code: adapterId.toUpperCase() + '_CONTEXT_ACCOUNT_MISMATCH' })
  expect(readFileSync(tokenPath(), 'utf8')).toBe(token)
  await accounts.save({ adapterId, token: next, accountId })
  expect(await adapter.account(undefined, accountId)).toBe(accountId)
  expect(bearer().at(-1)).toBe('Bearer ' + next)
  expect(files().filter(name => name.includes('.saving-'))).toEqual([])
  transport.mockClear()
  reply(p.changed, p.changed, p.changed)
  const mismatch = { code: adapterId.toUpperCase() + '_CONTEXT_ACCOUNT_MISMATCH' }
  const permission = vi.fn(current)
  await expect(adapter.account(undefined, accountId)).rejects.toMatchObject(mismatch)
  await expect(adapter.discover!(accountId, undefined, permission)).rejects.toMatchObject(mismatch)
  await expect(adapter.collect({ adapterId, accountId, channelId }, null, permission)).rejects.toMatchObject(mismatch)
  expect(permission).not.toHaveBeenCalled()
  expect(transport.mock.calls.map(([url]) => url)).toEqual([p.endpoint, p.endpoint, p.endpoint])
})

it('respects the explicit override and leaves both the saved and original files untouched', async () => {
  const { adapterId, accountId, token } = lark
  reply(lark.auth, slack.auth, lark.changed)
  await accounts.save({ adapterId, token })
  await accounts.save({ adapterId: slack.adapterId, token: slack.token })
  const path = join(directory, 'override')
  writeFileSync(path, 'custom-demo', { mode: 0o600 })
  writeFileSync(join(directory, 'feishu-user-token'), 'original-default', { mode: 0o600 })
  vi.stubEnv(variable(adapterId), path)
  const adapter = channel(adapterId)
  expect(await adapter.accounts!()).toEqual({ adapterId, custom: true, hasDefault: false, accountIds: [] })
  expect((await accounts.list('slack')).accountIds).toEqual([slack.accountId])
  await expect(accounts.save({ adapterId, accountId, token })).rejects.toMatchObject({ code: 'HUMAN_ACCOUNT_CUSTOM', detail: variable(adapterId) })
  await expect(adapter.account(undefined, accountId)).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_ACCOUNT_MISMATCH' })
  expect(bearer()).toEqual(['Bearer ' + token, 'Bearer ' + slack.token, 'Bearer custom-demo'])
  expect(readFileSync(path, 'utf8')).toBe('custom-demo')
  vi.stubEnv(variable(adapterId), undefined)
  expect((await adapter.accounts!()).accountIds).toEqual([accountId])
})

it('pins the verified Feishu token through approval while rotating the next operation', async () => {
  const { adapterId, accountId, token, channelId } = lark
  const next = token + '-new'
  reply(lark.auth, lark.auth, lark.auth,
    { code: 0, data: { sender: { id: accountId, sender_type: 'user', id_type: 'open_id' }, chat_id: channelId, message_id: 'om_ok' } }, lark.auth)
  await accounts.save({ adapterId, token })
  const adapter = channel(adapterId)
  await expect(adapter.send!({ adapterId, accountId, channelId }, { text: 'fixture', operationId: 'test' }, async () => {
    await accounts.save({ adapterId, accountId, token: next })
  })).resolves.toEqual({ messageId: 'om_ok' })
  await adapter.account(undefined, accountId)
  expect(bearer()).toEqual([token, token, next, token, next].map(value => 'Bearer ' + value))
  expect(transport.mock.calls[3]![1]?.method).toBe('POST')
})

it('never publishes credentials on invalid input, platform refusal, cancellation or identity echoes', async () => {
  const { adapterId, token } = lark
  for (const input of [{ adapterId: '../other', token }, { adapterId: 'slack', token: 'xoxb-wrong' },
    ...[slack.token, 'xoxb-app', 'xapp-1-app', 'xoxe.xoxp-user', 'xwfp-workflow'].map(token => ({ adapterId, token })),
    { adapterId, accountId: 'ou_../target', token }, { adapterId, token: 'Bearer ' + token }, { adapterId, token: 'a'.repeat(16385) }]) {
    await expect(accounts.save(input)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  }
  expect(transport).not.toHaveBeenCalled()
  reply({ code: 99991677, msg: token }, { code: 0, data: { open_id: 'ou_' + token } }, { ...slack.auth, bot_id: 'B10' })
  await expect(accounts.save({ adapterId, token })).rejects.toMatchObject({
    code: 'FEISHU_CONTEXT_CREDENTIAL_EXPIRED', message: expect.not.stringContaining(token)
  })
  await expect(accounts.save({ adapterId, token })).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_ACCOUNT_UNCONFIRMED' })
  await expect(accounts.save({ adapterId: 'slack', token: slack.token })).rejects.toMatchObject({ code: 'SLACK_CONTEXT_ACCOUNT_UNCONFIRMED' })
  const stop = new AbortController()
  transport.mockImplementationOnce(async () => { stop.abort(new Error(token)); return Response.json(lark.auth) })
  await expect(accounts.save({ adapterId, token }, stop.signal)).rejects.toMatchObject({
    code: 'REQUEST_CANCELLED', message: expect.not.stringContaining(token)
  })
  expect(files()).toEqual([])
})

it('never includes the submitted secret or file path in failure details, including a late override', async () => {
  const { adapterId, token } = lark
  transport.mockRejectedValueOnce(new Error('request failed: ' + token))
  transport.mockImplementationOnce(async () => {
    vi.stubEnv(variable(adapterId), join(directory, token))
    return Response.json(lark.auth)
  })
  for (const code of ['FEISHU_CONTEXT_READ_UNCONFIRMED', 'HUMAN_ACCOUNT_CUSTOM']) {
    const failure = await accounts.save({ adapterId, token }).catch(e => e)
    expect(failure.code).toBe(code)
    const output = JSON.stringify({ ...failure, message: failure.message })
    expect(output).not.toContain(directory)
    expect(output).not.toContain(token)
  }
  expect(files()).toEqual([])
})

it('publishes only one complete account on competing adds and rejects overlapping renewal', async () => {
  const { adapterId, accountId, token } = lark
  const tokens = [token, token + '-other']
  reply(lark.auth, lark.auth, lark.auth)
  const results = await Promise.allSettled(tokens.map(token => createHumanAccounts(directory).save({ adapterId, token })))
  expect(results.filter(row => row.status === 'rejected')).toMatchObject([{ reason: { code: 'HUMAN_ACCOUNT_EXISTS' } }])
  expect(readFileSync(tokenPath(), 'utf8')).toBe(tokens[results.findIndex(row => row.status === 'fulfilled')])
  expect((await accounts.list(adapterId)).accountIds).toEqual([accountId])
  const first = accounts.save({ adapterId, accountId, token: token + '-renewed' })
  await expect(accounts.save({ adapterId, accountId, token })).rejects.toMatchObject({ code: 'CONFIG_CONFLICT' })
  await first
  expect(transport).toHaveBeenCalledTimes(3)
  expect(readFileSync(tokenPath(), 'utf8')).toBe(token + '-renewed')
  expect(files().filter(name => name.includes('.saving-'))).toEqual([])
})

it('refuses an unknown renewal and never overwrites a saved account with damaged metadata', async () => {
  const { adapterId, accountId, token } = lark
  reply(lark.auth, lark.auth, lark.auth, slack.auth)
  const renewal = { adapterId, accountId, token: token + '-new' }
  const unconfirmed = { code: 'HUMAN_ACCOUNTS_UNCONFIRMED' }
  await expect(accounts.save(renewal)).rejects.toMatchObject(unconfirmed)
  expect(files()).toEqual([])
  await accounts.save({ adapterId, token })
  const marker = join(directory, files().find(name => name.endsWith('/account'))!)
  writeFileSync(marker, lark.other)
  await expect(accounts.list(adapterId)).resolves.toMatchObject({ accountIds: [], unconfirmed: 1 })
  await expect(accounts.save(renewal)).rejects.toMatchObject(unconfirmed)
  expect(readFileSync(tokenPath(), 'utf8')).toBe(token)
  await accounts.save({ adapterId: 'slack', token: slack.token })
  expect((await accounts.list('slack')).accountIds).toEqual([slack.accountId])
})

it('lists only account metadata and refuses to follow an unreadable or redirected managed token to another credential', async () => {
  const { adapterId, accountId, token } = lark
  reply(lark.auth)
  await accounts.save({ adapterId, token })
  const file = tokenPath()
  const legacy = join(directory, 'feishu-user-token')
  writeFileSync(legacy, 'legacy', { mode: 0o600 })
  chmodSync(file, 0o644)
  const adapter = channel(adapterId)
  expect((await adapter.accounts!()).accountIds).toEqual([accountId])
  const unavailable = { code: 'HUMAN_ACCOUNT_TOKEN_UNAVAILABLE', message: expect.not.stringContaining(directory) }
  await expect(adapter.account(undefined, accountId)).rejects.toMatchObject(unavailable)
  rmSync(file)
  await expect(adapter.account(undefined, accountId)).rejects.toMatchObject(unavailable)
  symlinkSync(legacy, file)
  await expect(adapter.account(undefined, accountId)).rejects.toMatchObject(unavailable)
  expect(transport).toHaveBeenCalledOnce()
})

it('keeps the browser catalog in step with the actual channels without exposing a token manager', async () => {
  const { larkDocument, larkApi, larkCli } = humanChannelDefinitions
  const channels = createUserContextChannels(directory)
  expect(Object.values(humanChannelDefinitions).map(({ id, capabilities }) => ({ adapterId: id, capabilities })))
    .toEqual(channels.map(({ adapterId, capabilities }) => ({ adapterId, capabilities })))
  expect(larkDocument.accountAdapterId).toBe(larkApi.id)
  for (const adapterId of [larkCli.id, larkDocument.id, 'constructor', '__proto__']) {
    await expect(accounts.list(adapterId)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
    await expect(accounts.save({ adapterId, token: lark.token })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  }
  expect(transport).not.toHaveBeenCalled()
  expect(files()).toEqual([])
  reply(lark.auth)
  await accounts.save({ adapterId: larkDocument.accountAdapterId, token: lark.token })
  await expect(channel(larkDocument.id).accounts!()).resolves.toEqual({
    adapterId: larkDocument.id, accountIds: [lark.accountId], custom: false, hasDefault: false
  })
  expect(transport).toHaveBeenCalledTimes(1)
})

it.each([lark, slack])('keeps foreign tokens local and restores the selected $adapterId file after correction', async p => {
  const other = p.adapterId === lark.adapterId ? slack : lark
  const adapter = channel(p.adapterId)
  const variableName = variable(p.adapterId)
  const defaultName = p.adapterId + '-user-token'
  const original = join(directory, defaultName)
  const override = join(directory, 'private-override')
  const verify = () => adapter.account(undefined, p.accountId)
  const code = p.adapterId.toUpperCase() + '_CONTEXT_CREDENTIAL_UNAVAILABLE'
  writeFileSync(original, other.token, { mode: 0o600 })
  await expect(verify()).rejects.toMatchObject({ code, detail: defaultName, message: expect.not.stringContaining(other.token) })
  expect(transport).not.toHaveBeenCalled()

  writeFileSync(original, p.token)
  reply(p.auth, p.auth)
  await expect(verify()).resolves.toBe(p.accountId)
  await accounts.save({ adapterId: p.adapterId, token: p.token })
  transport.mockClear()
  writeFileSync(override, other.token, { mode: 0o600 })
  vi.stubEnv(variableName, override)
  await expect(verify()).rejects.toMatchObject({ code, detail: variableName })
  vi.stubEnv(variableName, undefined)
  writeFileSync(tokenPath(), other.token)
  await expect(verify()).rejects.toMatchObject({ code: 'HUMAN_ACCOUNT_TOKEN_UNAVAILABLE' })
  if (p.adapterId === lark.adapterId) {
    await expect(channel('feishu-docx').account(undefined, p.accountId)).rejects.toMatchObject({ code: 'HUMAN_ACCOUNT_TOKEN_UNAVAILABLE' })
  }
  expect(transport).not.toHaveBeenCalled()
  const next = p.token + '-renewed'
  reply(p.auth, p.auth)
  await accounts.save({ adapterId: p.adapterId, accountId: p.accountId, token: next })
  await expect(verify()).resolves.toBe(p.accountId)
  expect(bearer()).toEqual(['Bearer ' + next, 'Bearer ' + next])
})

it('persists only registered diagnostic text across local, API and command failures', async () => {
  const secret = 'private request or payload'
  const issueFor = (code: string) => contextCollectionIssue(new AgentMuxError(secret, code, secret))
  expect(issueFor('FEISHU_CLI_LOGIN_REQUIRED')).toBe('Sign in to Lark CLI with the original account on this Host, then retry.')
  expect(issueFor('FEISHU-CLI_CONTEXT_PAGE_INVALID')).toBe('The platform page or cursor could not be verified. This page was not saved.')
  expect(issueFor('CONTROL_PROTOCOL_ERROR')).toBe('Message content or format could not be verified. This page was not saved.')
  for (const code of ['constructor', '__proto__', 'OTHER_CONTEXT_ACCOUNT_MISMATCH', secret]) expect(issueFor(code)).toBeUndefined()
  expect(contextCollectionIssue({ code: 'FEISHU_CLI_LOGIN_REQUIRED', message: secret })).toBeUndefined()

  for (const p of [lark, slack]) {
    const adapter = channel(p.adapterId)
    const read = () => adapter.account().catch(contextCollectionIssue)
    await expect(read()).resolves.toBe('The original account credential is unavailable. Check its settings on this Host.')
    writeFileSync(join(directory, p.adapterId + '-user-token'), p.token, { mode: 0o600 })
    reply(p.adapterId === lark.adapterId ? { code: 99991677, msg: secret } : { ok: false, error: 'token_revoked', detail: secret })
    await expect(read()).resolves.toBe('The platform rejected the credential. Renew the original user token, then retry.')
  }
  expect(transport).toHaveBeenCalledTimes(2)
})
