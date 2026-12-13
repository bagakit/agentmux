import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

// A source-only checkout also builds without the optional workspace verifier.
const verifier = new URL('../../../scripts/package-build-identity.mjs', import.meta.url)
const manifest = new URL('../../../package.json', import.meta.url)
const workspace = existsSync(verifier) && existsSync(manifest) &&
  JSON.parse(readFileSync(manifest, 'utf8')).name === 'agentmux-workspace'
if (workspace && process.argv[2] !== '--compile') {
  execFileSync(process.execPath, [fileURLToPath(verifier), process.execPath, fileURLToPath(import.meta.url), '--compile'], { stdio: 'inherit' })
} else {
  execFileSync(process.execPath, [createRequire(import.meta.url).resolve('typescript/bin/tsc'), '-p', 'tsconfig.json'], { stdio: 'inherit' })
  // Only top-level compiled modules are shipped. Remove obsolete outputs after a successful compile.
  const modules = new Set(readdirSync('src').filter(file => file.endsWith('.ts')).map(file => file.slice(0, -3)))
  for (const entry of readdirSync('dist', { withFileTypes: true })) {
    const match = /^(.*)\.(?:js|d\.ts)$/.exec(entry.name)
    if (entry.isFile() && match && !modules.has(match[1])) unlinkSync('dist/' + entry.name)
  }
}
