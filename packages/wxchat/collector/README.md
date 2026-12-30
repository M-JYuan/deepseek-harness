---
description: "Owner-only local WeChat collection into the workbench archive through a bundled Python runtime."
kind: "package-reference"
---

# @deepseek-ai/dsh-wxchat-collector

English | [中文](README.zh.md)

## Summary

The `wxchatCollector` Remote acquires WeChat database keys, decrypts a plaintext mirror and exports local threads straight into the `wxchatHub` archive, so the workbench no longer depends on hand-selected JSONL. It runs the bundled `runtime/wx_export.py` through `ctx.subprocess`; this package never reads WeChat data itself. The workbench guide in `packages/wxchat/README.md` describes the owner-facing flow.

## Table of Contents

- [Configuration](#configuration)
- [Remote methods](#remote-methods)
- [Runtime protocol](#runtime-protocol)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="configuration"></a>
## Configuration

| Field | Default | Purpose |
|---|---|---|
| `workDir` | required | Keys, memory dumps, the decrypted mirror and per-run shards. Created on first use. |
| `keyFiles` | `[]` | Extra `keys_found.json` paths merged read-only; the workDir's own copy takes precedence. |
| `mirrorDir` | `<workDir>/mirror` | Directory for the decrypted plaintext mirror. |
| `pythonBin` | `python3` | Python 3.10+ interpreter; the runtime needs no third-party packages. |
| `runtimeScript` | packaged runtime | Replacement runtime script for deployments that ship their own. |
| `wxkitBin` | PATH / `WXKIT_BIN` | wxkit executable used to export thread JSONL. |
| `statusTimeoutMs` | `30000` | Deadline for `status` and `list` runs. |
| `collectTimeoutMs` | `1800000` | Deadline for one key acquisition or collection run. |
| `graceMs` | `5000` | Managed process termination grace period. |
| `maxLogBytes` | `65536` | Retained runtime diagnostic bytes. |
| `exportRoot` | `~/微信聊天导出` | Directory that exports may be written into. |

<a id="remote-methods"></a>
## Remote methods

Every method requires the local owner on a loopback host; other callers receive `wxchat-collector/owner-required`.

- `status()` reports the runtime version, WeChat installation and process count, local accounts, key coverage and the wxkit version without touching chat data. Its `wecom` section lists WeCom accounts with their master-key state.
- `listLocal(accountId, source?)` lists exportable threads with message counts, latest activity and whether the chat list still shows them; the first call decrypts the mirror. `source` is `wechat` (default) or `wecom`.
- `acquireKeys(signal)` streams progress frames while the runtime launches WeChat, waits for login, dumps memory and verifies keys. WeChat must be closed first (`wxchat-collector/wechat-running`).
- `collectLocal(request, stream)` streams one frame per exported thread after ingesting its shard, then a `done` frame. An empty `conversations` list selects every thread; `request.source` selects `wechat` (default) or `wecom`; `request.withMedia` exports local images and voice (WeChat) and attaches them to the archived messages, each frame reporting `attached`.
- `exportLocal(request, signal)` writes the selected threads as HTML with decrypted media and playable voice (WeChat) or HTML/TXT/CSV/JSONL (WeCom) under `outDir`, which must lie inside `exportRoot()`; ends with `exported`.
- `deleteThreads(accountId, source, conversations)` removes archived threads and their attachments.

Failures are classified as `wxchat-collector/unavailable` (runtime, wxkit or WeChat missing), `wxchat-collector/wechat-running`, `wxchat-collector/keys-missing`, `wxchat-collector/busy` (one run at a time) and `wxchat-collector/failed`.

<a id="runtime-protocol"></a>
## WeCom

WeCom (Windows client under Wine, `~/文档/WXWork/<account>/Data`) encrypts every 4096-byte page with AES-128-CBC under `MD5(master16 ‖ LE32(page) ‖ "sAlT")`. The runtime decrypts a mirror under `<workDir>/wxwork-mirror` and exports threads through the same `list`/`collect` calls with `--source wecom`. Master keys are per account and are read from `~/.config/wxwork-export/<account>.key` (mode 0600) or `WXWORK_MASTER`; accounts without a usable key are listed but cannot be read. No key acquisition is performed for WeCom.

## Runtime protocol

`runtime/wx_export.py status|keys|list|collect` prints one JSON object per line on stdout; progress frames end with `done` or `error`. Exit codes map to the failure classes above. Human-readable progress goes to stderr. The runtime reads `WX_EXPORT_HOME`, `WXKIT_BIN` and `WX_EXPORT_MIRROR` from the environment the service sets.

<a id="model-experience"></a>
## Model Experience

### Local collection

#### What the model sees

Nothing directly. Collected messages become archive rows that the `wxchat_*` tools expose only while the owner enables chat analysis.

#### Token effect

Zero direct token effect.

#### KV Cache effect

Independent of any model request; ingesting a shard changes no request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Key acquisition requires WeChat to be closed and a successful login; a running client yields `wxchat-collector/wechat-running` instead of a partial result.
- WeCom collection does not attach media; WeChat collection attaches images and voice up to 4 MiB per file and skips other types.
- The runtime supports the native Linux WeChat 4.1 client at `/opt/wechat/wechat` and the Wine-based WeCom 5.x client; WeCom master keys must be supplied per account.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
