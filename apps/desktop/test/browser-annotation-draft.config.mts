import { relative } from 'node:path'
import source from './vitest.mote-context.config.mts'

export default {
  ...source,
  plugins: [...(source.plugins ?? []), {
    name: 'original-annotation-draft-owner',
    enforce: 'pre' as const,
    transform(code: string, id: string) {
      const path = relative(source.root!, id.split('?')[0]!)
      if (['apps/desktop/src/renderer/src/store.ts', 'apps/desktop/src/renderer/src/lib/desktop-user-state.ts',
        'apps/desktop/src/renderer/src/lib/launcher-state.ts'].includes(path)) return code.replaceAll('__AGENTMUX_WEB_PREVIEW__', 'false')
      if (process.env.AGENTMUX_ANNOTATION_MUTATION === 'submit-gate' &&
          path === 'apps/desktop/src/renderer/src/components/BrowserAnnotationsPanel.tsx') {
        const check = 'composerSubmitMode(session).canType'
        if (code.split(check).length !== 2) throw new Error('Expected one annotation edit qualification')
        return code.replace(check, 'composerSubmitMode(session).canSubmit')
      }
    }
  }],
  test: { ...source.test, setupFiles: [], globalSetup: [], include: [
    'apps/desktop/test/browser-annotation-draft.test.tsx',
    'apps/desktop/test/composer-submit-mode.test.ts',
    'apps/desktop/test/agent-session-composer.test.tsx'
  ], passWithNoTests: false }
}
