import { defineConfig } from 'vitest/config'
import base from './vitest.mote-context.config.mts'

const inverses = {
  'broadcast-caret': ['/lib/use-observed-app-store.ts', 'composerCaretReaders.get(nextCaret.regionId) ?? []', 'Array.from(composerCaretReaders.values()).flatMap(set => [...set])'],
  'miss-local-history': ['/lib/use-composer-input-history.tsx', 'history[sessionId] ?? EMPTY : EMPTY, visible)', 'history[sessionId] ?? EMPTY : EMPTY, false)'],
  'direct-optional-reader': ['/lib/use-observed-app-store.ts', 'active ? useAppStore.subscribe : inactiveSubscription', 'useAppStore.subscribe'],
  'broadcast-field': ['/lib/use-observed-app-store.ts', 'if (current[key] !== previous[key]) for (const reader of readers)', 'for (const reader of readers)'],
  'parent-refresh': ['/components/SessionPane.tsx', 'const PaneAgentComposer = memo(AgentSessionComposer)',
    'const PaneAgentComposer = AgentSessionComposer'],
  'status-clock': ['/components/AgentSessionComposer.tsx', 'processState, state: status.state,',
    'processState, state: status.state, observedAt: status.observedAt,'],
  // Keep the same facts and isolation while breaking reference reuse on a real clock advance.
  'snapshot-field-identities': ['/lib/session-state.ts', 'projected[key] = previous[key]',
    'projected[key] = structuredClone(previous[key])'],
  'snapshot-activity-clock': ['/lib/session-presentation.ts', " || key === 'agentSessionUpdatedAt'", ''],
  'binding-clock-requires-turn': ['/lib/session-presentation.ts', '!workingDisplayContinues || !previous.nativeBinding',
    '!retainedTurn || !previous.nativeBinding'],
  'timeline-slot-routing': ['/lib/use-observed-app-store.ts', "key === 'timelines' ? changedTimelineIds(previous.timelines, current.timelines) : undefined",
    'undefined']
} as const
const inverse = process.env.AGENTMUX_COMPOSER_PRESENTATION_INVERSE as keyof typeof inverses | undefined
if (inverse && !inverses[inverse]) throw new Error(`Unknown Composer presentation inverse ${inverse}`)

export default defineConfig({
  ...base,
  plugins: [...(base.plugins ?? []), {
    name: 'composer-presentation-inverse',
    enforce: 'pre',
    transform(code, id) {
      if (!inverse) return
      const [suffix, before, after] = inverses[inverse]
      if (!id.endsWith(suffix)) return
      if (code.split(before).length !== 2) throw new Error(`Expected one Composer presentation boundary for ${inverse}`)
      return { code: code.replace(before, after), map: null }
    }
  }],
  test: { ...base.test, include: [
    'apps/desktop/test/hidden-session-presentation.test.tsx',
    'apps/desktop/test/client-ui-platform.test.ts',
    'apps/desktop/test/agent-session-composer.test.tsx',
    'apps/desktop/test/composer-send-while-request-pending.test.ts'
  ], passWithNoTests: false }
})
