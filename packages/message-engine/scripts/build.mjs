import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

// When run by the workspace, let its verifier attest to the same standalone build.
const root = new URL('../../../', import.meta.url)
const manifest = new URL('package.json', root)
const workspace = existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).name === 'agentmux-workspace'
const args = [createRequire(import.meta.url).resolve('typescript/bin/tsc'), '-p', 'tsconfig.json']
if (workspace) args.unshift(fileURLToPath(new URL('scripts/package-build-identity.mjs', root)), process.execPath)
execFileSync(process.execPath, args, { stdio: 'inherit' })
