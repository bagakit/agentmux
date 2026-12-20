import { line, nonblank, object, type FeishuNode, type FeishuProjection } from './feishu-projection.js'

// The chart's declared axes are readable data. A renderer spec can also
// contain hidden fields, callbacks and remote sources, none of which we read.
export function projectChart(node: FeishuNode, out: FeishuProjection) {
  if (out.collecting) return
  const spec = node.chart_spec ?? node.chartSpec
  if (!object(spec)) return
  const title = object(spec.title) ? spec.title.visible !== false && spec.title.text : spec.title
  if (nonblank(title) && !node.title) {
    out.separate()
    out.text(title, {role:'title'})
  }
  if (out.done || out.probe?.mode === 'text' || spec.series || spec.transform || spec.dataIndex != null) return
  const fields = [spec.xField, spec.yField, spec.categoryField, spec.valueField, spec.seriesField]
  const header = [...new Set(fields.flatMap(value => Array.isArray(value) ? value : [value]).filter(nonblank))]
  if (!header.length || header.length > 1024) return
  const sources = Array.isArray(spec.data) ? spec.data : [spec.data]
  const selected = spec.dataId == null ? sources : sources.filter(source => object(source) && source.id === spec.dataId)
  if (selected.length !== 1) return
  const source = selected[0]
  if (!object(source) || source.visible === false || source.transforms || source.transform || source.url ||
      !Array.isArray(source.values) || (source.values.length + 1) * header.length > 2048) return
  const rows: string[][] = []
  for (const row of source.values) {
    if (!object(row)) continue
    const values = header.map(key => {
      const value = Object.hasOwn(row, key) && row[key]
      return typeof value === 'number' || typeof value === 'string' ? String(value) : ''
    })
    if (values.some(nonblank)) {
      if (out.probe) return out.probe.found()
      rows.push(values)
    }
  }
  if (rows.length) {
    out.separate()
    out.table(header.map(line), rows, [])
  }
}
