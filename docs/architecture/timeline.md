# 时间轴组件与 Desktop 接入

[独立包的用法](../../apps/desktop/src/renderer/src/timeline/README.md)从毫秒时间、区间和标记开始。本页解释 Desktop 如何把同一套几何能力接到两种不同的历史上。

| 从界面追到来源 | 谁有权说明这件事 | 设计依据 |
| --- | --- | --- |
| Focus 片段在做什么 | 工作区间取自原 Run 的观察，摘要取自同轨已读消息。关注访问另有自己的时间 | [历史与内容](../design/behavior/focus-context.md#时间轴的事实窗口与历史) · [片段与标记](../design/presentation/focus-context.md#片段与消息标记) |
| 箭头连的是哪两段 | 原始创建、派生或通信事件给出双方，工作史决定落点 | [关联与追踪](../design/behavior/focus-context.md#片段间的关系与通信追踪) · [连线呈现](../design/presentation/focus-context.md#连线与逐封追踪) |
| Goal 哪次尝试有了结果 | 该次尝试的派发、报告和核验记录。时间位置不判定任务通过 | [执行时间轴](../design/presentation/goals.md#执行时间轴) |
| 为什么放大后 Focus 的数字拆开了 | 包按可用宽度计算标记位置。记录身份、角色与选择归宿主 | [标记分组与原文](#标记分组与原文) |

## 独立包与宿主

[时间轴包](../../apps/desktop/src/renderer/src/timeline/package.json) 独立构建。根入口不依赖 React，React 19 和样式分别从 `/react` 与 `/styles.css` 导入。Desktop 在工作树内直接消费同一份源码，保持原构建路径。[打包校验](../../apps/desktop/src/renderer/src/timeline/scripts/check-package.mjs) 在包外离线安装实际归档，先以无 React 环境调用根入口，再验证两种严格 TypeScript 解析、样式和服务端渲染。[发布前检查](../../apps/desktop/src/renderer/src/timeline/RELEASING.md) 分开核对产物、授权和目标作用域。

包只接收宿主给出的窗口、几何和成员。接入新视图时，先确定时间范围和记录的稳定身份，再决定可见文字、命中动作与键盘顺序。不要把阅读请求、消息协议、工作状态或媒体缓存带进包。

## 两种时间窗

Desktop 负责格式、时间窗口、原始记录和选择。[比例适配](../../apps/desktop/src/renderer/src/lib/timeline-scale.ts) 向两个工作面提供 `timePosition` 与 `timeAtPosition`。把窗口内过去的时间归一为从左至右的 `u ∈ [0,1]`，指数位置为 `expm1(k·u) / expm1(k)`，逆向使用 `log1p`。按档位预先求出使右端斜率等于倍率的 `k`。Focus 的过去范围放大同一倍数，参照点两侧的时间精度连续。Goal 使用完整范围。线性沿用原等距投影。工作区间和排期均先裁剪绝对时间，再分别投影两端。指针在标尺反查真实时刻，已知记录直接用原时间。[比例控件](../../apps/desktop/src/renderer/src/components/TimelineScaleControl.tsx) 分别订阅工作面偏好 `timelineScales.focus` 与 `timelineScales.goal`。只保存倍率，沿用 Desktop 的工作面持久化与恢复路径。

[Focus 时间窗导航](../../apps/desktop/src/renderer/src/lib/use-focus-time-navigation.ts) 统一处理滚轮、档位、显式定位与返回。定位时用标尺的逆映射比较各档可用时长，仅在用户发起操作时求两侧相等的像素留白。返回前取消待保存的手势，避免延迟写入覆盖已恢复的窗口。

[日历刻度](../../apps/desktop/src/renderer/src/lib/focus-timeline-ruler.ts) 每个已挂载标尺最多保留十二份本地日期的网格。键含解析后的时区、模式、实际步长、相位和民用日期。平移复用日期内的候选时刻，按新窗口筛选、定位并测量文字。自由模式始终从当前屏幕坐标反查。日期缓存不含会话信息，不写入数据库。

## 工作区间与内容

[Focus 片段规则](../../apps/desktop/src/renderer/src/lib/focus-work-clips.ts) 分开处理原消息、工作区间和封面。未打开独立阅读窗的轨道只将当前来源的用户和助手消息交给 Core 做会话投影，工具输出不进入片段摘要计算。紧凑投影保留原问题的 Run、自动触发排除标记和回复的结局。片段和消息标记共享一次 Core 摘要投影。只有已确认作者、内容可展示的消息能补充标记，其他 Agent 的输入只贡献标记和对话摘录。原消息对象、来源和流代次未变时复用结果。点击只把组内的原记录地址交给同一 Context、Runtime 和 Session 的阅读窗，逐条核对采集 ID 与时刻，完整匹配后显示原文。缩放和悬停不新增历史读取。阅读窗打开后以其记录为准，空窗也不混用其他来源。`focusClipCues` 从已读记录提取有归属的短摘录和惰性图片引用，`focusMessageCues` 按原记录 ID 保留逐条入口。未署名的回复快照仅作为候选文字，不申请图片、不进入对话计数或追踪。`matchFocusClipCues` 只接纳区间与 Run 可唯一匹配的材料。`focusClipStory` 分别选择摘要、封面和按时刻排列的预览帧。纯图消息不会遮掉说明任务的提问。图像只与各自来源绑定，不根据同段出现推断问答关系。

[片段摘录](../../apps/desktop/src/renderer/src/components/FocusExcerpt.tsx) 只解析有 Markdown 特征的有界消息。静态排印和短标题共用解析结果，标尺宽度变化无需重新解析相同的可见摘录。原文和媒体资格由记录来源决定。

[窄片段标题](../../apps/desktop/src/renderer/src/lib/focus-clip-caption.ts) 在 Desktop 从纯文字摘录选取连续原文。按片段对象弱引用缓存当前文本的候选词和各宽度档的结果。缩放复用已有宽度档，不读 DOM 尺寸，不重做消息投影。共享时间轴库只负责时间与空间的映射，不解释对话。悬停、可访问名称和查找仍使用原内容。

[Goal 执行时间轴](../../apps/desktop/src/renderer/src/components/GoalExecutionTimeline.tsx) 使用原尝试的请求、报告、执行人和核验项，只有打开预览才统计核验项。Goal 复用时间映射和标尺，事件入口由本地的 `timelinePoints` 排布。相邻事件共用入口时优先保留报告的锚点，为胶片留出空间。每项事件的时间不变。[胶片组件](../../apps/desktop/src/renderer/src/components/TimelineFilm.tsx) 复用已有可见帧和缓存。指针移动更新局部播放头，切帧时才换图，不触发会话查询。缩略图、头像、文字和悬停选择均不写入 Runtime，也不新增 JSON-RPC 或 CLI 能力。

## 标记分组与原文

组件包只负责标记占位和成员顺序。Focus 为同一命中区选择角色叠标或计数，展开时才挂载组内可见行、少量近邻和键盘活动行。选择来自压缩投影的成员时，[记录路由](../../apps/desktop/src/renderer/src/lib/focus-timeline-records.ts) 在原阅读来源中按采集记录引用与时刻核对整组，保留具体选项。检索定位与鼠标选择共用原文入口。

[标记排布](../../apps/desktop/src/renderer/src/timeline/src/markers.ts) 以轨道的 CSS 像素宽度和原始位置为输入。Focus 先用 [消息索引](../../apps/desktop/src/renderer/src/lib/focus-message-markers.ts) 取出窗口内的记录，再把百分比转为 0 到 1 的比例。返回值有三种用途。

| 值 | Desktop 怎样使用 |
| --- | --- |
| `fraction` | 放置可点击的入口，给相邻入口让出空间 |
| `anchorFraction` | 指回分组锚点的原位置。检索定位某一成员时仍取该成员自己的时刻 |
| `members` | 沿输入顺序打开原记录。重新布局后，组号、屏幕位置和组内序号都不能代替原记录地址 |

[Focus 轨道](../../apps/desktop/src/renderer/src/components/RecentFocusTimeline.tsx) 由成员计算数量、角色和检视内容。记录组按一条轨道的空间形成，[通信合线](#片段之间的连线)则同时核对两端的片段与距离。读某条消息、沿原信追踪、回看同轮提问各自核对来源，不能用同组或同段推断回复关系。

[消息标记](../../apps/desktop/src/renderer/src/lib/focus-message-markers.ts) 沿真实时间布局，作者身份与消息角色分开解析。[头像](../../apps/desktop/src/renderer/src/components/FocusSpeakerAvatar.tsx) 复用原来源可用的身份资料。[相邻发言](../../apps/desktop/src/renderer/src/lib/focus-message-context.ts) 从已排序的可见标记向两侧有限查找，数量组只取组内节选。其他 Agent 的发言经 `focusPeerExcerpt` 单独提取，不进入工作摘要。[片段检视](../../apps/desktop/src/renderer/src/lib/focus-timeline-event-facts.ts) 分开提供摘要、对话节选和时间边界。

[移入保护](../../apps/desktop/src/renderer/src/lib/focus-preview-transit.ts) 在指针离开标记时读取一次浮层边界，向浮层移动期间暂缓关闭和切换。[记录窗](../../apps/desktop/src/renderer/src/components/FocusMessagePreview.tsx) 在同一已读列表上检索、筛选和虚拟化显示。大窗由视口确定尺寸和中心，虚拟列表首次测量即可取得可用空间。只有紧贴消息的预览需要持续追踪标记的位置。`Other agents` 和轨道角标共用 `focusMessageVoice`。选中后沿原记录与原读取端口呈现共同正文。阅读范围见[共同消息的有界阅读](../design/behavior/focus-context.md#共同消息的有界阅读)。

## 片段之间的连线

[FocusRelationScope](../../apps/desktop/src/renderer/src/components/FocusCardRelations.tsx) 共用参与者窗口。卡片按选择投影，时间轴沿用轨道可见性观察与上下两行预热，只为当前可见范围、选中和追踪的参与者订阅，每人最多读最近 50 个事件。按原 Host、日志代次和 MID 合并两端的同一封信，追踪仍读取原参与者的完整已载入线程。创建与派生只取直接记录，当前轨道与保留历史轨道都按原身份匹配。历史轨道只解析已载入的关系，不增加读取权限。

[时间轴关系](../../apps/desktop/src/renderer/src/components/FocusTimelineConnections.tsx) 保留轨道顺序。两端轨道能唯一定位、时间窗内也有事件时，才测量图层、视口和标尺，再核对两端纵向可见性。每轮共享一次测量。没有候选时仍清除旧线和滚动检查范围。主动跳转时可单独查找范围外的原轨道。[通信投影](../../apps/desktop/src/renderer/src/lib/focus-timeline-messages.ts) 按原消息证据去重后的事件时间排序，复用卡片的双向计数。

[片段定位](../../apps/desktop/src/renderer/src/lib/focus-timeline-anchors.ts) 用原信时刻、Run 和半开工作区间找发送端。目标时刻按确认的直接输入、原信对应的通知提交、投递、同时工作依次取证。收件输入必须匹配 MID、双方和接收 Run。直接创建或派生用父 Run 和创建时间找起点，用子 Run 与未裁剪工作史找首次工作。两端按同一标尺分别投影。只有实际落在同一对片段且两端相距都小于 10 CSS 像素的相邻消息才共用一次布线，方向相反时交换端点核对。保留首条的几何和各成员的事实，未找到唯一落点时省略该箭头。

[跨轨走线](../../apps/desktop/src/renderer/src/lib/focus-timeline-route.ts) 只在两端可见时考虑中间泳道。在一轮定位中，各跨越行共用一次整理的可见区间，用工作时刻、共享标题宽度和消息显示位置找空隙，无需逐段测量排版。

每对轨道先合并障碍区间，再按消息时序二分查找两侧可用落点。以两个端点的横向范围为基准，额外绕行不超过标尺宽度的 20%（限制在 30 至 90 CSS 像素）。超出时就近穿行，在中间片段和标记处裁去线条、高光及命中，复用同形状的 SVG 裁剪区域。相邻消息共用一个转角时，优先错开竖段和横段。鼠标经过时使用缓存的泳道与外侧留白坐标。多条命中区相交时先检查曲线的实线底描边，再按原顺序检查扩展命中区。片段或分组事实变化使对应命中失效。滚动复用同层几何，越过可见边界才重新定位。

[工作观察](../../apps/desktop/src/renderer/src/lib/focus-work-history.ts)先在原 Host 和 Session 内按记录 ID 合并，按时间保留最近 200 条，再进入面板共享的 200 条预算。超限时同步裁剪原身份索引，保留前驱 ID 供 Core 判断缺口。重复收到同一批过早的观察不会挤掉较新记录，也不重新发布相同的保留结果。多个来源合计超限时仍按分区释放，选择或固定的对话帧独立保留。

屏外短历史复用不可见按钮的 React 元素，保持原生键盘顺序和逐段命中。跨过左边界的片段仍更新读数起点。长历史每轮只查询一次区间索引。投影与屏外按钮共用命中项，只有原区间、次序、裁剪起点和消息组都不变时才能跳过屏外轨道重绘。固定时间锚点缩放时，标尺、当前时间线和运行按钮共享同一位置。屏外轨道只需判断当前时刻是否进出窗口，两个标记直接订阅位置。存在工作缺口、当前工作或关注访问时，仍按最新窗口计算避让和区间。通用样式按控件语义选取元素，避免使用全局匹配内联样式属性的选择器，减少缩放时的位置变动触发额外样式匹配。正文查找的两种高亮只匹配 ReadingFind 登记范围所在的内容区。Desktop 的文字选区从根元素继承主题，缩放中的片段无需逐个匹配这三条全局伪元素规则。[共用绘制组件](../../apps/desktop/src/renderer/src/components/FocusConnectionDrawing.tsx) 统一绘制线型、箭头、悬停和键盘提示。Goal 消息方向复用 [FocusRelationMark](../../apps/desktop/src/renderer/src/components/FocusRelationMark.tsx) 的通信标志，来源为该次尝试的原始派发和回报。新增使用箭头的界面按同一关系语义复用这两个组件，不能用任务依赖推断创建或通信。上述投影不修改 Core、JSON-RPC、CLI 和 Runtime 事实。

[连线路径](../../apps/desktop/src/renderer/src/lib/focus-timeline-route.ts) 按帧共享行缝的占用范围，每层只记录已用横坐标的包围区间。通信按原发送顺序排列。先排除整组都在窗外的消息，再用二分查找定位窗口内第一封。仅遍历命中部分，包含左右边界上的全部同刻消息。窗口位于两封信之间时也跳过测量。相邻轨道长线直接连接两端。跨行端点近乎对齐、通道畅通且箭头和相邻线有足够空间时直接连到目标，不预留横向折返。片段、头像或相邻连线占用通道时才为避让选择侧向路径。

指针首次在当前连线投影中命中测试时才建立空间索引。同一投影复用索引，换投影后按需重建。键盘聚焦直接定位原线，不依赖指针索引。只有可见及预热的轨道向浏览器提示复用消息头像的合成层，每轨最多 12 个。可见区域外的轨道仍按时间窗维护数量组和键盘顺序，进入预热范围或获得焦点时再绘制头像。隔行直连沿用已有障碍索引，检查两端横坐标之间的完整区间，折线路径只用于留白不足、近邻冲突或需侧向进入的端点。

时间轴沿用已布局的连线和可见端点。工作片段、单条提问和收件标记复用现有命中层，按可见原信关联，不从标题或屏幕距离推断关联。检视只更新变化的端点标记和连线强调，不因指针跨过同一片段而重算几何或请求原文。

## 追踪与检索

[记录标题和摘录](../../apps/desktop/src/renderer/src/lib/focus-record-summary.ts) 属于 Desktop。发言人、记录角色和可摘录内容分别取自共同对话投影与片段规则。通知的标题只描述来信来源，不改写系统作者。通信投影在既有收件证据上按 Host、接收 Session 与通知 ID 索引原信，按 MID 去重。来源不符、缺少来源代次或缺少原信引用时不补作者。摘要只消费已有数据，原信仍需主动读取并通过原来源校验。

[时间轴通信索引](../../apps/desktop/src/renderer/src/lib/focus-timeline-mail.ts) 仅连接参与者窗口里的去重原信与已挂载轨道实际使用的记录。收件轨道、消息身份、发送 Session 必须唯一，原生合并还要核验输入采纳关系。片段、追踪和检索复用同一份投影。按轨道订阅，来源变化只失效本行与去重后的对端。未来收件由既有时间轴时钟重新判定。平移和缩放不重读正文。

[通信追踪](../../apps/desktop/src/renderer/src/lib/focus-communication-trace.ts) 仅在主动追踪时从同一观察主体、Host 与来源代次下的线程提取步骤。保持原信键和消息事件顺序，几何投影只决定端点是否可见和收件依据。原文复用协作视图的来源核验。选择仅驻留在时间轴，关闭即释放，无持久化、JSON-RPC 或 CLI 变更。

[提问回看](../../apps/desktop/src/renderer/src/lib/focus-question-trail.ts) 只在主动打开提问时计算。先从当前阅读来源按范围、Runtime 与展示轨道取已观察的工作记录，再核对原执行 Host、来源 Host 与 Session。原生轮次还须核对 Provider 和原生会话。缺少轮次时复用片段的 Run 和区间匹配规则。定位栏仅保留原记录地址、时刻与修订，刷新后从原页重解，失效项不以附近消息替代。已核的原生输入可定位，摘录仍经过片段与来信的可见性判断。

普通检索和提问回看共用地址解析。只接受页内唯一、时刻和修订一致的原记录。提问回看还须确认首项仍为原问。切换来源、Runtime 或阅读锚点会退出旧定位。[轨道连线](../../apps/desktop/src/renderer/src/components/FocusTimelineConnections.tsx) 用已核对的收件对象找到唯一消息键，[线程阅读](../../apps/desktop/src/renderer/src/components/FocusCommunicationTrace.tsx) 在原通信中核对它的线程。收发双方对同一封信的观察只进入一个窗口，优先收件方。已打开的来源在仍可核对时保持不变。可见箭头的合并、切分和隐藏不决定线程身份。切换离开入口步骤时同时撤销从该步骤打开的线程。没有证据的普通搜索结果不提供该入口。

[检索定位](../../apps/desktop/src/renderer/src/components/FocusTimelineFind.tsx) 持有临时命中身份和返回位置，正文始终由原阅读窗持有。时间导航负责保存和恢复视野，临时展开的行不增加观察需求。索引和定位均为 Desktop 只读呈现，不新增持久状态、JSON-RPC 或 CLI。

## 连续平移与缩放

[区间索引](../../apps/desktop/src/renderer/src/timeline/src/intervals.ts) 缓存每对相邻子树覆盖的起止时刻。查询时跳过与窗口不相交的整段，保留输入顺序、原对象和两端恰落在窗口边缘的事件。时间顺序且互不重叠的区间查询成本为 O(log n + 命中数)，交错或大量重叠时最坏仍为 O(n)。[Focus 标记](../../apps/desktop/src/renderer/src/lib/focus-message-markers.ts) 按原消息页的对象身份弱引用索引，页替换时重新读取时刻，检查是否存在记录可在首次命中时停止。工作轨道在累计 32 段后索引，进行中的结束时间只在裁剪时从当前时钟取得。读取预算、原始时间和来源仍由宿主维护。

访问记录按事实版本与观察时钟排序，再按窗口二分查找并保留左缘之前的相交访问。平移与缩放共用 180 ms 的停手保存，`pagehide` 和卸载提交最后选择。项目分组消费原始创建索引的直接边，当前端点按已解析的身份核对，保留历史按原 Host 与 Session 核对。分支只改变可见顺序和左列缩进。

Focus 先按时间边界筛选访问，窗口内的记录集合未变时复用分组。项目概览仅合并同一基线上的工作笔画，缩放时从首个相交区间开始绘制。当前工作只延伸到观察时钟，已知结束沿用原记录，未知终点保留为点。各轨保留原片段、原身份与独立命中。离屏轨道在窗口成员、裁剪起点和读数不变时复用按钮，重新展开时以新滚动区观察可见性。

同轨可见工作区间达到三个时，[Focus 工作轨道](../../apps/desktop/src/renderer/src/components/RecentFocusTimeline.tsx) 调用 `timelineRowBounds`。短历史的左右两端共用一屏预留范围，整体宽度最多两屏。`place()` 只把可见部分交给片段按钮。边界在预留范围内移动时，内部片段沿用原有局部坐标。平移更新容器和发生裁剪的端点，超出预留范围或跨度变化时重新布局。指数窗口有内锚点且两侧斜率连续时，用固定原始起终点之间的指数比例作为历史段局部坐标。平移只改变容器的起点和宽度，锚点以后的端点仍按右侧线性映射换算。越界、退化、斜率不连续或容器过宽时逐段投影。时间事实、焦点和检视仍绑定原区间。轨道源组件保留 Session 订阅与工作区间索引。窗口变化由投影组件消费，轨道事实稳定时无需重跑源组件。[消息控件](../../apps/desktop/src/renderer/src/components/FocusTrackMessages.tsx) 随窗口内的消息组挂载和释放[作者订阅](../../apps/desktop/src/renderer/src/components/FocusTimelineSpeaker.tsx)。每条轨道仅保留当前窗口内一轮分组的计数、原记录引用和阅读标签，按首条记录对象查找上次投影。跨窗口不积累重叠组。头像与角色图标也随该组复用。组内对象及次序一致时才复用，轨道名称、时间格式、作者解析或摘录来源变化即重建。位置、遮挡、查找和交互仍按当前窗口计算。[轨道投影](../../apps/desktop/src/renderer/src/components/RecentFocusTimeline.tsx) 每次只计算一份窗口内的消息组。概览以同一份分组的原始锚点更新刻线，独立于屏外按钮的绘制。消息组和成员顺序未变时，屏外轨道可以复用按键入口。窗口边缘和合并边界都以当前投影为准。

Focus 在指数缩放时按行更新片段位置。对具备共同坐标系、按时间排列且互不重叠的 3 到 16 个可见片段，时间轴模块将间隙和片段排成成对的网格列。每个按钮只占一列，保留独立的原始时间、最小命中宽度和键盘顺序。列数上限控制亚像素取整的累积偏移。更长或交叠的行仍逐个定位。标尺每次解析当前系统时区，日期输入沿用相同锚点、时区和草稿的结果。每种语言和时区下，片段的简短时间标签最多保留 256 项，刻度与消息的时分秒和详细时间标签各自最多保留 1024 项，覆盖一分钟间隔的密集标尺。缓存不含会话、消息或屏幕位置。

项目概览在轨道绘制边界之外，收起轨道时仍按实际时间更新。每个项目把工作线和在线点各绘制为一条 SVG 路径，同次提交的轨道变更在一个微任务中汇总。卸载时撤回对应贡献。访问、消息和缺口保留各自的悬停颜色。日期标签按语言和时区最多复用 256 个时刻。

记录数变化只更新数字和已打开的身份详情。记录从无到有或清空时，身份栏才需要调整排版。本地作者没有外部资料时，重新进入可见区应复用空的资料快照。

固定高度的轨道内容、身份栏、时间区域和移动片段组分别使用 `content-visibility: auto`。每个面板共享一个 `IntersectionObserver`，在视口上下各预留两行。其余行继续计算工作边界、概览和可访问名称，推迟片段的位置样式与文字、胶片排印。时间窗口移走再移回时，已判定在屏外的轨道沿用上一次交叉观察结果，直到新回执、查找定位或原生聚焦。聚焦时在捕获阶段恢复按钮内容，让同一次焦点事件触发检视。没有观察器时直接完整呈现。浏览器是否采纳提示不影响时刻、焦点顺序、命中和数据更新。Goal 按原始记录复用时间范围、事件顺序与概览，在可用宽度变化时重排标记。

标尺使用独立布局边界。字体实测和标签避让仍在绘制前完成，避免标题偏移反过来触发外层网格布局。连续缩放应分别测量带连线与无连线的窗口，核对逐帧时间、窗口错位和附加读取。

[Focus 列表](../../apps/desktop/src/renderer/src/lib/focus-context.ts) 批量接收 Session 更新时，未变化的 Session 若仍使用同一时间轴集合，就复用已知的消息数组引用，继续核对来源、版本和流代次。时间轴集合重新发布时，即使单条时间轴对象和版本未变，也要核对消息数组是否被替换。
