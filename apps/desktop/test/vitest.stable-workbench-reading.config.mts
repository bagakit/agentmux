import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import owning from './vitest.mote-context.config.mts'

const root = owning.root!
const stable = 'apps/desktop/src/renderer/src/components/StableWorkbenchView.tsx'
const slot = 'apps/desktop/src/renderer/src/components/WorkbenchSlot.tsx'
const reading = 'apps/desktop/src/renderer/src/lib/workbench-reading-placement.ts'
const changes = {
  'restore-unused-capture': [stable, '    const previouslyVisible = committedReading.current.visible',
    '    reading.capture(true)\n    const previouslyVisible = committedReading.current.visible'],
  'omit-adoption-capture': [stable, 'if (crossDocument || wasVisible.current)', 'if (!crossDocument && wasVisible.current)'],
  'omit-slot-capture': [stable, 'if (wasVisible.current) reading.capture(true, true)', 'if (false) reading.capture(true, true)'],
  'force-hidden-move': [stable, 'if (retainHiddenPlacement && !displaced && !presentedVisible', 'if (false && retainHiddenPlacement && !displaced && !presentedVisible'],
  'read-after-sibling-layout': [slot, 'if (this.slot && (!this.props.id || previous.generation !== this.props.generation))',
    'if (false && this.slot && (!this.props.id || previous.generation !== this.props.generation))'],
  'read-after-ancestor-replacement': [slot, 'if (previous.generation !== this.props.generation)',
    'if (false && previous.generation !== this.props.generation)'],
  'replace-renamed-slot': [slot, 'key={generation}', 'key={id}'],
  'keep-unmoved-reading': [reading, 'if (snapshot === captured && !captured.moved && !captured.retiring) clear()', 'void captured'],
  'restore-unfocused-caret': [reading,
    'if (saved && saved.anchor === saved.focus && saved.anchorOffset === saved.focusOffset && !currentInput.contains(saved.anchor)) return',
    'void saved'],
  'cancel-parked-scroll-from-toolbar': [reading, 'if (event.composedPath().includes(host) || !snapshot.scrolls?.length)', 'if (true)'],
  'clear-before-selection-restore': [reading,
    'if (saved && !unchanged) selection.setBaseAndExtent(saved.anchor, saved.anchorOffset, saved.focus, saved.focusOffset)',
    'if (saved && !unchanged) { selection.removeAllRanges(); selection.setBaseAndExtent(saved.anchor, saved.anchorOffset, saved.focus, saved.focusOffset) }'],
  'delay-adoption-until-paint': [stable, 'if (crossDocument) reading.restoreAdoption(presentedActive, presentedVisible)', 'void crossDocument']
} as const
const hash = (value: string) => createHash('sha256').update(value).digest('hex')

export default defineConfig({ ...owning,
  cacheDir: resolve(root, '.tmp/stable-workbench-reading', process.env.AGENTMUX_READING_MUTANT ?? 'candidate'),
  plugins: [...(owning.plugins ?? []), { name: 'actual-late-reading-capture', enforce: 'pre', transform(original, id) {
    const path = relative(root, id.split('?')[0]!)
    let code = original
    const mutant = process.env.AGENTMUX_READING_MUTANT as keyof typeof changes | undefined
    if (mutant) assert.ok(Object.hasOwn(changes, mutant), 'Declared actual reading capture mutation')
    const change = mutant ? changes[mutant] : undefined
    if (path !== (change?.[0] ?? stable)) return
    if (change) {
      const [, from, to] = change
      assert.equal(code.split(from).length - 1, 1, 'Unique actual reading placement branch')
      code = code.replace(from, to)
    }
    if (process.env.AGENTMUX_READING_LOADED) appendFileSync(process.env.AGENTMUX_READING_LOADED,
      JSON.stringify({ path, sourceSHA256: hash(original), loadedSHA256: hash(code), mutant: mutant ?? null }) + '\n')
    if (process.env.AGENTMUX_READING_EXECUTED) return { code: code + `\nimport { appendFileSync as __placementExecuted } from 'node:fs';__placementExecuted(${JSON.stringify(process.env.AGENTMUX_READING_EXECUTED)},${JSON.stringify(JSON.stringify({ path, sourceSHA256: hash(original), loadedSHA256: hash(code), mutant: mutant ?? null })+'\n')});\n`, map: null }
    if (code !== original) return { code, map: null }
  } }],
  test: { ...owning.test, include: ['apps/desktop/test/stable-workbench-reading-transition.test.tsx'],
    setupFiles: [], globalSetup: [], passWithNoTests: false, maxWorkers: 1, fileParallelism: false }
})
