---
description: "Browser workbench for local WeChat and WeCom archives and evidence drafts."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-wxchat-workbench

English | [中文](README.zh.md)

<a id="summary"></a>
## Summary

Branded native browser client plugin for **微信AI工作台** (WeChat & WeCom AI Workbench).

## Table of Contents

- [Summary](#summary)
- [Responsibilities](#responsibilities)
- [Local collection](#local-collection)
- [Thread analysis](#thread-analysis)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="responsibilities"></a>
## Responsibilities

- Mounts the generated `@deepseek-ai/dsh-wxchat-api/remote` and `@deepseek-ai/dsh-wxchat-collector/remote` contributions once via `ctx.remote.$mount` and withdraws UI slots before unmounting the Remotes.
- Owns `sidebar.brand.mark` and `sidebar.brand.name` with an original chat glyph and teal/emerald accent tokens.
- Registers `sidebar.panellist` and `main` keyed `wxchat-workbench`, selecting the workbench on fresh home loads without stealing deep-linked sessions.
- Registers a right-sidebar evidence tab (`sidebar.right.pane.tab` / `sidebar.right.pane.tab.title`, kind `wxchatEvidence`) for pinned citation cards and reference-only analysis drafts.
- Streams user-selected JSONL files (`wechat` / `wecom` with explicit `accountId`) in `<= 500` row and `<= 512 KiB` chunks at line boundaries while preserving partial lines and counting rejections.
- Validates user-selected media uploads (`<= 4 MiB`, PNG/JPEG/WebP or WAV/MP3, sent as base64 in `Upload`), previews returned `Uint8Array` bytes via revocable blob URLs, and offers local transcription when `speechReady` is true.
- Gates activation on `connection.isLoopback` when the `connection` service is available (loopback/owner checks are also enforced by the Host API).
- Never auto-sends raw chat bodies to the model. AI opt-in (`setAiEnabled`) currently applies to **all archive data and supported sessions on this Host** until revoked or restarted; content already written to model history may remain. Generated analysis drafts include only opaque UIDs, validated numeric dates, enum `source`, and controlled tool names (`wxchat_status`, `wxchat_list_conversations`, `wxchat_search_messages`, `wxchat_get_context`, `wxchat_digest`) — never `accountId`, sender/conversation names, free-form query strings, or message text.

<a id="local-collection"></a>
## Local collection

The `collect` tab shows collector environment facts (Python runtime, WeChat install and process count, key coverage, wxkit version). "Acquire keys" streams `acquireKeys` progress frames and requires WeChat to be closed; "List threads" loads `listLocal` for the local account; the thread list supports literal filtering, per-thread checkboxes, select-all and select-none. "Collect selected" or "Collect all" streams `collectLocal` frames into a progress card (threads, messages, added, skipped, rolling log) and refreshes the archive overview on completion. Classified collector failures map to localized copy through `collectErrorKey`; cancellation aborts the stream.

<a id="thread-analysis"></a>
## Thread analysis

Selecting a thread in `conversations` adds an "Analyze" toggle that renders `ConversationAnalysis` above the timeline: message count, time span, participants, type distribution, per-day (last 30 days) and per-hour bar charts, and the last week of candidate follow-ups from `analyze`. With AI consent enabled, "Ask AI to analyze" inserts a reference-only prompt naming the `convUid` and the `wxchat_get_context` / `wxchat_digest` tools; nothing else is sent automatically.

<a id="model-experience"></a>
## Model Experience

### Reference-only draft

#### What the model sees

The browser panel does not send chat content on its own. When the owner opens a draft, it inserts only opaque `convUid` and `messageUid` anchors, numeric time bounds and tool names (`wxchat_*`) into the editable composer.

#### Token effect

Opening or browsing the panel uses no model tokens. Sending an edited draft uses ordinary user-turn tokens.

#### KV Cache effect

Browsing, importing and pinning evidence do not change any Session prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Available only on local loopback connections without remote trust authorities.
- Opens a fresh Session draft rather than inserting into an active non-blank Session; users can copy the draft manually.
- Only PCM16 WAV attachments can be sent to local SenseVoice transcription; MP3 supports preview only.
- The collect tab reflects the Linux native WeChat 4.1 client; other platforms report `installed: false` and cannot acquire keys.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
