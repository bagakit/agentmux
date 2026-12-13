import assert from 'node:assert/strict'
import { relative } from 'node:path'
import base from '../scripts/lib/vitest-desktop-source.mts'

const mutations: Record<string, { path: string; before: string; after: string }> = {
  layout: {
    path: 'apps/desktop/src/renderer/src/components/toolkit/ToolkitStatusBar.tsx',
    before: '{measureStrip ? <div ref={measure}',
    after: '{true ? <div ref={measure}'
  },
  resident: {
    path: 'apps/desktop/src/renderer/src/components/performance/performance-status-metrics.ts',
    before: 'owner: observation?.process, value: rss(runs?.rssKib)',
    after: 'owner: observation?.app, value: rss(runs?.rssKib)'
  },
  builtins: {
    path: 'apps/desktop/src/renderer/src/components/performance/PerformancePanel.tsx',
    before: 'metrics={showMetrics ? metrics : undefined}',
    after: 'metrics={undefined}'
  },
  custom: {
    path: 'apps/desktop/src/renderer/src/components/toolkit/custom-status-metric.ts',
    before: 'const result = scriptStatusMetric(preferred.document.statusMetric,',
    after: 'const result = scriptStatusMetric({ ...preferred.document.statusMetric, value: null },'
  },
  agent: {
    path: 'apps/desktop/src/renderer/src/lib/model-usage.ts',
    before: "page.nativeSource.nativeSessionId !== nativeSessionId",
    after: "false"
  },
  decode: {
    path: 'packages/core/src/model-usage.ts',
    before: 'measuredMs: first.receipt.ms - ttft',
    after: 'measuredMs: first.receipt.ms'
  },
  fleet: {
    path: 'apps/desktop/src/renderer/src/lib/usage-sources.ts',
    before: 'JSON.stringify([hostId, providerId, source.sessionId])',
    after: 'JSON.stringify([providerId, source.sessionId])'
  },
  startup: {
    path: 'packages/core/src/model-usage.ts',
    before: 'resetTiming()\n      lastTime = at',
    after: 'resetTiming()\n      if (starts) baseline = 0\n      lastTime = at'
  },
  waits: {
    path: 'packages/core/src/model-usage.ts',
    before: 'else if (!pending.size) activeMs += at - lastTime',
    after: 'else activeMs += at - lastTime'
  },
  calendar: {
    path: 'apps/desktop/src/renderer/src/components/settings/executor-usage-calendar.ts',
    before: '(date.weekday - 1) * 24 + date.hour',
    after: 'date.hour'
  },
  executor: {
    path: 'apps/desktop/src/renderer/src/lib/usage-sources.ts',
    before: "scope.hostId && hostId !== scope.hostId",
    after: "false"
  },
  'save-receipt': {
    path: 'apps/desktop/src/main/toolkit-bundled.ts',
    before: 'const { enabled, statusBar } = resolveMobileConnectionPreferences(config)\n  const fields = { id: manifest.id, name: manifest.name, icon: manifest.icon, enabled, statusBar,',
    after: 'const preferences = resolveMobileConnectionPreferences(config)\n  const fields = { id: manifest.id, name: manifest.name, icon: manifest.icon, ...preferences,'
  }
}
const mutation = process.env.AGENTMUX_STATUS_METRIC_MUTATION
assert.ok(!mutation || Object.hasOwn(mutations, mutation), 'Known Toolkit status metric mutation')
const edit = mutation ? mutations[mutation] : undefined

export default { ...base, esbuild: { jsx: 'automatic' as const },
  plugins: [{ name: 'toolkit-status-metric-mutation', enforce: 'pre' as const, transform(source: string, id: string) {
    if (!edit || relative(base.root!, id.split('?')[0]!) !== edit.path) return
    assert.equal(source.split(edit.before).length, 2, 'Unique owning consumer mutation')
    process.stderr.write('TOOLKIT_STATUS_METRIC_MUTATED=' + edit.path + '\n')
    return source.replace(edit.before, edit.after)
  } }],
  test: { ...base.test, passWithNoTests: false, include: [
    'packages/core/test/model-usage.test.ts',
    'apps/desktop/test/toolkit-status-metrics.test.tsx',
    'apps/desktop/test/executor-usage-calendar.test.ts',
    'apps/desktop/test/host-resource-public.test.ts',
    'apps/desktop/test/run-tools.test.ts',
    'apps/desktop/test/toolkit-custom-document.test.ts',
    'apps/desktop/test/toolkit-local-package.test.ts',
    'apps/desktop/test/toolkit-phone-result-chain.test.tsx',
  ] }
}
