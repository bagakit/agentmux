import source from './vitest.mote-context.config.mts'

export default {
  ...source,
  test: {
    ...source.test,
    include: [
      'apps/desktop/test/browser-replay.test.ts',
      'apps/desktop/test/browser-script-api.test.ts',
      'packages/browser/test/browser-program-owner.test.ts'
    ]
  }
}
