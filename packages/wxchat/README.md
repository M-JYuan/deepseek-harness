---
description: "Local WeChat and WeCom analysis for the Harness web and desktop profiles."
kind: "package-group"
---

# 微信AI工作台

## 使用

在仓库根目录运行 `corepack pnpm install`、`corepack pnpm run build:artifacts`，再运行 `corepack pnpm dsh web`。使用本地工作台入口而不是全局旧版 `dsh`。首次启动如需选择语言或完成引导，请按界面提示操作。导入和检索不需要配置模型。

1. 在工作台选择「个人微信」或「企业微信」，填写本地账号标签。隔离不同账号时不要复用标签。
2. 选择你有权处理的 UTF-8 JSONL 文件。每行一条消息。下面两行是虚构示例，可直接保存为 JSONL 测试。

```jsonl
{"convId":"demo","convName":"产品讨论","msgId":"1","timestamp":1798502400,"senderName":"小林","text":"请确认明天的交付时间。"}
{"convId":"demo","convName":"产品讨论","msgId":"2","timestamp":1798502460,"senderName":"我","isSelf":true,"text":"明天下午三点交付。"}
```

3. 再次导入时，来源、账号、会话 ID 和消息 ID 一致的记录会更新而不重复。原文件中缺少的记录不会从本地删除。每个批次独立提交，中断后可重选同一文件。请将长整数 ID 写成字符串；不安全的数值 ID 会被拒绝。若行内包含 `account_id` 或 `accountId`，应与所选标签一致。
4. 按人名、消息正文或转写文字搜索。日报和待办是候选线索：统计覆盖查询时间窗，待办抽取最多看最近 150 条消息，点击引用查看上下文。问题后面有本人发言不等于已解决。
5. 可以为消息附上不超过 4 MiB 的 PNG、JPEG、WebP、WAV 或 MP3 文件。转写仅处理不超过 120 秒的 PCM16 WAV（单/双声道，8–96 kHz），需在语音插件中准备好本机 SenseVoice 模型；不可用时不会改用云转写。

### 从本机微信导出后导入

微信客户端的数据库经过加密，工作台不读取客户端、密钥或进程。要导入本机历史，先用独立的导出工具 wechat-export（包装 [wxkit](https://github.com/liusheng22/wxkit)，在本机单独运行，负责密钥与解密）生成明文 JSONL，再按上面的步骤手选文件导入：

```bash
python3 export_all.py --no-html        # 只生成「工作台JSONL」，不导出 HTML 与媒体；重复运行只处理有变化的会话
```

导出目录下的 `工作台JSONL/<账号>.NNN.jsonl` 已按工作台字段生成，一次选中该目录下全部文件即可；工作台会自动按 ≤500 行分批提交，中断后重选同一批文件会继续而不重复。字段对应关系：`convId`←会话用户名，`convName`←会话名称，`msgId`←`server_id` 字符串（分片间 `local_id` 会重号），`timestamp`←`create_time` 秒，`senderName`←发送者，`isSelf`←是否本人，`type`←wxkit 消息类型，`text`←正文或媒体占位符（如 `[图片]`、`[语音]`）。

JSONL 不携带附件。需要为某条消息附加图片或语音时，在导出目录各会话的 `_assets/` 中找到已解密的文件，在工作台按消息上传（≤4 MiB）。

## 数据边界

- 只接受手选的明文导出记录和附件。不读取聊天客户端、密钥、系统剪贴板或其他项目，也不向联系人发送消息。不是实时客户端连接器，无法恢复缺失的记录。两个来源可按字段适配，但不保证任意第三方格式都可直接导入。
- 索引、原文和附件存储在 `$DSH_HOME/wxchat/hub.sqlite`，不做数据库加密。请保护系统账号与备份，仅在可信本机运行。停止工作台后，可先备份再移除整个 `wxchat` 数据目录来清空本地归档。不会清除已经生成的 Harness 会话历史或外部模型服务记录。
- 只在回环地址、无外部信任主机的所有者连接中提供数据接口。模型读取默认关闭，启用后本机该 Host 的受支持会话可通过工具查询整个归档，关闭授权或重启 Host 后停止新查询。工具过滤常见电话、邮箱、链接、凭据等格式，但不能保证匿名；模型返回内容和工具结果可能被保留在会话历史，或发送给所选模型服务商。敏感内容请仅在本地检索。
- 每日摘要通过 Harness 的计划任务显式创建，依赖可用的模型，工作台需运行。任务会保留，重启后需重新启用读取权限才可查询；请到计划任务页暂停或删除不再需要的任务。

## 组成

[架构与事件](../../docs/architecture.zh.md) · [工具机制](../../docs/subsystems/tools.md) · [数据层](core/README.md) · [Typert 接口](api/README.md) · [模型工具](tools/README.md) · [工作台界面](../client/ui-wxchat-workbench/README.md)
