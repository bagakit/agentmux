import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from './mote-object-navigation.config.mts'

const targets = {
  'apps/desktop/src/renderer/src/components/MoteCooperation.tsx': process.env.MOTE_INTERNAL_LIST_COMPONENT,
  'apps/desktop/src/renderer/src/components/MoteInternalThreads.tsx': process.env.MOTE_INTERNAL_LIST_TREE,
  'apps/desktop/src/renderer/src/lib/focus-agent-creations.ts': process.env.MOTE_INTERNAL_LIST_BRANCH,
}
const trace = process.env.MOTE_INTERNAL_LIST_TRACE
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

export default defineConfig({ ...base, cacheDir: process.env.MOTE_INTERNAL_LIST_CACHE ?? '.tmp/mote-internal-list',
  plugins: [{ name: 'mote-internal-list-actual-source', enforce: 'pre', transform(source, id) {
    const file = relative(base.root!, id.split('?')[0]!)
    if (!Object.hasOwn(targets, file)) return
    const replacement = targets[file as keyof typeof targets]
    const loaded = replacement ? readFileSync(replacement, 'utf8') : source
    if (trace) appendFileSync(trace, JSON.stringify({ file, original: digest(source), loaded: digest(loaded) }) + '\n')
    return replacement ? { code: loaded, map: null } : undefined
  } }, ...base.plugins ?? []],
  test: { ...base.test, include: ['apps/desktop/test/mote-internal-list.test.tsx', 'apps/desktop/test/mote-private-threads.test.tsx',
    'apps/desktop/test/focus-agent-pin-display.test.tsx'],
    passWithNoTests: false, fileParallelism: false, maxWorkers: 1, testTimeout: 25000 },
})
