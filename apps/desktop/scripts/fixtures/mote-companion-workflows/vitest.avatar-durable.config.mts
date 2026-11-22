import { defineConfig } from 'vitest/config'
import owning from '../mote-navigation-footer/vitest.owning.config.mts'

const omission = process.env.AGENTMUX_AVATAR_MUTATION === 'omit-config-save'

export default defineConfig({
  ...owning,
  plugins: [...owning.plugins ?? [], {
    name: 'avatar-config-owner-mutation',
    enforce: 'pre',
    transform(source, id) {
      if (!omission || !id.endsWith('/src/renderer/src/store.ts')) return
      const original = 'try { saved = await api.config.save(next, before) }\n      catch (cause) {\n        const observed = await readCurrentSpaceIconConfig()'
      if (source.split(original).length !== 2) throw new Error('Expected one avatar configuration save')
      return source.replace(original, original.replace('await api.config.save(next, before)', 'next'))
    }
  }],
  test: {
    ...owning.test,
    include: [
      'test/space-object-appearance-persistence.test.ts',
      'test/space-object-avatar-durable.test.ts',
      'test/space-object-avatar-picker-durable.test.tsx',
      'test/space-object-avatar-restart.test.ts'
    ],
    passWithNoTests: false
  }
})
