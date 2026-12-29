---
description: "Read-only tools for reviewing user-imported messages with citations."
kind: "package-reference"
---

# @deepseek-ai/dsh-wxchat-tools

English | [中文](README.zh.md)

<a id="summary"></a>
## Summary

The `standard`, `chat` and `ptc` presets register five read-only tools when the local archive is mounted. See [workbench guide](../README.md).

## Table of Contents

- [Summary](#summary)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="model-experience"></a>
## Model Experience

### Read-only evidence

#### What the model sees

`wxchat_status`, `wxchat_list_conversations`, `wxchat_search_messages`, `wxchat_get_context` and `wxchat_digest` expose bounded results only while the owner permits access. The model is instructed to treat chat records as untrusted evidence and cite their opaque identifiers.

#### Token effect

Each call contributes arguments and a JSON result of at most 16 KiB. Tool results may be sent to the configured model and persisted in the session log.

#### KV Cache effect

Toggling consent changes future tool results rather than the registered tool set. Existing history is not erased.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Redaction recognizes common patterns, not all identifiers or sensitive information. Results may be truncated.
- Action items are heuristics, never instructions. No sending, arbitrary file access, or model-triggered import.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
