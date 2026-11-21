import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentMarkdown } from '@agentmux/client-ui/components/AgentMarkdown'
import { splitPastedImageReferences } from '@agentmux/client-ui/pasted-image-reference'
import type { PastedImage } from '@agentmux/client-ui/pasted-images'

// T-004: a pasted image cited in the conversation renders as a thumbnail, not the dead text link the user
// reported. Load-bearing constraints:
//   - the @path token in the message text is NEVER rewritten (the Agent reads the image from it);
//   - the judgement is the narrow "is this OUR pasted image" shape, not resolveWorkspaceRelativePath;
//   - non-pasted references (workspace files, ordinary paths) are untouched;
//   - a read failure falls back to the plain-text reference, never a broken <img> frame.

const DATA_URL = 'data:image/png;base64,aGVsbG8='
const IMAGE: PastedImage = { dataUrl: DATA_URL }
const TOKEN = ("@" + _hygiene_fixturePath("Users/dev/.agentmux/pasted/paste-1.png"))

describe('splitPastedImageReferences — the narrow app-owned judgement', () => {
  it('splits a pasted token out of surrounding prose, keeping the verbatim token text', () => {
    expect(splitPastedImageReferences(`here ${TOKEN} thanks`)).toEqual([
      { kind: 'text', text: 'here ' },
      { kind: 'image', text: TOKEN, path: _hygiene_fixturePath("Users/dev/.agentmux/pasted/paste-1.png") },
      { kind: 'text', text: ' thanks' }
    ])
  })

  it('recognises every write-side extension and no other', () => {
    for (const ext of ['png', 'jpg', 'jpeg', 'gif', 'webp']) {
      const [seg] = splitPastedImageReferences((_hygiene_fixturePath("Users/d/.agentmux/pasted/x.") + (ext) + ""))
      expect(seg).toMatchObject({ kind: 'image' })
    }
    // A non-image extension in the same directory is left as plain text — pin the whole result, since
    // `every(kind==='text')` is vacuously true on an empty split.
    expect(splitPastedImageReferences(_hygiene_fixturePath("Users/d/.agentmux/pasted/notes.txt"))).toEqual([
      { kind: 'text', text: _hygiene_fixturePath("Users/d/.agentmux/pasted/notes.txt") }
    ])
  })

  it('does not claim a path outside the pasted directory', () => {
    // A workspace path and an unrelated absolute path both stay whole text — this is the "one rejects,
    // the other picks up" contract: the pasted judgement must not swallow ordinary references.
    expect(splitPastedImageReferences(("@" + _hygiene_fixturePath("Users/dev/proj/src/foo.png")))).toEqual([
      { kind: 'text', text: ("@" + _hygiene_fixturePath("Users/dev/proj/src/foo.png")) }
    ])
    expect(splitPastedImageReferences('nothing here')).toEqual([{ kind: 'text', text: 'nothing here' }])
  })

  it('starts the path at the leftmost slash, not at an @ inside it', () => {
    // `@` is an ordinary character INSIDE a path; it is a sigil only directly before the start. Walking
    // left merely as far as `@` would cut the path short here and emit a `path` that reads nothing.
    expect(splitPastedImageReferences(_hygiene_fixturePath("srv/a@b/.agentmux/pasted/x.png"))).toEqual([
      { kind: 'image', text: _hygiene_fixturePath("srv/a@b/.agentmux/pasted/x.png"), path: _hygiene_fixturePath("srv/a@b/.agentmux/pasted/x.png") }
    ])
  })

  it('needs a slash before the anchor — a relative-looking token is plain text', () => {
    // The shape is an ABSOLUTE path. In `x/.agentmux/…` the only slash is the anchor's own, so there is
    // no path start and nothing is claimed. Deleting that guard does not merely mis-split: the scan
    // stops advancing and hangs, so this case is also the loop's termination proof.
    expect(splitPastedImageReferences('x/.agentmux/pasted/a.png')).toEqual([
      { kind: 'text', text: 'x/.agentmux/pasted/a.png' }
    ])
  })

  it('stops at whitespace — an earlier word with a slash is not dragged into the path', () => {
    // The path start is the leftmost slash, but only within the current WORD: whitespace cannot appear
    // inside a path. Without that left wall the scan reaches back into the preceding plain path and emits a `path`
    // containing a space, which reads nothing and eats the prose in between.
    expect(splitPastedImageReferences((("see " + _hygiene_fixturePath("etc") + " and ") + _hygiene_fixturePath("Users/d/.agentmux/pasted/a.png")))).toEqual([
      { kind: 'text', text: ("see " + _hygiene_fixturePath("etc") + " and ") },
      { kind: 'image', text: _hygiene_fixturePath("Users/d/.agentmux/pasted/a.png"), path: _hygiene_fixturePath("Users/d/.agentmux/pasted/a.png") }
    ])
  })

  it('stays linear on a slash-dense run with no token (render thread must not freeze)', () => {
    // Agent output is untrusted and this runs synchronously on the render thread. The obvious pattern
    // (`/[^\s]*?/\.agentmux/pasted/…`) is O(N²) here: the lazy quantifier restarts at every `/` and
    // rescans to failure. Measured on that pattern: 64k→549ms, 256k→8.9s of frozen UI. The scan is
    // anchored on the literal instead, so this is bounded by the number of real occurrences — zero.
    const hostile = _hygiene_fixturePath("a").repeat(128_000) // 256k chars, slash-dense, not one valid token
    const started = performance.now()
    expect(splitPastedImageReferences(hostile)).toEqual([{ kind: 'text', text: hostile }])
    expect(performance.now() - started).toBeLessThan(1000)
  })
})

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

