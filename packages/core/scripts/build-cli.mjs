import { build } from 'esbuild'
import { join } from 'node:path'

// Publish at the existing path used by bin/amux and by the Desktop launcher.
// Keep Node's require available to CommonJS dependencies inside the ESM entry.
export async function buildCli(coreRoot, outputDirectory) {
  await build({
    absWorkingDir: coreRoot,
    entryPoints: ['src/agentmux.ts'],
    outfile: join(outputDirectory, 'agentmux.js'),
    platform: 'node', target: 'node24', format: 'esm', bundle: true,
    sourcemap: 'linked', sourcesContent: false,
    banner: { js: "import { createRequire as nodeRequire } from 'node:module'; const require = nodeRequire(import.meta.url)" }
  })
}
