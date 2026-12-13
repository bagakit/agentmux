import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { TimelineBand, TimelineGrid, TimelineRuler } from '@agentmux/timeline/react'

const window = { start: 0, end: 10_000, anchor: 9000, compression: 3 }
const ticks = [
  { instant: 0, edge: 'start', tier: 'major', name: 'Start' },
  { instant: 4500, tier: 'short' },
  { instant: 9000, tier: 'major', name: 'Current' },
  { instant: 10_000, edge: 'end', tier: 'major', name: 'End' }
]
const label = tick => tick.name && h('strong', null, tick.name)
const describe = tick => tick.instant + ' ms'

test('static ruler needs no viewport or browser, preserves sparse labels and exposes an accessible group', () => {
  const html = render(h(TimelineRuler, { window, ticks, label, describe, 'aria-label': 'Playback time' }))
  assert.match(html, /role="group"/)
  assert.match(html, /aria-label="Playback time"/)
  assert.doesNotMatch(html, /timeline-guide/)
  assert.equal(html.match(/<time /g).length, 3)
  assert.match(html, /title="4500 ms"[^>]*><\/span>/)
  const current = html.match(/left:75%[^>]*><time dateTime="([^"]+)"><strong>Current<\/strong>/i)
  assert.equal(current?.[1], new Date(window.anchor).toISOString())
})

test('interactive ruler keeps host class names and a single hidden guide on the server', () => {
  const props = {
    window, ticks, label, describe, viewport: { current: null },
    readTime: () => assert.fail('no input during server rendering'),
    className: 'playback', tickClassName: 'mark'
  }
  const band = h(TimelineBand, { className: 'chapters' }, h('path', { d: 'M3 8H75' }))
  const html = render(h(TimelineRuler, props, band))
  assert.match(html, /class="playback"/)
  assert.equal(html.match(/class="mark"/g).length, ticks.length)
  assert.match(html, /<svg[^>]+class="chapters"[^>]+aria-hidden="true"><path d="M3 8H75"/)
  assert.equal(html.match(/class="timeline-guide"/g).length, 1)
  assert.match(html, /class="timeline-guide"[^>]+aria-hidden="true"[^>]+hidden=""/)
})

test('dense grid remains decorative and bounded to one path per populated tier', () => {
  const levels = ['major', 'short', 'shorter', 'fine']
  const dense = Array.from({ length: 2048 }, (_, i) => ({ instant: i + 1, tier: levels[i % levels.length] }))
  const html = render(h(TimelineGrid, { window, ticks: [...ticks, ...dense] }))
  assert.match(html, /<svg[^>]+aria-hidden="true"/)
  assert.equal(html.match(/<path /g).length, levels.length)
  assert.equal(html.match(/0V1/g).length, dense.length + 2)
  assert.equal(html.match(/vector-effect="non-scaling-stroke"/g).length, levels.length)
  assert.match(html, /M75 0V1/)
})
