import base from './vitest.mote-context.config.mts'
import { resolve } from 'node:path'

const mutation = process.env.AGENTMUX_TERMINAL_FILE_SCOPE_MUTATION
if (mutation && mutation !== 'lookup-on-every-publication') throw new Error('Unknown terminal file scope mutation')
const owner = resolve(import.meta.dirname, '../src/renderer/src/lib/session-project-file-context.ts')

export default {
  ...base,
  plugins: [...(base.plugins ?? []), {
    name: 'terminal-file-association-mutation',
    enforce: 'pre' as const,
    transform(code: string, id: string) {
      if (!mutation || id.split('?')[0] !== owner) return
      const before = 'if (goalAssociation?.resources === graph.resources'
      if (code.split(before).length !== 2) throw new Error('Expected one original Goal association lookup boundary')
      return { code: code.replace(before, 'if (false && goalAssociation?.resources === graph.resources'), map: null }
    }
  }],
  test: {
    ...base.test,
    include: [
      'apps/desktop/test/terminal-link-mount.test.tsx',
      'apps/desktop/test/session-pane-project-file-links.test.tsx'
    ]
  }
}
