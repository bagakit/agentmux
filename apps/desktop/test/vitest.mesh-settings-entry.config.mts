import base from './vitest.focus-editor-app-navigation.config.mts'
import { defineConfig } from 'vitest/config'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative } from 'node:path'
const entry = 'apps/desktop/src/renderer/src/components/settings/deferred-settings-pane.tsx'
const contribution = 'apps/desktop/src/renderer/src/components/settings/modules/hosts.tsx'
const editor = 'apps/desktop/src/renderer/src/components/settings/MeshSettingsPane.tsx'
const nodeContribution = 'apps/desktop/src/renderer/src/components/settings/modules/network-node.tsx'
const nodeEditor = 'apps/desktop/src/renderer/src/components/settings/ClusterNodeSettingsPane.tsx'
const panel = 'apps/desktop/src/renderer/src/components/SettingsPanel.tsx'
const inverse = process.env.AGENTMUX_MESH_ENTRY_INVERSE
if (inverse && !['eager-editor', 'unmount-hidden', 'skip-field-ready', 'skip-load-retry', 'stop-after-load-failure'].includes(inverse)) throw Error('Unknown Mesh entry inverse')
export default defineConfig({ ...base, cacheDir: '.tmp/mesh-settings-entry-vitest', plugins: [{
  name: 'original-mesh-entry-proof', enforce: 'pre', transform(source, id) {
    const path = relative(process.cwd(), id.split('?')[0]!)
    if (![entry, contribution, editor, nodeContribution, nodeEditor, panel].includes(path)) return
    let code = source
    if (path === contribution) {
      const load = "import('../MeshSettingsPane')"
      if (code.split(load).length !== 2) throw Error('One original Mesh editor import required')
      code = inverse === 'eager-editor'
        ? "import { MeshSettingsPane } from '../MeshSettingsPane'\n" + code.replace(load, 'Promise.resolve({ MeshSettingsPane })')
        : code.replace(load, `((globalThis as any).__agentmuxMeshEntryFixture?.load(() => ${load}) ?? ${load})`)
    }
    if (path === nodeContribution) {
      const load = "import('../ClusterNodeSettingsPane')"
      if (code.split(load).length !== 2) throw Error('One original Node editor import required')
      code = code.replace(load, `((globalThis as any).__agentmuxMeshEntryFixture?.load(() => ${load}) ?? ${load})`)
    }
    if (path === editor || path === nodeEditor) code += '\n;if ((globalThis as any).__agentmuxMeshEntryFixture) (globalThis as any).__agentmuxMeshEntryFixture.evaluations++\n'
    let before: string | undefined, after: string | undefined
    if (path === entry && inverse === 'unmount-hidden') { before = "if (entry?.status === 'loaded') return"; after = "if (props.active && entry?.status === 'loaded') return" }
    if (path === entry && inverse === 'skip-load-retry') { before = 'onClick={entry.retry}'; after = 'onClick={() => {}}' }
    if (path === panel && inverse === 'stop-after-load-failure') { before = "const pendingEditor = '[data-settings-editor-state]'"; after = `const pendingEditor = '[data-settings-editor-state="loading"]'` }
    if (path === panel && inverse === 'skip-field-ready') { before = 'observer = new MutationObserver(reveal)'; after = 'observer = new MutationObserver(() => {})' }
    if (before !== undefined) { if (code.split(before).length !== 2) throw Error('One original owner inverse required'); code = code.replace(before, after!) }
    if (process.env.AGENTMUX_MESH_ENTRY_LOADED) appendFileSync(process.env.AGENTMUX_MESH_ENTRY_LOADED,
      JSON.stringify({ path, sourceSHA256: createHash('sha256').update(source).digest('hex'), loadedSHA256: createHash('sha256').update(code).digest('hex'), inverse: inverse ?? null }) + '\n')
    return code === source ? undefined : { code, map: null }
  }
}, ...(base.plugins ?? [])], test: { ...base.test, include: ['apps/desktop/test/mesh-settings-entry.test.tsx', 'apps/desktop/test/host-settings-navigation.test.tsx', 'apps/desktop/test/renderer-startup-graph.test.ts'], testTimeout: 20000 } })
