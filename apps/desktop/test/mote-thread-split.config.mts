import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from './mote-object-navigation.config.mts'

const replacementFile = process.env.MOTE_THREAD_SPLIT_REPLACEMENTS
const replacements: Record<string, string> = replacementFile ? JSON.parse(readFileSync(replacementFile, 'utf8')) : {}
const trace = process.env.MOTE_THREAD_SPLIT_TRACE
const digest = (source: string) => createHash('sha256').update(source).digest('hex')

export default defineConfig({
  ...base,
  cacheDir: process.env.MOTE_THREAD_SPLIT_CACHE ?? resolve(base.root!, '.tmp/mote-thread-split'),
  plugins: [{
    name: 'mote-thread-split-actual-source',
    enforce: 'pre',
    transform(source, id) {
      const file = relative(base.root!, id.split('?')[0]!)
      if (!/^apps\/desktop\/src\/renderer\/src\/components\/Mote.*\.tsx$/.test(file)) return
      const replacement = Object.hasOwn(replacements, file) ? replacements[file] : undefined
      const loaded = replacement ? readFileSync(replacement, 'utf8') : source
      if (trace) appendFileSync(trace, JSON.stringify({ file, original: digest(source), loaded: digest(loaded) }) + '\n')
      return replacement ? { code: loaded, map: null } : undefined
    }
  }, ...base.plugins ?? []],
  test: {
    ...base.test,
    include: [
      'apps/desktop/test/mote-internal-list.test.tsx',
      'apps/desktop/test/mote-private-threads.test.tsx',
      'apps/desktop/test/mote-discussion-threads.test.tsx',
      'apps/desktop/test/mote-page-ownership.test.tsx',
      'apps/desktop/test/mote-handson-desktop.test.tsx'
    ],
    passWithNoTests: false,
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 25000
  }
})
