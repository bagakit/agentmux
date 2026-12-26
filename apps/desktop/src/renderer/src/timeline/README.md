# @agentmux/timeline

A small ESM toolkit for time-based interfaces. Plot clips and messages on a shared clock, compress older history, and convert pointer positions back to timestamps. The core has no runtime dependencies. The optional React 19 entry supplies a ruler, grid, overview band and inspection guide.

## Choose an entry point

| What you need | Import | What your application supplies |
| --- | --- | --- |
| Position events, query intervals or separate crowded markers | `@agentmux/timeline` | Original times, stable record identities and viewport bounds |
| Draw the grid, ruler, overview and inspection guide | `@agentmux/timeline/react` | Tick labels, time zone, formatting and viewport element |
| Style the React controls | `@agentmux/timeline/styles.css` | Theme variables and the surrounding layout |

The host renders clips, message buttons and connectors. It owns selection, keyboard actions, accessible names and the decision to open a record or a group.

## Install

Use the local release candidate until the package is published.

```sh
npm install ./agentmux-timeline-0.1.0.tgz
```

For the React components, install React 19 and a renderer such as React DOM 19. TypeScript consumers using JSX also need the corresponding React types. Use a bundler that handles CSS imports. For server rendering, import the CSS from your client entry.

## Plot records

```js
import { createTimelineIntervalIndex, layoutTimelineMarkers, timeAtPosition, timePosition } from '@agentmux/timeline'

const clips = [
  { start: 200, end: 600, title: 'Opening' },
  { start: 1100, end: 9600, title: 'Interview' }
]
const index = createTimelineIntervalIndex(clips, clip => clip.start, clip => clip.end)
const view = { start: 0, anchor: 9000, end: 10000, compression: 3 }
const visible = index.query(view)
const percent = timePosition(9000, view) // 75
const timestamp = timeAtPosition(percent, view) // 9000
const marks = layoutTimelineMarkers(
  [8500, 8501, 8520, 8800].map(at => ({ fraction: timePosition(at, view) / 100, member: at })),
  480
)
```

### Coordinates

- `TimeWindow` uses finite millisecond timestamps with `start < end`. Positions are **percentages** from 0 to 100. Values outside the viewport extrapolate linearly. Clip endpoints to the view before positioning them. Project each endpoint separately on a nonlinear scale.
- `TIMELINE_SCALES` contains 1 through 5. `timelineCompression(value)` returns a valid preset or 1. With compression 1, time is linear. With 2–5 and no anchor, the exponential curve reserves more pixels for recent history.
- An interior `anchor` places the join at 75% and keeps the final quarter linear. For continuous scale at the join use `anchor - start = 3 × compression × (end - anchor)`. Setting the anchor to the end compresses the entire view. An anchor outside the window or at the start selects linear time.

### Interval index

Build once per snapshot. Accessors run once per item. Start must be finite. End must be at least start and may be `Infinity` for open intervals. Invalid records throw `RangeError`. Rebuild after changing endpoints or replacing records.

`query({ start, end })` includes both boundaries, retains duplicates and returns original objects in input order. `intersects(view)` stops at the first match. Equal endpoints query a single instant. Non-finite or reversed queries produce no matches. Construction and space are O(n). Chronological disjoint intervals take O(log n + matches) per query. Interleaved or overlapping ranges can require a full traversal.

### Markers and rows

Marker `fraction` uses **0 to 1**, and track width uses CSS pixels. Render targets at the returned `fraction`. Draw connectors at `anchorFraction`, the original position of the group's first screen anchor. The `members` array keeps input order. Invalid widths or non-finite positions leave markers ungrouped. Widths below two target sizes produce one group. The exported constants describe target size, height and maximum offset in pixels.

The layout keeps as many independent targets as fit within the offset limit. When a new target collides, only merge an earlier pair if that frees a usable slot for the new target. For example, at 200 px wide, events at 30, 30, 65, 75 and 80 px keep four targets. The two events at 30 px stay separate. The last two share a target.

### Keep a selected event through zoom

A group describes the space available at one scale. Two events can share a target at one width and separate at another. Recompute the groups when the window or track width changes. Keep the selected record’s identity outside the layout.

```js
// The example above uses unique timestamps as members. Real records may share a timestamp.
const selected = 8501
const group = marks.find(mark => mark.members.includes(selected))
const buttonPercent = group && group.fraction * 100
const guidePercent = timePosition(selected, view)
```

Place the button at `buttonPercent` and the guide at `guidePercent`. A group can move to make room for a neighbour. Its first anchor does not locate every member. If the selected record leaves the viewport, keep its identity and omit the offscreen guide. For coincident records, pass stable IDs or record objects as members.

### Position a row

For three or more intervals, a row can move as one CSS box on a linear scale or across a smooth exponential-to-linear join. Pass unclipped endpoints. The row can extend past either edge and spans at most twice the viewport duration. `place()` clips each visible interval to the current view. Position the row and its children absolutely inside a clipped viewport. Supply custom accessors as the third and fourth arguments for other record shapes.

