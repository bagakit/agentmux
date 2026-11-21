import { defineConfig } from 'vitest/config'
import type { Alias } from 'vite'
import owning from '../mote-navigation-footer/vitest.owning.config.mts'
// The public-read case starts Core's actual RPC server and needs the generated
// identity runtime source from the workspace dependency build.
const alias = (owning.resolve!.alias as Alias[]).filter(entry => entry.replacement !== '@agentmux/identity/runtime-source')
export default defineConfig({ ...owning, resolve: { alias }, test: { ...owning.test,
  include: ['test/mote-quick-mode.test.tsx', 'test/mote-quick-mode-storage.test.ts', 'test/mote-behavior-document.test.ts', 'test/mote-materials-public-read.test.ts'], passWithNoTests: false } })
