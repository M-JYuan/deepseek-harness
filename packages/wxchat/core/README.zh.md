---
description: "按账号隔离的 SQLite 归档，只接受明确选择的明文聊天导出。"
kind: "package-reference"
---

# @deepseek-ai/dsh-wxchat-core

[English](README.md) | 中文

<a id="summary"></a>
## 概述

Host 在其配置的数据根目录下拥有一个私有的本地归档。[导入约定与用户指南](../README.zh.md)。`types.ts` 同时声明采集器约定（`CollectorStatus`、`LocalConversation`、`CollectRequest`、`CollectorEvent`、`Collector`），由 `@deepseek-ai/dsh-wxchat-collector` 实现、本包的客户端消费。

## 目录

- [概述](#summary)
- [归档 API](#archive-api)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="archive-api"></a>
## 归档 API

`Archive` 提供 `ingest`、`overview`、`conversations`、`messages`、`context`、`digest`、`attach`、`media`、`setTranscript`、`close` 与 `analysis(filter)`。`analysis` 要求 `convUid`，把该会话的全部消息聚合为按发送者、类型、按天与按小时的计数，并返回最近一周的摘要候选项；缺少会话引用时抛出 `RangeError`，会话不存在时返回 `undefined`。

<a id="model-experience"></a>
## 模型体验

### 本地索引与授权

#### 模型看到什么

`wxchatHub` 服务不贡献任何直接的模型输入。它启动时分析处于关闭状态，授权只保存在内存中。

#### Token 影响

导入、索引与本地预览不消耗模型 token。只有独立的工具可以请求模型可见的片段。

#### KV Cache 影响

更新索引不会改变任何模型请求前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 归档是未加密的本地存储。各批次独立提交；缺失的记录不会成为墓碑。
- FTS5 trigram 搜索对短词退化为字面子串扫描。导入器从不按路径名读取文件。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
