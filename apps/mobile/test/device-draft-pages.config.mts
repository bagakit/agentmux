import base from './mobile-member.config.mts'

export default {
  ...base,
  test: { ...base.test, include: [
    'apps/mobile/test/device-draft-pages.test.ts',
    'apps/mobile/test/device-draft-acknowledgement.test.tsx'
  ] }
}
