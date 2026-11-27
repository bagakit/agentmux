import { defineConfig } from 'vitest/config'
import base from './vitest.mote-context.config.mts'

const edits = {
  'require-runtime-to-probe': ['runtime-controller.ts', "if (input.host.kind === 'local') {", "if (false && input.host.kind === 'local') {"],
  'require-runtime-template-references': ['runtime-controller.ts', 'await loadAgentSessionMetadata(this.agentSessionStore)', "await this.configuredClient('local').sessionHistorySources()"],
  'latch-readback-before-host-preparation': ['config-owner.ts', 'const saved = await this.ports.save(next,', 'this.saveNeedsReadback = true; const saved = await this.ports.save(next,'],
  'require-typed-recovery-error': ['ipc.ts', 'await args.runtimeIdentityRecovery?.observeAfterStorageFailure()', "if ((error as NodeJS.ErrnoException).code) await args.runtimeIdentityRecovery?.observeAfterStorageFailure()"],
  'use-host-catalog-in-templates': ['AgentSettingsPane.tsx', 'await api.providers.templateCatalog()', 'await api.providers.list()']
} as const
const mutant = process.env.AGENTMUX_LOCAL_DEVELOPMENT_MUTANT
const edit = mutant ? edits[mutant as keyof typeof edits] : undefined
if (mutant && !edit) throw Error('Unknown local development mutation')

export default defineConfig({ ...base, plugins: [...base.plugins ?? [], {
  name: 'local-development-host-isolation-proof', enforce: 'pre', transform(source, id) {
    if (!edit || !id.endsWith('/' + edit[0])) return
    if (source.split(edit[1]).length !== 2) throw Error('Mutation must bind once to the actual consumer')
    return { code: source.replace(edit[1], edit[2]), map: null }
  }
}], test: { ...base.test, include: [
  'apps/desktop/test/settings-executor-refresh-control.test.ts',
  'apps/desktop/test/settings-executor-creation.test.tsx',
  'apps/desktop/test/settings-executor-references.test.ts'
] } })
