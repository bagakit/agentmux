import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from './capsule-settings.config.mts'

const root = base.root!
const owner = 'apps/desktop/src/renderer/src/components/settings/BrowserProfilesSettingsPane.tsx'
const mutant = process.env.AGENTMUX_PROFILE_SECTION_MUTANT
if (mutant && mutant !== 'wrong-target') throw Error('Unknown Profile section mutation')

export default defineConfig({
  ...base,
  cacheDir: resolve(root, `.cache/browser-profile-section-navigation-${mutant ?? 'baseline'}`),
  plugins: [...base.plugins!, {
    name: 'browser-profile-section-navigation-candidate', enforce: 'pre', transform(source, id) {
      if (relative(root, id.split('?')[0]!) !== owner) return
      let loaded = source
      if (mutant) {
        const anchor = '[data-profile-section="${id}"]'
        assert.equal(source.split(anchor).length - 1, 1, 'Profile section mutation anchor must be unique')
        loaded = source.replace(anchor, '[data-profile-section="access"]')
      }
      if (process.env.AGENTMUX_PROFILE_SECTION_LOADED) {
        const sha = (value: string) => createHash('sha256').update(value).digest('hex')
        appendFileSync(process.env.AGENTMUX_PROFILE_SECTION_LOADED, JSON.stringify({ owner, source: sha(source), loaded: sha(loaded), mutation: loaded === source ? null : mutant }) + '\n')
      }
      return loaded === source ? undefined : { code: loaded, map: null }
    }
  }],
  test: { ...base.test,
    include: ['apps/desktop/test/browser-profiles-settings.test.tsx', 'apps/desktop/test/browser-profile-bookmarks-ui.test.tsx', 'apps/desktop/test/browser-profile-cookie-files-ui.test.tsx'],
    testNamePattern: /keeps every Profile tool reachable through local section navigation/,
    maxWorkers: 1, passWithNoTests: false }
})
