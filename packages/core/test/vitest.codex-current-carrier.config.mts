import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const root = resolve(import.meta.dirname, '../../..')
const mutation = process.env.AGENTMUX_CURRENT_CODEX_MUTATION
if (mutation && !['trust-release', 'park-preflight', 'restore-old-version', 'corrupt-raw-busy-draft', 'abort-original-instead-of-queue'].includes(mutation)) {
  throw new Error('Unknown prompt carrier mutation')
}
export default defineConfig({ root,
  resolve: { alias: {
    '@agentmux/providers/codex/input-protocol': resolve(root, 'packages/providers/src/codex/input-protocol.ts'),
    '@agentmux/providers/codex/native-queue': resolve(root, 'packages/providers/src/codex/native-queue.ts'),
    '@agentmux/conversation/semantics': resolve(root, 'packages/conversation/src/conversation-stream.ts'),
  } },
  cacheDir: resolve(root, '.local/channel-current-session-regression/codex-current-carrier/cache', mutation ?? 'candidate'),
  plugins: [{ name: 'prompt-carrier-loaded-source', enforce: 'pre', transform(code, id) {
    const path = relative(root, id.split('?')[0]!)
    if ((!path.startsWith('packages/core/src/') && !path.startsWith('packages/providers/src/')) || !path.endsWith('.ts')) return
    const original = code
    if (mutation === 'trust-release' && path === 'packages/core/src/providers/codex-managed-capabilities.ts') {
      const anchor = 'await inspectProtocol(executable.path, env, cwd)'
      if (code.split(anchor).length !== 2) throw new Error('Expected one installed protocol observation')
      code = code.replace(anchor, "(" + anchor + ", { create: 'materialized-history', resume: true })")
    }
    if (mutation === 'park-preflight' && path === 'packages/core/src/providers/codex-native-input.ts') {
      const anchor = 'if (disconnected) throw listenerUnavailable()'
      if (code.split(anchor).length !== 2) throw new Error('Expected one preflight disconnect handler')
      code = code.replace(anchor, 'if (disconnected) throw unavailable()')
    }
    if (mutation === 'restore-old-version' && path === 'packages/providers/src/codex/native-queue.ts') {
      const anchor = "    await assertFile(executable)\n"
      if (code.split(anchor).length !== 2) throw new Error('Version qualification mutation needs one actual owner anchor')
      code = code.replace(anchor, anchor + "    if ((await import('node:child_process')).execFileSync(executable.path, ['--version'], { encoding: 'utf8', signal }).trim() !== 'codex-cli 0.163.0') throw unavailable()\n")
    }
    if (path === 'packages/core/src/client.ts' && (mutation === 'corrupt-raw-busy-draft' || mutation === 'abort-original-instead-of-queue')) {
      const anchor = "    return await this.writeAgentInput(session, input.data, input.source, 'write'"
      if (code.split(anchor).length !== 2) throw new Error('Raw terminal mutation needs one actual Owner anchor')
      const selectData = mutation === 'corrupt-raw-busy-draft'
        ? `const data = typeof input.data === 'string' ? input.data.replace('PRIVATE_QUEUE_BUSY_DRAFT', 'PRIVATE_QUEUE_BUSY_WRONG') : input.data`
        : `const data = input.data === '\\r' && process.env.AGENTMUX_CURRENT_CODEX_QUEUE_KEY === 'true' ? '\\x1b' : input.data`
      code = code.replace(anchor, '    ' + selectData + '\n' + anchor.replace('input.data', 'data'))
    }
    const sha = (value: string) => createHash('sha256').update(value).digest('hex')
    if (process.env.AGENTMUX_CURRENT_CODEX_LOADED) appendFileSync(process.env.AGENTMUX_CURRENT_CODEX_LOADED,
      JSON.stringify({ path, originalSHA256: sha(original), sha256: sha(code), ...(original === code ? {} : { mutation }) }) + '\n')
    if (code !== original) return { code, map: null }
  } }],
  test: { environment: 'node', globalSetup: [], setupFiles: [], passWithNoTests: false, fileParallelism: false,
    include: ['packages/core/test/codex-current-carrier-native.test.ts'], testTimeout: 90_000 }
})
