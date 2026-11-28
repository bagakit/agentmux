import { createRequire } from 'node:module'
import { join } from 'node:path'

// Each child keeps its own entrypoint because the installer invokes it using
// this signed application's executable and the child's actual module path.
const helpers = [
  'package-runtime-upgrade.mjs',
  'package-native-observation.mjs',
  'package-semantic-host.mjs',
  'package-cold-runtime-conversion.mjs'
]

export async function buildRuntimeRepair(root, outdir = join(root, 'apps/desktop/out/main')) {
  const { build } = createRequire(import.meta.resolve('vite'))('esbuild')
  const desktop = join(root, 'apps/desktop')
  await build({
    absWorkingDir: root,
    entryPoints: ['repair-installed-runtime.mjs', ...helpers].map(name => join(desktop, 'scripts', name)),
    outdir,
    outExtension: { '.js': '.mjs' },
    platform: 'node',
    format: 'esm',
    bundle: true,
    target: 'node24',
    define: { AGENTMUX_PACKAGED_INSTALLER: 'true' },
    alias: { '@agentmux/host/macos-service': join(root, 'apps/host/src/macos-service.ts') },
    external: ['@agentmux/core', 'koffi', 'fs-native-extensions', ...helpers.map(name => './' + name)]
  })
}
