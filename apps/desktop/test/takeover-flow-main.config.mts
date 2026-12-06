import { defineConfig } from 'vitest/config'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import source from './agent-takeover-source-owner.config.mts'

export default defineConfig({ ...source, define: { ...source.define, __AGENTMUX_WEB_PREVIEW__: 'false' },
  resolve: { ...source.resolve, alias: [
    { find: /^@agentmux\/host\/project-appearance$/u, replacement: resolve(source.root!, 'apps/host/src/project-appearance.ts') },
    { find: /^@agentmux\/host\/mote-model$/u, replacement: resolve(source.root!, 'apps/host/src/mote-model.ts') },
    { find: /^@agentmux\/host\/mote-resources$/u, replacement: resolve(source.root!, 'apps/host/src/mote-resources.ts') },
    { find: /^@agentmux\/host\/settings-resource-read$/u, replacement: resolve(source.root!, 'apps/host/src/settings-resource-read.ts') },
    { find: /^@agentmux\/host\/topic-knowledge$/u, replacement: resolve(source.root!, 'apps/host/src/topic-knowledge.ts') },
    ...(Array.isArray(source.resolve?.alias) ? source.resolve.alias : []),
  ] },
  plugins: [...source.plugins ?? [], { name: 'takeover-flow-main-loaded-source', enforce: 'pre', transform(original, id) {
    const output = process.env.AGENT_TAKEOVER_FLOW_MAIN_LOADED
    const path = relative(source.root!, id.split('?')[0]!)
    const mutation = process.env.AGENT_TAKEOVER_LEGACY_OWNER_MUTATION
    const indexMutation = process.env.AGENT_TAKEOVER_FLOW_INDEX_MUTATION
    const handoffMutation = process.env.AGENT_DERIVE_HANDOFF_MUTATION
    let loaded = original
    if (handoffMutation === 'ignore-defaults' && path === 'apps/desktop/src/renderer/src/components/SessionTakeoverSurface.tsx') {
      const saved = "config?.agentDerivedActions?.handoffDefaults?.['take-over'] ?? []"
      assert.equal(original.split(saved).length, 2)
      loaded = original.replace(saved, '[]')
    }
    if (handoffMutation === 'skip-transfer' && path === 'packages/core/src/public-rpc-service.ts') {
      const stage = 'await this.transferTakeoverAutomation(report, advance !== undefined, context)'
      assert.equal(original.split(stage).length, 2)
      loaded = original.replace(stage, 'report')
    }
    if (path === 'apps/host/src/continuous-progress-loop-manager.ts') {
      const changes = handoffMutation === 'observe-without-publishing'
        ? ['if (!advance) return this.observeAutomationTransfer(input, !this.mutations.has(key))', 'if (!advance) return this.store.readAutomationTransfer(input.operationId)']
        : handoffMutation === 'persist-older-creation'
          ? ["if (!matches(original) || original.originalAutomationTarget || original.lastMutation || this.unconfirmedArrangementWrites.get(original.loopId)?.kind === 'transfer')", 'if (false)']
          : handoffMutation === 'allow-duplicate-progress'
            ? ['if (binding && this.incomingAutomationTransfers.get(binding.agentId)?.candidates.some(loop => !isAgentSchedule(loop)))', 'if (false)']
          : undefined
      if (changes) {
        assert.equal(original.split(changes[0]!).length, 2)
        loaded = original.replace(changes[0]!, changes[1]!)
      }
    }
    if (indexMutation && path === 'apps/desktop/src/renderer/src/components/SessionTakeoverSurface.tsx') {
      const anchor = 'if (sessions === observed) return runId'
      assert.equal(original.split(anchor).length, 2, 'Original Takeover Run selector loaded once')
      loaded = original.replace(anchor, 'sessions.find(() => false)')
    }
    if (mutation && path === 'apps/desktop/src/renderer/src/lib/session-takeover-cancellation.ts') {
      const bypass = mutation === 'cancel' ? ['await legacyCancellationInput(request, inspectOnly)', 'await legacyCancellationInput(request, true)']
        : ['await legacyCancellationInput(request, false)', 'await legacyCancellationInput(request, true)']
      assert.ok(mutation === 'continue' || mutation === 'cancel')
      assert.equal(original.split(bypass[0]!).length, 2, 'Original legacy write qualification loaded once')
      loaded = original.replace(bypass[0]!, bypass[1]!)
    }
    if (output && ['apps/desktop/src/', 'apps/host/src/', 'packages/core/src/'].some(prefix => path.startsWith(prefix))) {
      const hash = (text: string) => createHash('sha256').update(text).digest('hex')
      const originalSHA256 = hash(original)
      appendFileSync(output, JSON.stringify({ path, originalSHA256, loadedSHA256: loaded === original ? originalSHA256 : hash(loaded) }) + '\n')
    }
    return loaded === original ? undefined : { code: loaded, map: null }
  } }], test: { ...source.test, include: ['apps/desktop/test/takeover-flow-main.test.tsx', 'apps/desktop/test/settings-derived-actions*.test.*'],
    passWithNoTests: false, fileParallelism: false, testTimeout: 30000, hookTimeout: 30000 } })
