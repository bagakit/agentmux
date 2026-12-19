import base from '../../../test/mobile-exact-first-read.config.mts'

export default { ...base, test: { ...base.test, include: ['scripts/fixtures/mobile-gateway/browser.proof.ts'],
  setupFiles: [], testTimeout: 90000, hookTimeout: 25000 } }
