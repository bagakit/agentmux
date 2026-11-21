import { defineConfig } from 'vitest/config'
import { resolve, relative } from 'node:path'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import owning from '../../../test/browser-presentation-selection-readiness.config.mts'
import { candidateAlias } from '../../candidate-package-resolve.mjs'
const root = resolve(import.meta.dirname, '../../../../..')
export default defineConfig({ ...owning, root,
  resolve: { ...owning.resolve, alias: [candidateAlias(root, { source: true, browser: true }),
    { find: 'react', replacement: resolve(root, 'apps/desktop/node_modules/react') }, { find: 'react-dom', replacement: resolve(root, 'apps/desktop/node_modules/react-dom') }] },
  plugins: [...(owning.plugins ?? []), { name: 'survey-return-source-binding', enforce: 'pre', transform(source, id) {
    const file = relative(root, id.split('?')[0]!)
    if (!file.startsWith('apps/desktop/') && !file.startsWith('packages/')) return
    let code = source
    const mutation = process.env.SURVEY_RETURN_MUTATION ? JSON.parse(process.env.SURVEY_RETURN_MUTATION) : null
    if (mutation?.file === file) {
      if (source.split(mutation.before).length !== 2) throw new Error('One exact bearing mutation anchor required')
      code = source.replace(mutation.before, mutation.after)
    }
    if (process.env.SURVEY_RETURN_LOADED) appendFileSync(process.env.SURVEY_RETURN_LOADED,
      JSON.stringify({ file, original: createHash('sha256').update(source).digest('hex'), loaded: createHash('sha256').update(code).digest('hex'), mutated: code !== source }) + '\n')
    return source === code ? undefined : { code, map: null }
  } }],
  cacheDir: resolve(root, '.cache/survey-agent-return'),
  test: { ...owning.test, globalSetup: [], include: ['apps/desktop/test/browser-presentation-resource.test.ts', 'apps/desktop/test/browser-presentation-selection.test.tsx', 'apps/desktop/test/browser-initial-document.test.ts'], passWithNoTests: false,
    maxWorkers: 1, fileParallelism: false }
})
