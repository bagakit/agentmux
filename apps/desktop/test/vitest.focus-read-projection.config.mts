import { defineConfig } from 'vitest/config'
import { resolve, relative } from 'node:path'
import base from './vitest.focus-project-appearance.config.mts'
const root = resolve(import.meta.dirname, '../../..')
const selected = process.env.AGENTMUX_FOCUS_READ_MUTANT
const mutations = {
  'widen-selection': ['explicitSelection ? selection.references', 'false ? selection.references'],
  'ignore-host': ['grouped?.byScope.get(JSON.stringify(read.scope))', "[...grouped?.byScope.values() ?? []].find(candidate => candidate.group.scope.kind === read.scope.kind)"],
  'group-exact-selection': ['const grouped = exactSelection ? undefined : index.groups(now)', 'const grouped = index.groups(now)'],
  'rebuild-directory': ['if (previous && facts.every', 'if (false && previous && facts.every'],
  'reuse-aged-page': ['pageContexts.get(key)', 'retainedContexts.get(key)']
} as const
if (selected && !(selected in mutations)) throw Error('Unknown Focus read source inverse')
let applied = false
export default defineConfig({ ...base, cacheDir: '.tmp/focus-read-projection-cache',
  resolve: { ...base.resolve, alias: ['focus-control', 'focus-task-guidance', 'agent-input-submit'].map(name => ({
    find: '@agentmux/core/' + name, replacement: resolve(root, 'packages/core/src/' + name + '.ts')
  })).concat(base.resolve!.alias as []) },
  plugins: [{ name: 'actual-focus-read-source', enforce: 'pre', transform(code, id) {
    if (!selected || relative(root, id.split('?')[0]!) !== 'apps/desktop/src/renderer/src/lib/focus-read-projection.ts') return
    const [before, after] = mutations[selected as keyof typeof mutations]
    if (code.split(before).length !== 2) throw Error('One actual Focus read source anchor required')
    applied = true; process.stderr.write('MUTATION_APPLIED=' + selected + '\n')
    let loaded = code.replace(before, after)
    if (selected === 'reuse-aged-page') {
      const retained = 'const byReference = new Set(contexts.map(context => focusContextIdentityKey(context.hostId, context.id)))'
      if (loaded.split(retained).length !== 2) throw Error('One frozen Focus member context source required')
      loaded = loaded.replace(retained, retained + '\n  const retainedContexts = new Map(contexts.map(context => [focusContextIdentityKey(context.hostId, context.id), context]))')
        .replace('return { byReference, identities, sessions, groups(now:', 'return { byReference, identities, sessions, retainedContexts, groups(now:')
        .replace('const { byReference, identities, sessions } = index', 'const { byReference, identities, sessions, retainedContexts } = index')
    }
    return { code: loaded, map: null }
  }, buildEnd() { if (selected && !applied) throw Error('Actual Focus read source inverse not consumed') } }],
  test: { ...base.test, include: ['apps/desktop/test/focus-read-projection.test.ts'], passWithNoTests: false }
})
