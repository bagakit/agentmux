import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: process.env.MOTE_DIRECTORY_PUBLIC_MUTATION === 'ignore-spatial-mote' ? [{
    name: 'ignore-spatial-mote', enforce: 'pre',
    transform(source, id) {
      if (!id.endsWith('/apps/host/src/topic-knowledge.ts')) return
      const original = 'if (!spaceId && !isMoteDirectoryEntry(snapshot)) return undefined'
      if (source.split(original).length !== 2) throw new Error('Expected one public Mote identity decision.')
      return source.replace(original, 'if (!isMoteDirectoryEntry(snapshot)) return undefined')
    }
  }] : [],
  test: { include: ['apps/host/test/mote-directory-public.test.ts'], passWithNoTests: false }
})
