# 给功能追加设置

设置模块在编译期组合。先确定谁拥有要修改的数据。普通偏好沿 AppConfig 与 Main ConfigOwner 保存，独立持久设置和资源操作沿各自原合同接入。新增功能无需给 SettingsPanel、Overview 摘要或通用 CLI 解析器增加逐功能分支。

现有页面、字段、管理入口及 CLI 支持范围集中在[设置目录](settings-catalog.md)。追加真实设置时同步该目录，默认值与范围继续由字段源码和公开查询持有。

## UI 贡献

在 `apps/desktop/src/renderer/src/components/settings/modules/` 定义模块，并在同级 `settings-modules.ts` 的唯一数组注册。可从现有 `general.tsx` 或 `appearance.tsx` 参照：

```tsx
export const featureSettingsModule = {
  id: 'feature',
  archetype: 'preference',
  group: 'preferences',
  title: 'Feature',
  description: 'One sentence about what people can change.',
  keywords: 'words people search for',
  icon: FeatureIcon,
  savedSummary: (config) => readSavedFeatureSummary(config),
  Pane: FeatureSettingsPane
} as const satisfies SettingsModule
```

模块的元信息同时用于侧栏、窄窗菜单、搜索和 Overview；`SettingsSectionId` 从注册数组的 literal id 派生，不另维护一份类型名单。注册时守住以下约束：

