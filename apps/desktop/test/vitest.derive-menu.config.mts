import { defineConfig } from 'vitest/config'
import base from './vitest.mote-context.config.mts'

const mutations = {
  'existing-creates': ["if (mode === 'inspect') return", "if (mode === 'deliver') return"],
  'inspect-resends': ["submit('inspect')", "submit('deliver')"],
  'assume-local-context': ['task(selection.target.hostId)', 'task(subject.hostId)'],
  'lose-existing-context': ['{ prompt: task(selection.target.hostId) }', "{ prompt: 'Context lost' }"],
  'preview-by-default': ["entries.find(entry => entry.id === sampleId) ?? entries[0] : undefined)", "entries.find(entry => entry.id === sampleId) ?? entries[0] : entries[0])"],
  'preview-stays-after-hover': ["if (event.pointerType === 'mouse') leave('pointer')", "void event"],
  'preview-never-flips-left': ["if (rect.left >= PREVIEW_EDGE + PREVIEW_MIN_WIDTH) return 'left'", "void rect.left"],
  'preview-on-compact-hover': ["const canPreviewPassively = isSample || side !== null", "const canPreviewPassively = true"],
  'preview-escape-dismisses-menu': ["(event.key === 'ArrowLeft' || event.key === 'Escape')", "(event.key === 'ArrowLeft')"],
  'preview-shifts-on-wide-focus': ["back={compact && !lockedPreviewId ? returnToAction : undefined}", "back={!isSample && !lockedPreviewId && (compact || selection?.via === 'reading') ? returnToAction : undefined}"],
  'show-unsupported-derivation': ['if (!fork?.unsupported || !fork.reason) return fork?.control', 'if (!fork?.unsupported || !fork.reason || fork.unsupported) return fork?.control'],
  'ignore-direct-launch': ["newAgentRoute?.trigger !== 'launch-if-ready' || source.coreRequest", "true || source.coreRequest"]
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
      const component = mutation && ['existing-creates', 'inspect-resends', 'lose-existing-context', 'assume-local-context'].includes(mutation) ? 'AgentDeriveDestination' :
        mutation === 'ignore-direct-launch' ? 'SessionTakeoverSurface' :
        mutation === 'show-unsupported-derivation' ? 'AgentMenuContent' : 'DerivePanel'
      if (!mutation || !id.endsWith(`/src/renderer/src/components/${component}.tsx`)) return
      const [before, after] = mutations[mutation]
      if (code.split(before).length !== 2) throw new Error(`Expected one ${component} mutation source anchor`)
      applied = true
      process.stderr.write(`MUTATION_APPLIED=${mutation}\n`)
      return { code: code.replace(before, after), map: null }
    },
    buildEnd() {
      if (mutation && !applied) throw new Error('Derive menu mutation was not loaded')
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
