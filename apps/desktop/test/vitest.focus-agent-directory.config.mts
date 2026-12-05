import { defineConfig } from 'vitest/config'
import source from './vitest.mote-context.config.mts'

const mutant = process.env.AGENTMUX_TEST_AGENT_DIRECTORY_MUTANT
const directory = '/src/lib/agent-directory.ts', picker = '/src/components/ExistingAgentField.tsx'
const mutations: Record<string, [string, string, string]> = {
  'omit-source': [directory, '!represented.has(identity)', 'false'],
  'reverse-pin-rank': [directory, 'a.priority - b.priority', 'b.priority - a.priority'],
  'scan-closed-picker': [picker, 'open ? createAgentDirectorySelector() : null', 'createAgentDirectorySelector()'],
  'allow-reference': [picker, "entry.origin === 'source' ? '仅有来源记录，无法投递'", "entry.origin === 'source' ? undefined"],
  'ignore-executor': [picker, '!allowsAgentDerivedExecutor(action, agent.executorId)', 'false'],
  'replace-presentation': [picker, ' && option.target.presentationSessionId === target?.presentationSessionId', ''],
  'drop-search-rank': ['/client-ui/src/components/SelectionField.tsx', 'props.filterOptions?.(query) ?? ', '']
}
export default defineConfig({ ...source, define: { ...source.define, __AGENTMUX_WEB_PREVIEW__: 'true' },
  plugins: mutant ? [{ name: 'agent-directory', enforce: 'pre', transform(code, id) {
    const [path, original, replacement] = mutations[mutant]!
    if (!id.endsWith(path)) return
    if (code.split(original).length !== 2) throw Error('Expected one mutation site for ' + mutant)
    console.log('MUTATION_APPLIED=' + (mutant === 'omit-source' ? 'omit-source-only' : mutant))
    return { code: code.replace(original, replacement), map: null }
  } }] : [],
  test: { ...source.test, include: ['apps/desktop/test/focus-agent-directory.test.ts', 'apps/desktop/test/composer-completion-consumers.test.tsx',
    'apps/desktop/test/focus-source-agent-mentions.test.tsx', 'apps/desktop/test/existing-agent-field.test.tsx',
    'apps/desktop/test/selection-field.test.tsx', 'apps/desktop/test/session-name-projection.test.tsx'] }
})
