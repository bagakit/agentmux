import base from '../../../../../vitest.config'

export default {
  ...base,
  test: {
    ...base.test,
    include: ['apps/desktop/scripts/fixtures/launch-projection/worker.mjs'],
    environment: 'happy-dom',
    pool: 'forks',
    passWithNoTests: false
  }
}