```ts
import { timelineRowBounds } from '@agentmux/timeline'

const clips = [{ start: 0, end: 120 }, { start: 220, end: 350 }, { start: 530, end: 900 }]
const view = { start: 100, end: 700 }
const row = timelineRowBounds(clips, view)
const parentStyle = row?.style
const clipStyle = row?.place(530, 900)
```

With compression 2–5, supply an interior anchor with `anchor - start = 3 × compression × (end - anchor)`. As long as the row bounds and time scale stay fixed, panning changes the parent style while fully visible historical clips keep identical local percentages. The box extends the exponential curve past the join. `place()` still uses the true linear projection for each endpoint beyond the anchor.

Only render intervals intersecting the view. When the helper returns `undefined`, clip each endpoint and use `timePosition` directly. Compressed rows fall back when the join is missing or uneven, the row lies entirely in the linear tail, or the box would be too small or exceed the overscan bounds.

### Batch a compressed row

For a run of 3–16 visible, ordered, non-overlapping clips, update the parent’s grid once per zoom. Each gap and clip occupy consecutive columns. Anchor each absolutely positioned child to exactly one column. Keep the parent positioned and use a left-to-right time axis.

```ts
const row = timelineRowBounds(visible, view)
const columns = row?.gridColumns?.(visible, clip => clip.start, clip => clip.end)
const style = columns ? { ...row?.style, display: 'grid', gridTemplateColumns: columns } : row?.style
const position = (index: number, atLiveEdge: boolean) => columns
  ? { gridColumn: `${atLiveEdge ? (index - visible.length) * 2 : index * 2 + 2} / span 1`, left: '0%', width: '100%' }
  : row?.place(visible[index].start, visible[index].end)
```

Use the original timestamps of the visible clips. For short histories, keep the same row bounds across pans while the full row fits within overscan. If a distant clip pushes it outside those bounds, compute the box from visible clips alone.

At the live edge, the last clip starts at grid line `-2`. Counting from the end keeps each surviving button’s column stable as older clips enter or leave on the left. Count from the start when browsing history so a change at the right edge leaves earlier buttons in place.

The limit bounds accumulated grid rounding. A linear row, overlap, reversed order or out-of-bounds endpoint uses individual placement. Keep all clip controls in source order, including instantaneous events.

## React

```tsx
import { useRef } from 'react'
import { TimelineBand, TimelineGrid, TimelineRuler, type TimelineTick } from '@agentmux/timeline/react'
import '@agentmux/timeline/styles.css'

const ticks: TimelineTick[] = [
  { instant: 0, edge: 'start', tier: 'major' },
  { instant: 5000, tier: 'short' },
  { instant: 10000, edge: 'end', tier: 'major' }
]
const range = { start: 0, end: 10000 }
const clock = (at: number) => (at / 1000).toFixed(1) + 's'
const label = (tick: TimelineTick) => clock(tick.instant)

export function Track() {
  const viewport = useRef<HTMLDivElement>(null)
  return <div ref={viewport} style={{ position: 'relative', height: 96 }}>
    <TimelineGrid window={range} ticks={ticks} />
    <TimelineRuler aria-label="Recording time" window={range} ticks={ticks}
      viewport={viewport} label={label} describe={label} readTime={clock}>
      <TimelineBand><path d="M10 8H70" /></TimelineBand>
    </TimelineRuler>
    <button data-timeline-at={5000} style={{ position: 'absolute', left: '50%', top: 48 }}>Cue</button>
  </div>
}
```

Use unique tick instants in the JavaScript Date range. Tiers are `major`, `short`, `shorter` and `fine`. Return `null` from `label` to keep the tick without a label. `TimelineBand` accepts SVG children in a 100 × 16 viewBox. The host chooses tick density, time zone, clipping, accessible names, actions and selection.

Pass both `viewport` and `readTime` for a guide, or omit both for a static ruler. A viewport shares one guide and coalesces pointer movement per animation frame. Set `data-timeline-at` on a target to snap to its original timestamp. Use `data-timeline-start` on a focusable interval for keyboard inspection while preserving free pointer movement. Scrolling, cancellation or leaving the view dismisses the guide.

Use the supplied CSS with `--timeline-ink`, `--timeline-paper`, `--timeline-size`, `--timeline-font`, `--timeline-radius` and `--timeline-grid-opacity`. Passing `className` or `tickClassName` replaces the matching default class.

## Development

Use Node 24 and npm 11. From a standalone source checkout run `npm ci`, `npm run verify` and `npm run bench`. Verification installs an actual tarball into an isolated offline consumer and checks exports, SSR, CSS and strict TypeScript. Benchmarks report local computation time and exclude layout and painting. Run `npm pack` to create a new archive.

## License

[`@agentmux/timeline` is licensed under the Apache License, Version 2.0](./LICENSE). This license covers the files in this package directory. Other AgentMux components and third-party dependencies retain their own licenses.
