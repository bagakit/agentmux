import base from '../../lib/vitest-desktop-source.mts'
export default { ...base, test: { ...base.test, include: ['apps/desktop/test/session-continuity-supervision.test.tsx', 'apps/desktop/test/session-continuity-control-main.test.ts'] } }
