# 开发与扩展语义图标

本指南面向开发受控 UI 的作者。产品约束归[语义图标呈现 SSOT](../design/presentation/shared-rules.md#语义图标密度与性能)，本文说明当前实现入口与操作步骤。Provider、项目等身份资产沿原身份 owner，不当作通用图标替换。

App 品牌图标、大图与插画不属于语义图标：结构见[品牌架构](../design/presentation/brand-identity.md)，增改素材见[品牌素材指南](brand-assets.md)。界面中显示 App 图标使用共享 `BrandIcon`，由宿主注入已保存的 `appearance.appIcon`，不要在业务页导入单份品牌 PNG、从主题推断品牌或借用 `ProjectIcon`。

## 在设置中定制

打开 **Settings → Appearance → Customize selected theme → Semantic icons**；也可在设置搜索 `icons` 或 `图标` 定位主题设置。按含义、语义 ID、默认或当前字形名搜索。用 **Choose a drawing** 选择库中字形，或在 **Custom path asset** 输入有界路径。**Restore default drawing** 只还原选中项。线宽、端点和连接方式适用于整个主题。

勾选 **Preview in this window** 后，草稿通过原主题运行时应用到当前窗口的真实控件；编辑区以 14px 和 24px 并排展示默认图形与草稿。关闭预览或放弃草稿恢复当前已保存主题，只有 **Save custom copy / Save theme** 才写入原主题配置。图标资产随完整主题文件导入导出，不另存一份图标配置。主题修改不改动控件的动作、可访问名称和命中区；品牌与 Provider 标记及用户头像仍归各自身份 owner。

## 先按含义选择

在仓库根目录运行：

```sh
pnpm icons:dev
```

打开命令输出的地址即可浏览当前源码目录、搜索功能与语义 ID、比较主题及编辑预览。开发服务监听原目录、字形、共享呈现和消费源码；变更后自动刷新，浏览器草稿按原语义身份恢复。默认固定 loopback 端口，端口占用时明确报错；可用 `pnpm icons:dev --port 4187` 指定另一端口，或加 `--open` 在系统浏览器打开。不同 origin 的草稿不共享，可用页面导入/导出迁移。

先找相同产品含义，再选 `SemanticIconId`。两个含义恰好使用相同图形时仍保留各自身份。例如历史记录使用 `object.activity`，当前产出使用 `status.working`。恢复原 Session 用 `action.resume-session`，重启终端用 `action.restart-terminal`，恢复默认配置用 `action.restore-defaults`；这三种操作分别定制，不能因为都有“恢复”字样就共用一个 ID。Topic、Tab、Zone、Region 也各有对象身份。页面中的源码引用只用于定位消费，动态前缀候选不证明实际覆盖或运行事实。

遇到一图多义，先读实际调用方的 handler、目标和所在工作流，再决定复用或新增语义身份：会话分叉与 Git 工作区创建、消息回到草稿与移动文件夹、单篇 Note 与 Notebook 集合分别核对。同一功能目的地跨 Desktop/Mobile 选择同一语义项，尺寸仍按各自宿主设置。确认含义独立后，再查现有 `IconGlyphId` 是否足够；分开定制不要求分开画图。改接线时保留原控件、可访问名称、命中区和回调，业务状态、权限与原回执不随绘图变更。

通用工具记录使用 `conversation.tool-call`／`conversation.tool-result`，沿原结构的记录种类选择，不能因为标题像命令就借 `object.terminal`；真实终端对象继续沿其原角色。调用与返回的静止、失败和成功边界见[过程层级与详情](../design/presentation/conversation-mode.md#过程层级与详情)。

## 在产品中使用

React 在已挂载主题运行时的应用内从公开入口引用并加载共享样式。示例把静态标题和当前产出指示分开，`currentlyProducing` 由调用方依据当前事实传入。

```tsx
import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import '@agentmux/client-ui/styles/semantic-icons.css'

const WorkingIcon = semanticIconComponent('status.working')

export function WorkingTitleIcon() {
  return <SemanticIcon name="status.working" size={14} />
}

export function WorkIndicator({ currentlyProducing }: { currentlyProducing: boolean }) {
  return <WorkingIcon color="var(--success)" animation={currentlyProducing ? 'work' : 'none'} />
}
```

原生 DOM/编辑器适配使用同一投影：

```ts
import { createSemanticIconElement } from '@agentmux/client-ui/icons'

const node = createSemanticIconElement('object.activity', document, { size: 14 })
container.append(node)
```

静态 native 调用返回 SVG；显式动画可能返回包含同一 SVG 的 HTML 载体，应保留返回节点，不假定动画节点是 SVG。新宿主在应用根挂载一次[主题运行时](../../packages/client-ui/src/theme/runtime.ts)。需要 CSS 遮罩或原生控件图像时，在[原生映射表](../../packages/client-ui/src/theme/icon-native.ts)关联 CSS 变量与语义 ID。窗口渲染和工作台从这里读取同一份映射。

普通图标直接引用窗口的 SVG，不逐项订阅主题。终端、文档和图表只依赖当前明暗模式及配色、字体等外观属性，用 `observeThemePalette`。子窗口或外部编辑器需要读图形时才用 `observeResolvedTheme`。两者订阅时都会立即通知一次，卸载时调用订阅返回的清理函数。

编辑器用原控件映射确定依赖的语义 ID。只有这些图形、笔画或写入图像的具体颜色变更时，才重新生成样式。验收时分别改一个有关和无关的图形，再撤销。核对真实图形变化和未受影响的 DOM 节点，也要保留原终端的滚动位置、选择和输入目标。

参数以 [SemanticIconPresentation](../../packages/client-ui/src/theme/icon-presentation.ts) 为准，支持尺寸、颜色、线宽、端点、连接及有限动画预设。明确参数优先于 inline style，再继承主题笔触和上下文颜色。默认静态；标题、历史与未知状态按呈现合同处理。图标按钮的名称写在按钮上。独立的状态图形可用 `aria-label` 或 `aria-labelledby` 命名，已有等价文字时保留默认装饰图形。

由调用方为每个实例选择动作。自绘条目里的 `design.rest` 和 `design.motion` 描述设计，工具从这些条目派生 `AUTHORED_ICON_DESIGNS`。工作台演示是模拟，不能据此推断运行、权限或成功。

| 调用方确认的事实 | 实例动画 | 可动部位与停止条件 |
| --- | --- | --- |
| 未知、历史记录、标题，或对象、代码类型、身份及精确几何无合理动态 | 默认 `none` | 保持完整静止轮廓，无需状态或监听 |
| 当前正在产出、流入正文、执行浏览器动作 | 分别为 `work`、`stream`、`execute` | 只动笔、正文光标或浏览器箭头，活动结束即停 |
| 对应的等待或持续活动已确认 | `wait` 或 `orbit` | 沙漏落沙、积沙、停顿翻面，或短弧沿静止轨道运动。均不表示百分比或剩余时间 |
| 加载或刷新尚在 pending | `spin` | 只转登记部位，保留原 busy 文字和控件禁用规则。禁用按钮仍可有真实加载状态 |
| 当前导航刚选中 | `selection` | 工作面分栏、四角、旗面、探查镜或书页短动一次，取消选择回静止。无关重渲染不重播，也不表示保存或确认成功 |
| 对应呈现或操作确已应用 | `feedback` | 登记部位播放一次后恢复静止。点击、展示文字或持续渲染同一实例都不足以触发新反馈 |

再次反馈须有新事实。React 可按该事实的稳定 `key` 重建实例，native 用原工厂替换实例，不加重播计时器。

项目自绘在 `icon-authored.ts` 登记部位，库字形在 `icon-glyphs.ts` 登记，动作集中在 `semantic-icons.css`。按主题实际解析出的图形检查部位，未声明的 glyph 或自定义 paths 完整静止，切回已声明部位的图形才恢复对应动作。不要复制路径、操作逐帧 DOM 或用旧 `spin` class 转动整枚载体。共享根、命中区和排布保持不动。减少动画、宿主停泊与显式 motion-off 沿共享规则生效。

## 添加新含义或新图形

1. 先检查 [SEMANTIC_ICON_CATALOG](../../packages/client-ui/src/theme/icon-catalog.ts)。只有新的产品含义才新增稳定 ID，并填写准确 `label` 与默认 `glyph`；复用现有类别前缀。不要为尺寸、颜色或动画新增 ID。
2. 默认图形已在库中时直接引用 `IconGlyphId`。确需项目自绘时，在 [AUTHORED_ICON_DEFINITIONS](../../packages/client-ui/src/theme/icon-authored.ts) 同一条目登记数据式 24 单位 SVG `shapes`、静止设计 `design.rest` 及 `design.motion`；类型要求每个新条目都提供完整设计。动态选择为 `still/none`、`loop/对应局部预设` 或 `once/feedback`、`once/selection`，写清动作部位与准确触发依据，不能为了凑数让每个对象循环。原几何表和设计投影均从这一个条目派生，原 [ICON_GLYPHS](../../packages/client-ui/src/theme/icon-glyphs.ts) 自动聚合库字形与自绘并派生完整类型。核对静态单色、小尺寸、主题笔触与授权来源；同族使用一致的轮廓尺度、端点和留白，对象先画可辨轮廓，动作增加最少的方向或操作提示。不要在业务组件粘贴第二份路径，也不要手工维护工作台的自绘或状态名单。
3. [getSemanticIconCatalog](../../packages/client-ui/src/theme/icon-catalog-metadata.ts) 从目录派生元数据；只有新增类别或上下文描述时才修改其分组信息。`SemanticIconId`、glyph ID 类型也从原目录派生，无须另写 ID 清单。
4. 接到真实产品调用方并检查内置主题的显式覆盖。目录默认、主题覆盖和本次实例呈现分别由各自 owner 持有；主题文件中的 `icons[id]` 可选择登记 glyph 或合法 paths，解析与导出沿原 [schema](../../packages/client-ui/src/theme/schema.ts)。
5. 在工作台核对新语义、默认图形、浅深主题与实际小尺寸，再在真实消费界面核对含义、对齐及状态变化。测试与变异沿[测试策略](../testing/strategy.md#任务验收与假绿防护)，视觉改动沿[看图验收](agent-visual-e2e-review.md)。

Settings 图标编辑器、公开主题发现的 `iconCatalog` 与工作台消费上述目录；不需要手工更新工作台条目或默认映射。添加图形不改变业务状态或动作资格。仅改变默认图形时也要保留用户已保存的明确选择。

## 长期工具与发布快照

工作台入口在 [icon-review](../../apps/desktop/scripts/icon-review/README.md)。开发模式直接加载源码；静态发布复用同一目录生成函数，在页面标明快照身份。构建分享版本：

```sh
pnpm icons:build
```

页面预览与草稿只作用在该浏览器。完整主题导出后可在产品 Settings 导入；“导出修改”包含审阅说明与历史，供后续处理。动画/颜色实例模拟不保存成主题状态。源码更新遇到无法匹配的旧项时保留待核对记录，不丢弃草稿。

| 事实 | 实现 owner |
| --- | --- |
| 产品含义、稳定 ID、默认映射 | `icon-catalog.ts` |
| 可选 SVG 几何 | `icon-glyphs.ts` |
| 项目自绘几何、静止与动态设计及其派生投影 | `icon-authored.ts` |
| Settings、公共发现和工具的目录投影 | `icon-catalog-metadata.ts` |
| React、原生节点与共享 SVG | `semantic-icon.tsx`、`icon-sprite.ts` |
| CSS 遮罩与原生图像的语义映射 | `icon-native.ts` |
| 实例呈现参数与共享动效 | `icon-presentation.ts`、`styles/semantic-icons.css` |
| 用户主题资产及校验 | `schema.ts`、原 theme runtime |

这些文件均属于 `packages/client-ui/src/`。工作台的中文注释和源码引用是审阅辅助；图形与目录默认始终来自上述 owner。
