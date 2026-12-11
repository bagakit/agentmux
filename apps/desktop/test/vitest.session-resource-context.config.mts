import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'
import original from './vitest.mote-context.config.mts'
const repository = resolve(import.meta.dirname, '../../..')
const mutant = process.env.SESSION_RESOURCE_MUTANT
const mutations: Record<string, [string, string, string]> = {
  'binding-address': ['lib/session-resource-context.ts', 'const binding = session.kind === \'agent\' ? session.toolExecution : undefined', 'const binding = undefined'],
  'composer-files': ['components/AgentSessionComposer.tsx', 'const workspace = resource.workspace', 'const workspace = runtimeWorkspace'],
  'launcher-parent-skills': ['main/launcher-skills.ts', 'workspacePath = confirmed.physicalDirectoryPath', 'workspacePath = workspace.path'],
  'launcher-skills': ['main/launcher-skills.ts', 'const page = await preview(input)', "const page = await preview({ ...input, hostId: 'local' })"],
  'attachment-files': ['lib/use-composer-attachments.ts', "const files = fileResource === undefined ? { hostId, workspacePath } : fileResource", "const files = { hostId, workspacePath }"],
  'body-workspace': ['lib/session-link-opening.ts', 'const workspaceId = context.workspaceId ?? context.project?.workspaceId', 'const workspaceId = origin.workspaceId'],
}
if (mutant && !mutations[mutant]) throw new Error('Unknown Session resource mutation: ' + mutant)
export default defineConfig({ ...original,
  plugins: [...original.plugins ?? [], { name: 'session-resource-counterexample', enforce: 'pre', transform(source, id) {
    if (!mutant) return
    const [file, before, after] = mutations[mutant]!
    if (!id.endsWith('/' + file)) return
    const occurrences = source.split(before).length - 1
    if (occurrences !== (mutant === 'body-workspace' ? 2 : 1)) throw new Error('Mutation must hit actual source: ' + mutant + ' / ' + occurrences)
    process.stderr.write('SESSION_RESOURCE_MUTANT_HIT ' + mutant + '\n')
    return { code: source.replaceAll(before, after), map: null }
  } }],
  test: { ...original.test, include: ['apps/desktop/test/session-resource-context.test.tsx', 'apps/desktop/test/session-pane-project-file-links.test.tsx', 'apps/desktop/test/agent-session-composer-reference-open.test.tsx', 'apps/desktop/test/composer-completion-consumers.test.tsx'], passWithNoTests: false },
  cacheDir: resolve(repository, '.tmp/session-resource-context/cache') })
