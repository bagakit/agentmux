# 独立 Agent 看图评审

每项 UI 改动都要在真实产品场景中操作和采图。由未参与实现的独立 Agent 逐张查看完整画面，按[审美验证要求](../design/behavior/shared-rules.md#agent-主观审美的端到端验证)判断是否满意并批准交付。实现者自检和采图脚本成功都不能代签。

## 选择场景并采图

按[受影响的表面](#各表面的场景要求)选实际操作，沿用已有 probe 与 fixture。记录候选及编译身份、尺寸、主题、操作顺序、关键状态和模拟边界。共享组件变更要核对真实消费者。保留完整 PNG、采集回执与评审记录，缺少场景先补齐。手机 Web 端用[独立采图入口](#手机-web-client-采图)。

对引导用户处理事项的界面，先看不带答案的原图，写下最先注意到的对象、现在轮到谁、点下去会发生什么，再核对原事实与操作回执。选一对进度相同、下一步不同的场景，例如子任务全部通过但分别待核验和已验收。筛选后再检查首项和动作目标。读图与回执不一致时，按[工作面引导原则](../design/behavior/shared-rules.md#工作面如何引导下一步)修正。

涉及[选中与提醒](../design/presentation/shared-rules.md#选中与提醒)时，把指针移到未选项，再用键盘移动焦点。深浅主题与窄窗中都应能指出当前项。持续动效另查运行、悬停和焦点暂停、移开续播、减少动态以及命中位置，单帧图不能证明这些行为。

### Desktop 的 Message Tool

发送与打断使用 [Composer 操作场景](../../apps/desktop/scripts/fixtures/agent-region-identity-menu/composer-visual.md)，邮箱导航与原记录使用 [Mailbox 阅读场景](../../apps/desktop/scripts/fixtures/agent-region-identity-menu/mailbox-layout.md)。场景说明包含生产入口、行为来源、操作和 preview 数据边界。

```sh
pnpm --filter @agentmux/desktop capture:visual --composer-delivery-owning
pnpm --filter @agentmux/desktop capture:visual --mailbox-layout-owning
```

这两条命令通过 preview API 操作真实 Renderer，不会打包、安装、改写产品源码或操作用户 Session／Run。核对输出的 `receipt.json` 和 `review.md`，注明实际覆盖的交互和私有变异。真实 CLI、Native 与整条产品链需各自取证。

`captureOnly: true`、`aestheticReview: not-performed` 表示审美尚未评审。交互断言和变异结果可为对应行为供证，仍须逐张打开 `review.md` 所列完整 PNG。

## 独立评审与复拍

独立评审者核对本轮截图与候选，按场景给出以下证据。

- 实际看过哪些图，操作后能看到什么，哪里看不清或状态缺失。
- 对照行为与呈现要求，指出任务主次、紧凑、对齐、留白、可读性与控件辨识上的具体问题及影响。
- 明确是否满意并批准交付。区分必须修正的问题与不影响批准的建议。缺图、证据不足或未获明确批准时，不能用测试、评分或问题级别替代判断。

| 评审结果 | 下一步 |
| --- | --- |
| 图不全、目标不可见或评审未完成 | 明确缺口，修复采集步骤或补看原图。保留健康 Agent 和工作面，缺证据不推断产品故障。 |
| 需要修正 | 保留原图和意见，修正后按同一场景复拍、复审，直到独立评审明确满意并批准。 |
| 批准交付 | 把结论、有效范围、建议及处理结果与本轮原图、复拍图和回执一起[留存](../process-directories.md#生命周期与回收)。 |

## 交付前核对

打包、`update:local` 或 `update:renderer` 前，交付 Agent 核对本次改动涉及的独立评审意见与处理结果，说明结论和边界。当前发布入口不会自动检查图审证据，发布命令成功不能填补缺口。

[打包时复用已有验收](macos-packaging.md#必要核对与触发式补查)。无关提交、只补评审记录或打包本身不触发重拍。原证据缺失或改动影响已评审的画面时，补齐受影响的场景。

## 各表面的场景要求

按本次改动核对通用要求和对应表面的必测场景。界面约束仍归各自设计专题。

- 宽窄视觉验收以实际工作面为输入，并核对健康 Run 没有因开合、尺寸变化或联动被停止或重复创建。
- 有开合或过渡反馈时，独立评审须实际查看操作中的中间帧，以及宽、窄和减少动态效果下的静态终态；只有动画声明或终态截图，不能证明连续反馈已达到要求。
- 受控图像、受控 Session、旧的空页面、CSS 数值或采图成功，都不能代替新设计在实际工作面上的结果。数据与真实进程恢复仍用独立的行为证据，不以截图代替，也不用截图冒称真实厂商材质或全部平台的效果。

### [Launcher](../design/behavior/workface-launcher.md)

- 测试与实际界面验证须包含默认或已保存目标的归档、长名称、窄 Region 和恢复失败，并核对创建目标、原草稿与健康 Run 都被保全。
- 宽、窄、矮 Region，Options 展开，scope 切换，Terminal 收起与展开，Browser 搜索，Note 编辑和 Mote 联动都要有可复查的实际状态。

### [Survey 与 Recall](../design/presentation/knowledge-workflows.md)

- 覆盖正常、窄、短窗口与明暗下的真实内容：多 Group／Tab／混合 Region，多条长 Topic 关系，来源项目，当前操作混合或未知，关联的添加或取消，保存未确认，以及非空管理；层级、滚动、命中、焦点、材料与内容清晰须一起可见。
- 覆盖 Notebook 的切换与创建浮层、树／卡片／图谱视图、空白与长文编辑、归档与来源；并核对 Survey 中已经没有知识模式切换、底部 Webpage 创建、条目动作、折叠图标 rail 与成果保存确认。

### 确认弹层与 Folder

- [恢复相关的确认弹层](../design/behavior/session-recovery.md)须从真实挂载的调用方打开。Stop、保留 Session、取消等场景采集完整的明暗、窄、矮、长对象名与忙碌画面。另留实际调用者、失败路径、实现变异触发断言失败与还原通过的证据。
- [Folder 图标的近期活跃色调](../design/behavior/spaces-and-layout.md#folder-图标的近期活跃色调)：以实际 Space Folder 行可见对应色调为准，受控图像和受控 Session 的测试通过不能代替。

### 手机 Web client 采图

从仓库根运行 `node apps/mobile/scripts/fixtures/mobile-product-redesign/capture-ui.mjs`，经受控 Chromium 操作真实 `MobileApp`。按[场景说明](../../apps/mobile/scripts/fixtures/mobile-product-redesign/scenario.md)选择尺寸、深浅主题及专项参数，核实模拟边界。默认采图无法覆盖所有路径。保留 `receipt.json`、`review.md` 与本次构建的完整画面。

按[独立评审与复拍](#独立评审与复拍)对照[手机客户端的呈现](../design/presentation/mobile-client.md)，结合切换、面板、输入和错误状态，核对主次、密度、对齐、遮挡与操作可达性。动效另取[真实渲染证据](../testing/strategy.md#动态视觉的浏览器成本验证)。

状态、提醒或动作变更还须经真实 `MobileApp` 消费者证明未知仍可见、恢复仍可达、触控与阅读空间仍保留，并用实际加载的变异证明改坏会变红。

iOS／Android 的输入法、系统键盘、安全区、前后台切换与 Safari 绘制需要设备证据。报告区分受控 Chromium、真机实测和未测范围。
