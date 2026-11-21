import assert from 'node:assert/strict'
import { defineConfig } from 'vitest/config'
import owning from './selection-field.config.mts'

const mutation = process.env.AGENTMUX_WIDGET_READER_MUTATION
if (mutation) assert.equal(mutation, 'measure-on-selection')
export default defineConfig({
  ...owning,
  plugins: [...owning.plugins ?? [], ...(mutation ? [{
    name: 'workbench-reader-geometry-regression', enforce: 'pre' as const,
    transform(source: string, id: string) {
      if (!id.split('?')[0]!.endsWith('/AgentInformationReader.tsx')) return
      const current = 'const changed = () => setReadingProtected(readingAwayFromTop.current || hasReadingContentProtection())'
      assert.equal(source.split(current).length, 2, 'Loaded production reader has one selection handler')
      return source.replace(current, 'const changed = () => setReadingProtected(sampleReadingOffset() || hasReadingContentProtection())')
    }
  }] : [])],
  test: { ...owning.test, testNamePattern: /^(?:detach retains|return retains|routes |keeps actual|keeps native|blocks new|keeps the pinned|places the original|moves only|moves the retained|moves the actual)/, include: ['test/workbench-widget-document.test.tsx', 'test/workbench-reader-visibility.test.tsx', 'test/workbench-history-document.test.tsx', 'test/workbench-landmarks-document.test.tsx', 'test/terminal-webgl-visibility.test.tsx', 'test/workbench-monaco-document.test.tsx'], passWithNoTests: false }
})