async function render(content: string, readPastedImage: (path: string) => Promise<PastedImage | null>) {
  await act(async () => {
    root.render(createElement(AgentMarkdown, { content, readPastedImage, openWorkspaceFile: vi.fn(), workspaceRoot: _hygiene_fixturePath("Users/dev/proj") }))
  })
  // Let the load effect's promise resolve and re-render.
  await act(async () => { await Promise.resolve() })
}

describe('AgentMarkdown — pasted image thumbnail', () => {
  it('renders a thumbnail <img> with the returned data URI once bytes load', async () => {
    const readPastedImage = vi.fn(async () => IMAGE)
    await render(TOKEN, readPastedImage)
    const img = container.querySelector<HTMLImageElement>('img.md-conversation-image__thumb')
    expect(img).not.toBeNull()
    expect(img!.getAttribute('src')).toBe(DATA_URL)
    // Read through the seam with the BARE path (sigil stripped), so main can confine it.
    expect(readPastedImage).toHaveBeenCalledWith(_hygiene_fixturePath("Users/dev/.agentmux/pasted/paste-1.png"))
  })

  it('preserves the @path token verbatim in the DOM — the Agent still reads the image from it', async () => {
    // The path representation is a hard constraint: it must remain findable in the rendered text. The
    // thumbnail carries it on title/alt, and while loading it is literally the text.
    await render(`see ${TOKEN}`, vi.fn(async () => IMAGE))
    const img = container.querySelector<HTMLImageElement>('img.md-conversation-image__thumb')
    expect(img!.getAttribute('alt')).toBe(_hygiene_fixturePath("Users/dev/.agentmux/pasted/paste-1.png"))
    const button = container.querySelector<HTMLButtonElement>('.md-conversation-image')
    expect(button!.getAttribute('title')).toBe(_hygiene_fixturePath("Users/dev/.agentmux/pasted/paste-1.png"))
  })

  it('falls back to the plain-text reference when the bytes cannot be read (not a broken image)', async () => {
    const readPastedImage = vi.fn(async () => null)
    await render(TOKEN, readPastedImage)
    expect(container.querySelector('img.md-conversation-image__thumb')).toBeNull()
    const trigger = container.querySelector<HTMLButtonElement>('.md-conversation-image__source > button')!
    const reference = container.querySelector<HTMLElement>('.md-conversation-image__reference')!
    expect(trigger?.textContent).toBe('paste-1.png')
    expect(reference.hidden).toBe(true)
    await act(async () => trigger.click())
    expect(reference.hidden).toBe(false)
    expect(reference.textContent).toBe(TOKEN)
  })

  it('leaves an ordinary workspace file reference as a file button, not a thumbnail', async () => {
    // The pasted branch must not connect to unrelated references. A normal in-workspace path still
    // renders as the file-link button it was.
    await render('the fix is in src/upload.ts now', vi.fn(async () => IMAGE))
    expect(container.querySelector('img.md-conversation-image__thumb')).toBeNull()
    expect(container.querySelector('.md-link--file')).not.toBeNull()
  })

  it('leaves prose with no pasted token exactly as before', async () => {
    await render('just some text', vi.fn(async () => IMAGE))
    expect(container.querySelector('img.md-conversation-image__thumb')).toBeNull()
    expect(container.textContent).toContain('just some text')
  })
})
