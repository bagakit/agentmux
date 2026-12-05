# Browser 展示媒体资源合同

本文说明现有 Browser 呈现接口如何绑定原页面、呈现 lease、媒体 capture 与输入位置。产品约束只由交互 SSOT[《多位置呈现、局部遮挡与输入交接》](../design/behavior/browser-workface.md#多位置呈现局部遮挡与输入交接)定义；视觉只引用[Browser 呈现约束](../design/presentation/browser-workface.md)。精确接口与运行期校验来源见 [Browser 展示媒体 ABI](browser-presentation-abi.md)，本文不保存另一份类型或任务流程。

## 页面、呈现与媒体分别由谁持有

| 对象 | 当前 holder 与边界 |
| --- | --- |
| 原 Browser 页面 | [BrowserViewManager](../../apps/desktop/src/main/browser-view-manager.ts) 的原 BrowserEntry／WebContents／view／Profile／navigation／viewport；foreign 展示不改资源 Workspace |
| 呈现身份 | 原公共 occurrence 的 `presentationId` 与准确空间位置或 inline 标记；BVM 只持实际注册的瞬态 lease，不建立第二持久位置目录 |
| requester | 真实受信 IPC 的 App WebContents／Session／当前主文档及其不可变的原生 `processId`／`frameToken` 身份快照；Renderer payload 不提供这些 Electron identity 或权限 |
| 媒体流与 tracks | [BrowserPresentationStage](../../apps/desktop/src/renderer/src/components/BrowserPresentationStage.tsx) 中原媒体 holder；一个 Browser 的 capture 可共享给多个 video，Main 持许可及失效事实 |
| 输入位置 | 原 Native view 的当前有效 lease；不因多个画面副本生出第二 viewport、导航或输入 owner |

正常导航或 reload 更新原 BrowserSnapshot 与活体画面，不能用首次 navigationId 绑死媒体流。区分原生来源和 requester 的失效。

- 替换或释放原 entry、view、WebContents 或 Profile 时按原资源撤销许可。Profile 切换成功 commit 后才替换资源，失败保留旧页与原授权。
- requester 主文档失效时收回该文档的许可。同一个 file opaque origin 不能证明是原文档。

## 登记、ARM、ACK 与撤销

**登记与取得媒体。** `AgentMuxDesktopApi.browser` 经 preload 和 `registerIpc` 的 `handleWithEvent` 到 BVM。Renderer 用真实 `getDisplayMedia` 取得流。App Session 的 display handler 只给当前 requester 主 frame 与文档的 pending capture 提供原页面视频。禁用 system picker，不授权同 Session 的其他 frame，不改变来源 Profile 权限。

- 错误主 frame、文档、Session、他方 opaque handle、已释放来源或没有合法可见正面积 geometry，只拒绝该次 capture。
- 已有可共享的 capture 时复用原 handle。新采集沿 BVM 的 `pendingPresentationCapture` 串行准备，避免没有业务 request ID 的 callback 串到另一来源。轨道准入后可继续下一次采集，无须等前一个页面收到画面。
- `armPresentationCapture` 对尚未显示的来源用当前可见 lease 补足缺失的正面积 bounds，将同一 view 暂放入隐藏、不取焦点的 `BaseWindow` 绘制。不创建新页、不取得输入 lease、不把页面搬到工作面上方。被动镜像不覆盖已有来源尺寸。

**确认与清理。** ACK 由受信 App holder 按原文档及 capture 报告。`ready`、`presented` 和 `stopped` 必须携带真实、非空且不重复的 track IDs。已准入后只接受同一集合。

| 回执或事件 | 对原资源的影响 |
| --- | --- |
| `ready` | 已取得轨道，释放共享采集等待位。仍须让准备中的来源可绘制。这一步不证明已收到页面帧。 |
| `presented` | 至少一个原 stage 从已准入的轨道收到可播放帧，可以结束临时绘制准备。 |
| `failed` | 以非空原因报告没有取得流，清理该次准备。不能据此宣称页面加载失败。 |
| `stopped` | 结束原 capture，不重启已撤销的 scope。迟到的流可以直接报告真实停止，不能先假报 ready。 |
| 撤销 | 结束原准备并通知原 holder。撤销、移除 DOM 或 ACK 无异常都不证明物理停轨。须实际观察 ended，requester 消失后无法读旧轨道时保持 unknown。 |

`finishPresentationCapturePreparation` 清理临时原生窗口，保留准备期间发生的真实选择，不再挂回已被替换或释放的来源。被动来源隐藏失败时脱离原生宿主，保留原页与显式选择的恢复路径。清理异常不能截断撤销通知或留下不可重试的 pending capture。

最初申请的 lease 隐藏或撤去时，其他可见消费者仍可使用共享流。因可见性回收时须等最后一个可见消费者撤去。媒体失败不阻止原页加载、导航或人工输入。失败与显式重试见[多位置呈现、局部遮挡与输入交接](../design/behavior/browser-workface.md#多位置呈现局部遮挡与输入交接)。

媒体与 input 位置事件只经独立 `BROWSER_PRESENTATION_EVENT_CHANNEL` 到原 holder。原 BrowserEvent 与 Store 实体 reducer 保持自己的职责；media revoke 不移除 Tab／Region。listener 只退自身，handler／lease 清理沿原 BVM／dispose，旧 scope 的迟到报告不能复活新许可。

## 可见性、输入与尺寸

一个 stage 的可见性变化只影响该位置；其他合法可见位置的画面和原资源继续存在。stage cleanup 不调用全 Browser 的 null bounds／release。原窗口预算沿实际可见 bindings 集合消费，不另建保活策略；隐藏及目录中的引用不增加 capture、fit、bytes 或 Reader 工作。

明确选择沿原 activation 将 Native view 移到准确有效的 lease。被动显示、render、hover 或恢复不凭首项夺焦点，不改变 Agent driving／humanControl、权限或 overlay lease。后台选择保留人工输入位置和 caret。第一击沿一次性的准备、提交和取消协议处理，未知输入不能自动重放。

- **尺寸**　被动 stage 按 contain 显示原画面。原生页面未直接显示、无输入冲突且 Agent 未持有输入时，由 `followLayoutHost` 核对页面自身的 `layoutHost: true`，或唯一可见且使用 Responsive 的 `layoutHost: 'sole'`。裁切后的可读范围不能缩改原页面尺寸，原 viewport 与 Native 几何 owner 仍然唯一。
- **覆盖**　只有 `native-coverage-changed` 匹配当前 lease 和 capture 才能据此让该位置的媒体预览让位。覆盖缺证时保留媒体恢复路径，不撤销其他可见位置的接收。

首次点击、IME、selection、clipboard、原页面正面积及普通恢复，各自需要对应的实际事实。stream 像素、source CDP、`selected` 或输入派发回执不能互相代签；媒体或输入未确认时保留原工作面与服务窗。研究工具的私有 props、mock API 或旧 candidate 不作为当前公共 ABI、已安装 App 或 Native 验收结论。
