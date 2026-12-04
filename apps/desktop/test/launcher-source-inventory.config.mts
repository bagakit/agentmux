import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import base from './vitest.mote-context.config.mts'

const root = resolve(import.meta.dirname, '../../..')
const mutation = process.env.AGENTMUX_LAUNCHER_INVENTORY_MUTATION
const owners = {
  'invert-platform': ['components/NewTabSurface.tsx', 'launcherSubmitShortcut(event, isMacPlatform())', 'launcherSubmitShortcut(event, !isMacPlatform())'],
  'equivalent-submit': ['components/NewTabSurface.tsx', 'if (!launcherSubmitShortcut(event, isMacPlatform())) return', 'const submit = launcherSubmitShortcut(event, isMacPlatform()); if (!submit) return'],
  'skip-roster': ['hooks/useSourceLauncher.ts', 'return read(undefined, controller.signal, true)', 'return read(undefined, controller.signal)'],
  'wrong-project': ['lib/source-files-discovery.ts', 'if (mount === undefined) return api.files.readDirectory', 'if (true) return api.files.readDirectory'],
  'ignore-version': ['components/NewTabSurface.tsx', 'executorRevision: selected.configRevision, agentTarget:', 'agentTarget:'],
  'foreign-launch': ['lib/source-launcher-request.ts', 'saved.request.operationId === region.creationOperationId &&', ''],
  'skip-check': ['hooks/useSourceLauncher.ts', 'read(declaration.executorId, controller.signal, true)', 'read(declaration.executorId, controller.signal)'],
  'allow-missing': ['hooks/useSourceLauncher.ts', "selected.availability !== 'missing' && ", ''],
  'hide-command': ['components/SourceLauncherRequest.tsx', "cause?.code === 'AGENT_NOT_FOUND'", 'false'],
  'trap-other-agent': ['lib/space-mount-launch.ts', 'return object(previous) && previous.request === input.request ? slotKey : key', 'return slotKey']
} as const
const replacement = mutation && Object.hasOwn(owners, mutation) ? owners[mutation as keyof typeof owners] : undefined
const owner = 'apps/desktop/src/renderer/src/' + (replacement?.[0] ?? 'components/NewTabSurface.tsx')
if (mutation && !replacement && !['unknown-as-empty', 'expose-local-tools'].includes(mutation)) throw Error('Unknown Launcher inventory mutation')
export default { ...base, cacheDir: resolve(root, '.tmp/launcher-source-inventory'),
  plugins: [...base.plugins ?? [], { name: 'launcher-original-inventory-proof', enforce: 'pre' as const,
    transform(source: string, id: string) {
      if (relative(root, id.split('?')[0]!) !== owner) return
      let code = source
      if (replacement) {
        const [, from, to] = replacement
        if (source.split(from).length !== 2) throw Error('Missing or ambiguous launcher mutation')
        code = source.replace(from, to)
      } else if (mutation === 'expose-local-tools') {
        const original = 'projectTools={projectTools}'
        if (source.split(original).length !== 2) throw Error('Launcher tools must resolve once')
        code = source.replace(original, 'projectTools={{ warmTerminal: true, browser: true, note: true, mote: true }}')
      } else if (mutation) {
        const from = 'sourceMode ? sourceLauncher.inventoryState !== \'ready\' :'
        if (!source.includes(from)) throw Error('Original inventory mutation anchor missing')
        code = source.replace(from, 'sourceMode ? false :')
      }
      if (process.env.AGENTMUX_LAUNCHER_INVENTORY_LOADED) appendFileSync(process.env.AGENTMUX_LAUNCHER_INVENTORY_LOADED,
        JSON.stringify({ file: owner, mutation: mutation ?? null, original: createHash('sha256').update(source).digest('hex'), loaded: createHash('sha256').update(code).digest('hex') }) + '\n')
      return { code, map: null }
    }
  }],
  test: { ...base.test, include: ['apps/desktop/test/launcher-source-ui.test.tsx'], passWithNoTests: false, testTimeout: 20000, hookTimeout: 20000 }
}
