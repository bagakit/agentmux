import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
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

// Lark CLI writes the failure envelope to stderr. Consume only its documented
// classification. Paths, upstream messages, credentials and hints stay private.
function downloadFailure(code: number | null, signal: NodeJS.Signals | null, stderr: Buffer[], timeout: boolean) {
  if (timeout) return unconfirmedDownload('Lark CLI timed out downloading this attachment. Retry or open it in the original conversation.')
  if (signal === 'SIGXFSZ') return unconfirmedDownload('This attachment exceeds the 8 MiB limit. Open it in the original conversation.')
  if (stderr.length) {
    try {
      const receipt = JSON.parse(Buffer.concat(stderr).toString('utf8'))
      if (receipt?.ok === false && receipt.identity === 'user' && receipt.error?.type === 'authorization')
        return new AgentMuxError('Lark denied this attachment download. Check the original user and app permissions.', 'FEISHU_CLI_ATTACHMENT_DENIED')
    } catch { /* An unrecognized error is not proof of a permissions failure. */ }
  }
  if (code === 3) return loginRequired()
  return unconfirmedDownload()
}

function unconfirmedDownload(message = 'Lark CLI could not download this attachment. Retry or open it in the original conversation (8 MiB limit).') {
  return new AgentMuxError(message, 'FEISHU_CLI_READ_UNCONFIRMED')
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

  async function run(args: string[], params?: Record<string, string | string[]> | ReactionQuery, limit = 512 * 1024, timeoutMs = params ? 20_000 : 10_000, downloadDirectory?: string): Promise<unknown> {
    signal?.throwIfAborted()
    if (!env.PATH) throw unconfirmed()
    const timeout = AbortSignal.timeout(timeoutMs)
    const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
    return new Promise((resolve, reject) => {
      // The official npm launcher runs the native CLI as a child. On POSIX
      // cancel the operation's process group, including the native reader.
      const group = process.platform !== 'win32'
      // Limit the native downloader and its temporary files before any bytes hit disk.
      // Bash uses KiB for RLIMIT_FSIZE. Every provider value stays a positional argument.
      const bounded = downloadDirectory && group
      const command = bounded ? '/bin/bash' : 'lark-cli'
      const argv = bounded ? ['--noprofile', '--norc', '-c', 'ulimit -f "$1" || exit 1; shift; exec lark-cli "$@"',
        'amux-download', String(CONTEXT_RESOURCE_LIMIT / 1024), ...args] : args
      const options = { cwd: downloadDirectory ?? home, env, detached: group }
      const child = downloadDirectory ? spawn(command, argv, options)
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
        stop.removeEventListener('abort', cancel)
        if (signal?.aborted) return reject(signal.reason)
        if (downloadDirectory && (code !== 0 || stop.aborted || bytes > limit))
          return reject(downloadFailure(code, exitSignal, diagnostics, timeout.aborted))
        if (code === 3) return reject(loginRequired())
        if (code !== 0 || stop.aborted || bytes > limit) return reject(unconfirmed())
        try { resolve(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)))) }
        catch { reject(downloadDirectory ? unconfirmedDownload() : unconfirmed()) }
      })
    })
  }

  return { generation, run }
}
