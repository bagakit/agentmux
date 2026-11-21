import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { expect, it } from 'vitest'
import candidate from './vitest.mote-context.config.mts'

type Edge = { path: string; kind: string; external?: boolean }
type Resolver = {
  onResolve(options: { filter: RegExp }, callback: (args: { path: string }) => { path: string; external?: true } | undefined): void
  onLoad(options: { filter: RegExp }, callback: (args: { path: string }) => { contents: string; loader: 'tsx'; resolveDir: string } | undefined): void
}
type Esbuild = { build(options: object): Promise<{ metafile: { inputs: Record<string, { imports: Edge[] }> } }> }

const root = resolve(import.meta.dirname, '../../..')
const esbuild: Esbuild = createRequire(createRequire(resolve(root, 'apps/desktop/package.json')).resolve('vite/package.json'))('esbuild')
const entry = 'apps/desktop/src/renderer/src/main.tsx'
const uiModule = /^apps\/desktop\/src\/renderer\/src\/(components|features)\//
// Only on-demand surfaces use these. A static path from the entry makes every launch parse and evaluate them.
const onDemand = /^(three|react-dom\/server|@xyflow\/react)([./]|$)/
const loads = (edge: Edge) => edge.kind === 'import-statement' || edge.kind === 'require-call'
const aliases = candidate.resolve!.alias as { find: string | RegExp; replacement: string }[]
const inverses = {
  documentation: [/documentation\/DocumentationOverlay\.tsx$/, "import('./DocumentationContent')", './DocumentationContent', 'DocumentationContent'],
  cluster: [/settings\/modules\/network-node\.tsx$/, "import('../ClusterNodeSettingsPane')", '../ClusterNodeSettingsPane', 'ClusterNodeSettingsPane']
} as const
const inverseName = process.env.AGENTMUX_STARTUP_GRAPH_INVERSE

