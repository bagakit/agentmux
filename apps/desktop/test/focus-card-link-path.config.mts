import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const root = resolve(import.meta.dirname, '../../..')
const owner = resolve(root, 'apps/desktop/src/renderer/src/lib/focus-card-link-path.ts')
const mutation = process.env.AGENTMUX_FOCUS_CREATION_ROUTING_MUTATION
if (mutation && mutation !== 'scan-every-obstacle') throw new Error('Unknown Focus routing mutation')

export default defineConfig({
  root,
  plugins: [{
    name: 'focus-creation-routing-mutation',
    enforce: 'pre',
    transform(code, id) {
      if (!mutation || id.split('?')[0] !== owner) return
      const before = 'textObstacles.filter(canOverlap), nearbySurfaces = surfaces.filter(canOverlap)'
      if (code.split(before).length !== 2) throw new Error('Expected one exact Focus routing mutation site')
      return { code: code.replace(before, 'textObstacles, nearbySurfaces = surfaces'), map: null }
    }
  }],
  test: { include: ['apps/desktop/test/focus-card-link-path.test.ts'], passWithNoTests: false }
})
