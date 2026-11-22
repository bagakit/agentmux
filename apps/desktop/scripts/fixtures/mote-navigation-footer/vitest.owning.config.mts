import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import { staleDistComplaint } from '../../../../../vitest.dist-freshness'
import { candidateAlias } from '../../candidate-package-resolve.mjs'

const repository = resolve(import.meta.dirname, '../../../../..')
let runtimeSourceCheck: Promise<string | null> | undefined
// This bounded UI gate consumes current Source directly. It does not build or
// exercise a live Runtime/Run. Main consumers may also require a fresh
// generated identity runtime source.
const aliases = ['core', 'demand', 'layout', 'identity', 'client-ui', 'host'].flatMap(name => {
  const directory = resolve(repository, name === 'host' ? 'apps' : 'packages', name)
  const manifest = JSON.parse(readFileSync(resolve(directory, 'package.json'), 'utf8')) as {
    exports: Record<string, string | { import: string; browser?: string }>
  }
  // Exact exports precede wildcard exports, and narrower wildcard prefixes
  // precede the package-wide wildcard, matching package resolution semantics.
  const entries = Object.entries(manifest.exports).sort(([a], [b]) =>
    Number(a.includes('*')) - Number(b.includes('*')) || b.length - a.length)
  if (!entries.length) throw new Error(`No public ${name} exports were found`)
  return entries.map(([subpath, target]) => {
    if (name === 'client-ui') {
      const source = typeof target === 'string' ? target : target.browser
      if (!source || source.startsWith('./dist/')) throw new Error(`Unmapped ${name} Source export: ${subpath}`)
      const parts = subpath === '.' ? ['@agentmux/client-ui'] : ('@agentmux/client-ui' + subpath.slice(1)).split('*')
      const expression = parts.map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.+)')
      const replacement = resolve(directory, source.replace('*', '$1'))
      if (!subpath.includes('*') && !existsSync(replacement)) throw new Error(`Missing current Source for ${subpath}: ${replacement}`)
      return { find: new RegExp('^' + expression + '$'), replacement }
    }
    if (typeof target === 'string') throw new Error(`Unmapped ${name} Source export: ${subpath}`)
    if (name !== 'layout' && (!target.import.startsWith('./dist/') || !target.import.endsWith('.js')))
      throw new Error(`Unmapped ${name} Source export: ${subpath}`)
    const specifier = '@agentmux/' + name + (subpath === '.' ? '' : subpath.slice(1))
    if (name === 'identity' && subpath === './runtime-source') return {
      find: /^@agentmux\/identity\/runtime-source$/, replacement: specifier,
      async customResolver() {
        const issue = await (runtimeSourceCheck ??= staleDistComplaint(directory, 'dist/runtime-source.js'))
        if (issue) throw new Error(issue)
        return resolve(directory, 'dist/runtime-source.js')
      }
    }
    const source = name === 'identity' && subpath === './runtime' ? './src/runtime-entry.ts'
      : target.import.replace('./dist/', name === 'core' || name === 'identity' || name === 'host' ? './src/' : './').replace(/\.js$/, '.ts')
    const replacement = resolve(directory, source)
    if (!existsSync(replacement)) throw new Error(`Missing current Source for ${specifier}: ${replacement}`)
    return { find: new RegExp('^' + specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'), replacement }
  })
})

export default defineConfig({
  root: resolve(repository, 'apps/desktop'),
  define: { __AGENTMUX_WEB_PREVIEW__: 'true' },
  resolve: { alias: [...aliases, candidateAlias(repository, { source: true, browser: true })] },
  test: {
    setupFiles: [resolve(repository, 'vitest.setup.ts')],
    include: ['test/mote-avatar-identity.test.tsx', 'test/mote-avatar-assets.test.ts', 'test/mote-primary-identity.test.tsx', 'test/mote-primary-directory.test.ts', 'test/space-object-appearance.test.tsx', 'test/space-object-appearance-persistence.test.ts', 'test/mote-floating-resize.test.tsx', 'test/pmo-teams-topic-floating.test.tsx', 'test/mote-navigation-rail.test.tsx', 'test/mote-footer-density.test.tsx',
      'test/surface-nav-density.test.ts', 'test/mote-hover-settings-ownership.test.tsx', 'test/footer-navigation-density.test.ts',
      'test/mote-archive-service.test.ts', 'test/mote-archive-interaction.test.tsx',
      'test/mote-default-dialogue.test.tsx', 'test/mote-hover-surface.test.tsx', 'test/mote-shortcut-context.test.tsx', 'test/mote-paperdoll-avatar.test.tsx', 'test/mote-paperdoll-state.test.tsx', 'test/mote-avatar-motion.test.tsx', 'test/mote-avatar-color.test.tsx', 'test/mote-launcher-identity.test.tsx'],
    passWithNoTests: false,
    maxWorkers: 1
  }
})