it('keeps on-demand libraries out of the static Renderer startup graph', async () => {
  const { metafile: { inputs } } = await esbuild.build({ absWorkingDir: root, entryPoints: [entry], bundle: true, write: false, metafile: true,
    outdir: 'apps/desktop/out/startup-graph', platform: 'browser', format: 'esm', logLevel: 'silent',
    plugins: [{ name: 'first-party-graph', setup(build: Resolver) {
      if (inverseName === 'eager-file-side-import') {
        build.onLoad({ filter: /components\/WorkbenchRegionOwners\.tsx$/ }, ({ path }) => ({
          contents: `import './FileSurfaceView'\n${readFileSync(path, 'utf8')}`, loader: 'tsx', resolveDir: dirname(path)
        }))
      } else if (inverseName) {
        assert(Object.hasOwn(inverses, inverseName), 'Known startup graph inverse')
        const [filter, deferred, path, component] = inverses[inverseName as keyof typeof inverses]
        build.onLoad({ filter }, ({ path: sourcePath }) => {
          const original = readFileSync(sourcePath, 'utf8')
          assert.equal(original.split(deferred).length, 2, 'Unique original deferred boundary')
          return { contents: `import { ${component} as eager } from '${path}'\n${original.replace(deferred, `Promise.resolve({ ${component}: eager })`)}`,
            loader: 'tsx', resolveDir: dirname(sourcePath) }
        })
      }
      build.onResolve({ filter: /.*/ }, ({ path }) => /[?]|\.(css|md|png|svg|avif|webp|jpe?g|gif|woff2?|ttf|wasm)$/.test(path)
        || /^[^./]/.test(path) && !path.startsWith('@agentmux/') ? { path, external: true } : undefined)
      build.onResolve({ filter: /^@agentmux\// }, ({ path }) => {
        for (const alias of aliases) if (typeof alias.find === 'string' ? alias.find === path : alias.find.test(path)) {
          return { path: path.replace(alias.find, alias.replacement) }
        }
      })
    } }] })
  const startup = new Map<string, string | null>([[entry, null]])
  for (const path of startup.keys()) {
    for (const edge of inputs[path]!.imports) {
      if (!edge.external && loads(edge) && !startup.has(edge.path)) startup.set(edge.path, path)
    }
  }
  const imports = (paths: Iterable<string>, kept: (edge: Edge) => boolean) => [...paths].flatMap(path =>
    inputs[path]!.imports.filter(edge => edge.external && onDemand.test(edge.path) && kept(edge)).map(edge => `${path} -> ${edge.path}`))
  expect([...startup.keys()].filter(path => /renderer\/src\/(App|store)\.tsx?$/.test(path)).sort()).toEqual(['apps/desktop/src/renderer/src/App.tsx', 'apps/desktop/src/renderer/src/store.ts'])
  expect(new Set(imports(Object.keys(inputs), () => true).map(line => line.split(' -> ')[1]!.split(/[./]/)[0]))).toEqual(new Set(['three', 'react-dom', '@xyflow']))
  expect(imports(startup.keys(), loads)).toEqual([])
  const map = ['apps/desktop/src/renderer/src/components/AgentCollaborationMap.tsx',
    'apps/desktop/src/renderer/src/components/AgentCollaborationGraph.tsx']
  expect(map.every(path => path in inputs)).toBe(true)
  expect(map.filter(path => startup.has(path))).toEqual([])
  const surfaces = ['GlobalFocusSurface', 'GlobalRecallSurface', 'GlobalSurveySurface', 'GlobalBoardSurface']
    .map(module => `apps/desktop/src/renderer/src/components/${module}.tsx`)
  expect(surfaces.filter(path => path in inputs)).toEqual(surfaces)
  expect(surfaces.filter(path => startup.has(path))).toEqual([])
  const coldBodies = ['BrowserPane', 'documentation/DocumentationContent', 'documentation/AmuxProtocolReference']
    .map(module => `apps/desktop/src/renderer/src/components/${module}.tsx`)
  expect(coldBodies.filter(path => path in inputs)).toEqual(coldBodies)
  expect(coldBodies.filter(path => startup.has(path))).toEqual([])
  const mesh = 'apps/desktop/src/renderer/src/components/settings/MeshSettingsPane.tsx'
  expect(mesh in inputs).toBe(true)
  expect(startup.has(mesh)).toBe(false)
  const cluster = ['ClusterNodeSettingsPane', 'DevicesSettingsPane', 'quick/ClusterQuickSettingsPane']
    .map(module => `apps/desktop/src/renderer/src/components/settings/${module}.tsx`)
  expect(cluster.every(path => path in inputs)).toBe(true)
  expect(cluster.filter(path => startup.has(path))).toEqual([])
  const gallery = ['apps/desktop/src/renderer/src/components/WorkflowComponentGallery.tsx',
    'apps/desktop/src/renderer/src/components/ObservationSurfaceGallery.tsx']
  expect(gallery.every(path => path in inputs)).toBe(true)
  expect(gallery.filter(path => startup.has(path))).toEqual([])
  expect(Object.keys(inputs).filter(path => path.startsWith('test/'))).toEqual([])

  const dynamicUi = Object.entries(inputs).flatMap(([requester, file]) => file.imports
    .filter(edge => !edge.external && edge.kind === 'dynamic-import' && uiModule.test(edge.path))
    .map(edge => ({ requester, target: edge.path })))
  expect(dynamicUi.length).toBeGreaterThan(0)
  const overlaps = dynamicUi.filter(({ target }) => startup.has(target)).map(({ requester, target }) => {
    const eagerPath = [target]
    for (let parent = startup.get(target); parent; parent = startup.get(parent)) eagerPath.push(parent)
    return { dynamicImport: `${requester} -> ${target}`, eagerPath: eagerPath.reverse() }
  })
  expect(overlaps, 'Dynamic UI modules reachable on a static startup path').toEqual([])
}, 120_000)
