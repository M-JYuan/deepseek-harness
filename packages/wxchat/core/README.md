---
description: "Account-scoped SQLite archive for explicitly selected plain chat exports."
kind: "package-reference"
---

# @deepseek-ai/dsh-wxchat-core

English | [中文](README.zh.md)

<a id="summary"></a>
## Summary

The Host owns one private local archive under its configured data root. [Import contract and user guide](../README.md). `types.ts` also declares the collector contract (`CollectorStatus`, `LocalConversation`, `CollectRequest`, `CollectorEvent`, `Collector`) that `@deepseek-ai/dsh-wxchat-collector` implements and this package's client consumes.

## Table of Contents

- [Summary](#summary)
- [Archive API](#archive-api)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="archive-api"></a>
## Archive API

`Archive` offers `ingest`, `overview`, `conversations`, `messages`, `context`, `digest`, `attach`, `media`, `setTranscript`, `close` and `analysis(filter)`. `analysis` requires `convUid`, aggregates every message of that thread into sender, type, per-day and per-hour counts and returns the last week of digest items; it throws `RangeError` for a missing thread reference and returns `undefined` for an unknown one.

<a id="model-experience"></a>
## Model Experience

### Local index and consent

#### What the model sees

The `wxchatHub` service contributes no direct model input. It starts with analysis disabled and holds consent in memory only.

#### Token effect

Import, indexing and local preview use no model tokens. Only the separate tools can request model-visible excerpts.

#### KV Cache effect

Updating the index does not change any model request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The archive is unencrypted local storage. Batches commit independently; missing records are not tombstones.
- FTS5 trigram search uses a literal substring scan for short terms. The importer never reads files by pathname.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
