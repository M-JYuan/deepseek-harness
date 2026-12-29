---
description: "Account-scoped SQLite archive for explicitly selected plain chat exports."
kind: "package-reference"
---

# @deepseek-ai/dsh-wxchat-core

## Summary

The Host owns one private local archive under its configured data root. [Import contract and user guide](../README.md).

## Model Experience

### Local index and consent

#### What the model sees

The `wxchatHub` service contributes no direct model input. It starts with analysis disabled and holds consent in memory only.

#### Token effect

Import, indexing and local preview use no model tokens. Only the separate tools can request model-visible excerpts.

#### KV Cache effect

Updating the index does not change any model request prefix.

## Known Limitations and Deferred Work

- The archive is unencrypted local storage. Batches commit independently; missing records are not tombstones.
- FTS5 trigram search uses a literal substring scan for short terms. The importer never reads files by pathname.
