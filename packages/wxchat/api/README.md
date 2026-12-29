---
description: "Owner-only Typert methods for local imports, evidence, attachments, and digest scheduling."
kind: "package-reference"
---

# @deepseek-ai/dsh-wxchat-api

English | [中文](README.zh.md)

<a id="summary"></a>
## Summary

The `wxchat` Remote uses the [API Gateway](../../../docs/api-gateway.md) and refuses non-owner, non-loopback and remote-authority deployments. It serves archive reads, owner-only imports, attachments, consent and digest scheduling, plus the model-free `analyze` thread summary. See the [workbench guide](../README.md).

## Table of Contents

- [Summary](#summary)
- [Methods](#methods)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="methods"></a>
## Methods

`overview`, `importBatch`, `listConversations`, `getMessages`, `searchMessages`, `getContext`, `digest`, `setAiEnabled`, `attach`, `media`, `transcribe`, `scheduleDigest` and `analyze`. `analyze({ convUid })` aggregates one imported thread (senders, types, days, hours, last week of candidate items) without a model and fails with `wxchat/not-found` for an unknown thread.

<a id="model-experience"></a>
## Model Experience

### Owner-initiated digest

#### What the model sees

The local controls do not send messages. The optional daily task asks the model to call `wxchat_digest` without embedding conversation text in the prompt. Transcription uses only a prepared local SenseVoice provider.

#### Token effect

Scheduling is local. Each delivered prompt and any tool results consume tokens when the selected model runs.

#### KV Cache effect

A scheduled run starts a fresh Session. Importing attachments and transcribing them do not change existing model history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Only PNG, JPEG, WebP, MP3 and WAV uploads up to 4 MiB. Transcription requires PCM16 WAV and the optional voice plugin.
- The schedule runs only while a Host is active.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
