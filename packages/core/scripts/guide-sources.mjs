import { readdir, readFile } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseDocument } from 'yaml'
import { AGENTMUX_CLI_PLAYBOOKS, moduleSkillCommand } from '../src/agentmux-cli-guide-commands.ts'

const guidesRoot = fileURLToPath(new URL('../guides/', import.meta.url))
export const documents = new Map(), modules = {}
async function discover(directory) {
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    const file = resolve(directory, entry.name)
    if (entry.isSymbolicLink()) throw new Error('Guide sources cannot be symlinks: ' + relative(guidesRoot, file))
    if (entry.isDirectory()) await discover(file)
    else if (entry.name.endsWith('.md') && entry.name !== 'README.md') {
      const id = relative(guidesRoot, file).split(sep).join('/').slice(0, -3)
      const source = await readFile(file, 'utf8')
      const frontmatter = /^---\n([\s\S]*?)\n---\n/u.exec(source)
      const parsed = frontmatter ? parseDocument(frontmatter[1], { uniqueKeys: true }) : null
      if (parsed?.errors.length) throw new Error('Invalid guide metadata: ' + id + ': ' + parsed.errors[0].message)
      const metadata = parsed?.toJS() ?? {}
      const marker = '<!-- amux:content -->\n'
      const contentStart = source.indexOf(marker)
      if (contentStart < 0 || source.indexOf(marker, contentStart + marker.length) >= 0) throw new Error('One content marker is required: ' + id)
      const body = source.slice(contentStart + marker.length).replace(/\n$/u, '')
      if (!body.trim()) throw new Error('Guide content is empty: ' + id)
      if (id.startsWith('modules/')) {
        const root = id.slice('modules/'.length)
        if (!/^[a-z][a-z0-9-]*$/u.test(root) || Object.keys(metadata).sort().join(',') !== 'roles,summary,when' ||
          ['summary', 'roles', 'when'].some(key => typeof metadata[key] !== 'string' || !metadata[key].trim())) throw new Error('Invalid module metadata: ' + id)
        modules[root] = { ...metadata, guide: id }
      } else if (Object.keys(metadata).length) throw new Error('Only module guides declare metadata: ' + id)
      documents.set(id, { file, body })
    }
  }
}
await discover(guidesRoot)
if (!documents.size || !Object.keys(modules).length) throw new Error('No system guides or modules were discovered')

// A ref is a read command, never an include. Resolve paths against the declaring
// file, before expansion and before any caller supplies runtime parameters.
const reads = new Map()
function bind(id, command) {
  const target = documents.get(id)
  if (!target || reads.has(target.file)) throw new Error('Missing or ambiguous local guide: ' + id)
  reads.set(target.file, command)
}
bind('index', 'amux --skill')
for (const [root, { guide }] of Object.entries(modules)) bind(guide, moduleSkillCommand(root))
const methods = new Set()
for (const { method, guide } of AGENTMUX_CLI_PLAYBOOKS) {
  if (!Object.hasOwn(modules, method.split('.')[0]) || methods.has(method)) throw new Error('Invalid playbook command: ' + method)
  methods.add(method)
  bind(guide, 'amux ' + method.replaceAll('.', ' '))
}

const reference = /\[[^\]\n]+\]\(([^\s)]+) "amux:ref( args)?( code)?"\)/gu
export function resolveGuideReferences(body, source, id) {
  return body.replace(reference, (_, href, args, code) => {
    const command = reads.get(resolve(dirname(source), href))
    if (!command || !/^(?:\.\.?\/)*(?:[a-z0-9-]+\/)*[a-z0-9-]+\.md$/u.test(href))
      throw new Error('Unknown local guide reference in ' + id + ': ' + href)
    const text = args ? command.slice('amux '.length) : command
    return code ? '`' + text + '`' : text
  })
}
for (const [id, document] of documents) document.body = resolveGuideReferences(document.body, document.file, id)

// Both compilers accept only the canonical double-quoted title. Catch other
// Markdown title delimiters too, without treating amux:// addresses as directives.
export function assertResolvedDirectives(text, id) {
  const match = /["'(]amux:([a-z-]+)/iu.exec(text)
  if (match) throw new Error('Unresolved amux:' + match[1] + ' in ' + id)
}
