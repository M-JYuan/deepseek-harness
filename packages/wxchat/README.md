---
description: "Local WeChat and WeCom analysis for the Harness web and desktop profiles."
kind: "package-group"
---

# WeChat AI Workbench

English | [中文](README.zh.md)

<a id="summary"></a>
## Summary

This group is the AI workbench for local WeChat history: `core` keeps an account-scoped local archive, `api` exposes the owner-only Remote, `tools` registers consent-gated read-only tools for models, `collector` optionally acquires keys from the local WeChat client, decrypts the stores and collects threads, and `ui-wxchat-workbench` is the browser interface.

## Table of Contents

- [Summary](#summary)
- [Usage](#usage)
- [Data boundary](#data-boundary)
- [Components](#components)
- [Dev Note](#dev-note)

-----

<a id="usage"></a>
## Usage

Run `corepack pnpm install` and `corepack pnpm run build:artifacts` at the repository root, then `corepack pnpm dsh web`. Use the local workbench entry instead of a stale global `dsh`. Follow the prompts if the first start asks for a language or onboarding. Importing and searching need no model configuration.

### Collect local WeChat automatically (recommended)

1. Open the "Local collection" tab. It shows the Python runtime, WeChat installation and process state, database key coverage and the wxkit version. The "Source" switch selects personal WeChat or WeCom; WeCom lists each account's master-key state and names the key file to create when one is missing.
2. Without keys, quit WeChat completely (including the tray icon) and click "Acquire keys": the plugin launches WeChat temporarily, waits for a QR scan or automatic login, dumps memory once the chat list appears, verifies and saves the keys, then closes WeChat. Keys stay in `$DSH_HOME/wxchat/collector/`.
3. Click "List threads", pick the threads to collect (or "Collect all"). Exported threads are written into the archive directly with per-thread progress; collecting a thread again only updates changed messages. For WeChat, images and voice are attached to their messages by default (toggle below the list); select a message in "Conversations" to preview them. Once threads are selected, "Export to disk" writes them as HTML with decrypted images and playable voice (HTML/TXT/CSV/JSONL for WeCom) under `~/微信聊天导出`, and "Delete from archive" removes them from the archive without touching local WeChat data.
4. Select a thread in "Conversations" and click "Analyze" to see participants, types, per-day and per-hour distribution and the last week of candidate follow-ups; with AI consent enabled, one click produces the prompt that asks the model to analyze it.

### Import JSONL by hand

1. In the workbench choose "Personal WeChat" or "WeCom" and enter a local account label. Do not reuse a label to isolate accounts.
2. Choose UTF-8 JSONL files you are entitled to process, one message per line. The two fictional lines below can be saved as a test file.

```jsonl
{"convId":"demo","convName":"产品讨论","msgId":"1","timestamp":1798502400,"senderName":"小林","text":"请确认明天的交付时间。"}
{"convId":"demo","convName":"产品讨论","msgId":"2","timestamp":1798502460,"senderName":"我","isSelf":true,"text":"明天下午三点交付。"}
```

3. On re-import, records with the same source, account, conversation ID and message ID update instead of duplicating. Records absent from the new file are not deleted locally. Each batch commits independently, so an interrupted import resumes by selecting the same file. Write long integer IDs as strings; unsafe numeric IDs are rejected. A row carrying `account_id` or `accountId` must match the selected label.
4. Search by sender name, message text or transcript. Digests and to-dos are candidate leads: statistics cover the queried window, to-do extraction looks at the latest 150 messages, and citations open the context. A question followed by your own message is not necessarily resolved.
5. Attach up to 4 MiB PNG, JPEG, WebP, WAV or MP3 files to messages. Transcription handles PCM16 WAV up to 120 seconds (mono or stereo, 8–96 kHz) only and needs the local SenseVoice model prepared by the voice plugin; cloud transcription is never used as a fallback.

### Produce JSONL with an external tool

Without the collector, the separate wechat-export tool (built on [wxkit](https://github.com/liusheng22/wxkit), run on this machine, owning keys and decryption) produces plain JSONL for the manual import above: `python3 export_all.py --no-html` writes `工作台JSONL/<account>.NNN.jsonl` in the workbench's field layout, so select every file at once; the workbench batches at ≤500 rows and resumes without duplicates after an interruption. Field mapping: `convId`←thread username, `convName`←thread name, `msgId`←`server_id` string, `timestamp`←`create_time` seconds, `senderName`←sender, `isSelf`←own message, `type`←wxkit message type, `text`←body or media placeholder. JSONL carries no attachments; find decrypted files under each thread's `_assets/` in the export directory and upload them to the message by hand (≤4 MiB).

<a id="data-boundary"></a>
## Data boundary

- The import panel accepts only hand-selected plain exports and attachments. "Local collection" is an explicit, optional capability: after the owner clicks, it reads the local WeChat client's process memory to derive database keys, decrypts the local stores and writes the archive; keys and the decrypted mirror live unencrypted in `$DSH_HOME/wxchat/collector/`, so use it only on a trusted machine. Nothing else is read (no clipboard, no other projects) and no message is ever sent to a contact. It is not a live client connector and cannot recover missing records. Both sources adapt by field, but arbitrary third-party formats are not guaranteed to import.
- The index, message text and attachments live in `$DSH_HOME/wxchat/hub.sqlite` without database encryption. Protect the system account and backups and run only on a trusted machine. After the workbench stops, back up and then remove the whole `wxchat` data directory to clear the local archive. Generated Harness session history and external model-provider records are not cleared.
- Data endpoints are served only to owner connections on loopback without remote trust authorities. Model access is off by default; once enabled, supported sessions on this Host can query the whole archive through tools, and new queries stop when consent is withdrawn or the Host restarts. Tools filter common phone, email, link and credential patterns but cannot guarantee anonymity; model output and tool results may be retained in session history or sent to the chosen provider. Keep sensitive content to local search.
- The daily digest is created explicitly through the Harness schedule, depends on an available model and needs the workbench running. The task persists; after a restart, read consent must be enabled again before it can query. Pause or delete unwanted tasks on the schedule page.

<a id="components"></a>
## Components

[Architecture and events](../../docs/architecture.md) · [Tool mechanics](../../docs/subsystems/tools.md) · [Data layer](core/README.md) · [Typert interface](api/README.md) · [Model tools](tools/README.md) · [Local collector](collector/README.md) · [Workbench UI](../client/ui-wxchat-workbench/README.md)

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
