import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { installTerminalProbe } from './observers.mjs'

function fixture() {
  const dom = new EventEmitter(), terminal = new EventEmitter()
  const doc = {
    addEventListener(type, listener, capture) { assert.equal(capture, true); dom.on(type, listener) },
    removeEventListener(type, listener, capture) { assert.equal(capture, true); dom.off(type, listener) }
  }
  const target = doc.activeElement = terminal.textarea = { ownerDocument: doc }
  for (const name of ['onData', 'onKey', 'onWriteParsed', 'onRender']) {
    terminal[name] = listener => {
      terminal.on(name, listener)
      return { dispose: () => terminal.off(name, listener) }
    }
  }
  let tick = 0
  const probe = runInNewContext(`(${installTerminalProbe})(terminal)`, { terminal, performance: { now: () => ++tick } })
  const fire = (type, fields) => {
    const event = Object.freeze({ type, target, isTrusted: true, isComposing: false, ...fields })
    dom.emit(type, event)
    return event
  }
  return { probe, fire, terminal, doc, dom }
}

test('separates missing DOM dispatch, a different target, xterm handling and actual onData without replaying keys', () => {
  const { probe, fire, terminal, doc, dom } = fixture()
  const payloads = []
  terminal.on('onData', bytes => payloads.push(bytes))
  probe.begin('89ux')
  const domEvent = fire('keypress', { key: 'Unidentified', charCode: 56, ctrlKey: false, altKey: false, metaKey: false })
  terminal.emit('onKey', { key: '8', domEvent })
  terminal.emit('onData', '8')
  fire('beforeinput', { data: '8' })
  fire('input', { data: '8' })
  fire('blur')
  const other = doc.activeElement = {}
  fire('keypress', { key: 'u', target: other, isTrusted: false, isComposing: true, ctrlKey: true })
  fire('keypress', { key: 'u' })
  doc.activeElement = terminal.textarea
  fire('focus')
  terminal.emit('onKey', { key: 'x', domEvent: fire('keypress', { key: 'x' }) })
  const [ok, lost, moved, silent] = probe.read('89ux')
  assert.deepEqual(payloads, ['8'])
  assert.deepEqual([ok.keyEvents.keypress?.atRendererMs, ok.keyEvents.xtermKey?.atRendererMs, ok.dataAtRendererMs,
    ok.keyEvents.beforeinput?.atRendererMs, ok.keyEvents.input?.atRendererMs], [1, 2, 3, 4, 5])
  assert.ok(ok.keyEvents.keypress.trusted && ok.keyEvents.keypress.target && ok.keyEvents.keypress.focused)
  assert.equal(ok.keyEvents.keypress.modified, false)
  assert.deepEqual(Object.values(lost.keyEvents), [null, null, null, null])
  assert.equal(lost.dataAtRendererMs, null)
  const original = moved.keyEvents.keypress
  assert.deepEqual([original.count, original.target, original.focused, original.trusted, original.composing, original.modified],
    [2, false, false, false, true, true])
  assert.equal(moved.keyEvents.xtermKey, null)
  assert.ok(silent.keyEvents.xtermKey)
  assert.equal(silent.dataAtRendererMs, null)
  assert.deepEqual(Array.from(probe.focusChanges(), e => e.type), ['blur', 'focus'])
  assert.equal(dom.eventNames().length, 0)
  assert.equal(terminal.listenerCount('onKey'), 0)
  probe.dispose()
})

test('scopes input evidence to the burst, bounds composition changes and unsubscribes on an interrupted burst', () => {
  const { probe, fire, terminal, dom } = fixture()
  probe.begin('9')
  fire('input', { data: '9' })
  terminal.emit('onData', '9')
  probe.read('9')
  probe.begin('9')
  fire('keypress', { key: 'z' })
  terminal.emit('onData', 'z')
  fire('input', { data: 'private' })
  for (let i = 0; i < 100; i++) fire('compositionstart', { data: 'private' })
  const [fresh, ignored] = probe.read('9z')
  assert.equal(fresh.dataAtRendererMs, null)
  assert.equal(fresh.keyEvents.input, null)
  assert.equal(ignored.keyEvents, null)
  assert.equal(ignored.dataAtRendererMs, null)
  assert.equal(probe.focusChanges().length, 33)
  assert.equal(probe.focusChanges().at(-1).type, 'overflow')
  assert.doesNotMatch(JSON.stringify([fresh, probe.focusChanges()]), /private/)
  probe.begin('9')
  probe.dispose()
  assert.equal(dom.eventNames().length, 0)
  assert.equal(terminal.eventNames().length, 0)
})
