import { defineConfig } from 'vitest/config'
import source from './vitest.mote-context.config.mts'

export default defineConfig({
  ...source,
  define: { ...source.define, __AGENTMUX_WEB_PREVIEW__: 'true' },
  test: { ...source.test, include: [
    'packages/client-ui/test/{composer-editing,composer-completion-editor}.test.tsx',
    'apps/desktop/test/{composer-choice-search,composer-browser-preview,composer-completion-consumers,composer-folder-discovery,composer-material-sources,composer-mote-mentions,composer-candidate-cost}.test.tsx',
    'apps/desktop/test/{focus-source-agent-mentions,composer-tool-groups,agent-session-composer-reference-open}.test.tsx',
    'apps/desktop/test/composer-history.test.ts',
    'apps/desktop/test/{composer-history-recall.integration,composer-input-ownership}.test.tsx',
    'apps/desktop/test/{session-resource-context,composer-local-feedback,agent-session-composer}.test.tsx'
  ] }
})
