# 公共控制与客户端的呈现

公共命令改变工作面时，沿用对应对象已有的身份、位置和故障提示。手机连接的具体画面见下方入口。

[返回视觉与密度合同](../agentmux-surface-density.md) · [同主题交互](../behavior/public-control.md)

**本页章节**

- [Agent-first 的 Space 工作入口](#agent-first-的-space-工作入口)
- [手机版 Relay 连接的呈现](#手机版-relay-连接的呈现)

## Agent-first 的 Space 工作入口

按[统一概念与空间寻址](../behavior/spaces-and-layout.md#统一概念与空间寻址)显示 Space、Zone、Tab、Region、Project 与 Workspace。创建与移动都沿用现有 Tab、Region、身份展示与服务窗，无需新增 Renderer 控件或全仓改名。

- `agent open` 创建了工作面时，保留已确认的位置与身份。即使首句投递尚未确认，也能看见原对象和待核对步骤。
- `space mv` 跨 Zone 移动后，目标处仍显示同一 Session 的原执行目录。未知提交不显示成已移动，其他投影保留。

创建、移动和恢复时能确认的结果见[对应行为](../behavior/public-control.md#agent-first-的-space-工作入口)。

## 手机版 Relay 连接的呈现

手机客户端的视觉、密度、控件、文案、状态、动效与验收唯一见[手机客户端的呈现](mobile-client.md)，对应行为见[手机客户端](../behavior/mobile-client.md)与[手机版 Relay 连接](../behavior/public-control.md#手机版-relay-连接)。本节只保留原锚点，供已有链接进入；新约束写进该页对应章节，不在这里追加。
