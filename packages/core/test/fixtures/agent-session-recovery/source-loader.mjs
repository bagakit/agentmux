// Load the selected Core source. Workspace packages resolve through their
// built public exports, including assets adjacent to those exports.
import { stripTypeScriptTypes } from 'node:module'
import { existsSync, appendFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve as pathResolve, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = pathResolve(import.meta.dirname, '../../../../..')
const rootUrl = pathToFileURL(root + '/').href
export async function resolve(specifier, context, next) {
  const candidate = specifier.startsWith('file:') ? new URL(specifier)
    : specifier.startsWith('/') ? pathToFileURL(specifier)
      : specifier.startsWith('.') && context.parentURL ? new URL(specifier, context.parentURL) : undefined
  if (candidate?.href.startsWith(rootUrl) && candidate.pathname.endsWith('.js')) {
    const source = new URL(candidate.href.slice(0, -3) + '.ts')
    if (existsSync(source)) return { url: source.href, shortCircuit: true }
  }
  return next(specifier, context)
}
export async function load(url, context, next) {
  if (url.startsWith(rootUrl) && /\.(?:ts|mjs|js)$/u.test(url)) {
    const source = await readFile(fileURLToPath(url), 'utf8')
    if (process.env.AGENTMUX_STATE_DIRECTORY) appendFileSync(pathResolve(process.env.AGENTMUX_STATE_DIRECTORY, 'recovery-loaded-source.ndjson'),
      JSON.stringify({ path: relative(root, fileURLToPath(url)), pid: process.pid, sha256: createHash('sha256').update(source).digest('hex') }) + '\n')
    if (url.endsWith('.ts')) return { format: 'module', source: stripTypeScriptTypes(source, { mode: 'transform', sourceUrl: url }), shortCircuit: true }
  }
  return next(url, context)
}
