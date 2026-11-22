import base from '../../lib/vitest-desktop-source.mts'
export default { ...base, test: { ...base.test, include: ['apps/desktop/test/session-continuity-settings.test.tsx', 'apps/desktop/test/session-continuity-settings-control.test.ts'] } }
