import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

const mutations = {
  'ignore-spatial-mote': ["if (!spaceId || snapshot.kind === 'mote' && snapshot.moteArchive) return snapshot", 'return snapshot'],
  'skip-desktop-projection': ['return this.observeDirectorySnapshots(workspace, await this.scratch.list(workspace))', 'return this.scratch.list(workspace)'],
} as const
const mutation = process.env.MOTE_DIRECTORY_PUBLIC_MUTATION
if (mutation && !Object.hasOwn(mutations, mutation)) throw new Error('Unknown directory mutation: ' + mutation)

export default defineConfig({
  resolve: { alias: { '@agentmux/host/mote-model': fileURLToPath(new URL('../src/mote-model.ts', import.meta.url)) } },
  plugins: mutation ? [{
    name: mutation, enforce: 'pre',
    transform(source, id) {
      if (!id.endsWith('/apps/host/src/topic-knowledge.ts')) return
      const [original, replacement] = mutations[mutation as keyof typeof mutations]
      if (source.split(original).length !== 2) throw new Error('Expected one directory mutation site: ' + mutation)
      return source.replace(original, replacement)
    }
  }] : [],
  test: { include: ['apps/host/test/mote-directory-public.test.ts'], passWithNoTests: false }
})
