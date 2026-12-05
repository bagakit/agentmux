import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

function manifest(path: string) {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as {
    dependencies: Record<string, string>
    devDependencies: Record<string, string>
  }
}

describe('Desktop frontend dependencies', () => {
  const desktop = manifest('../package.json')
  const workspace = manifest('../../../package.json')

  it('ships the renderer runtime dependencies with Desktop', () => {
    for (const name of ['react', 'zustand', 'lucide-react', 'monaco-editor']) {
      expect(desktop.dependencies[name], name).toBeTruthy()
    }
  })

  it('declares the desktop build and test tools in the owning workspaces', () => {
    for (const name of ['electron', 'typescript', 'vite', 'happy-dom']) {
      expect(desktop.devDependencies[name], name).toBeTruthy()
    }
    expect(workspace.devDependencies.vitest).toBeTruthy()
  })
})
