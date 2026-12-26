import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { deflateRawSync } from 'node:zlib'

async function inventory(source, target) {
  const entries = await readdir(source, { recursive: true, withFileTypes: true })
  return entries.filter(entry => entry.isFile()).map(entry => {
    const path = join(entry.parentPath, entry.name)
    return { source: path, target: join(target, relative(source, path)) }
  })
}

// Only aggregate files selected for this delivery. A desktop Core may have
// different nested dependencies from the local checkout or the portable Host.
export async function hostStartupFiles({ entry, target, coreDist, coreTarget, copies }) {
  const directory = dirname(target)
  const dist = await inventory(coreDist, coreTarget)
  const base = dirname(coreTarget), dependencies = join(base, 'node_modules')
  // A portable Host already has its final, relocated tree. Desktop supplies
  // the copy plan instead. Never follow links into the developer's checkout.
  const nested = copies
    ? copies.filter(file => file.target.startsWith(dependencies + sep))
    : await inventory(join(dirname(coreDist), 'node_modules'), dependencies).catch(error => {
        if (error.code !== 'ENOENT') throw error
        return []
      })
  const prefix = pathToFileURL(base + sep).href
  const files = dist.concat(nested)
    .filter(file => /\.m?js$/.test(file.target) && file.target !== join(coreTarget, 'agentmux.js'))
    .map(file => ({ name: pathToFileURL(file.target).href.slice(prefix.length), source: file.source }))
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  const modules = new Array(files.length)
  let next = 0
  async function collect() {
    while (next < files.length) {
      const i = next++, { name, source } = files[i]
      modules[i] = [name, await readFile(source, 'utf8')]
    }
  }
  await Promise.all(Array.from({ length: 8 }, collect))
  const contents = deflateRawSync(JSON.stringify(modules), { level: 1 })
  const digest = createHash('sha256').update(contents).digest('hex')
  const root = relative(directory, base).split(sep).join('/') + '/'
  const loader = await readFile(new URL('./host-startup-loader.mjs', import.meta.url), 'utf8')
  return [
    // Only the single-file portable build needs a copy of its original entry.
    ...(entry ? [{ target: join(directory, 'host-program.mjs'), contents: await readFile(entry) }] : []),
    { target: join(directory, 'host-modules.deflate'), contents },
    { target, contents: 'const startup = ' + JSON.stringify({ root, digest }) + '\n' + loader }
  ]
}
