import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'
import { aliases } from '../scripts/fixtures/settings-resource-library/environment.mjs'
const root = resolve(import.meta.dirname, '..')
const owner = resolve(root, 'src/renderer/src/lib/use-conversation-keyframes.ts')
export default defineConfig({ root, esbuild: { jsx: 'automatic' }, resolve: { alias: aliases, conditions: ['browser', 'import', 'default'] },
  plugins: [{ name: 'keyframe-visibility-inverse', enforce: 'pre', transform(source, id) {
    if (process.env.AGENTMUX_KEYFRAMES_VISIBILITY_MUTATION !== '1' || id.split('?')[0] !== owner) return
    const trigger = '}, [scope, versions])'
    const unchanged = 'return next ? { scope, frames: next } : previous'
    const empty = 'if (!previous.frames.size) return previous'
    if ([trigger, unchanged, empty].some(value => source.split(value).length !== 2)) throw Error('Expected one cache lifecycle owner')
    return source.replace(trigger, '}, [scope, versions, active])')
      .replace(empty, 'if (!previous.frames.size) return { scope, frames: new Map() }')
      .replace(unchanged, 'return { scope, frames: next ?? new Map(previous.frames) }')
  } }],
  ssr: { noExternal: ['@agentmux/client-ui'] }, test: { environment: 'happy-dom', include: ['test/conversation-keyframes.test.tsx'] } })
