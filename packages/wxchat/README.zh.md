---
description: "本机微信与企业微信分析，服务于 Harness 的 web 与桌面配置。"
kind: "package-group"
---

# 微信AI工作台

[English](README.md) | 中文

<a id="summary"></a>
## 概述

本组是本机微信聊天记录的 AI 工作台：`core` 维护按账号隔离的本地归档，`api` 提供仅所有者可用的 Remote，`tools` 向模型暴露受控只读工具，`collector` 可选地从本机微信客户端自动取密钥、解密并采集会话，`ui-wxchat-workbench` 是浏览器界面。

## 目录

- [概述](#summary)
- [使用](#usage)
- [数据边界](#data-boundary)
- [组成](#components)
- [开发备注](#dev-note)

-----

<a id="usage"></a>
## 使用

在仓库根目录运行 `corepack pnpm install`、`corepack pnpm run build:artifacts`，再运行 `corepack pnpm dsh web`。使用本地工作台入口而不是全局旧版 `dsh`。首次启动如需选择语言或完成引导，请按界面提示操作。导入和检索不需要配置模型。

### 自动采集本机微信（推荐）

1. 打开「本地采集」页。页面会显示 Python 运行时、微信安装与运行状态、数据库密钥覆盖和 wxkit 版本。右上角「采集来源」可切换个人微信与企业微信；企业微信按账号显示主密钥状态，没有密钥的账号会提示密钥文件路径。
2. 没有密钥时先完全退出微信（含托盘图标），点击「获取密钥」：插件会临时启动微信，扫码或等待自动登录，看到会话列表后自动转储内存、验证并保存密钥，然后关闭微信。密钥只保存在 `$DSH_HOME/wxchat/collector/`。
3. 点击「读取会话列表」，勾选要采集的会话（或直接「采集全部」）。导出的会话会直接写入归档，进度逐条显示；再次采集同一会话只更新有变化的消息。个人微信默认同时把图片和语音挂到对应消息上（可在列表下方关闭），之后在「会话浏览」点选消息即可预览。勾选后还可以：「导出到磁盘」把所选会话导出为 HTML（含解密图片、可播放语音；企业微信为 HTML/TXT/CSV/JSONL），保存到 `~/微信聊天导出`；「从归档删除」把它们移出归档（不影响本地微信数据）。
4. 在「会话浏览」里选中一个会话，点击「分析」可查看参与者、类型、按天与按小时的分布以及近 7 天的候选待办；开启 AI 授权后可一键生成交给模型分析的提示词。

### 手动导入 JSONL

1. 在工作台选择「个人微信」或「企业微信」，填写本地账号标签。隔离不同账号时不要复用标签。
2. 选择你有权处理的 UTF-8 JSONL 文件。每行一条消息。下面两行是虚构示例，可直接保存为 JSONL 测试。

```jsonl
{"convId":"demo","convName":"产品讨论","msgId":"1","timestamp":1798502400,"senderName":"小林","text":"请确认明天的交付时间。"}
{"convId":"demo","convName":"产品讨论","msgId":"2","timestamp":1798502460,"senderName":"我","isSelf":true,"text":"明天下午三点交付。"}
```

3. 再次导入时，来源、账号、会话 ID 和消息 ID 一致的记录会更新而不重复。原文件中缺少的记录不会从本地删除。每个批次独立提交，中断后可重选同一文件。请将长整数 ID 写成字符串；不安全的数值 ID 会被拒绝。若行内包含 `account_id` 或 `accountId`，应与所选标签一致。
4. 按人名、消息正文或转写文字搜索。日报和待办是候选线索：统计覆盖查询时间窗，待办抽取最多看最近 150 条消息，点击引用查看上下文。问题后面有本人发言不等于已解决。
5. 可以为消息附上不超过 4 MiB 的 PNG、JPEG、WebP、WAV 或 MP3 文件。转写仅处理不超过 120 秒的 PCM16 WAV（单/双声道，8–96 kHz），需在语音插件中准备好本机 SenseVoice 模型；不可用时不会改用云转写。

### 用外部工具生成 JSONL

不想启用本地采集器时，可用独立的导出工具 wechat-export（包装 [wxkit](https://github.com/liusheng22/wxkit)，在本机单独运行，负责密钥与解密）生成明文 JSONL，再按上面的步骤手选文件导入：`python3 export_all.py --no-html` 会把 `工作台JSONL/<账号>.NNN.jsonl` 按工作台字段生成，一次选中全部文件即可；工作台自动按 ≤500 行分批提交，中断后重选同一批文件会继续而不重复。字段对应关系：`convId`←会话用户名，`convName`←会话名称，`msgId`←`server_id` 字符串，`timestamp`←`create_time` 秒，`senderName`←发送者，`isSelf`←是否本人，`type`←wxkit 消息类型，`text`←正文或媒体占位符。JSONL 不携带附件，需要时在导出目录各会话的 `_assets/` 中找到已解密文件按消息上传（≤4 MiB）。

<a id="data-boundary"></a>
## 数据边界

- 导入面板只接受手选的明文导出记录和附件。「本地采集」是显式启用的可选能力：它在所有者点击后读取本机微信客户端的进程内存以派生数据库密钥、解密本地数据库并写入归档，密钥与解密镜像保存在 `$DSH_HOME/wxchat/collector/`，不加密，请仅在可信本机使用。除此之外不读取系统剪贴板或其他项目，也不向联系人发送消息。不是实时客户端连接器，无法恢复缺失的记录。两个来源可按字段适配，但不保证任意第三方格式都可直接导入。
- 索引、原文和附件存储在 `$DSH_HOME/wxchat/hub.sqlite`，不做数据库加密。请保护系统账号与备份，仅在可信本机运行。停止工作台后，可先备份再移除整个 `wxchat` 数据目录来清空本地归档。不会清除已经生成的 Harness 会话历史或外部模型服务记录。
- 只在回环地址、无外部信任主机的所有者连接中提供数据接口。模型读取默认关闭，启用后本机该 Host 的受支持会话可通过工具查询整个归档，关闭授权或重启 Host 后停止新查询。工具过滤常见电话、邮箱、链接、凭据等格式，但不能保证匿名；模型返回内容和工具结果可能被保留在会话历史，或发送给所选模型服务商。敏感内容请仅在本地检索。
- 每日摘要通过 Harness 的计划任务显式创建，依赖可用的模型，工作台需运行。任务会保留，重启后需重新启用读取权限才可查询；请到计划任务页暂停或删除不再需要的任务。

<a id="components"></a>
## 组成

[架构与事件](../../docs/architecture.zh.md) · [工具机制](../../docs/subsystems/tools.zh.md) · [数据层](core/README.zh.md) · [Typert 接口](api/README.zh.md) · [模型工具](tools/README.zh.md) · [本地采集器](collector/README.zh.md) · [工作台界面](../client/ui-wxchat-workbench/README.zh.md)

<a id="dev-note"></a>
## 开发备注

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
