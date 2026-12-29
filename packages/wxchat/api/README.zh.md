---
description: "仅所有者可用的 Typert 方法：本地导入、证据、附件与摘要定时。"
kind: "package-reference"
---

# @deepseek-ai/dsh-wxchat-api

[English](README.md) | 中文

<a id="summary"></a>
## 概述

`wxchat` Remote 使用 [API Gateway](../../../docs/api-gateway.zh.md)，并拒绝非所有者、非回环地址与远程受信机构的部署。它提供归档读取、仅所有者的导入、附件、授权与摘要定时，以及不调用模型的 `analyze` 会话概览。见[工作台指南](../README.zh.md)。

## 目录

- [概述](#summary)
- [方法](#methods)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="methods"></a>
## 方法

`overview`、`importBatch`、`listConversations`、`getMessages`、`searchMessages`、`getContext`、`digest`、`setAiEnabled`、`attach`、`media`、`transcribe`、`scheduleDigest` 与 `analyze`。`analyze({ convUid })` 在不调用模型的情况下聚合一个已导入会话（发送者、类型、按天、按小时、最近一周的候选项），会话不存在时返回 `wxchat/not-found`。

<a id="model-experience"></a>
## 模型体验

### 所有者发起的摘要

#### 模型看到什么

本地控件不发送消息。可选的每日任务要求模型调用 `wxchat_digest`，提示词中不嵌入任何会话文本。转写只使用已准备好的本地 SenseVoice 提供方。

#### Token 影响

调度在本地进行。每条投递的提示词及其工具结果在所选模型运行时消耗 token。

#### KV Cache 影响

一次计划运行会开启新的 Session。导入附件并转写不会改变已有的模型历史。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 只接受不超过 4 MiB 的 PNG、JPEG、WebP、MP3 与 WAV 上传。转写要求 PCM16 WAV 与可选的语音插件。
- 计划任务只在 Host 活跃时运行。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
