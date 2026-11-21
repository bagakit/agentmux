import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { defineConfig } from 'vitest/config'
import base from './mote-discussion-threads.config.mts'

const mutant = process.env.AMUX_MOTE_INBOX_MUTANT
const variants: Record<string, [string, string, string]> = {
  'duplicate-pin': ['lib/mote-inbox-organization.ts', '    placement.push(row)', '    placement.push(row)\n    if (row.pinned) byId.get(preferences.membership[row.key])?.push(row)'],
  'ignore-group-pin': ['lib/mote-inbox-organization.ts', 'const keys = new Set(section.group.pinned)', 'const keys = new Set<string>()'],
  'drop-saved-color': ['lib/mote-inbox-organization.ts', '...(color ? { color } : {})', '...{}'],
  'ignore-menu-destination': ['components/PmoTeamsTopicFloatingPanel.tsx', 'onMove={id => moveRow(row.key, id)}', 'onMove={() => {}}'],
  'freeze-heading-count': ['components/PmoTeamsTopicFloatingPanel.tsx', '>{section.rows.length}</small>', '>1</small>'],
  'hide-selected-file': ['components/MoteWorkface.tsx', 'const standaloneFile = selectedFile && !selectedMain', 'const standaloneFile = false && selectedFile && !selectedMain'],
  'hide-footer-tip': ['components/PmoTeamsTopicFloatingPanel.tsx', '<MoteIdentityTip anchor={footerAnchor} footer />', 'null'],
}
if (mutant && !variants[mutant]) throw new Error('Unknown Mote inbox variant.')

export default defineConfig({
  ...base,
  plugins: [...base.plugins ?? [], {
    name: 'mote-inbox-loaded-mutant',
    enforce: 'pre',
    transform(source, id) {
      if (!mutant) return
      const [file, before, after] = variants[mutant]!
      if (!id.split('?')[0]?.endsWith('/src/renderer/src/' + file)) return
      if (source.split(before).length !== 2) throw new Error('Expected exactly one current Mote inbox mutation target.')
      const changed = source.replace(before, after)
      if (!process.env.AMUX_MOTE_INBOX_MUTATION_TRACE) throw new Error('Mote inbox mutation trace is required.')
      const sha = (value: string) => createHash('sha256').update(value).digest('hex')
      appendFileSync(process.env.AMUX_MOTE_INBOX_MUTATION_TRACE, JSON.stringify({ mutant, original: sha(source), loaded: sha(changed) }) + '\n')
      return { code: changed, map: null }
    }
  }],
  test: { ...base.test, include: ['apps/desktop/test/mote-inbox-organization.test.tsx', 'apps/desktop/test/mote-identity-actions.test.tsx'], passWithNoTests: false }
})
