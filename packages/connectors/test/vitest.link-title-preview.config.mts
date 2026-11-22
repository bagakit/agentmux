import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import native from './vitest.channel-history.config.mts'

export default defineConfig({
  ...native,
  define: { __AGENTMUX_WEB_PREVIEW__: 'true' },
  esbuild: { jsx: 'automatic' },
  resolve: { alias: [{ find: /^@agentmux\/host\/(.*)$/, replacement: resolve(native.root!, 'apps/host/src/$1.ts') }] },
  cacheDir: resolve(native.root!, '.cache/link-title-preview'),
  plugins: [...native.plugins!, {
    name: 'link-title-preview-candidate',
    enforce: 'pre',
    transform(source, id) {
      if (process.env.AGENTMUX_LINK_TITLE_MUTATION === 'offer-unsupported-link' && id.endsWith('/src/document-link-preview.ts')) {
        const before = 'return adapters.some(adapter => adapter.target(url, domain) !== null)'
        assert.equal(source.split(before).length, 2, 'Exact browser matcher loads')
        return source.replace(before, 'return true')
      }
      if (process.env.AGENTMUX_LINK_TITLE_MUTATION !== 'keep-disabled-result' || !id.endsWith('/src/link-preview.ts')) return
      const before = "if (this.current(user) !== entry) return unavailable('authorization-changed')"
      assert.equal(source.split(before).length, 2, 'Exact original revocation check loads')
      return source.replace(before, 'void this.current(user)')
    }
  }],
  test: { ...native.test, include: ['packages/connectors/test/link-title-preview.test.ts', 'apps/desktop/test/lark-document-title-preview.test.tsx'] }
})
