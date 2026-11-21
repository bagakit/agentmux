# Mote Threads 设置采图

使用真实 SettingsPanel 和已注册的 Threads 模块。配置来自隔离的 Renderer preview。先看 Mote 分组里的 Threads 与 Promotion，再沿内部、Club、外部和 Handson 的顺序阅读。浅色、深色以及窄窗均核对四类规则、项目侧和 Mote 侧的同一 Session，以及「Open Motes」原入口。

```sh
node apps/desktop/scripts/capture-settings-evaluation.mjs --sections mote-threads --modes dark,light --sizes 1280x860,680x760
pnpm exec vitest run --config apps/desktop/test/mote-thread-settings.config.mts
```

采图保留实际页面和编译回执，图审由独立 Agent 完成。专项测试点击真实设置导航与「Open Motes」，核对工作面入口、原设置和已有会话保留。Handson 的创建、接手续聊和持久关联沿[Handson 的项目关系与接续](../../../../../docs/design/behavior/motes-and-coordination.md#handson-的项目关系与接续)单独验收。界面约束见[Threads 设置与 Handson](../../../../../docs/design/presentation/motes-and-coordination.md#threads-设置与-handson)。
