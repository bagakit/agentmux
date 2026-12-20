import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { AgentMuxError } from '@agentmux/core'

// The storage namespace and account syntax always come from a registered adapter.
export type AccountFormat = { readonly id: string; readonly accountPattern: RegExp }
export const accountIdFor = (account: AccountFormat, id: unknown): id is string =>
  typeof id === 'string' && id.length <= 4096 && account.accountPattern.test(id)

export function tokenLocation(account: AccountFormat) {
  const variable = 'AGENTMUX_' + account.id.toUpperCase() + '_USER_TOKEN_FILE'
  return { variable, override: process.env[variable], fileName: account.id + '-user-token' }
}

const key = (id: string) => createHash('sha256').update(id).digest('hex')
const root = (directory: string, account: AccountFormat) => join(directory, account.id + '-user-accounts')
function unconfirmed(): never {
  throw new AgentMuxError('Check the private account directory on this Host, then refresh the saved accounts.', 'HUMAN_ACCOUNTS_UNCONFIRMED')
}
async function stat(path: string) {
  try { return await lstat(path) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') unconfirmed() }
}
async function privateDirectory(path: string) {
  const entry = await stat(path)
  if (!entry) return false
  if (!entry.isDirectory() || (entry.mode & 0o077) || (process.getuid && entry.uid !== process.getuid())) unconfirmed()
  return true
}

/** Only absence of a managed account permits using the legacy default file. */
export async function savedTokenPath(directory: string, account: AccountFormat, id: string) {
  const parent = root(directory, account)
  const location = join(parent, key(id))
  if (await privateDirectory(parent) && await privateDirectory(location)) return join(location, 'token')
}

// Discovery reads the bounded ID record only. It cannot load a token or contact a platform.
async function readId(location: string, account: AccountFormat, name: string) {
  if (!await privateDirectory(location)) unconfirmed()
  const file = await open(join(location, 'account'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > 4096 || info.mode & 0o077 || (process.getuid && info.uid !== process.getuid())) unconfirmed()
    const { buffer, bytesRead } = await file.read(Buffer.alloc(info.size + 1))
    const id = buffer.toString('utf8', 0, bytesRead)
    if (bytesRead !== info.size || !accountIdFor(account, id) || key(id) !== name) unconfirmed()
    return id
  } finally { await file.close() }
}

export async function listAccounts(directory: string | undefined, account: AccountFormat) {
  const adapterId = account.id
  const { override, fileName } = tokenLocation(account)
  const accountIds: string[] = []
  if (override !== undefined) return { adapterId, accountIds, custom: true, hasDefault: false }
  if (directory === undefined) return { adapterId, accountIds, custom: false, hasDefault: false }
  if (!isAbsolute(directory)) unconfirmed()
  try {
    let unconfirmedCount = 0
    const hasDefault = !!await stat(join(directory, fileName))
    const parent = root(directory, account)
    if (await privateDirectory(parent)) {
      for (const name of await readdir(parent)) {
        if (!/^[\da-f]{64}$/u.test(name)) continue
        try { accountIds.push(await readId(join(parent, name), account, name)) }
        catch { unconfirmedCount++ }
      }
    }
    return { adapterId, accountIds: accountIds.sort(), custom: false, hasDefault, ...(unconfirmedCount ? { unconfirmed: unconfirmedCount } : {}) }
  } catch { return unconfirmed() }
}

async function syncDirectory(path: string) {
  const file = await open(path, constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW)
  try { await file.sync() } finally { await file.close() }
}

export function checkWritable(directory: string, account: AccountFormat, signal?: AbortSignal) {
  if (signal?.aborted) throw new AgentMuxError('Saving the personal account was cancelled.', 'REQUEST_CANCELLED')
  if (!isAbsolute(directory)) unconfirmed()
  const { override, variable } = tokenLocation(account)
  if (override !== undefined)
    throw new AgentMuxError('This Host uses a custom token file. Update that file and check the account again.', 'HUMAN_ACCOUNT_CUSTOM', variable)
}

function alreadySaved(): never {
  throw new AgentMuxError('This account is already saved. Select it to renew its token.', 'HUMAN_ACCOUNT_EXISTS')
}

/** Publish a complete new account or atomically replace only a verified account's token. */
export async function storeAccount(directory: string, account: AccountFormat, id: string, token: string, renew: boolean, signal?: AbortSignal) {
  const parent = root(directory, account)
  const name = key(id)
  const destination = join(parent, name)
  let staged: string | undefined
  try {
    if (!await privateDirectory(parent)) {
      if (renew) unconfirmed()
      try { await mkdir(parent, { mode: 0o700 }) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
      if (!await privateDirectory(parent)) unconfirmed()
    }
    if (renew) await readId(destination, account, name)
    else if (await privateDirectory(destination)) alreadySaved()

    staged = await mkdtemp(join(parent, '.saving-'))
    const options = { mode: 0o600, flag: 'wx', flush: true }
    if (!renew) await writeFile(join(staged, 'account'), id, options)
    await writeFile(join(staged, 'token'), token, options)
    await syncDirectory(staged)
    checkWritable(directory, account, signal)
    if (renew) {
      await rename(join(staged, 'token'), join(destination, 'token'))
      await syncDirectory(destination)
    } else {
      // Another creator's published directory is nonempty and cannot be replaced by rename.
      try { await rename(staged, destination) }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOTEMPTY' || code === 'EEXIST') alreadySaved()
        throw error
      }
      staged = undefined
    }
    await syncDirectory(parent)
    await syncDirectory(directory)
  } catch (error) {
    if (error instanceof AgentMuxError) throw error
    throw new AgentMuxError('Saving the personal account is unconfirmed. Refresh and check it before retrying.', 'HUMAN_ACCOUNT_SAVE_UNCONFIRMED')
  } finally {
    if (staged) await rm(staged, { recursive: true, force: true }).catch(() => {})
  }
}
