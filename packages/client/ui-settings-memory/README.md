---
description: "Review local memories and manage Mem0 semantic recall."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-memory

English | [中文](README.zh.md)

## Summary

This package edits Memory preferences and saved facts through the Host Remote.

## Details

Registers the Memory Settings section with independent master, automatic-extraction and Mem0 switches. The page reports actual Mem0 index readiness and count; preparing the index does not invoke extraction. A failed local index visibly selects keyword recall. Saved facts are grouped by workspace and show a derived title, short excerpt, source, scope and update time; long facts expand in place. Manual extraction uses a loaded conversation. While a draft is open, other entry actions are frozen so unsaved input is not replaced. Editing and deletion keep failed input available, restore keyboard focus after confirmation exits, and report an entry that disappeared before saving. Layered evidence controls name their memory; a layer workspace is validated against current scopes before Dreaming actions.

The Host owns persistence, scope and author protection. Disabling either Memory or Mem0 retains saved facts; disabling Mem0 selects the Host's lexical recall.

## Model Experience

Indirectly, through the [Memory Host](https://github.com/003jia/dsh-four-layer-memory/tree/main/packages/host/memory), which owns extraction requests and appended recall. This page supplies user intent and renders snapshots.

#### KV Cache effect

Rendering this page adds no model input. Preference and fact edits can affect the Host's subsequent recall.

## Known Limitations and Deferred Work

- **Manual extraction needs a loaded conversation** — the page does not open archived sessions.
- **Readiness refresh is explicit** — use Refresh after background extraction to read the latest index status.
- **Memory accuracy remains user-owned** — the page does not verify model interpretations.

## Dev Note

The runtime entries and composition metadata live in this package's `src/` and `package.json`.
