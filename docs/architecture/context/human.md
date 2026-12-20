# Human Context

[身份与授权总览](README.md) · [用户身份连接器](connectors/human.md) · [阅读器行为](../../design/behavior/settings-and-observation.md#human-context-阅读与查找) · [公共协议](../../specs/connection-protocol.md#用户上下文渠道)

本人可以独立建立和查阅存档。[Host](../../../apps/host/src/context/index.ts) 从原配置读取 About Me，向 [ContextMux](../../../apps/host/src/context/amux/index.ts) 注入账号适配器和本机存储。资料分享控制称呼与介绍，头像、署名和联系人名称都不能确认外部身份。

## 从个人来源开始

[PersonalSources](../../../apps/host/src/context/human/sources.ts) 以连接器、账号和会话 ID 定位来源。显示名仅供本人辨认，平台改名不自动同步。客户端以修订核对所见状态，平台采集游标留在 Host。

| 要确认的对象 | 身份与变化 |
| --- | --- |
| 个人来源设置与进度 | `revision` 由单条来源记录计算。改名、策略或常规和日期进度变化均可能改变修订。存档跨度、最新预览与话题进度独立变化。 |
| 在途采集资格 | 启停采集、修改留存、切换后台检查或取消补查均更新 `generation`。改名和翻页保留代次。重新开启同一日期不能沿用旧确认。 |
| 已存消息 | 原来源与原生消息 ID 确认同一条消息。本机 `sequence` 指向一次入库版本。发送时间 `at` 固定为首次确认的原创建时间。 |
| 发言人 | [humanChannels](../../../apps/host/src/context/connectors/human.ts) 由连接器将账号映射为 `selfSenderId`。只在该来源与 `senderId` 比较。跨来源查重另用 `nativeAccount`。 |

## 存档身份与留存

[appendSignals](../../../apps/host/src/context/human/signals.ts) 将每条消息的当前版本保存在个人表或共享表其中一处。本人可查两表。普通订阅只查共享表，只有明确限制日期的授权才包括该区间的个人记录。个人补查不向普通订阅发布消息，共享采集须自行确认原件。

- **版本。** 迟到消息、编辑和撤回按入库顺序分配新序号。替换后的旧内容保留在本机，旧序号不能再点读为当前版本。撤回留下空内容标记，重放不能复活。相同版本重读可原位补齐缺失的展示字段，计入写入数，不覆盖原文、不另分配序号或回投 Hook。
- **个人展示信息。** 本人再次采集全文时，须核对原来源、消息 ID、版本、时间、发言人、类型和原文，提及列表也须相容。若原件由共享表持有，缺失的署名、消息类型和提及名称按当前序号单独保存在 `personal_signal_hints`。个人原件由共享表接管时也保留同版的私有信息。本人阅读时才能合并，不能写入共享正文、传给 Mote 或套用到后来的编辑与撤回。
- **附件清单。** 本人全文重读可补齐同一原件的部分附件清单。若新清单缺少旧键，只有连接器能根据同一份存档正文和实际留存的提及名称离线重算、且结果与新清单一致时才纠正。`UserContextChannel.resourceKeys` 不读取原资源，不依赖展示或旧清单。无法核对的冲突保留原记录。取件仍核对当前来源、原版本、留存和原生键。
- **留存。** 同源元数据策略即使在个人采集停用后也限制个人、共享及事件检测的新写入。连接器可以在内存中识别原生提及，入库只留下基础标识、类型、时间和版本信息。撤回也执行相同裁剪，保留删除标记，省略新取得的回复和话题关系。切换策略不追删旧内容。共享采集再次确认已存的相同原件时可以沿用。授权读全文不能补出从未留存的正文。
- **编辑与回读。** [Settings](../../../apps/desktop/src/renderer/src/components/settings/context/ContextHome.tsx) 按窗口持有授权、审批和规则编辑状态。单项与批量用[同一请求构造](../../../apps/desktop/src/renderer/src/components/settings/context/grantRequest.ts)保留已发请求。[写入协调](../../../apps/desktop/src/renderer/src/components/settings/context/grantReview.ts)只跟踪未决操作和受影响的清单。[清单读取](../../../apps/desktop/src/renderer/src/components/settings/context/useDeliveryPage.ts)分开提供最近显示的行与本次核实的结果。接收回执只更新同一行的接收版本，撤销确认移除原行，权限与后续动作仍由 Host 据原订阅判断。
- **共享清单。** [ContextStore.sharing](../../../apps/host/src/context/store.ts) 按未撤销的授权分页，关联个人设置、读取上限、规则和最近一条日历记录。未建个人来源、接收已暂停或 Home 暂不可用的授权仍在。查询走来源和授权索引，不读正文、不枚举平台会话、不唤醒 Home。接收状态见[暂停与恢复接收](mote.md#暂停与恢复接收)，投递需看[执行回执](mote.md#区分认领接纳与完成)。

## 采集进度与恢复

[HumanContext.collect](../../../apps/host/src/context/human/index.ts) 在平台认证后和入库前复核资格。[ContextStore.append](../../../apps/host/src/context/store.ts) 把消息和本页进度一起提交。并发请求只在同源且同类采集资格下复用在途页，等待结束后复核权限，需要另读时再检查请求的修订。错会话或分页无效均保留原进度。客户端按[页回执](../../specs/connection-protocol.md#采集页与恢复)判断能否继续。

| 操作 | 谁持有进度，失败后从哪里继续 |
| --- | --- |
| 常规检查 | 有时间窗的渠道在首个请求前保存窗口。失败重试不移动起点。续页失败可在渠道支持时重开同一窗口。[PersonalChecks](../../../apps/host/src/context/human/checks.ts) 只处理已开启后台的到期来源，每轮最多四项，通常一分钟后复查，未完页最快一秒接续。 |
| 日期补查 | 保存独立区间和游标，暂停常规检查，后台不代为续读。常规首页失败仍可指定日期。已有待续页或未完成的补查不能覆盖。补查完成或取消后接回原常规游标。 |
| 平台话题 | [beginTopic、topicPosition、appendTopic](../../../apps/host/src/context/store.ts) 按来源和话题登记独立版本。读取前与写入时核对来源、当前消息和登记版本，跨话题整页拒收。首查失败只释放自己的登记。续页更换版本，末页删除登记，迟到的首查不能复活旧游标。只能由本人继续或重开。 |
| 订阅与事件 | 同源实时订阅共享采集游标，每份订阅独立保存已阅位置。另有[事件检查游标](../system-ownership.md#automation)，个人阅读、补采和心跳同步都不能推进它。 |

## 按变化查阅

[Host](../../../apps/host/src/context/changes.ts) 在确认可见写入后按来源或授权发出变化提示。来源设置和采集按连接器、账号与会话区分。授权、规则和活动另带由原 Home 身份派生的范围标识和订阅号。提示不含正文、规则内容、路径或数据库游标。撤销事务提交后按原订阅号发出通知，后续读取详细回执失败不影响其他读者核对。监听失败不影响写入，重复确认同一活动不会触发回读循环。

原本机用户经 Unix 连接订阅 [`context.watch`](../../../packages/core/src/context/amux.ts)，CLI 入口为 `amux context watch`。初始空帧确认已接通，每条 `change` 只提示重新查询。Core 在打开与投递时核对原身份和连接。该订阅不承诺重放，不能用于判定授权或操作结果。

已阅位置前进时，Host 按原来源、范围和订阅号发出 `review`。默认监听仍收到 `subscription`。指定 `context.watch({ review: true })` 或 `amux context watch --review` 才区分两者。Desktop 向旧 Host 请求时，仅在接通前明确拒绝参数时用空参数重开一次，仍按授权变化核对合并提示。权限拒绝、断线和取消沿原路径处理。

[Desktop](../../../apps/desktop/src/renderer/src/lib/context-observation.ts) 在每个有读者的窗口共用一条连接。先挂监听再查原页，接通时补读，合并连续变化。读者离开或切换对象时丢弃旧响应，最后一个读者离开、文档导航或渲染进程退出时释放订阅。实际读取和写入沿用各自的原调用与权限检查。

[清单](../../../apps/desktop/src/renderer/src/components/settings/context/useDeliveryPage.ts)分别提供可展示的记录和可证明当前授权的结果。授权变更和重新接通立即撤下旧确认。采集、活动和已阅进度允许同一查询完成，再按返回页的成员合并补读。已阅只影响展示进度的订阅页、日历和从已阅位置起读的事件。显式游标和按原序号读取的审批原件与已阅无关。页外授权核对跟随已确认的成员，私有显示名按变化的来源精确查询。

[历史页](../../../apps/host/src/context/human/signals.ts)按来源合并个人与共享表的当前记录。默认按入库序号读变化。[聊天](../../../apps/desktop/src/renderer/src/components/human-context/inboxPages.ts) 按发送时间倒序，补采旧消息不挤掉新消息。两种相邻关系不可混用。

- **目录和聊天。** 来源页按键多取一行判断后续。每个来源沿两表的时间索引各取首尾合并为 `savedSpan`，无需解码全部记录。旧库首次打开需建立索引。`sentRows` 续页先取同毫秒更小的序号，再补更早时刻。定位按原序号找发送时间，向两侧读取，保留命中本身。
- **跨会话查找。** [search](../../../apps/host/src/context/human/search.ts) 按发送时间和序号合并两表中各来源的候选，只在当前可读的消息部件、链接和署名中匹配。不同来源分别保留出处。[续页](../../specs/connection-protocol.md#跨会话查已存消息)核对查询、来源和存档变化。定位和展开则在同一次读取内核对目标原件的版本，无关新增不妨碍打开命中。
- **本机话题。** 两表按来源、话题和时间建部分索引。优先匹配 `threadId`，缺失时匹配直接回复的 `parentId`。两者都没有的根消息按原生消息 ID 单查。[阅读器](../../../apps/desktop/src/renderer/src/components/human-context/savedTopic.ts) 合并已读的回复关系，时段外的回复只进话题栏。本机能归组不保证平台能[导入回复](connectors/human.md#读取消息和附件)。
- **引用组。** `referenceRows` 在同一条本机查询中按原来源与序号取当前记录，按原生键查父消息和根消息。独立话题句柄不能替代原件。只读取当条和确认关联的记录，复用原历史页的部件、人物、预算与 Hook 回执。客户端把补读结果绑定到当前窗口和所选版本，拒收过期结果，不移动主栏游标。参见 [referencesOf](../../specs/connection-protocol.md#查阅单一来源)。
- **跨来源变化。** [query 与 around](../../../apps/host/src/context/human/query.ts) 沿入库序号查当前记录和相邻项。仅 `query` 合并所选来源的副本。原生账号命名空间、用户 ID、会话 ID、消息 ID 和完整留存版本均相同时，保留最早入库的当前副本。按来源及原生消息 ID 查更早副本，跨页有效。原位补齐改变对象字段顺序不改变版本，数组顺序和字段值仍参与比较。单来源历史、原件引用、授权与进度各自保留。存档提及不能替代实时事件分类。
- **Hook 命中。** 倒序读取时，[describeRecordedHooks](../../../apps/host/src/automation-hook-journal.ts) 以页内序号查 `hook_hits` 索引，按原订阅的完整来源核对批次，额外查一条判断是否还有后续。旧表打开时补建索引。心跳、旧版本或同批次的相邻消息均不能替代命中。这里不会向 Core 或平台复查。[执行者查命中](mote.md#事件命中与执行授权)另验投递与读取授权。

## 个人资料与图片缓存

倒序正文按页累计原记录字节，超过 512 KiB 后取预览，截断项可按序号点读。连接器从本机全文投影[消息部件](../conversation.md#human-context-的消息正文和附件)，元数据与撤回没有正文部件。查询记录不访问通讯录或下载附件。

| 数据 | 写入与复用范围 |
| --- | --- |
| [会话头像](../../../apps/host/src/context/human/conversation-avatars.ts) | 本人常规采集或日期补查取得本页回执后才可刷新，按来源存储，只随本人目录预览返回。 |
| [发言人](../../../apps/host/src/context/human/people.ts) | 按连接器、账号和原生作者存储。仅为页内有全文的作者返回资料。旧库可直接使用消息署名。后台检查只复用本机署名。本人手动采集全文时每页最多补查八人，普通手动空页只考虑最近 20 条。别名与职务从同一批资料取得，在同账号及同一次观察下读取。缺少补充资料不阻断基础档案或正文。 |
| [图片预览](../../../apps/host/src/context/human/image-previews.ts) | 按来源、采集代次、当前消息序号和原资源 ID 复用。采用[静态图缩放](../../../apps/host/src/image-thumbnail.ts)，最多 96 张。命中不改写访问时间。版本移除、数据变更或代次更新时同步清理。 |

会话和发言人头像各保留最多 256 张，每张数据地址最多 16 KiB，每次返回合计最多 256 KiB。发言人补查独立于消息回执。写入前复核原来源和采集代次，提交后沿用原来源的 `collection` 通知。显式配置存储配额时跳过三类缓存写入。原有会话头像与作者资料仍可读，图片预览绕开持久缓存。[存储关闭](../../../apps/host/src/context/store.ts)会中止头像和发言人补查。补充资料失败不改变采集回执，预览缓存不可用时仍可按权限直接取图。

[messageResource](../../../apps/host/src/context/human/message-resource.ts) 在读缓存前核对调用者、来源启用状态、全文策略、代次、当前版本和附件标识。向平台取件、生成缩略图后再次核对。格式按文件头判定，未识别的按普通二进制返回。平台凭证、下载地址和临时路径留在连接器内。[读取条件与大小](../../specs/connection-protocol.md#正文与附件)由协议限定。

## 存储与还原

[ContextStore](../../../apps/host/src/context/store.ts) 在 `user-context.sqlite` 保存来源、渠道信号、订阅、事件与操作。打开时核对数据库身份文件、库内身份和 schema 版本。已用库缺失、替换或身份冲突时报告未确认，不初始化空库。

[首次建库和旧库升级](../../../apps/host/src/context/storage-identity.ts)分两次提交。先把原文件标识、初始阶段和新库身份写入同一个 SQLite 文件，再排他发布对应身份文件，最后将正式身份和业务表一起提交。中断后，只有原文件的创建记录与当前阶段一致才可按原身份继续。临时文件、复制的半成品和已用库的缺件都不能用来签发新身份。备份必须核对数据库和身份文件，未完成的创建记录不能作为完整备份。

[Host 的 Context 恢复源](../../../apps/host/src/context/storage-recovery.ts) 只覆盖该库、身份文件和 `mote-schedule-threads.sqlite`。跨库捕获可有缺口，还原只填补缺失目标。线程库可独立恢复，先于需要配对的数据库和身份文件处理。**从备份补回缺失的 Context 库**时，`disableRecoveredContextAuthority` 在发布前停用个人采集、将留存改为元数据、关闭订阅与规则并取消尚未提交的批次。用户须重新确认采集和授权。准备还原时先在私有副本停用旧授权，Core 记录处理后文件的摘要。发布后若回执丢失，同一操作可识别已写入的库并继续补齐匹配的身份文件。正常重启沿用原库，不执行这一步。

默认无固定配额。部署指定 `quotaBytes` 时，`inspectStorage()` 按 SQLite 主库已分配页报告空间、空闲页与超限状态。`runContextPage` 在事务内核对写入后的大小，超限则回滚普通新事实和进度，保留未决游标并报告问题。仍可保存撤回，空页可推进。暂停、恢复、撤权、批准、认领、投递回执和已阅等控制写不受限制。`compactStorage()` 只压缩库。撤订只使授权失效，删除历史事实需独立的已审留存策略。
