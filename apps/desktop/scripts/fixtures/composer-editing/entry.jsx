import { useState, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { ClientUiProvider } from '@agentmux/client-ui/platform'
import { AgentComposer } from '@agentmux/client-ui/components/AgentComposer'
import { mountThemeRuntime } from '@agentmux/client-ui/theme'
import '../../../src/renderer/src/styles/tokens.css'
import '@agentmux/client-ui/styles/semantic-icons.css'
import '@agentmux/client-ui/styles/composer.css'
import { Peer, label } from 'fixture-peer'
import './fixture.css'

mountThemeRuntime()
const platform = { overlayContainer: () => document.body, bindComposerFocus: () => () => {} }
const root = createRoot(document.querySelector('#root'))
const values = new Map()
let serial = 0
let active
let measuring = true
let setDraft
const submissions = []
const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve()))

// Observation only. Never intercept, cancel or synthesise an edit in the page.
window.addEventListener('keydown', event => {
  if (!measuring || event.key === 'Shift') return
  if (active || !event.isTrusted) throw new Error('Overlapping or untrusted edit')
  active = {
    timeStamp: event.timeStamp, field: event.target.closest('section').id, key: event.key, shift: event.shiftKey,
    start: performance.now(), ready: Promise.withResolvers()
  }
}, true)
window.addEventListener('input', event => {
  if (active && event.isTrusted) active.input ??= performance.now()
}, true)

function Controlled({ id, initial }) {
  const [value, setValue] = useState(initial)
  useLayoutEffect(() => {
    if (id === 'agent') setDraft = setValue
    values.set(id, value)
    if (active?.field !== id) return
    const sample = active
    sample.commit = performance.now()
    requestAnimationFrame(() => sample.ready.resolve(performance.now()))
  }, [id, value])
  const props = { value, onChange: setValue, onSubmit: () => { submissions.push(value) } }
  return <section id={id}>
    <h2>{id === 'agent' ? 'AgentMux · AgentComposer' : label}</h2>
    {id === 'agent' ? <AgentComposer {...props} placeholder="Message" disabled={false} /> : <Peer {...props} />}
  </section>
}

function findField(id) {
  return document.querySelector('#' + id + ' [contenteditable=true], #' + id + ' textarea')
}

function field(id) {
  const el = findField(id)
  if (!el) throw new Error('Missing editor for ' + id)
  return el
}

function verify(id, expected, caret) {
  const el = field(id)
  const native = el instanceof HTMLTextAreaElement
  const text = native ? el.value : id === 'agent'
    ? Array.from(el.querySelectorAll('p'), p => p.innerText).join('\n') : el.innerText
  const actual = native ? el.value : id === 'agent' ? text : el.innerHTML
  if (values.get(id) !== actual || text !== expected || submissions.length || document.activeElement !== el) {
    throw new Error(JSON.stringify({ id, expected: expected.slice(-60), text: text.slice(-60),
      host: values.get(id)?.slice(-60), actual: actual.slice(-60), submissions, focused: document.activeElement === el }))
  }
  // Range.toString omits BR and paragraph boundaries. The next typed probe
  // independently verifies the side of the break, including after deletion.
  let before
  if (native) {
    if (el.selectionStart !== el.selectionEnd) throw new Error('Nonempty selection')
    before = text.slice(0, el.selectionStart)
  } else {
    const selection = getSelection()
    if (!selection.isCollapsed || !el.contains(selection.focusNode)) throw new Error('Lost caret in ' + id)
    const range = document.createRange()
    range.setStart(el, 0)
    range.setEnd(selection.focusNode, selection.focusOffset)
    before = range.toString()
  }
  if (before.replaceAll('\n', '') !== expected.slice(0, caret).replaceAll('\n', '')) {
    throw new Error('Wrong caret in ' + id + ' at ' + before.length + ' expected ' + caret)
  }
}

window.comparison = {
  finishTiming() { measuring = false },
  replace(value) { setDraft(value) },
  async inspect() {
    await frame()
    await frame()
    const el = field('agent')
    return { value: values.get('agent'), live: Array.from(el.querySelectorAll('p'), p => p.textContent).join('\n'),
      focused: document.activeElement === el, sent: submissions.splice(0) }
  },
  async reset(initial) {
    const previous = findField('agent')
    root.render(<ClientUiProvider key={++serial} platform={platform}>
      <h1>Message editing <small>{initial.length.toLocaleString('en-US')} initial characters</small></h1>
      <Controlled id="agent" initial={initial} />
      <Controlled id="peer" initial={initial} />
    </ClientUiProvider>)
    const start = performance.now()
    while (!findField('agent') || findField('agent') === previous || !findField('peer')) {
      if (performance.now() - start > 5000) throw new Error('Editors did not remount')
      await frame()
    }
    await frame()
  },
  async focus(id, initial, caret) {
    const el = field(id)
    el.focus()
    if (el instanceof HTMLTextAreaElement) el.setSelectionRange(caret, caret)
    else getSelection().collapse(document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode(), caret)
    await frame()
    await frame()
    verify(id, initial, caret)
  },
  async read(id, key, expected, caret) {
    const sample = active
    if (sample?.field !== id || sample.key !== key || sample.shift !== (key === 'Enter')) {
      throw new Error('Missing or wrong key in ' + id + ': ' + key)
    }
    const timer = setTimeout(() => sample.ready.reject(new Error('No controlled commit: ' + id + '/' + key)), 2000)
    const nextFrame = await sample.ready.promise
    clearTimeout(timer)
    verify(id, expected, caret)
    active = undefined
    return {
      timeStamp: sample.timeStamp, input: sample.input == null ? null : sample.input - sample.start,
      commit: sample.commit - sample.start, frame: nextFrame - sample.start
    }
  }
}
