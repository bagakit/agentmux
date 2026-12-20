import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import source from './vitest.mote-context.config.mts'

const hash = (code: string) => createHash('sha256').update(code).digest('hex')
export default defineConfig({
  ...source, cacheDir: resolve(source.root!, '.tmp/focus-cards-viewport-vitest-cache'),
  plugins: [{ name: 'actual-focus-card-body-source', enforce: 'pre', transform(original, id) {
    const path = relative(source.root!, id.split('?')[0]!)
    if (!['apps/desktop/src/renderer/src/components/FocusContextCards.tsx', 'apps/desktop/src/renderer/src/components/FocusContextCardBody.tsx', 'apps/desktop/src/renderer/src/components/FocusContextRow.tsx'].includes(path)) return
    let code = original
    const mutant = process.env.AGENTMUX_FOCUS_CARDS_MUTANT
    if (mutant && path.endsWith(mutant.startsWith('body-') ? '/FocusContextCardBody.tsx' : '/FocusContextCards.tsx')) {
      const inverses: Record<string, [string, string]> = {
        'rewrite-inputs': ['[toggleSelection, context.name, checked]', '[toggleSelection, context, checked]'],
        'stale-row': ['current.current = context }, [context]', 'current.current = context }, []'],
        'body-drop-held': ['!observing && held.current?.owner === owner', 'false'],
        'body-reuse-owner': ['!observing && held.current?.owner === owner', '!observing && held.current'],
        'body-offscreen-read': ['const observing = active && deferred', 'const observing = deferred'],
        'rebuild-margin': ['previous.ready !== layoutReady', 'previous.ready !== layoutReady || replyLines !== 2'],
        eager: ["const full = state !== 'pending' || requested", 'const full = true'],
        'forget-visited': ['for (const slot of slots.current.values()) slot.setState(leave)', "for (const slot of slots.current.values()) slot.setState('pending')"],
        'retained-previews': ['const identity = showPosition ?', 'const identity = full ?'],
        'all-readers': ['summaryActive={active}', 'summaryActive={visible}'],
        'ignore-exits': ['if (current && entry.time >= current.observedAt)', 'if (entry.isIntersecting && current && entry.time >= current.observedAt)'],
        'render-grid': [
          'const register = useCallback<RegisterCardSlot>(slot => {',
          `const [, redraw] = useState(0)
          const register = useCallback<RegisterCardSlot>(original => {
            const slot: CardSlot = { ...original, setState(action) {
              original.setState(action)
              if (action === leave) redraw(value => value + 1)
            } }`
        ],
        'no-initial-scan': ['for (const slot of candidates) {', 'for (const slot of [] as CardSlot[]) {'],
        'queued-hidden': ['if (!visible) {\n      if (previous) {\n        stopObserving()', 'if (!visible) {\n      if (previous) {'],
        'queued-rejoin': ['current && entry.time >= current.observedAt', 'current'],
        'pointer-focus-replace': ['onMouseDown={event => { if (event.button === 0) event.preventDefault() }}', ''],
        'initial-columns': ["if (!layoutReady && observable && typeof window?.ResizeObserver !== 'undefined') {\n      observation.current = null\n      return\n    }", ''],
        'forget-deferred-viewport': ['      observation.current = null\n      return', '      return'],
        'scan-on-order': [
          'if (!changedViewport && !added.current.size) return',
          `if (!changedViewport && !added.current.size) {
            rows?.getBoundingClientRect()
            element.getBoundingClientRect()
            for (const slot of watching.current.keys()) slot.node.getBoundingClientRect()
            return
          }`
        ],
        'rebuild-on-order': [
          'if (!changedViewport && !added.current.size) return',
          `if (!changedViewport && !added.current.size) {
            if (rows) for (const slot of [...watching.current.keys()]) {
              unwatch(slot)
              watching.current.set(slot, viewport.observe(rows, slot))
            }
            return
          }`
        ]
      }
      const inverse = inverses[mutant]
      assert.ok(inverse, `Unknown Focus card mutation ${mutant}`)
      const [from, to] = inverse
      assert.equal(code.split(from).length - 1, 1, 'Actual unique body/retention owner')
      code = code.replace(from, to)
      process.stderr.write(`MUTATION_APPLIED=${mutant}\n`)
    }
    if (process.env.AGENTMUX_FOCUS_CARDS_LOADED) appendFileSync(process.env.AGENTMUX_FOCUS_CARDS_LOADED,
      JSON.stringify({ path, originalSHA256: hash(original), loadedSHA256: hash(code), mutant: mutant ?? null }) + '\n')
    if (code !== original) return { code, map: null }
  } }],
  test: { ...source.test, include: ['apps/desktop/test/focus-cards-viewport.test.tsx'], setupFiles: [], globalSetup: [], maxWorkers: 1, fileParallelism: false, passWithNoTests: false }
})
