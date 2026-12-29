---
description: "本机微信与企业微信归档及证据草稿的浏览器工作台。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-wxchat-workbench

[English](README.md) | 中文

<a id="summary"></a>
## 概述

**微信AI工作台**（WeChat & WeCom AI Workbench）的原生浏览器客户端插件。

## 目录

- [概述](#summary)
- [职责](#responsibilities)
- [本地采集](#local-collection)
- [会话分析](#thread-analysis)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="responsibilities"></a>
## 职责

- 通过 `ctx.remote.$mount` 一次性挂载生成的 `@deepseek-ai/dsh-wxchat-api/remote` 与 `@deepseek-ai/dsh-wxchat-collector/remote` 贡献，并在卸载 Remote 前撤回 UI slot。
- 以原创的聊天气泡图形和青绿/翠绿强调色 token 拥有 `sidebar.brand.mark` 与 `sidebar.brand.name`。
- 注册 `sidebar.panellist` 与 `main` 中键为 `wxchat-workbench` 的面板，在全新加载首页时选中工作台而不抢占深链接的会话。
- 注册右侧边栏证据页（`sidebar.right.pane.tab` / `sidebar.right.pane.tab.title`，类型 `wxchatEvidence`），用于固定的引用卡片与仅含引用的分析草稿。
- 以 `<= 500` 行且 `<= 512 KiB` 的分块在行边界流式导入用户选择的 JSONL（`wechat` / `wecom` 及显式 `accountId`），保留不完整的行并统计拒绝数。
- 校验用户选择的媒体上传（`<= 4 MiB`，PNG/JPEG/WebP 或 WAV/MP3，以 base64 放在 `Upload` 中发送），通过可撤销的 blob URL 预览返回的 `Uint8Array`，并在 `speechReady` 为真时提供本地转写。
- 当 `connection` 服务可用时以 `connection.isLoopback` 作为激活门槛（回环/所有者检查同时由 Host API 强制执行）。
- 从不自动向模型发送原始聊天正文。AI 授权（`setAiEnabled`）目前作用于**本 Host 上的全部归档数据与受支持会话**，直到撤销或重启；已写入模型历史的内容可能保留。生成的分析草稿只包含不透明 UID、校验过的数值日期、枚举 `source` 与受控工具名（`wxchat_status`、`wxchat_list_conversations`、`wxchat_search_messages`、`wxchat_get_context`、`wxchat_digest`），绝不包含 `accountId`、发送者/会话名称、自由文本查询或消息正文。

<a id="local-collection"></a>
## 本地采集

「本地采集」页显示采集器环境信息（Python 运行时、微信安装与进程数、密钥覆盖、wxkit 版本）。「获取密钥」流式展示 `acquireKeys` 的进度帧，要求微信已退出；「读取会话列表」为本地账号加载 `listLocal`；会话列表支持字面筛选、逐会话勾选、全选与清空。「采集所选」或「采集全部」把 `collectLocal` 的帧流式写入进度卡片（会话、消息、新增、跳过、滚动日志），完成后刷新归档概览。分类后的采集器失败通过 `collectErrorKey` 映射为本地化文案；取消会中止该流。

<a id="thread-analysis"></a>
## 会话分析

在「会话浏览」中选中会话后出现「分析」开关，在时间线上方渲染 `ConversationAnalysis`：消息数、时间跨度、参与者、类型分布、按天（最近 30 天）与按小时的柱状图，以及 `analyze` 返回的最近一周候选待办。开启 AI 授权后，「交给 AI 分析」只插入一条引用式提示词，其中只有 `convUid` 与 `wxchat_get_context` / `wxchat_digest` 工具名；不会自动发送其他内容。

<a id="model-experience"></a>
## 模型体验

### 仅含引用的草稿

#### 模型看到什么

浏览器面板不会自行发送聊天内容。所有者打开草稿时，只有不透明的 `convUid` 与 `messageUid` 锚点、数值时间范围和工具名（`wxchat_*`）被插入到可编辑的输入框。

#### Token 影响

打开或浏览面板不消耗模型 token。发送编辑后的草稿消耗普通的用户轮次 token。

#### KV Cache 影响

浏览、导入与固定证据不会改变任何 Session 前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 仅在无远程受信机构的本地回环连接上可用。
- 打开的是新的 Session 草稿而非插入到活跃的非空 Session；用户可手动复制草稿。
- 只有 PCM16 WAV 附件可发送到本地 SenseVoice 转写；MP3 仅支持预览。
- 采集页面向 Linux 原生微信 4.1 客户端；其他平台报告 `installed: false`，无法获取密钥。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
