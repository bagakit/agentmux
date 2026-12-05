import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { AgentMuxError } from '@agentmux/core'

/** Resolve once per operation. Rotation applies to the next operation, never between identity and I/O. */
export async function userToken(platform: 'feishu' | 'slack', directory?: string): Promise<string> {
  const fileName = platform + '-user-token'
  const variable = 'AGENTMUX_' + platform.toUpperCase() + '_USER_TOKEN_FILE'
  const path = process.env[variable] ?? (directory && join(directory, fileName))
  if (path && isAbsolute(path)) {
    try {
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stat = await file.stat()
        if (stat.isFile() && (stat.mode & 0o077) === 0 && (!process.getuid || stat.uid === process.getuid()) && stat.size <= 16384) {
          const { buffer, bytesRead } = await file.read(Buffer.alloc(stat.size + 1))
          const token = bytesRead === stat.size ? buffer.toString('utf8', 0, bytesRead).trim() : ''
          if (token && !/\s/u.test(token)) return token
        }
      } finally { await file.close() }
    } catch { /* Do not expose the Host path or credentials in public errors. */ }
  }
  throw new AgentMuxError('Check the Host’s private ' + fileName + ' file or ' + variable + ' path.',
    platform.toUpperCase() + '_CONTEXT_CREDENTIAL_UNAVAILABLE')
}

/** Decode a bounded page. Platform adapters own the URL, headers and error mapping. */
export async function readPage(response: Response, limit: number): Promise<unknown> {
  if (!response.ok || !response.body) { await response.body?.cancel(); return null }
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > limit) return null
    chunks.push(chunk)
  }
  return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)))
}
