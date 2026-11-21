import assert from 'node:assert/strict'
import { defineConfig } from 'vitest/config'
import base from './selection-field.config.mts'

export default defineConfig({
  ...base,
  plugins: [...base.plugins ?? [], {
    name: 'topic-rename-key-ownership-mutation',
    enforce: 'pre',
    transform(source, id) {
      if (process.env.TOPIC_RENAME_KEY_OWNER_MUTATION !== '1' || !id.endsWith('/components/InlineRenameField.tsx')) return
      const original = 'event.stopPropagation()\n        if (composing.current'
      assert.equal(source.split(original).length, 2, 'Expected the shared rename input key handler')
      process.stderr.write('TOPIC_RENAME_KEY_OWNER_MUTATION_LOADED\n')
      return source.replace(original, 'if (composing.current')
    }
  }],
  test: { ...base.test, include: ['test/workspace-topics-panel.test.tsx', 'test/shortcut-help-affordance.test.tsx'] }
})
