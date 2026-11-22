# 品牌与图标工作台

长期开发入口，从仓库根目录运行：

```sh
pnpm icons:dev
```

打开输出的 `http://127.0.0.1:4186/` 即可预览当前源码。修改目录、字形、共享呈现或消费源码会自动刷新，沿原语义 ID 恢复草稿；存储失败时保留内存修改并提示先导出。`--open` 可打开系统浏览器，`--port` 可指定端口（占用时不自动漂移），`--context` 仅提供旧注释；`--help` 查看入口。进程停止后该开发 URL 暂不可用，重新运行同一命令即可继续。

页面默认打开「品牌」视图。品牌的龙有五个境（realm），每个境是一种渲染语言，对应一款 App 图标，定义见[品牌架构](../../../../docs/design/presentation/brand-identity.md#一条龙五个境)。视图依次展示：五个境的 App 图标与实际尺寸、各境在启动和 Launcher／Settings 概览上显示的大图（与产品走同一个 `resolveBrandHero`，借原境的画会标明）、所有境共用的工坊插画、Mote 头像系列和各家 Agent 的标志。条目来自 `packages/client-ui/brand/brand-manifest.json`，页面不维护第二份清单；方向键在各境之间切换。品牌规则见[品牌架构](../../../../docs/design/presentation/brand-identity.md)，素材操作见[品牌素材指南](../../../../docs/guides/brand-assets.md)。

开发使用和扩展步骤见[语义图标指南](../../../../docs/guides/semantic-icons.md)。`catalog.mjs` 的 `createReviewCatalog` 同时供开发服务和静态构建投影当前共享 owner；Vite 加载原生预览与主题运行时，不维护第二目录。

构建可分享的静态快照：

```sh
pnpm icons:build
```

指定输出路径：

```sh
node apps/desktop/scripts/icon-review/build.mjs --out .local/icon-review/site
```

静态浏览器构建显式固定生产 `NODE_ENV`，让 React 的 JSX runtime 不依赖 Node 全局变量；不在页面注入 `process`。发布前执行真实产物的无 Node 启动回归，并在发布地址实际核对目录就绪和交互，资源请求成功不能替代页面启动。

构建消费共享 `getSemanticIconCatalog`，页面使用 `createSemanticIconElement`、共享 sprite、根主题 runtime 和原主题文件 schema。静态构建把品牌与头像图片作为文件放在页面旁边，按相对路径引用，避免把大图内联进脚本；构建产物里出现 `import.meta` 会直接报错。生成文件留本机，用 amux Capsule 常驻发布：首次 `amux capsule create`，之后对同一个页面身份 `amux capsule update`。

可选 `--context <先前 catalog.json>` 只保留同语义 ID 的中文审阅说明；图形、默认映射、目录与当前引用重新取自源码。静态引用是审阅线索，不证明某一 Run 状态或全部动态消费。

页面草稿存在浏览器 localStorage 的 `agentmux.icon-review.v1` 键下，导出的修改包也使用这个 schema：修改包保存用途、备注和历史，完整主题导出用于 Settings 导入。预览只作用在演示页，不写入产品配置。

实例模拟提供共享 `animation` 预设与颜色参数，默认静态。它只改变上方样例：基础五组之外，按共享设计补充所选预设的适用用途。目录、标题和历史保持静态；模拟参数不保存进草稿或主题文件。动效样式直接复制共享 owner，遵循系统减少动画设置。

“静止与动效”从共享 `AUTHORED_ICON_DESIGNS` 自动列出全部项目自绘，包括尚无语义用途的图形。可搜索名称、设计说明或用途；选择后查看 12/16/24px 静止轮廓与同源动效设计。仅所选图形播放：循环可暂停，单次反馈可重播，关闭预览即停止。保持静止的图形说明原因，不强行加动画。

预览将“目录原图”与“当前主题与草稿”分开：目录演示复用原可信几何、部位及共享样式；真实语义用途使用原 native 主题投影，可跳回用途编辑。演示不会替换用户选用的 glyph/paths，也不表示业务动作已发生。选择、播放、暂停与重播只保留在内存，不调用草稿保存，不改变修改记录、主题文件或存储 key。

工作台包含品牌、图标概览、用途矩阵、自绘与动效和 Mote 图标五个视图；实例参数实验默认收起，给目录留出空间。当前视图保存在 URL fragment，源码刷新后仍可回到相同视图。Mote 演示挂载原 `MoteIcon` 和 `observeMoteMotion`，离开视图即释放；主题明确覆盖的图形与路径沿原解析保持。已绑定自绘的动态演示通过真实语义投影呈现当前主题，包括书写图标的局部模型。

用途编辑同时对照目录默认和当前主题的 12/16/24px 静止图形，搜索也包含当前主题实际选择的字形。源码引用与自动刷新共用扫描范围，包含 Desktop shared 的 Toolkit 等选项映射；这些引用是来源线索，不是完整动态调用链证明。

`future-designs.json` 保存尚未采用的设计草案与定义来源；晋升候选在 Mote 专页比较，其余六份概念草案保留在源文件中，不属于产品图形库，不进入选择器或主题文件。采用草案须另沿真实语义、消费者及验收流程推进；工作台中的拟议 ID 不是已注册语义。

Mote 图标视图在同一页比较当前 Agent/Mote、Agent 体量、当前主对话角色 Leader 与晋升动作候选，沿 `#mote` 进入。Leader 沿共享 `object.mote-main` 语义、主题覆盖和产品主对话入口呈现；尚未采用的晋升候选保存在设计草案源文件中，不注册为生产语义或进入主题导出。下方继续保留真实组件的局部交互预览。
