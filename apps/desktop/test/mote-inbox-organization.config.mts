import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { defineConfig } from 'vitest/config'
import base from './mote-discussion-threads.config.mts'

const mutant = process.env.AMUX_MOTE_INBOX_MUTANT
if (mutant && mutant !== 'duplicate-pin') throw new Error('Unknown Mote inbox variant.')

export default defineConfig({
  ...base,
  plugins: [...base.plugins ?? [], {
    name: 'mote-inbox-loaded-mutant',
    enforce: 'pre',
    transform(source, id) {
      if (!mutant || !id.split('?')[0]?.endsWith('/src/renderer/src/lib/mote-inbox-organization.ts')) return
      const anchor = '    placement.push(row)'
      if (source.split(anchor).length !== 2) throw new Error('Expected exactly one Mote inbox placement.')
      const changed = source.replace(anchor, anchor + '\n    if (row.pinned) byId.get(preferences.membership[row.key])?.push(row)')
      if (!process.env.AMUX_MOTE_INBOX_MUTATION_TRACE) throw new Error('Mote inbox mutation trace is required.')
      const sha = (value: string) => createHash('sha256').update(value).digest('hex')
      appendFileSync(process.env.AMUX_MOTE_INBOX_MUTATION_TRACE, JSON.stringify({ mutant, original: sha(source), loaded: sha(changed) }) + '\n')
      return { code: changed, map: null }
    }
  }],
  test: { ...base.test, include: ['apps/desktop/test/mote-inbox-organization.test.tsx', 'apps/desktop/test/mote-identity-actions.test.tsx'], passWithNoTests: false }
})
