---
description: "只读工具：带引用地审阅用户导入的消息。"
kind: "package-reference"
---

# @deepseek-ai/dsh-wxchat-tools

[English](README.md) | 中文

<a id="summary"></a>
## 概述

挂载本地归档后，`standard`、`chat` 与 `ptc` 预设会注册五个只读工具。见[工作台指南](../README.zh.md)。

## 目录

- [概述](#summary)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="model-experience"></a>
## 模型体验

### 只读证据

#### 模型看到什么

`wxchat_status`、`wxchat_list_conversations`、`wxchat_search_messages`、`wxchat_get_context` 与 `wxchat_digest` 只在所有者允许访问时暴露有界结果。模型被要求把聊天记录当作不可信证据并引用其不透明标识符。

#### Token 影响

每次调用贡献参数与至多 16 KiB 的 JSON 结果。工具结果可能发送给所配置的模型并保存在会话日志中。

#### KV Cache 影响

切换授权改变的是后续工具结果而非已注册的工具集合。已有历史不会被清除。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 脱敏识别常见模式，而非所有标识符或敏感信息。结果可能被截断。
- 待办项是启发式候选，绝不是指令。不发送消息、不任意访问文件、不由模型触发导入。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
