---
description: "Owner-only Typert methods for local imports, evidence, attachments, and digest scheduling."
kind: "package-reference"
---

# @deepseek-ai/dsh-wxchat-api

## Summary

The `wxchat` Remote uses the [API Gateway](../../../docs/api-gateway.md) and refuses non-owner, non-loopback and remote-authority deployments. See the [workbench guide](../README.md).

## Model Experience

### Owner-initiated digest

#### What the model sees

The local controls do not send messages. The optional daily task asks the model to call `wxchat_digest` without embedding conversation text in the prompt. Transcription uses only a prepared local SenseVoice provider.

#### Token effect

Scheduling is local. Each delivered prompt and any tool results consume tokens when the selected model runs.

#### KV Cache effect

A scheduled run starts a fresh Session. Importing attachments and transcribing them do not change existing model history.

## Known Limitations and Deferred Work

- Only PNG, JPEG, WebP, MP3 and WAV uploads up to 4 MiB. Transcription requires PCM16 WAV and the optional voice plugin.
- The schedule runs only while a Host is active.
