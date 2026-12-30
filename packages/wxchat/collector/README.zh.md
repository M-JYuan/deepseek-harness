---
description: "通过内置 Python 运行时，把本机微信聊天采集进工作台归档（仅本机所有者可用）。"
kind: "package-reference"
---

# @deepseek-ai/dsh-wxchat-collector

[English](README.md) | 中文

## 概述

`wxchatCollector` Remote 负责获取微信数据库密钥、解密明文镜像，并把本地会话直接导出进 `wxchatHub` 归档，工作台因此不再依赖手选 JSONL。它通过 `ctx.subprocess` 运行包内的 `runtime/wx_export.py`；本包自身从不读取微信数据。面向所有者的操作流程见 `packages/wxchat/README.md` 的工作台指南。

## 目录

- [配置](#configuration)
- [Remote 方法](#remote-methods)
- [运行时协议](#runtime-protocol)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="configuration"></a>
## 配置

| 字段 | 默认值 | 用途 |
|---|---|---|
| `workDir` | 必填 | 密钥、内存转储、解密镜像和每次采集的分片。首次使用时自动创建。 |
| `keyFiles` | `[]` | 额外只读合并的 `keys_found.json` 路径；工作目录自带的同名文件优先。 |
| `mirrorDir` | `<workDir>/mirror` | 明文解密镜像所在目录。 |
| `pythonBin` | `python3` | Python 3.10+ 解释器；运行时不依赖任何第三方包。 |
| `runtimeScript` | 包内运行时 | 自带运行时脚本的部署可替换。 |
| `wxkitBin` | PATH / `WXKIT_BIN` | 用于导出会话 JSONL 的 wxkit 可执行文件。 |
| `statusTimeoutMs` | `30000` | `status` 与 `list` 的超时。 |
| `collectTimeoutMs` | `1800000` | 一次取密钥或采集的超时。 |
| `graceMs` | `5000` | 托管进程终止的宽限期。 |
| `maxLogBytes` | `65536` | 保留的运行时诊断字节数。 |
| `exportRoot` | `~/微信聊天导出` | 允许写入导出文件的目录。 |

<a id="remote-methods"></a>
## Remote 方法

每个方法都要求本机所有者经回环地址调用；其他调用者收到 `wxchat-collector/owner-required`。

- `status()` 报告运行时版本、微信安装与进程数、本地账号、密钥覆盖和 wxkit 版本，不触碰聊天数据。其 `wecom` 段列出企业微信账号及各自的主密钥状态。
- `listLocal(accountId, source?)` 列出可导出的会话及其消息数、最近活动时间、是否仍在会话列表；首次调用会解密镜像。`source` 为 `wechat`（默认）或 `wecom`。
- `acquireKeys(signal)` 在运行时启动微信、等待登录、转储内存并验证密钥期间逐帧推送进度。必须先退出微信（否则为 `wxchat-collector/wechat-running`）。
- `collectLocal(request, signal)` 每导出并入库一个会话推送一帧，最后推送 `done`。`conversations` 为空表示全部会话；`request.source` 选择 `wechat`（默认）或 `wecom`；`request.withMedia` 同时导出本地图片和语音（个人微信）并挂到归档消息上，每帧报告 `attached`。
- `exportLocal(request, signal)` 把所选会话导出为 HTML 及解密媒体、可播放语音（个人微信）或 HTML/TXT/CSV/JSONL（企业微信），写入 `outDir`（必须位于 `exportRoot()` 之内），以 `exported` 结束。
- `deleteThreads(accountId, source, conversations)` 从归档移除会话及其附件。

失败分类为 `wxchat-collector/unavailable`（运行时、wxkit 或微信缺失）、`wxchat-collector/wechat-running`、`wxchat-collector/keys-missing`、`wxchat-collector/busy`（同时只允许一个任务）和 `wxchat-collector/failed`。

<a id="runtime-protocol"></a>
## 企业微信

企业微信（Wine 下的 Windows 客户端，`~/文档/WXWork/<账号>/Data`）用 AES-128-CBC 对每个 4096 字节页加密，页密钥为 `MD5(master16 ‖ LE32(页号) ‖ "sAlT")`。运行时把镜像解密到 `<workDir>/wxwork-mirror`，并通过同样的 `list`/`collect` 调用配合 `--source wecom` 导出会话。主密钥按账号区分，从 `~/.config/wxwork-export/<账号>.key`（权限 0600）或 `WXWORK_MASTER` 读取；没有可用密钥的账号会被列出但无法读取。企业微信不提供密钥抓取。

## 运行时协议

`runtime/wx_export.py status|keys|list|collect` 在 stdout 每行输出一个 JSON 对象；进度帧以 `done` 或 `error` 结束。退出码对应上面的失败类别。人类可读的进度写到 stderr。运行时从服务设置的环境读取 `WX_EXPORT_HOME`、`WXKIT_BIN` 和 `WX_EXPORT_MIRROR`。

<a id="model-experience"></a>
## 模型体验

### 本地采集

#### 模型看到什么

模型不直接看到任何内容。采集到的消息成为归档记录，只有在所有者开启聊天分析后才会由 `wxchat_*` 工具暴露。

#### Token 影响

零直接 token 影响。

#### KV Cache 影响

与任何模型请求无关；入库一个分片不会改变请求前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 取密钥要求微信已退出且登录成功；客户端仍在运行时返回 `wxchat-collector/wechat-running`，不产生部分结果。
- 企业微信采集不挂载附件；个人微信采集会挂载不超过 4 MiB 的图片和语音，其他类型跳过。
- 运行时支持 `/opt/wechat/wechat` 的原生 Linux 微信 4.1 客户端与基于 Wine 的企业微信 5.x 客户端；企业微信主密钥须按账号提供。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
