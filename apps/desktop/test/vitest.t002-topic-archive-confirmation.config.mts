import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'
import base from './vitest.mote-context.config.mts'

export default defineConfig({
  ...base,
  resolve: {
    ...base.resolve,
    dedupe: ['react', 'react-dom'],
    alias: [
      ...(base.resolve?.alias ?? []),
      { find: 'react/jsx-runtime', replacement: resolve(import.meta.dirname, '../node_modules/react/jsx-runtime.js') },
      { find: 'react/jsx-dev-runtime', replacement: resolve(import.meta.dirname, '../node_modules/react/jsx-dev-runtime.js') },
      { find: 'react-dom/client', replacement: resolve(import.meta.dirname, '../node_modules/react-dom/client.js') }
    ]
  },
  test: {
    ...base.test,
    include: [
      'apps/desktop/test/t002-topic-archive-confirmation.test.tsx',
      'apps/desktop/test/mote-archive-interaction.test.tsx'
    ],
    passWithNoTests: false
  }
})
