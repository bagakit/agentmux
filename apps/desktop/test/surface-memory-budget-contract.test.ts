import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const policy = readFileSync(
  new URL('../src/renderer/src/lib/surface-memory-budget.ts', import.meta.url),
  'utf8'
)
const coordinator = readFileSync(
  new URL('../src/renderer/src/lib/surface-memory-budget-coordinator.tsx', import.meta.url),
  'utf8'
)
const candidates = readFileSync(
  new URL('../src/renderer/src/lib/surface-memory-budget-candidates.ts', import.meta.url),
  'utf8'
)
const app = readFileSync(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8')
const resourceOwners = readFileSync(new URL('../src/renderer/src/components/RendererResourceOwners.tsx', import.meta.url), 'utf8')
const workbench = readFileSync(
  new URL('../src/renderer/src/components/WorkspaceWorkbench.tsx', import.meta.url),
  'utf8'
)
const editor = readFileSync(
  new URL('../src/renderer/src/components/EditorPane.tsx', import.meta.url),
  'utf8'
)
const browser = readFileSync(
  new URL('../src/renderer/src/components/BrowserPane.tsx', import.meta.url),
  'utf8'
)
const manager = readFileSync(new URL('../src/main/browser-view-manager.ts', import.meta.url), 'utf8')
const ipc = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
const resourceIpc = readFileSync(new URL('../src/main/browser-resource-ipc.ts', import.meta.url), 'utf8')
const preload = readFileSync(new URL('../src/preload/index.ts', import.meta.url), 'utf8')
const contracts = readFileSync(new URL('../src/shared/contracts.ts', import.meta.url), 'utf8')

describe('Browser/Monaco surface budget wiring', () => {
  it('keeps Browser and Monaco budgets outside the retained Terminal lifecycle', () => {
    expect(policy).not.toContain('terminal-cold-parking')
    expect(policy).toContain("SurfaceMemoryKind = 'monaco' | 'browser'")
    expect(coordinator).toContain('selectSurfaceMemoryReleases')
    expect(coordinator).toContain('collectSurfaceMemoryCandidates')
    expect(candidates).toContain('export function collectSurfaceMemoryCandidates')
    expect(coordinator).not.toContain('selectColdParkedTerminalRegions')
  })

  it('has production callers for coordinator, Browser release/restore, and Monaco release state', () => {
    expect(resourceOwners.length).toBeGreaterThan(0)
    expect(app).toContain('<RendererResourceOwners')
    expect(resourceOwners).toContain('useSurfaceMemoryBudget(')
    expect(resourceOwners).toContain('<SurfaceMemoryBudgetProvider')
    expect(workbench).toContain('useBrowserSurfaceReleased')
    expect(workbench).toContain('useMonacoSurfaceReleased')
    expect(workbench).toContain('released={browserReleased}')
    expect(workbench).toContain('released={monacoReleased}')
    expect(browser).toContain('api.browser.release')
    expect(browser).toContain('api.browser.restore')
    expect(editor).toContain('EditorReleasedState')
    expect(editor).toContain('released = false')
  })

  it('keeps Browser native release on the Main boundary and retains the Region projection', () => {
    expect(manager).toContain('releasedEntries')
    expect(manager).toContain('async release(id: string, navigationId: string)')
    expect(manager).toContain('async restore(id: string')
    expect(manager).toContain("this.send({ type: 'released', id: entry.id, navigationId: entry.navigationId })")
    expect(ipc).toContain("registerBrowserResourceIpc({ handle")
    expect(resourceIpc).toContain("handle('browser:release', (id: string, navigationId: string) => input.browsers.release(id, navigationId))")
    expect(resourceIpc).toContain("handle('browser:restore'")
    expect(preload).toContain("ipcRenderer.invoke('browser:release'")
    expect(preload).toContain("ipcRenderer.invoke('browser:restore'")
    expect(contracts).toContain('release(id: string, navigationId: string): Promise<import')
    expect(contracts).toContain('restore(id: string, input:')
  })

  it('retains document and Browser identity facts as rebuild inputs', () => {
    expect(candidates).toContain('documentPresent')
    expect(candidates).toContain('dirtyDocuments')
    expect(candidates).toContain('surface.profileId')
    expect(candidates).toContain('surface.viewport')
    expect(candidates).toContain('savingDocuments')
    expect(browser).toContain('api.browser.release(source.id, source.navigationId)')
    expect(browser).toContain("applyBrowserEvent({ type: 'released', id: source.id, navigationId: source.navigationId })")
    expect(browser).toContain("applyBrowserEvent({ type: 'updated', browser }, tab.navigationId)")
  })
})
