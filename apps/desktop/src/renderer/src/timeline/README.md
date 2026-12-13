# @agentmux/timeline

时间与坐标互转、密集标记排布和可组合的 React 标尺。输入数据、时间窗口、时区、文字与选中状态由调用方提供。ESM 入口可独立使用，React 19 仅供标尺组件使用。

## 本地打包

在此目录执行 `npm test` 和 `npm pack`。单独复制该目录开发时先运行 `npm install`。在另一个项目用 `npm install ./agentmux-timeline-0.1.0.tgz` 安装本地包。包内提供 JavaScript、TypeScript 声明和样式。

## 坐标与标记

```js
import { timePosition, timeAtPosition, layoutTimelineMarkers } from '@agentmux/timeline'

const window = { start: 0, anchor: 9_000, end: 10_000, compression: 3 }
const x = timePosition(9_000, window)   // 75
const time = timeAtPosition(x, window) // 9000
const markers = layoutTimelineMarkers(
  [8500, 8501, 8800].map(at => ({ fraction: timePosition(at, window) / 100, member: at })),
  480
)
```

时间以毫秒为单位，结束时刻须晚于开始时刻。坐标是 0–100 的百分数，窗口外的值可用于裁剪。压缩倍数为 1 至 5 的整数。1 表示线性。压缩时若省去 `anchor`，整段采用指数映射。指定窗口内的参照时刻后，其右侧占最后四分之一，保持线性。参照时刻左侧的时长设为右侧时长的 3 倍再乘压缩倍数，可使交界处两侧的刻度密度连续。

标记用 0–1 的比例，宽度用 CSS 像素。按 `fraction` 放置交互目标，用 `anchorFraction` 指向真实事件，`members` 保存原始对象及组内输入顺序。时间坐标和屏幕排布可以分别更新。

## 同行片段

在线性时间轴中，向 `timelineRowBounds` 传入本行与窗口相交的原始区间。三个以上片段可以共用一个定位容器，平移时只需更新容器和边缘裁剪。容器和子元素均用绝对定位，外层视口裁剪溢出部分。返回 `undefined` 时按每个端点的 `timePosition` 单独计算位置，这适用于压缩时间轴、短行和没有跨度的点集。

```ts
import { timelineRowBounds } from '@agentmux/timeline'

const clips = [{ start: 0, end: 120 }, { start: 220, end: 350 }, { start: 530, end: 900 }]
const view = { start: 100, end: 700 }
const row = timelineRowBounds(clips, view)
const parentStyle = row?.style
const clipStyle = row?.place(530, 900)
```

记录字段不同时可用 `timelineRowBounds(records, view, r => r.begin, r => r.finish)`，两个读取函数各访问每条记录一次。

## React 标尺

```tsx
import { useRef } from 'react'
import { TimelineGrid, TimelineRuler, type TimelineTick } from '@agentmux/timeline/react'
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
  return <div ref={viewport} style={{ position: 'relative', height: 80 }}>
    <TimelineRuler window={range} ticks={ticks} viewport={viewport}
      label={label} describe={label} readTime={clock} />
    <TimelineGrid window={range} ticks={ticks} />
    <button data-timeline-at={5000} style={{ position: 'absolute', left: '50%' }}>事件</button>
  </div>
}
```

每个视口共用一个指针游标，鼠标移动在下一帧合并处理。标尺应排在绘图区首位，可在它左侧紧邻放置固定标题栏。`data-timeline-at` 用于吸附到事件原时刻，键盘聚焦区间时也可通过 `data-timeline-start` 传入起点。用 `className` 和 `tickClassName` 接管布局，或通过 `--timeline-ink`、`--timeline-paper`、`--timeline-size`、`--timeline-font`、`--timeline-radius` 调整主题。
