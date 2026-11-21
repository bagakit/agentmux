import { provePerformanceOwner } from './performance-owner-proof.mjs'

const owner = 'apps/desktop/src/main/toolkit-owner.ts'
const runtime = 'apps/desktop/src/main/runtime-controller.ts'
const native = 'apps/desktop/test/toolkit-removed-run-native.test.ts'
provePerformanceOwner({
  name: 'performance-removed-run',
  config: 'apps/desktop/scripts/fixtures/performance-toolkit/vitest.config.mts',
  owners: [owner, runtime],
  tests: [native, 'apps/desktop/test/toolkit-unknown-observation.test.ts'],
  minimumTests: 4,
  mutants: [
    ['confirmed-removal-still-unknown', owner,
      'removed = await execution.port.confirmRemoved?.(ref, execution.id) ?? false',
      'removed = false', [native]],
    ['unbound-run-treated-as-removed', runtime,
      'if (!observed || admission?.phase',
      'if (admission?.run?.runId !== ref.runId) return true\n        if (!observed || admission?.phase', [native]]
  ],
  callers: [
    ['apps/desktop/src/main/ipc.ts', 'openRunPort: () => args.runtime.toolkitRunPort()'],
    ['apps/desktop/src/main/toolkit-ipc.ts', 'await port.subscribe(request.toolId,']
  ]
})
