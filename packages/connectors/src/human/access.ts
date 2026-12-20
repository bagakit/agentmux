import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { AgentMuxError } from '@agentmux/core'
import { savedTokenPath, tokenLocation, type AccountFormat } from './account-store.js'

export type TokenAccount = AccountFormat & {
  acceptsToken(token: string): boolean
  createVerifier(): (token: string, signal?: AbortSignal) => Promise<string>
}

export function validToken(account: TokenAccount, token: unknown): token is string {
  return typeof token === 'string' && !!token && Buffer.byteLength(token) <= 16384 && !/[\s\x00-\x1f\x7f]/u.test(token) &&
    account.acceptsToken(token)
}

/** Resolve once per operation. Rotation applies to the next operation, never between identity and I/O. */
export async function userToken(account: TokenAccount, directory?: string, expected?: string): Promise<string> {
  const { fileName, variable, override } = tokenLocation(account)
  const saved = override === undefined && directory && isAbsolute(directory) && expected !== undefined
    ? await savedTokenPath(directory, account, expected) : undefined
  const path = override ?? saved ?? (directory && join(directory, fileName))
  // The public detail names the selected setting. It never contains the Host path or file contents.
  const issue = (message: string) => saved
    ? new AgentMuxError('Could not read the saved token. Select the original account and renew it.', 'HUMAN_ACCOUNT_TOKEN_UNAVAILABLE')
    : new AgentMuxError(message, account.id.toUpperCase() + '_CONTEXT_CREDENTIAL_UNAVAILABLE', override === undefined ? fileName : variable)
  if (!path || !isAbsolute(path)) throw issue('The personal token file needs an absolute path on this Host.')
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile()) throw issue('Choose a regular file for your personal token.')
      if (process.getuid && stat.uid !== process.getuid()) throw issue('The token file belongs to another user. Use a file owned by the Host user.')
      if (stat.mode & 0o077) throw issue('The token file allows group or other access. Restrict its permissions to 600.')
      if (!stat.size || stat.size > 16384) throw issue('The token file must contain only one personal token, up to 16 KB.')
      const { buffer, bytesRead } = await file.read(Buffer.alloc(stat.size + 1))
      if (bytesRead !== stat.size) throw issue('The token file changed while being read. Check it again.')
      const token = buffer.toString('utf8', 0, bytesRead).trim()
      if (!validToken(account, token))
        throw issue('Save only the personal token as plain text, without a Bearer header or application secret.')
      return token
    } finally { await file.close() }
  } catch (cause) {
    if (cause instanceof AgentMuxError) throw cause
    const code = (cause as NodeJS.ErrnoException).code
    if (code === 'ENOENT') throw issue(override === undefined
      ? 'No personal token file was found in the default folder.'
      : 'The configured personal token file was not found.')
    if (code === 'ELOOP') throw issue('Use a regular token file instead of a symbolic link.')
    throw issue('This Host could not read the personal token file. Check its location and access permissions.')
  }
}

/** Only adapter-generated diagnostics may cross the transport error boundary. */
export class ContextAccessError extends AgentMuxError {}

/** Decode bounded success and 4xx envelopes. Callers must require response.ok before accepting data. */
export async function readPage(response: Response, limit: number): Promise<unknown> {
  if (!response.body || !response.ok && (response.status < 400 || response.status >= 500)) { await response.body?.cancel(); return null }
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > limit) return null
    chunks.push(chunk)
  }
  return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)))
}
