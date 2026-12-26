import { spawn } from 'node:child_process'
import { lstatSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { AgentMuxError, CONTEXT_RESOURCE_LIMIT } from '@agentmux/core'
import type { ReactionQuery } from './feishu-reactions.js'

export const loginRequired = () => new AgentMuxError(
  'Check lark-cli auth status and sign in with the original user and required scopes on this Host.', 'FEISHU_CLI_LOGIN_REQUIRED')
export const accountChanged = () => new AgentMuxError(
  'The Lark CLI profile or account changed. Restore the original profile or choose another account.', 'FEISHU_CLI_ACCOUNT_MISMATCH')
export const unconfirmed = () => new AgentMuxError(
  'Lark CLI read unconfirmed. Check the installed CLI, connection and user permissions, then retry.', 'FEISHU_CLI_READ_UNCONFIRMED')

type Download = { folder: string; inline: boolean; stagingBytes?: number }
export const stagingQuota = () => new AgentMuxError(
  'Not enough space to stage the original attachment.', 'CONTEXT_STAGING_QUOTA')

// The private CLI folder may contain an extension-resolved name or a part
// file before the final receipt. Never open files, follow links or recurse.
function stagedBytes(folder: string) {
  let total = 0, largest = 0
  try {
    if (lstatSync(folder).isDirectory()) {
      for (const name of readdirSync(folder)) {
        const file = lstatSync(join(folder, name), { throwIfNoEntry: false })
        if (!file?.isFile() || file.nlink !== 1) continue
        total += file.size
        largest = Math.max(largest, file.size)
      }
    }
  } catch { /* Missing evidence confirms neither progress nor a quota failure. */ }
  return { total, largest }
}

// Lark CLI writes the failure envelope to stderr. Consume only its documented
// classification. Paths, upstream messages, credentials and hints stay private.
function downloadFailure(code: number | null, signal: NodeJS.Signals | null, stderr: Buffer[], timeout: boolean, download: Download) {
  if (timeout) return unconfirmedDownload('Lark CLI timed out downloading this attachment. Retry or open it in the original conversation.')
  if (download.inline && signal === 'SIGXFSZ') return unconfirmedDownload('Preview exceeds 8 MiB. Use Save to download the full attachment.')
  if (stderr.length) {
    try {
      const receipt = JSON.parse(Buffer.concat(stderr).toString('utf8'))
      if (receipt?.ok === false && receipt.identity === 'user' && receipt.error?.type === 'authorization')
        return new AgentMuxError('Lark denied this attachment download. Check the original user and app permissions.', 'FEISHU_CLI_ATTACHMENT_DENIED')
    } catch { /* An unrecognized error is not proof of a permissions failure. */ }
  }
  if (code === 3) return loginRequired()
  // A launcher may turn SIGXFSZ into a non-zero exit with a file at the bound.
  if (download.stagingBytes && (signal === 'SIGXFSZ' || stagedBytes(download.folder).largest >= download.stagingBytes))
    return stagingQuota()
  // A launcher may hide the native exit signal. Keep the cause unconfirmed.
  return download.inline ? unconfirmedDownload('Lark CLI could not read this attachment. Retry. For files over 8 MiB, use Save.') : unconfirmedDownload(undefined, true)
}

function unconfirmedDownload(message = 'Lark CLI could not download this attachment. Retry or open it in the original conversation.', single = false) {
  return new AgentMuxError(message, single ? 'CONTROL_UNAVAILABLE' : 'FEISHU_CLI_READ_UNCONFIRMED')
}

/** A fixed local CLI environment per operation. Never forward credential, auth
 * proxy, workspace, default profile or shell initialization overrides. */
export function larkCli(signal?: AbortSignal) {
  const home = homedir()
  const directory = process.env.LARKSUITE_CLI_CONFIG_DIR || join(home, '.lark-cli')
  if (!isAbsolute(directory)) throw loginRequired()
  const env = {
    HOME: home, PATH: (process.env.PATH || '').split(delimiter).filter(isAbsolute).join(delimiter),
    LARKSUITE_CLI_CONFIG_DIR: directory, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
    LARKSUITE_CLI_STRICT_MODE: process.env.LARKSUITE_CLI_STRICT_MODE,
    LARKSUITE_CLI_CONTENT_SAFETY_MODE: process.env.LARKSUITE_CLI_CONTENT_SAFETY_MODE
  }

  // lark-cli saves profiles by atomically replacing config.json. Check file
  // generation without opening it, including a switch away and back mid-read.
  // One local metadata check, with no async gap between approval and spawn.
  function generation() {
    try {
      const info = statSync(join(directory, 'config.json'), { bigint: true })
      if (info.isFile()) return [info.dev, info.ino, info.ctimeNs].join(':')
    } catch { /* The caller still probes whoami to distinguish a missing CLI. */ }
    return undefined
  }

  async function run(args: string[], params?: Record<string, string | string[]> | ReactionQuery, limit = 512 * 1024, timeoutMs = params ? 20_000 : 10_000, download?: Download): Promise<unknown> {
    signal?.throwIfAborted()
    if (!env.PATH) throw unconfirmed()
    // The stream owner monitors the consumer and aborts on abandonment. The native
    // CLI emits only a final receipt so elapsed time alone cannot establish a stall.
    const timeout = download && !download.inline && signal ? undefined : AbortSignal.timeout(timeoutMs)
    const stop = timeout && signal ? AbortSignal.any([signal, timeout]) : timeout ?? signal!
    return new Promise((resolve, reject) => {
      // The official npm launcher runs the native CLI as a child. On POSIX
      // cancel the operation's process group, including the native reader.
      const group = process.platform !== 'win32'
      // Bash uses KiB for RLIMIT_FSIZE. Recheck the exact byte budget after the final partial block.
      // Explicit Save has no staging quota. Every provider value stays a positional argument.
      const bound = download?.inline ? CONTEXT_RESOURCE_LIMIT : download?.stagingBytes
      if (download?.stagingBytes && !group) return reject(unconfirmed())
      const command = bound && group ? '/bin/bash' : 'lark-cli'
      const argv = bound && group ? ['--noprofile', '--norc', '-c', 'ulimit -f "$1" || exit 1; shift; exec lark-cli "$@"',
        'amux-download', String(Math.ceil(bound / 1024)), ...args] : args
      const options = { cwd: download?.folder ?? home, env, detached: group }
      const child = download ? spawn(command, argv, options)
        : spawn(command, argv, { ...options, stdio: ['pipe', 'pipe', 'ignore'] })
      const diagnostics: Buffer[] = []
      let diagnosticBytes = 0
      child.stderr?.on('data', (chunk: Buffer) => {
        diagnosticBytes += chunk.length
        if (diagnosticBytes <= 16_384) diagnostics.push(chunk)
        else diagnostics.length = 0
      })
      const chunks: Buffer[] = []
      let bytes = 0
      function cancel() {
        if (child.pid === undefined) return
        try { process.kill(group ? -child.pid : child.pid, 'SIGKILL') } catch { /* already exited */ }
      }
      // Only quota-bound background staging occupies an archive worker. Two
      // intervals without additional bytes allow for a delayed first write.
      // Explicit Save remains under the consumer's cancellation signal.
      let highWater = 0, idle = 0, stalled = false
      const monitor = download?.stagingBytes ? setInterval(() => {
        const { total } = stagedBytes(download.folder)
        if (total > highWater) {
          highWater = total
          idle = 0
        } else if (++idle === 2) {
          stalled = true
          cancel()
        }
      }, timeoutMs).unref() : undefined
      stop.addEventListener('abort', cancel, { once: true })
      child.on('error', (error: NodeJS.ErrnoException) => reject(error.code === 'ENOENT' ? new AgentMuxError(
        'Install lark-cli on this Host and make it available on PATH.', 'FEISHU_CLI_UNAVAILABLE') : unconfirmed()))
      child.stdin.on('error', () => { /* a closed reader is handled by its exit status */ })
      child.stdin.end(params ? JSON.stringify(params) : undefined)
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > limit) cancel()
        else chunks.push(chunk)
      })
      child.on('close', (code, exitSignal) => {
        clearInterval(monitor)
        stop.removeEventListener('abort', cancel)
        if (signal?.aborted) return reject(signal.reason)
        if (stalled) return reject(unconfirmedDownload('Lark CLI could not confirm further download progress. Retry the media archive.'))
        if (download && (code !== 0 || stop.aborted || bytes > limit))
          return reject(downloadFailure(code, exitSignal, diagnostics, !!timeout?.aborted, download))
        if (code === 3) return reject(loginRequired())
        if (code !== 0 || stop.aborted || bytes > limit) return reject(unconfirmed())
        try { resolve(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)))) }
        catch { reject(download ? unconfirmedDownload(undefined, !download.inline) : unconfirmed()) }
      })
    })
  }

  return { generation, run }
}
