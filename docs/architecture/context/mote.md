# Mote Context

[总览](README.md) · [Agent 身份连接器](connectors/agent.md) · [Human Context](human.md)

Mote Context 的主体是原 Mote。其[主对话和工作](../../../apps/host/src/mote-dialogue.ts)、[心跳与安排](../../../apps/host/src/mote-presence.ts)、通过自己的 Bot 收到的[外部事件](../../../packages/connectors/src/mote-chat.ts)各有原始记录。订阅他人的信息扩展了当前 Main 获准阅读的范围。取消订阅后，Mote 自己的对话和安排仍然存在。

[心跳入口](../../../apps/host/src/context/mote/index.ts)只消费已确认送达的原 Schedule 输入。来源、角色版本和 Session 必须匹配。保存 Main 后留在文件里的变更记录说明这个角色如何建立，当前资格按角色读取器确认的身份和版本判断。

一次心跳按有效订阅分页同步。有限并发的不同来源分别推进，每个来源单轮最多四页，剩余积压从已提交游标续查。重复通知共用同一次检查，检查期间到来的后续有效心跳合并为一次待执行检查。重开后由下一次真实心跳接续。角色读取或私有成员检查失败时，同一次输入可重试。已证实撤销的订阅可跳过。采集和 Main 阅读独立完成，读到信号后由 Main 明确推进自己的已阅位置。不为每条消息新增唤醒或计时器。开启事件规则后，检查结果可交给 [Automation](../system-ownership.md#automation) 生成日历记录。

私聊、群聊或对外共享的 Agent 不能借 Main 的订阅向其受众透露人的资料。关于哪些事件可以带入其他会话、何时需要询问创建者，见[主动感知与外部沟通](../../design/behavior/motes-and-coordination.md#主动感知与外部沟通)。
