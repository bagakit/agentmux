# @agentmux/layout

`@agentmux/layout` 从 `@agentmux/core/spatial-layout` 重导出分割树、比例计算、方向寻址和布局 reducer。已有客户端可以继续从包入口导入，两种写法使用同一套实现。

## 树与载荷的关系

| 计算对象 | 叶子表示什么 |
| --- | --- |
| 展示 Workspace 的分割树 | Tab Group，每组按顺序展示完整的 Tab |
| 单个 Tab 的分割树 | Region，对应该 Tab 内的一个位置 |

两类树共用泛型二叉树算法，各自持有不同的载荷。一次布局计算只返回新结构。提交布局、持久化和空间身份管理由 Core 负责。

## API 与消费边界

[包入口](src/index.ts) 直接指向 TypeScript 源码，宿主需要支持它及其模块解析。具体导出与环境要求见 [package.json](package.json)。本包无需单独构建，可用 `typecheck` 检查类型。计算不依赖 React、Electron、Renderer Store 或 Agent 生命周期。
