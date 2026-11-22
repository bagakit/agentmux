import base from '../../lib/vitest-desktop-source.mts'
export default { ...base, test: { ...base.test, include: ['apps/desktop/test/initial-continuity-supervision.test.tsx'] } }
