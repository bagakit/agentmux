import { provePerformanceOwner } from './performance-owner-proof.mjs'

const owner = 'apps/desktop/src/main/toolkit-owner.ts'
const runtime = 'apps/desktop/src/main/runtime-controller.ts'
const ipc = 'apps/desktop/src/main/ipc.ts'
const bundled = 'apps/desktop/src/main/toolkit-bundled.ts'
const custom = 'apps/desktop/src/main/toolkit-custom-owner.ts'
const ownerTests = 'apps/desktop/test/toolkit-owner.test.ts'
const native = 'apps/desktop/test/toolkit-removed-run-native.test.ts'
const isolation = 'apps/desktop/test/toolkit-bundled-isolation-native.test.ts'
provePerformanceOwner({
  name: 'performance-removed-run',
  config: 'apps/desktop/scripts/fixtures/performance-toolkit/vitest.config.mts',
  owners: [owner, runtime, ipc, bundled, custom],
  tests: [native, isolation, 'apps/desktop/test/toolkit-unknown-observation.test.ts', ownerTests,
    'apps/desktop/test/toolkit-tui-owner.test.ts', 'apps/desktop/test/toolkit-performance-failure.test.ts'],
  minimumTests: 20,
  mutants: [
    ['confirmed-removal-still-unknown', owner,
      'if (!await port.confirmRemoved?.(ref, execution.id, error)) throw error',
      'if (intent === "stop") throw error\n            if (!await port.confirmRemoved?.(ref, execution.id, error)) throw error', [native]],
    ['removal-race-still-unknown', owner,
      'if (!await port.confirmRemoved?.(ref, execution.id, error)) throw error',
      'if (operation === "remove") throw error\n            if (!await port.confirmRemoved?.(ref, execution.id, error)) throw error', [native]],
    ['explicit-stop-lost-during-observation', owner,
      "      if (intent === 'stop' && pending.intent === 'observe' && this.execution === execution) await this.quiesce(intent)\n",
      '', [ownerTests]],
    ['passive-read-rewrites-unknown-admission', owner,
      "if (intent !== 'observe' && !execution.receiptUnconfirmed)", "if (!execution.receiptUnconfirmed)", [ownerTests]],
    ['result-channel-stops-the-producer-before-native', owner,
      "        const ref = execution.ref\n        if (ref && !execution.cleanupConfirmed) {",
      "        await execution.channel?.close()\n        const ref = execution.ref\n        if (ref && !execution.cleanupConfirmed) {", [ownerTests]],
    ['unbound-run-treated-as-removed', runtime,
      'if (!observed || admission?.phase',
      'if (admission?.run?.runId !== ref.runId) return true\n        if (!observed || admission?.phase', [native]],
    ['receipt-requires-unrelated-assets', owner,
      "...bundledToolkitIds, ...toolkitTools(args.config.current)",
      "...bundledToolkitTools(args.launch(), args.config.current).map(tool => tool.id), ...toolkitTools(args.config.current)", [isolation]],
    ['exact-script-reads-unrelated-assets', bundled,
      '  if (id !== MOBILE_CONNECTION_TOOL_ID) return null',
      '  bundledAssets(join(dirname(launch.script), "mobile-connection"))\n  if (id !== MOBILE_CONNECTION_TOOL_ID) return null', [isolation]],
    ['settings-ack-depends-on-observer', ipc,
      '      config = saved\n      args.window.setBackgroundColor',
      '      config = saved\n      toolkit.configurationChanged()\n      args.window.setBackgroundColor', [isolation],
      'Toolkit settings save must acknowledge the committed configuration']
  ],
  callers: [
    [ipc, 'openRunPort: () => args.runtime.toolkitRunPort()'],
    [ipc, 'configOwner.subscribe(() => toolkit.configurationChanged())'],
    ['apps/desktop/src/main/toolkit-ipc.ts', 'await port.subscribe(request.toolId,']
  ]
})
