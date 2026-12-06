import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { loadConfigFromFile } from 'vite'

const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex')

export async function loadCurrentSourceBinding(root) {
  const configPath = join(root, 'apps/desktop/test/vitest.mote-context.config.mts')
  const loaded = await loadConfigFromFile({ command: 'build', mode: 'test' }, configPath, root)
  const aliases = loaded.config.resolve?.alias ?? []
  const identityRuntimeSource = resolve(root, 'packages/identity/dist/runtime-source.js')
  const terminalHeadless = resolve(root, 'packages/terminal-semantics/dist/headless.js')
  assert.ok(existsSync(identityRuntimeSource), 'Current worktree identity runtime-source dist is required')
  assert.ok(existsSync(terminalHeadless), 'Current worktree terminal-semantics headless dist is required')
  const browserSource = resolve(root, 'packages/browser/src/index.ts')
  const identityAlias = aliases.find(alias => String(alias.find).includes('@agentmux\\/identity\\/runtime-source'))
  const terminalAlias = aliases.find(alias => String(alias.find).includes('@agentmux\\/terminal-semantics\\/headless'))
  const browserAlias = aliases.find(alias => String(alias.find) === '/^@agentmux\\/browser$/')
  assert.equal(identityAlias?.replacement, identityRuntimeSource, 'vitest.mote-context must bind identity runtime-source to current dist')
  assert.equal(terminalAlias?.replacement, terminalHeadless, 'vitest.mote-context must bind terminal headless to current dist')
  assert.equal(browserAlias?.replacement, browserSource, 'vitest.mote-context must bind Browser to current source')
  const require = createRequire(join(root, 'apps/desktop/package.json'))
  const zodEntry = realpathSync(require.resolve('zod'))
  assert.ok(zodEntry.startsWith(realpathSync(join(root, 'node_modules'))), 'zod must resolve from the shared installed dependency tree')
  const monitored = [
    'packages/client-ui/src/components/AgentComposer.tsx',
    'packages/client-ui/src/components/InlineComposer.tsx',
    'packages/client-ui/src/lib/composer-decorations.ts',
    'packages/client-ui/src/lib/composer-long-paste.ts',
    'packages/browser/src/index.ts',
    'packages/identity/dist/runtime-source.js',
    'packages/terminal-semantics/dist/headless.js'
  ]
  const hashes = Object.fromEntries(monitored.map(path => [path, digest(join(root, path))]))
  return {
    configPath: relative(root, configPath),
    aliases,
    sources: {
      identityRuntimeSource: { path: relative(root, identityRuntimeSource), sha256: hashes['packages/identity/dist/runtime-source.js'] },
      terminalHeadless: { path: relative(root, terminalHeadless), sha256: hashes['packages/terminal-semantics/dist/headless.js'] },
      browserSource: { path: relative(root, browserSource), sha256: hashes['packages/browser/src/index.ts'] },
      zod: { path: relative(root, zodEntry), sha256: digest(zodEntry) }
    },
    monitored: Object.fromEntries(monitored.map(path => [path, hashes[path]]))
  }
}
