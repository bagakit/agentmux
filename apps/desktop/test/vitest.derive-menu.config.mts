import { defineConfig } from 'vitest/config'
import base from './vitest.mote-context.config.mts'

const mutations = {
  'preview-by-default': ["(sampleId === undefined ? undefined : entries.find", "(sampleId === undefined ? entries[0] : entries.find"],
  'preview-stays-after-hover': ["if (event.pointerType === 'mouse') leave('pointer')", "void event"],
  'ignore-direct-launch': ["!source.derived?.skipDerivePage || source.coreRequest", "true || source.coreRequest"]
} as const
const mutation = process.env.AGENTMUX_DERIVE_MENU_MUTANT as keyof typeof mutations | undefined
if (mutation && !mutations[mutation]) throw new Error('Unknown Derive menu mutation')
let applied = false

export default defineConfig({
  ...base,
  cacheDir: '.tmp/derive-menu-vitest',
  plugins: [...base.plugins ?? [], {
    name: 'derive-menu-source-mutation',
    enforce: 'pre',
    transform(code, id) {
      const component = mutation === 'ignore-direct-launch' ? 'SessionTakeoverSurface' : 'DerivePanel'
      if (!mutation || !id.endsWith(`/src/renderer/src/components/${component}.tsx`)) return
      const [before, after] = mutations[mutation]
      if (code.split(before).length !== 2) throw new Error('Expected one Derive preview source anchor')
      applied = true
      process.stderr.write(`MUTATION_APPLIED=${mutation}\n`)
      return { code: code.replace(before, after), map: null }
    },
    buildEnd() {
      if (mutation && !applied) throw new Error('Derive preview mutation was not loaded')
    }
  }],
  test: {
    ...base.test,
    include: [
      'apps/desktop/test/agent-region-identity-menu.test.tsx',
      'apps/desktop/test/current-agent-fork-ui.test.tsx',
      'apps/desktop/test/derived-action-menu.test.tsx',
      'apps/desktop/test/focus-group-discussion.test.tsx',
      'apps/desktop/test/session-takeover.test.tsx',
      'apps/desktop/test/settings-derived-actions.test.tsx'
    ]
  }
})
