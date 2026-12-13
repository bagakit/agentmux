import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(import.meta.url)
const project = mkdtempSync(join(tmpdir(), 'timeline-consumer-'))
const env = { ...process.env, NODE_PATH: '', npm_config_offline: 'true', npm_config_cache: join(project, 'cache') }

function npm(cwd, ...args) {
  const windows = process.platform === 'win32'
  return execFileSync(windows ? 'cmd.exe' : 'npm', windows ? ['/d', '/c', 'npm', ...args] : args,
    { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
}

function node(...args) {
  execFileSync(process.execPath, args, { cwd: project, env, stdio: 'inherit' })
}

function checkTypes(module, resolution) {
  node(require.resolve('typescript/bin/tsc'), '--module', module, '--moduleResolution', resolution)
}

try {
  const [pack] = JSON.parse(npm(root, 'pack', '--json', '--pack-destination', project))
  const files = [
    'package.json', 'README.md', 'styles.css', 'styles.css.d.ts',
    ...['LICENSE', 'CHANGELOG.md'].filter(file => existsSync(join(root, file))),
    ...['index', 'intervals', 'markers', 'react'].flatMap(name => [`dist/${name}.js`, `dist/${name}.d.ts`])
  ]
  assert.deepEqual(pack.files.map(file => file.path).sort(), files.sort(), 'Unexpected npm archive contents')

  writeFileSync(join(project, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  npm(project, 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-save', `./${pack.filename}`)
  writeFileSync(join(project, 'tsconfig.json'), JSON.stringify({ compilerOptions: {
    target: 'ES2022', types: [], strict: true, noEmit: true, jsx: 'react-jsx', noUncheckedSideEffectImports: true
  } }))

  // The core must work before any React runtime or types are made available.
  const consumer = createRequire(join(project, 'package.json'))
  assert.throws(() => consumer.resolve('react'), { code: 'MODULE_NOT_FOUND' })
  const stylesEntry = '@agentmux/timeline/styles.css'
  assert.equal(consumer.resolve(stylesEntry),
    realpathSync(join(project, 'node_modules/@agentmux/timeline/styles.css')))
  const core = `
    import { createTimelineIntervalIndex, timePosition } from '@agentmux/timeline'
    const clip = { from: 10, to: 20 }
    const view = { start: 0, end: 100 }
    const index = createTimelineIntervalIndex([clip], c => c.from, c => c.to)
    if (index.query(view)[0] !== clip || timePosition(clip.to, view) !== 20) throw Error('Invalid projection')
  `
  node('--input-type=module', '--eval', core)
  writeFileSync(join(project, 'core.ts'), core)
  checkTypes('NodeNext', 'NodeNext')

  // Link only the consumer peers. Resolve their real locations in npm and pnpm installs.
  mkdirSync(join(project, 'node_modules', '@types'), { recursive: true })
  for (const name of ['react', 'react-dom', '@types/react']) {
    const source = dirname(require.resolve(`${name}/package.json`))
    symlinkSync(source, join(project, 'node_modules', name), 'junction')
  }
  writeFileSync(join(project, 'view.tsx'), `
    import { createRef } from 'react'
    import { TimelineGrid, TimelineRuler, type TimelineTick } from '@agentmux/timeline/react'
    import ${JSON.stringify(stylesEntry)}
    const ticks: TimelineTick[] = [{ instant: 10, tier: 'major' }]
    const props = { window: { start: 0, end: 100 }, ticks }
    const label = (tick: TimelineTick) => String(tick.instant)
    export const view = <><TimelineGrid {...props} /><TimelineRuler {...props}
      viewport={createRef<HTMLDivElement>()} label={label} describe={label} readTime={String} /></>
  `)
  checkTypes('NodeNext', 'NodeNext')
  checkTypes('ESNext', 'Bundler')
  copyFileSync(join(root, 'test/consumer.mjs'), join(project, 'consumer.mjs'))
  node('--test', 'consumer.mjs')
  console.log(`Verified ${pack.id} (${pack.size} bytes packed, ${pack.unpackedSize} bytes unpacked)`)
} finally {
  rmSync(project, { recursive: true, force: true, maxRetries: 3 })
}
