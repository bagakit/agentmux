// The packager supplies the relative Core directory and payload digest.
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { registerHooks } from 'node:module'
import { inflateRawSync } from 'node:zlib'

function install({ root, digest }) {
  // Only substitute the bytes of existing ESM files at their original URLs.
  // Node still selects the package, resolves exports and owns the module cache.
  const base = pathToFileURL(realpathSync(new URL(root, import.meta.url))).href + '/'
  if (import.meta.resolve('@agentmux/core') !== base + 'dist/index.js') return
  const packed = readFileSync(new URL('./host-modules.deflate', import.meta.url))
  if (createHash('sha256').update(packed).digest('hex') !== digest) return
  const sources = new Map(JSON.parse(inflateRawSync(packed).toString('utf8')))
  return registerHooks({
    load(url, context, next) {
      if (url.startsWith(base) && context.format === 'module' && !Object.keys(context.importAttributes).length) {
        const source = sources.get(url.slice(base.length))
        if (source !== undefined) return { format: 'module', source, shortCircuit: true }
      }
      return next(url, context)
    }
  })
}

let hooks
try { hooks = install(startup) } catch { /* Optional acceleration cannot block a healthy Host. */ }
try { await import('./host-program.mjs') }
finally { hooks?.deregister(); hooks = undefined }
