import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import fileSource from '../file-save-recovery/vitest.config.mts'

const file = 'packages/editor-extensions/src/ui/StructuredDataPreview.tsx'
const owner = resolve(import.meta.dirname, '../../../../..', file)
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const mutations = {
  'reset-on-draft': ['key={JSON.stringify([kind, ownerKey])}', 'key={JSON.stringify([kind, ownerKey, content])}'],
  'keep-removed-branch': ['setBranches(previous => retainBranches(previous, parsed))', 'setBranches(previous => previous)'],
} as const

export default defineConfig({
  ...fileSource,
  plugins: [{
    name: 'structured-reading-exact-loaded-source',
    enforce: 'pre',
    transform(source, id) {
      if (id.split('?')[0] !== owner) return
      const log = process.env.AMUX_STRUCTURED_READING_LOADED
      const mutation = process.env.AMUX_STRUCTURED_READING_MUTATION as keyof typeof mutations | undefined
      const originalSha256 = hash(source)
      let loaded = source
      if (mutation) {
        const [before, after] = mutations[mutation]
        assert.equal(source.split(before).length - 1, 1, 'The loaded production mutation has one exact match')
        loaded = source.replace(before, after)
      }
      if (!log) return loaded
      const record = JSON.stringify({ file, originalSha256, loadedSha256: hash(loaded), mutation: mutation ?? null })
      return loaded + `\nimport { appendFileSync as recordStructuredSource } from 'node:fs'; recordStructuredSource(${JSON.stringify(log)}, ${JSON.stringify(record + '\n')});\n`
    },
  }],
  test: {
    ...fileSource.test,
    include: ['test/structured-data-preview-component.test.tsx', 'test/file-format-integration.test.tsx', 'test/notebook-file-preview-component.test.tsx'],
    fileParallelism: false,
  },
})
