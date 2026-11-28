import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

// Resolve each menu probe against its own checkout. Shared dependencies may
// otherwise pair another checkout's UI with a stale compiled Core.
export async function menuRendererSources(root) {
  const aliases = []
  for (const directory of ['packages/core', 'apps/host', 'packages/client-ui']) {
    const manifest = JSON.parse(await readFile(join(root, directory, 'package.json'), 'utf8'))
    for (const [entry, target] of Object.entries(manifest.exports)) {
      const name = manifest.name + (entry === '.' ? '' : entry.slice(1))
      const source = typeof target === 'string' ? target : target.browser ??
        target.import.replace('./dist/', './src/').replace(/\.js$/, '.ts')
      aliases.push({ find: name.replace(/\/\*$/, ''), replacement: join(root, directory, source.replace(/\/\*$/, '')) })
    }
  }
  return aliases.sort((a, b) => b.find.length - a.find.length)
}
