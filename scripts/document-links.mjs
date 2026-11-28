// Read the rendered document. Examples, comments and unused definitions are not links.
import { posix } from 'node:path'
import GithubSlugger from 'github-slugger'
import { marked } from 'marked'
import { parseFragment } from 'parse5'

export const isMarkdown = path => /\.md$/iu.test(path)

function text(node) {
  return node.value ?? node.childNodes?.map(text).join('') ?? ''
}

export function readDocument(source) {
  const anchors = new Set(), code = new Set(), links = [], images = []
  const slugger = new GithubSlugger()
  function visit(node) {
    const tag = node.tagName
    if (tag === 'pre' || tag === 'script' || tag === 'style') return
    if (tag === 'code') code.add(text(node))
    if (/^h[1-6]$/.test(tag)) anchors.add(slugger.slug(text(node)))
    for (const { name, value } of node.attrs ?? []) {
      if (name === 'id' || (tag === 'a' && name === 'name')) anchors.add(value)
      if (tag === 'a' && name === 'href') links.push(value)
      if (tag === 'img' && name === 'src') images.push(value)
      if ((tag === 'img' || tag === 'source') && name === 'srcset') {
        // Commas can occur within URLs, e.g. data URLs.
        for (const [, bare, url] of value.matchAll(/(\S+,)(?=\s|$)|(\S+)(?:\s+[^,]*)?(?:,|$)/gu)) images.push(url ?? bare.slice(0, -1))
      }
    }
    for (const child of node.childNodes ?? []) visit(child)
  }
  visit(parseFragment(marked.parse(source, { async: false })))
  return { anchors, code, links, images }
}

function localTarget(file, href) {
  const url = href.trim()
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(url)) return
  const [location, fragment] = url.split(/#(.*)/su)
  const path = decodeURIComponent(location.split('?')[0])
  const target = path ? posix.join(posix.dirname(file), path).replace(/\/$/u, '') : file
  if (!url || path.startsWith('/') || target === '..' || target.startsWith('../')) throw new Error('invalid repository-relative path')
  return { target, anchor: decodeURIComponent(fragment ?? '') }
}

export function checkDocuments(files, read, generated = () => false) {
  const pages = new Map(), directories = new Set()
  for (const path of files) {
    if (isMarkdown(path)) pages.set(path, readDocument(read(path)))
    for (let dir = posix.dirname(path); !directories.has(dir); dir = posix.dirname(dir)) directories.add(dir)
  }
  const errors = []
  let references = 0, fragments = 0
  for (const [path, page] of pages) {
    page.destinations = new Set()
    for (const entries of [page.links, page.images]) for (const href of entries) {
      try {
        const local = localTarget(path, href)
        if (!local) continue
        const { target, anchor } = local
        references++
        const image = entries === page.images
        if (image && (directories.has(target) || pages.has(target))) throw new Error('expected an image file')
        if (!files.has(target) && !directories.has(target) && (image || !generated(path, target))) throw new Error('missing file')
        if (anchor && pages.has(target)) {
          fragments++
          if (!pages.get(target).anchors.has(anchor)) throw new Error('missing heading or anchor')
        }
        // Directories are browsable, but README indexes must link to real files.
        if (!image && files.has(target)) page.destinations.add(target)
      } catch (error) {
        errors.push(path + ': ' + href + ' (' + error.message + ')')
      }
    }
  }
  return { pages, references, fragments, errors }
}
