import { defineConfig } from 'vitest/config'
import type { Alias } from 'vite'
import base from '../../../vitest.config.ts'
import desktop from '../../../apps/desktop/scripts/lib/vitest-desktop-source.mts'

const aliases = base.resolve?.alias ?? []
const inherited = Array.isArray(aliases) ? aliases : Object.entries(aliases).map(([find, replacement]) => ({ find, replacement }))

export default defineConfig({
  ...base,
  root: desktop.root,
  resolve: { alias: [...desktop.resolve!.alias as Alias[], ...inherited] },
  test: {
    ...base.test,
    include: ['packages/core/test/terminal-initial-creation.test.ts'],
    maxWorkers: 1,
    passWithNoTests: false
  }
})
