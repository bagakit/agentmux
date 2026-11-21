import base from './vitest.mote-context.config.mts'

export default {
  ...base,
  test: {
    ...base.test,
    include: [
      'apps/desktop/test/terminal-link-mount.test.tsx',
      'apps/desktop/test/session-pane-project-file-links.test.tsx'
    ]
  }
}