- `overview` 是呈现页，不能作为模块 ID；ID 在注册数组内唯一。标题与 ID 可以不同。Runtime、About Me、Project 和 Note 沿用 `agents`、`profile`、`space` 和 `notes`。改标题时把旧名称加入搜索词，保留原深链。
- `settings-catalog.ts` 的 `SETTINGS_GROUPS` 按 Preferences、User Interface、Agent、Organization、Attention Operations、Infra 排列各域和组。模块按职责选择 `group`，注册数组决定组内次序。例如手机工作面连接归 User Interface → Mobile，分布式设备目录归 Infra → Cluster。各组实际入口见[设置目录](settings-catalog.md)，行为沿[设置页的信息架构](design/behavior/settings-and-observation.md#设置页的信息架构)和[分区资源与配置生效](design/behavior/settings-and-observation.md#分区资源与配置生效)。
- `branch` 标明组内语境，例如 Human Context 与 Agent Context。只有切换独立视图并由 Pane 回报当前选择时才声明 `subpages`，如 Runtime 的 Providers 和 Executors。同页常用段落在 `searchTargets` 的原字段上设置 `onThisPage: true`，按正文顺序呈现页内跳转，例如 [Browser Use](../apps/desktop/src/renderer/src/components/settings/modules/browser.tsx) 的 `agent-automation`。只含说明的段落用 `kind: 'info'` 贡献搜索目标，不列为子页，例如 Recall 的 Daily、ThoughtCard 和 BiLink。不要为尚无设置的概念注册空页面。
- Connectors 的 `connectorIdentity` 区分 Agent 和 Human。各身份由 `library` 提供入口，已注册的 `console` 提供平台页。同一平台的两种身份各有独立路由。
- 分组和管理入口不建立另一套配置或授权 owner：模块保持原偏好和管理 owner，不复制共享编辑表单，不把只读参考包装成可写偏好。管理入口本身不生成 AppConfig 或新 CLI；只有新增实际偏好字段才补 Main scalar 与公开调用者。
- 支持选中动作的图标由模块 `selectionAnimation` 显式声明，不从组名推断，以免移动模块时丢失反馈。

`archetype` 是必填的呈现类型：`preference`、`library`、`console` 或 `reference`。按真实内容选择；资源库和只读参考不必为了评估添加表单控件。字段定义见 [SettingsModule](../apps/desktop/src/renderer/src/components/settings/settings-catalog.ts)，各类型的阅读目标与测量判据由[呈现合同](design/presentation/settings-and-observation.md#分区层级与通用反馈)持有。

`SettingsPanel` 持有标题与关闭位置及共享正文左边线。正文默认上限 760px，确需并排或高密度展示的模块声明 `wideContent: true`，取页壳的 1080px 上限。局部容器可定义自己的滚动和内容布局。

当详情独占正文时，当前详情用 `useSettingsDetailHeading` 向所在 `SettingsPanel` 提供实际显示对象的标题、可选范围和原具名返回。并排对象详情由 Pane 呈现。页壳沿原分区和子页标识选择导航入口，原编辑器持有选择、焦点、草稿和保存状态。对象名称来自已显示的保存值，新建草稿用任务标题。

对比、采样或追踪使用原生 `table` 和 `th scope="col"`，统一列头采用 `settings-data-table`。列定义、窄窗改排和吸顶范围由表的消费者决定。带独立展开按钮的目录可保留其列表结构，宽窗的列标题与各数据行共用同一组列轨，窄窗逐项标出指标。

模块的 `icon` 贡献表达准确目的地；先复用共享目录中的同一产品语义，确有独立含义缺口再按[语义图标指南](guides/semantic-icons.md)扩展。已有 `semanticIconComponent` 提供稳定的语义组件，不能在业务模块复制 SVG、直接绑定库字形或再维护一张模块默认图标表。侧栏、Overview、搜索与窄窗导航消费同一贡献；外部渠道可复用本模块原 `channel.icon` 的品牌组件。辨识与用户主题边界归[模块图标身份](design/presentation/settings-and-observation.md#模块图标身份)。

Agent 身份的平台设置模块通过 `channel` 元信息贡献准确 `adapterId`、平台域、显示名称和图标；设置目的地沿同一模块 ID 派生。公共菜单与标题栏消费原目录的唯一匹配投影，未识别的平台保原域和通用图标。该呈现不表达平台支持、权限或收发资格；实际实现能力沿原 Connection 公共记录读取，不从名称、图标或 enrollment 能力猜测。

模块可用 `searchTargets` 贡献具体字段、动作或说明的静态 `id`、`title`、可选 `description` 与 `keywords`；原 Pane 用同一局部 ID 的 `data-settings-field` 标记准确位置。动作和说明分别声明 `kind: 'action'`／`'info'`，其余为设置字段。搜索只消费这些静态贡献，明确点选后才进入原 Pane 并定位；不扫描用户值、正文或隐藏页，不执行动作。动态资源仍经原库与准确对象导航；不要为其每个当前对象生成静态目标。行为与恢复边界见[设置页的信息架构](design/behavior/settings-and-observation.md#设置页的信息架构)。

`Pane` 定义在模块作用域，不能在每次渲染时生成新的组件函数。壳只在首次访问时挂载编辑器，随后保留同一个实例；`active` 表达当前是否可见。像 Executor 这样的精确目标，仅在 `active` 时触发原焦点能力。`savedSummary` 只读已保存 config 与原默认解析器，不读取编辑草稿或触发诊断。

小设置优先加入现有领域模块的 Pane，保持原设置组与控件语言；不为每个字段新增一级入口。AppConfig 偏好的保存适配留在模块，通过唯一 [saveConfigSlice](../apps/desktop/src/renderer/src/components/settings/save-config-slice.ts) 提交：

```ts
await saveConfigSlice(
  (current, notes: Required<NotesPreferences>) => ({ ...current, notes: { ...current.notes, ...notes } }),
  value,
  expected
)
```

上例沿用 Notes 阅读偏好的适配方式。`saveConfigSlice<T>(slice, value, expected): Promise<AppConfig>` 有三个容易混淆的输入。

- `value` 是编辑中的草稿，`expected` 是开始编辑时捕获的基线。两者都只表达本模块负责的范围。
- `slice` 在提交时以同一份当前 AppConfig 分别合入草稿和基线。两次都要保留未编辑字段，特别是 Browser 内后来更新的 toolbar 或链接选择。把旧的整份 AppConfig 直接写回会覆盖这些修改。
- helper 调用 `api.config.save(next, expected)`。配置尚未加载时明确失败并保留草稿。返回时若已有更新发布，不用较早回执覆盖 Store。

沿用原 draft/save hooks、空列表删除、保存期间的后续输入及冲突反馈。资源事务和 Notes 目录等独立 owner 不调用该 helper。

## CLI 贡献

在 `apps/desktop/src/main/settings/modules/` 的所属领域声明 scalar；新领域在 [setting-catalog.ts](../apps/desktop/src/main/settings/setting-catalog.ts) 的唯一 Main 目录组合。现有 [scalar helper](../apps/desktop/src/main/settings/scalar-setting.ts) 复用同一合法值检查与有效默认值语义：

```ts
booleanSetting('feature.enabled', false,
  (config) => config.feature.enabled === true,
  (config, enabled) => ({ ...config, feature: { ...config.feature, enabled } }))
```

上例只说明声明形状，实际没有 `feature.enabled`。新增 AppConfig 字段须同时确定类型、默认值、生效范围和 ConfigStore 持久化校验。注册模块本身不创建可保存字段。

| 所需行为 | 选择的入口 |
| --- | --- |
| 普通枚举 | `enumSetting`。 |
| 可枚举的闭区间整数 | `integerSetting(key, { min, max }, defaultValue, read, write)`。查询会列出从 min 到 max 的每个整数以及默认值和当前值。 |
| 整数含继承标记或跨字段约束 | 保留领域 entry/apply。用 `parseIntegerSettingValue(key, text, min, max)` 复用数字词法、安全整数与范围校验。见 [Appearance 编辑器字号](../apps/desktop/src/main/settings/modules/appearance.ts)。 |
| 独立持久 owner | 在同一组合入口声明 `ownedSettings`，实现 [OwnedSetting](../apps/desktop/src/main/settings/owned-setting.ts) 的 `key`、`unavailableCode`、`inspect()` 和 `apply(value, requestId)`。[notes.directory](../apps/desktop/src/main/settings/modules/notes.ts) 复用 NotesStorageOwner 的 inspect/change、原 operation ID 和 expectedDirectory，不复制事务。 |

AppConfig 设置由 Main 经原 ConfigOwner 排队，持久保存、Runtime commit 和发布完成后才回复成功。有效默认未变时不回填或写盘。独立 owner 读取失败时，宽范围查询可保留其他条目并返回具名 issue。精确查询须保留该失败，不能用默认值冒充成功。

新字段沿 `amux settings inspect <key>` 和 `amux settings set <key> <value>` 消费，不增加 CLI 解析分支或任意路径 setter。公共接口影响及完整交付按[公共能力贡献约定](guides/public-capability-contributions.md)判断。

资源 CRUD、权限选择等有独立合同，不能为了套进 scalar helper 而降低原身份、引用与 expected 校验。当前公开 prefix 从 Main 声明的精确键及父前缀派生，见[设置目录的查询方式](settings-catalog.md#查询与修改)及 Main dispatcher；模块名称不自动成为 CLI target，输出继续明确 `partial: true`。个人资料、Focus 与 Goals 示例沿此机制，不增加独立解析器或配置 owner。

新增 optional 偏好域时，沿 [config-edit 的 authored 合并](../apps/desktop/src/shared/config-edit.ts)核对首次编辑：默认值参与比较，但不能因此把未编辑字段写盘；并发首次写入不同字段仍须互相保留。Notes 与 Goals 可作为此边界的现有参照。

## 修改后的验证

运行专用模块测试与桌面 typecheck；同一 Feature 的完整门还包含实际 Source 变异与定义文件之外的产品调用者检查：

```sh
node node_modules/vitest/vitest.mjs run --config apps/desktop/scripts/fixtures/settings-modules/vitest.config.mts --maxWorkers=1
pnpm --filter @agentmux/desktop typecheck
node apps/desktop/scripts/verify-settings-modules.mjs
node node_modules/vitest/vitest.mjs run apps/desktop/test/settings-catalog-doc.test.ts
```

模块测试在真实组合入口追加一个仅测试使用的模块，再走产品的目录、Overview、菜单、搜索与 Pane；该模块不进入发行目录。Main 测试从持久化 schema 反推实际 scalar，防止新增字段只有 UI、没有 CLI。改变字段或模块后维护对应的行为测试与 owning 变异，不能只改两份名单让测试继续通过。

呈现评估使用真实 SettingsPanel 的隔离 Electron Renderer，默认采集全部分区，可选宽／窄窗和明暗模式。`layout` 比较同一窗口下各分区的实际页头坐标，并操作搜索、设备目录和窄窗详情。命令和参数由 [采集脚本](../apps/desktop/scripts/capture-settings-evaluation.mjs) 持有，阈值只沿上面的呈现合同：

```sh
node apps/desktop/scripts/capture-settings-evaluation.mjs --check-schema
node apps/desktop/scripts/capture-settings-evaluation.mjs --sections appearance,notes --assert first-screen,type
node apps/desktop/scripts/capture-settings-evaluation.mjs --assert language,jargon
node apps/desktop/scripts/capture-settings-evaluation.mjs --assert layout --sizes 1280x860,480x680
node apps/desktop/scripts/capture-settings-evaluation.mjs --assert all
```

报告与图片写入本机忽略目录，保留各项指标与问题；未知分区、空集合、参数错误或渲染失败都不能当作通过。`state-unavailable` 说明隔离夹具没有该连接或服务的真实业务状态，不能证明对应业务通过。采图与测量也不代签审美验收；视觉修改仍须[独立 Agent 看图评审](guides/agent-visual-e2e-review.md)。

两个环境各有一个静态组合入口，Renderer 的 React 编辑器不会进入 Main 或通用 Core。此机制支持 Agent 修改源码后构建新功能；运行中的第三方模块热加载与卸载不在本合同内。
