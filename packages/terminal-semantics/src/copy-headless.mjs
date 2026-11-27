import { createRequire } from 'node:module'
import { copyFile } from 'node:fs/promises'

const require = createRequire(import.meta.url)
// The npm consumer receives the tested parser even when its own package manager
// does not apply the AgentMux workspace's pnpm patches.
await copyFile(require.resolve('@xterm/headless'), new URL('../dist/xterm-headless.cjs', import.meta.url))
