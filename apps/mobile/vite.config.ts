import { createRequire } from 'node:module'
import { defineConfig, type Rollup } from 'vite'
import react from '@vitejs/plugin-react'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

function startupChunks(standalone: boolean): Rollup.OutputOptions {
  const names = new Map<string, string>()
  return {
    onlyExplicitManualChunks: true,
    manualChunks(id: string, { getModuleInfo }: Parameters<Rollup.GetManualChunk>[1]) {
      if (names.size) return names.get(id)
      // Use only static dependencies. A deferred workface keeps its own load boundary.
      const dependencies = (...entries: string[]) => {
        const ids = new Set(entries.map(name => resolve(import.meta.dirname, 'src', name)))
        for (const file of ids) for (const dep of getModuleInfo(file)?.importedIds ?? []) ids.add(dep)
        return ids
      }
      const gateway = dependencies('standalone.tsx')
      const desktop = dependencies('connection/desktop-device.tsx')
      const client = dependencies(standalone ? 'mobile-client.tsx' : 'main.tsx')
      const shell = dependencies('MobileApp.tsx')
      const reading = dependencies('topics/MobileTopicsSurface.tsx')
      const editing = dependencies('navigation/MobileSpatialNavigation.tsx', 'navigation/MobileMoteProfile.tsx', 'goals/MobileGoalsSurface.tsx')
      // Keep both entry scripts and the small standalone gateway outside the shared client.
      const main = resolve(import.meta.dirname, 'src/main.tsx')
      for (const file of client) if (!gateway.has(file) && file !== main) names.set(file, desktop.has(file) ? 'device-base' : 'mobile-client')
      for (const file of shell) if (!gateway.has(file) && !client.has(file)) names.set(file, 'MobileApp')
      for (const file of dependencies('conversation/conversation-content.tsx')) {
        if (gateway.has(file) || client.has(file) || shell.has(file)) continue
        names.set(file, reading.has(file) ? 'mobile-reading' : editing.has(file) ? 'mobile-editing' : 'conversation-content')
      }
      // Keep the optional controls together without pulling them into the Reader.
      for (const file of dependencies('conversation/conversation-workspace.ts')) {
        if (gateway.has(file) || names.has(file)) continue
        names.set(file, reading.has(file) ? 'workspace-reading' : editing.has(file) ? 'workspace-editing' : 'conversation-workspace')
      }
      // A paired gateway can open its encrypted transport while the SDK is still in flight.
      // The unpaired page must not download the transport or the rest of the client.
      if (standalone) {
        for (const file of dependencies('connection/returning-relay.ts')) {
          if (!gateway.has(file)) names.set(file, 'relay-opening')
        }
      }
      return names.get(id)
    }
  }
}

// The browser variant uses document. Note workers must use the package's pure decoder.
const noteParsingAliases = {
  'decode-named-character-reference': createRequire(import.meta.url).resolve('decode-named-character-reference')
}

export default defineConfig(({ command, mode }) => ({
  base: './',
  plugins: [react(), {
    name: 'standalone-mobile-entry',
    transformIndexHtml: { order: 'pre', handler: html =>
      mode === 'standalone' ? html.replace('/src/main.tsx', '/src/standalone.tsx') : html }
  }, {
    // The independent entry checks the device while React downloads. The Host/LAN
    // entry always needs the shell, retaining its dynamic import and recovery UI.
    name: 'mobile-early-start',
    apply: 'build',
    transformIndexHtml(_html, { bundle, filename }) {
      if (filename.endsWith('/device.html')) return
      if (mode === 'standalone') {
        const start = Object.values(bundle ?? {}).find(file => file.type === 'chunk' && file.name === 'standalone-start')
        if (start) return [{ tag: 'script', attrs: { type: 'module', crossorigin: true, async: true, src: './' + start.fileName }, injectTo: 'head-prepend' as const }]
        return
      }
      const shell = Object.values(bundle ?? {}).find(file => file.type === 'chunk' && file.name === 'MobileApp')
      if (shell) return [{ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href: './' + shell.fileName }, injectTo: 'head' as const }]
    }
  }, {
    name: 'mobile-product-csp',
    transformIndexHtml: (_html, context) => command === 'build' && !context.filename.endsWith('/device.html') ? [{ tag: 'meta', attrs: {
      'http-equiv': 'Content-Security-Policy',
      content: "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self'; connect-src 'self' https: wss:; object-src 'none'; base-uri 'self'; frame-src 'none'"
    }, injectTo: 'head-prepend' as const }] : []
  }, {
    name: 'mobile-immutable-release',
    apply: 'build',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
        const describe = (path: string, source: Uint8Array | string) =>
          ({ path, bytes: Buffer.byteLength(source), digest: 'sha256:' + sha(source) })
        const index = bundle['index.html']
        if (index?.type !== 'asset') this.error('The Mobile build did not emit index.html.')
        const html = Buffer.from(index.source).toString('utf8')
        if (!html.includes('</head>')) this.error('The Mobile Web document is missing its head.')
        const buildMeta = (id: string) => `<meta name="agentmux-mobile-build" content="${id}">`
        const modeMeta = mode === 'standalone' ? '<meta name="agentmux-mobile-mode" content="standalone">\n  ' : ''
        const placeholder = buildMeta('')
        index.source = html.replace('</head>', `  ${modeMeta}${placeholder}\n  </head>`)
        // The Web Host excludes the desktop-only document. Leave the build ID
        // empty during hashing so the rest of the emitted markup also counts.
        const output = Object.values(bundle).filter(file => file.fileName !== 'device.html')
          .map(file => describe(file.fileName, file.type === 'chunk' ? file.code : file.source))
          .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
        const buildId = sha(JSON.stringify(output))
        index.source = index.source.replace(placeholder, buildMeta(buildId))
        const files = output.map(file => file.path === index.fileName ? describe(index.fileName, index.source) : file)
        const manifest = { schema: 'agentmux.mobile-web-release.v1', buildId, files }
        this.emitFile({ type: 'asset', fileName: 'mobile-release.json',
          source: JSON.stringify({ ...manifest, digest: 'sha256:' + sha(JSON.stringify(manifest)) }) + '\n' })
      }
    }
  }],
  resolve: { alias: noteParsingAliases, conditions: ['browser', 'module', 'import'], dedupe: ['react', 'react-dom'] },
  worker: { format: 'es' },
  server: { host: '127.0.0.1', port: 4321, strictPort: true },
  preview: { host: '127.0.0.1', port: 4321, strictPort: true },
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true,
    rollupOptions: {
      output: startupChunks(mode === 'standalone'),
      input: mode === 'standalone'
        ? { index: resolve(import.meta.dirname, 'index.html'), 'standalone-start': resolve(import.meta.dirname, 'src/standalone-start.ts') }
        : { index: resolve(import.meta.dirname, 'index.html'), device: resolve(import.meta.dirname, 'device.html') }
    },
    assetsInlineLimit: filePath => filePath.endsWith('/agentmux-offline.js') || /\.(woff2?|ttf|otf|png)$/iu.test(filePath) ? false : undefined }
}))
