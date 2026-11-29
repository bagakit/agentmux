import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { defineConfig, mergeConfig } from 'vitest/config'
import { candidateResolve } from '../../candidate-package-resolve.mjs'
import owning from '../mote-navigation-footer/vitest.owning.config.mts'

// Match terminal-semantics/src/copy-headless.mjs beside the current source, as in verify-survey-opening.
const repository = resolve(import.meta.dirname, '../../../../..')
const headless = '@agentmux/terminal-semantics/headless'
const source = candidateResolve(repository, headless, { source: true })
const directory = mkdtempSync(join(tmpdir(), 'avatar-headless-'))
process.once('exit', () => rmSync(directory, { recursive: true, force: true }))
const entry = join(directory, 'headless.ts')
copyFileSync(source, entry)
copyFileSync(createRequire(source).resolve('@xterm/headless'), join(directory, 'xterm-headless.cjs'))
const omission = process.env.AGENTMUX_AVATAR_MUTATION === 'omit-config-save'

export default defineConfig({
  ...mergeConfig(owning, { resolve: { alias: { [headless]: entry } } }),
  server: { fs: { allow: [repository, directory] } },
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
